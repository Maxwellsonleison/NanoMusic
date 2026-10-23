import {
  THEME_LIMITS as L,
  type ThemeCapability,
  type ThemeHostSnapshot,
  type ThemeSettings,
  type ValidatedThemePackage,
  type AudioAnalysisV1,
  type LyricsSnapshotV1,
} from "../contracts/theme.ts";
import { ThemeError, rejectTheme } from "../contracts/errors.ts";
import {
  assertValidatedTheme,
  validateThemeSettings,
} from "../package/validate.ts";

export interface ThemeAssetBackend {
  readAsset(path: string, signal: AbortSignal): Promise<Uint8Array>;
  writeSettings(values: ThemeSettings): Promise<void>;
  revoke(): Promise<void>;
}
const zeroAudio = (): AudioAnalysisV1 =>
  Object.freeze({
    sequence: 0,
    sampledAtMonotonicMs: 0,
    active: false,
    bands: Object.freeze(Array(64).fill(0)),
    energy: 0,
    bass: 0,
    mid: 0,
    treble: 0,
    beat: 0,
  });
const clamp = (value: number) =>
  Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
const encodedBytes = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

// Host-owned object. Package files never execute code or receive this object.
export class ThemeSession {
  readonly package: ValidatedThemePackage;
  #grants: ReadonlySet<ThemeCapability>;
  #backend: ThemeAssetBackend;
  #settings: ThemeSettings;
  #abort = new AbortController();
  #disposed = false;
  #suspended = false;
  #pending = 0;
  #bytes = 0;
  #assets = new Map<string, Promise<string>>();
  #urls = new Set<string>();
  #assetRevision = 0;
  #assetControllers = new Set<AbortController>();
  #snapshot: ThemeHostSnapshot = Object.freeze({
    media: null,
    lyrics: null,
    audio: zeroAudio(),
  });
  #lastLyricsInput: LyricsSnapshotV1 | null = null;
  #lastAudio = -Infinity;
  #lastMedia = -Infinity;
  #clock: () => number;
  #expires: number;
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(
    pkg: ValidatedThemePackage,
    grants: readonly ThemeCapability[],
    backend: ThemeAssetBackend,
    clock: () => number = () => performance.now(),
  ) {
    assertValidatedTheme(pkg);
    const requested = new Set([
      ...pkg.manifest.capabilities.required,
      ...pkg.manifest.capabilities.optional,
    ]);
    if (grants.some((capability) => !requested.has(capability)))
      rejectTheme("grants", "unrequested capability", "PERMISSION_DENIED");
    if (
      pkg.manifest.capabilities.required.some(
        (capability) => !grants.includes(capability),
      )
    )
      rejectTheme(
        "grants",
        "required capability was not granted",
        "PERMISSION_DENIED",
      );
    this.package = pkg;
    this.#backend = backend;
    this.#grants = new Set(grants);
    this.#clock = clock;
    this.#expires = clock() + L.sessionTtlMs;
    this.#settings = validateThemeSettings(pkg, {});
  }
  #check(capability?: ThemeCapability) {
    if (this.#disposed || this.#clock() >= this.#expires) {
      if (!this.#disposed) void this.dispose().catch(() => undefined);
      rejectTheme("session", "session expired or disposed", "CANCELLED");
    }
    if (capability && !this.#grants.has(capability))
      rejectTheme(
        capability,
        "capability was not granted",
        "PERMISSION_DENIED",
      );
  }
  has(capability: ThemeCapability): boolean {
    return (
      !this.#disposed &&
      this.#clock() < this.#expires &&
      this.#grants.has(capability)
    );
  }
  get settings(): ThemeSettings {
    this.#check();
    return this.#settings;
  }
  get statistics() {
    return Object.freeze({
      pending: this.#pending,
      assetBytes: this.#bytes,
      objectUrls: this.#urls.size,
      disposed: this.#disposed,
      suspended: this.#suspended,
    });
  }

  // Restoring a host-validated version snapshot is not a package permission operation.
  restoreSettings(values: ThemeSettings) {
    this.#check();
    this.#settings = validateThemeSettings(this.package, values);
  }

  async setSettings(overrides: ThemeSettings) {
    this.#check("settings.own");
    const next = validateThemeSettings(this.package, overrides);
    if (this.#pending >= L.inflightRequests)
      rejectTheme("requests", "inflight limit", "RESOURCE_LIMIT");
    this.#pending++;
    try {
      const work = this.#writeQueue.then(async () => {
        this.#check("settings.own");
        await this.#backend.writeSettings(next);
        this.#check("settings.own");
        this.#settings = next;
      });
      this.#writeQueue = work.catch(() => undefined);
      await work;
    } finally {
      this.#pending--;
    }
  }
  async asset(path: string): Promise<string> {
    this.#check("assets.read-own");
    const file = this.package.files.get(path);
    if (!file || !/^(image|video)\//.test(file.mime))
      rejectTheme("asset", "asset is not owned media", "INVALID_REFERENCE");
    const pending = this.#assets.get(path);
    if (pending) return pending;
    if (
      this.#pending >= L.inflightRequests ||
      this.#bytes + file.size > L.renderBytes
    )
      rejectTheme("resources", "resource budget exceeded", "RESOURCE_LIMIT");
    this.#pending++;
    this.#bytes += file.size;
    const revision = this.#assetRevision;
    const work = (async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const controller = new AbortController(),
        abort = () => controller.abort();
      this.#abort.signal.addEventListener("abort", abort, { once: true });
      this.#assetControllers.add(controller);
      try {
        const data = await Promise.race([
          this.#backend.readAsset(path, controller.signal),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => {
              controller.abort();
              reject(
                new ThemeError("PREPARE_TIMEOUT", "asset", "prepare timeout"),
              );
            }, L.prepareMs);
          }),
        ]);
        this.#check("assets.read-own");
        if (controller.signal.aborted || revision !== this.#assetRevision)
          rejectTheme("asset", "activation was replaced", "CANCELLED");
        if (data.byteLength !== file.size)
          rejectTheme(
            "asset",
            "resource changed after validation",
            "RESOURCE_MISSING",
          );
        const blob = new Blob([new Uint8Array(data)], { type: file.mime });
        const url = URL.createObjectURL(blob);
        this.#urls.add(url);
        return url;
      } catch (error) {
        if (revision === this.#assetRevision) {
          this.#bytes = Math.max(0, this.#bytes - file.size);
          this.#assets.delete(path);
        }
        // Native backends may honor cancellation by throwing DOM AbortError.
        // Keep public errors stable and never leak numeric DOMException.code=20.
        if (
          this.#disposed ||
          revision !== this.#assetRevision ||
          (controller.signal.aborted &&
            error instanceof DOMException &&
            error.name === "AbortError")
        )
          throw new ThemeError(
            "CANCELLED",
            "asset",
            "resource request cancelled",
          );
        throw error;
      } finally {
        if (timeout) clearTimeout(timeout);
        this.#abort.signal.removeEventListener("abort", abort);
        this.#assetControllers.delete(controller);
        this.#pending--;
      }
    })();
    this.#assets.set(path, work);
    return work;
  }

  // Only the trusted player/preview publishes input. DTOs are rebuilt, never spread.
  publish(input: ThemeHostSnapshot): void {
    this.#check();
    if (this.#suspended) return;
    const now = this.#clock();
    let { media, lyrics, audio } = this.#snapshot;
    const incomingMedia = input.media;
    const changed =
      incomingMedia?.revision !== media?.revision ||
      incomingMedia?.trackToken !== media?.trackToken ||
      incomingMedia?.playing !== media?.playing;
    if (
      this.has("media.current") &&
      (changed || now - this.#lastMedia >= 1000 / L.mediaFps)
    ) {
      media = incomingMedia
        ? Object.freeze({
            revision: Math.max(
              0,
              Math.floor(
                Number.isFinite(incomingMedia.revision)
                  ? incomingMedia.revision
                  : 0,
              ),
            ),
            trackToken: incomingMedia.trackToken?.slice(0, 128) ?? null,
            title: incomingMedia.title.slice(0, 1024),
            artist: incomingMedia.artist.slice(0, 1024),
            album: incomingMedia.album.slice(0, 1024),
            playing: Boolean(incomingMedia.playing),
            positionSeconds: Math.max(
              0,
              Number.isFinite(incomingMedia.positionSeconds)
                ? incomingMedia.positionSeconds
                : 0,
            ),
            durationSeconds:
              incomingMedia.durationSeconds !== null &&
              Number.isFinite(incomingMedia.durationSeconds)
                ? Math.max(0, incomingMedia.durationSeconds)
                : null,
            sampledAtMonotonicMs: now,
            // Artwork uses a separate host-issued resource path, never a player URL.
            artwork: null,
          })
        : null;
      this.#lastMedia = now;
    } else if (!this.has("media.current")) media = null;
    if (this.has("lyrics.current") && input.lyrics && input.lyrics === this.#lastLyricsInput) {
      // A previously validated, deeply frozen host DTO cannot change.
    } else if (this.has("lyrics.current") && input.lyrics) {
      const value = input.lyrics;
      if (
        value.lines.length <= L.lyricLines &&
        value.lines.every(
          (line) =>
            typeof line.text === "string" &&
            line.text.length <= L.lyricLineLength &&
            Number.isFinite(line.startSeconds) &&
            line.startSeconds >= 0,
        ) &&
        encodedBytes(value) <= L.lyricsBytes
      ) {
        this.#lastLyricsInput = Object.isFrozen(value) && Object.isFrozen(value.lines)
          && value.lines.every(Object.isFrozen) ? value : null;
        lyrics = Object.freeze({
          trackToken: value.trackToken?.slice(0, 128) ?? null,
          revision: Math.max(
            0,
            Math.floor(Number.isFinite(value.revision) ? value.revision : 0),
          ),
          lines: Object.freeze(
            value.lines.map((line) =>
              Object.freeze({
                startSeconds: line.startSeconds,
                text: line.text,
              }),
            ),
          ),
          activeIndex:
            value.activeIndex !== null &&
            Number.isInteger(value.activeIndex) &&
            value.activeIndex >= 0 &&
            value.activeIndex < value.lines.length
              ? value.activeIndex
              : null,
        });
      } else { lyrics = null; this.#lastLyricsInput = null; }
    } else { lyrics = null; this.#lastLyricsInput = null; }
    if (
      this.has("audio.analysis") &&
      now - this.#lastAudio >= 1000 / L.audioFps
    ) {
      const value = input.audio;
      audio = Object.freeze({
        sequence: Math.max(
          0,
          Math.floor(Number.isFinite(value.sequence) ? value.sequence : 0),
        ),
        sampledAtMonotonicMs: now,
        active: Boolean(value.active),
        bands: Object.freeze(
          Array.from({ length: 64 }, (_, index) =>
            value.active ? clamp(value.bands[index] ?? 0) : 0,
          ),
        ),
        energy: value.active ? clamp(value.energy) : 0,
        bass: value.active ? clamp(value.bass) : 0,
        mid: value.active ? clamp(value.mid) : 0,
        treble: value.active ? clamp(value.treble) : 0,
        beat: value.active ? clamp(value.beat) : 0,
      });
      this.#lastAudio = now;
    } else if (!this.has("audio.analysis")) audio = zeroAudio();
    this.#snapshot = Object.freeze({ media, lyrics, audio });
  }
  readFrame(): ThemeHostSnapshot {
    this.#check();
    if (this.#suspended)
      return Object.freeze({ media: null, lyrics: null, audio: zeroAudio() });
    const { media } = this.#snapshot;
    if (!media?.playing) return this.#snapshot;
    const position =
      media.positionSeconds +
      Math.max(0, (this.#clock() - media.sampledAtMonotonicMs) / 1000);
    return Object.freeze({
      ...this.#snapshot,
      media: Object.freeze({
        ...media,
        positionSeconds:
          media.durationSeconds === null
            ? position
            : Math.min(position, media.durationSeconds),
      }),
    });
  }
  releaseAssets() {
    this.#assetRevision++;
    this.#assetControllers.forEach((controller) => controller.abort());
    this.#assetControllers.clear();
    this.#urls.forEach((url) => URL.revokeObjectURL(url));
    this.#urls.clear();
    this.#assets.clear();
    this.#bytes = 0;
  }
  suspend() {
    this.#check();
    this.#suspended = true;
  }
  resume() {
    this.#check();
    this.#suspended = false;
    this.#lastMedia = this.#lastAudio = -Infinity;
    this.#lastLyricsInput = null;
    this.#snapshot = Object.freeze({
      media: null,
      lyrics: null,
      audio: zeroAudio(),
    });
  }
  async dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#abort.abort();
    this.releaseAssets();
    this.#lastLyricsInput = null;
    this.#snapshot = Object.freeze({
      media: null,
      lyrics: null,
      audio: zeroAudio(),
    });
    await this.#backend.revoke();
  }
}
