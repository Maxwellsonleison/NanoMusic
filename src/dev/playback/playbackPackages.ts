import type { Transport } from "../../extensions/manager/pluginClient.ts";
import { migrateThemeSettings, resolveThemeValue, validateThemePackage, validateThemeSettings } from "../../../scripts/extensions/format2/validate.ts";
import type {
  InspectedThemePackage,
  PlaybackPackage,
  ThemeSettings,
  ThemeCapability,
} from "../../../scripts/extensions/playback/theme.ts";
import type { ThemeLyricsV2 } from "../../../scripts/extensions/format2/contracts/theme.generated.ts";
import type { PlayerLyrics } from "../../lib/playerLyrics.ts";
import type { PlaybackContribution } from "../../extensions/manager/playbackSelection.ts";
import type { Version, ManagerSnapshot } from "../../extensions/manager/pluginSnapshot.ts";
import { checkSavedSelection, type ThemeRef, type PluginSelectionV2, type PlaybackKind } from "../../extensions/manager/selection.ts";

export function playbackSessionKey(snapshot: ManagerSnapshot, ref: ThemeRef | null, version?: Pick<Version, "digest">) {
  if (!ref || !version || (ref.kind !== "effect" && ref.kind !== "lyrics")) return null;
  const epoch = snapshot.runtime.playbackEpochs[ref.kind] ?? 0;
  // The repository rotates affected slots only after committing a change.
  return JSON.stringify([snapshot.runtime.sessionId, ref.packageId, ref.kind, ref.id, version.digest, epoch]);
}

export function lyricAppearance({ template, style }: ThemeLyricsV2, settings: ThemeSettings): PlayerLyrics {
  return Object.freeze({
    bottom: template === "bottom-v1",
    font: style.fontFamily ?? "system",
    size: resolveThemeValue<number>(style.fontSize ?? 36, settings),
    weight: style.fontWeight ?? 600,
    lineHeight: resolveThemeValue<number>(style.lineHeight ?? 1.4, settings),
    color: resolveThemeValue<string>(style.color ?? "#ffffff", settings),
    contextColor: resolveThemeValue<string>(style.contextColor ?? "#b9b9c9", settings),
    contextLines: style.contextLines ?? 1,
    transition: style.transition ?? "fade",
  });
}

// Only immutable validated documents are cached. Version state, settings and
// grants are resolved on each lookup, including after revocation or rollback.
type EditSelection = (edit: (current: PluginSelectionV2) => PluginSelectionV2) => Promise<void>;
type Host = { readonly selection: PluginSelectionV2; snapshot: ManagerSnapshot; readonly ready: boolean; notify(): void };
type Enqueue = (
  op: "configure" | "activate" | "preset" | "playbackResult",
  prepare: () => Record<string, unknown>,
) => Promise<ManagerSnapshot>;

export class PlaybackPackages {
  #host: Host;
  #enqueue: Enqueue;
  #transport: Transport;
  #editSelection: EditSelection;
  #packages = new Map<string, PlaybackPackage>();

  constructor(host: Host, enqueue: Enqueue, transport: Transport, editSelection: EditSelection) {
    this.#editSelection = editSelection;
    this.#transport = transport;
    this.#host = host;
    this.#enqueue = enqueue;
  }
  private get snapshot() {
    return this.#host.snapshot;
  }
  // Full replacements are for diagnostics. A management action edits just
  // its slot against the latest committed selection inside the shared queue.
  select(desired: PluginSelectionV2) {
    const previous = JSON.stringify(this.snapshot.state.desired);
    return this.#editSelection(() => {
      // Opening/closing an instance advances revision but does not edit slots.
      if (JSON.stringify(this.snapshot.state.desired) !== previous)
        throw new Error("REVISION_CONFLICT: playback selection changed");
      return desired;
    });
  }
  chooseSlot(kind: PlaybackKind, ref: ThemeRef | null) {
    return this.#editSelection(current => ({
      ...current, [kind]: ref, preset: null,
      enabled: kind === "skin" ? { ...current.enabled, skin: true } : current.enabled,
    }));
  }
  setSlotEnabled(kind: PlaybackKind, enabled: boolean) {
    const selected = this.#host.selection[kind];
    return this.#editSelection(current => {
      const ref = current[kind];
      if (!ref || ref.packageId !== selected?.packageId || ref.id !== selected.id)
        throw new Error("INVALID_REFERENCE: playback selection changed");
      return { ...current, enabled: { ...current.enabled, [kind]: enabled }, preset: null };
    });
  }
  async openPlayback(id: string, digest: string, slot: "effect" | "lyrics") {
    const opened = await this.#transport({
      op: "openPlayback", revision: this.snapshot.state.revision, id, digest, slot,
    }) as { instance: string; revision: number; stabilityMs?: number };
    this.#host.snapshot = {
      ...this.snapshot,
      state: { ...this.snapshot.state, revision: Math.max(this.snapshot.state.revision, opened.revision) },
    };
    this.#host.notify();
    // Keep the raw receipt at the transport boundary. Only a retry after
    // a failure has a native stability deadline. Freeze the result before
    // queueing so a slow edit cannot turn a short mount into a stable one.
    const due = opened.stabilityMs ? performance.now() + opened.stabilityMs : undefined;
    let receipt: string | undefined = opened.instance;
    return async (end: "closed" | "failed" | "cancelled") => {
      const instance = receipt;
      if (!instance) return;
      receipt = undefined;
      const stable = end !== "cancelled" && due !== undefined && performance.now() >= due;
      const report = (outcome: "failed" | "closed", recovered = false) =>
        this.#enqueue("playbackResult", () => ({
          instance, outcome, ...(recovered && { stable: true }),
        }));
      try {
        await report(end === "failed" ? "failed" : "closed", stable);
      } catch (error) {
        // A rejected fault transaction may still own the recovery marker.
        if (end === "failed") await report("closed").catch(() => undefined);
        throw error;
      }
    };
  }
  prune() {
    for (const digest of this.#packages.keys()) {
      const report = this.snapshot.reports[digest];
      if (!report || report.archivedFormat || report.plugin) this.#packages.delete(digest);
    }
  }
  inspect(report: InspectedThemePackage) {
    return validateThemePackage(report, /Windows/i.test(navigator.userAgent) ? "windows" : "macos");
  }
  private package(digest: string) {
    const report = this.snapshot.reports[digest];
    if (!report) throw new Error("RESOURCE_MISSING: package version unavailable");
    if (report.archivedFormat || report.plugin || report.digest !== digest)
      throw new Error("INCOMPATIBLE: format 2 required");
    let pkg = this.#packages.get(digest);
    if (!pkg) {
      pkg = this.inspect(report);
      this.#packages.set(digest, pkg);
    }
    return pkg;
  }
  private version(id: string, digest: string) {
    const entry = this.snapshot.state.packages.find(p => p.id === id);
    if (!entry || entry.api2) throw new Error("INVALID_REFERENCE: unknown playback package");
    const version = entry.versions.find(v => v.digest === digest);
    if (!version) throw new Error("INVALID_REFERENCE: unknown playback version");
    const pkg = this.package(digest);
    if (pkg.manifest.id !== id)
      throw new Error("INCOMPATIBLE: format 2 required");
    return { entry, version, pkg };
  }
  // Lists also display disabled versions. Only active playback may open a slot.
  inventory(id: string, digest: string) {
    if (this.snapshot.reports[digest]?.archivedFormat) return;
    try {
      return this.version(id, digest).pkg;
    } catch {
      return undefined;
    }
  }
  // Both the editor and queued approval resolve from the same immutable snapshots.
  draft(id: string, digest: string, reset = false) {
    const { entry, version, pkg } = this.version(id, digest);
    if (!entry.current || entry.candidate !== digest || version.prepared)
      return { settings: validateThemeSettings(pkg, version.settings) };
    const current = entry.versions.find(v => v.digest === entry.current);
    if (!current) throw new Error("INVALID_REFERENCE: missing current version");
    if (reset) return { settings: pkg.defaults };
    try {
      if (this.snapshot.reports[current.digest]?.archivedFormat)
        throw new Error("INCOMPATIBLE: settings cannot cross package formats");
      const { pkg: source } = this.version(id, current.digest);
      if (current.settingsVersion !== source.manifest.settings.version)
        throw new Error("INCOMPATIBLE: source settings version mismatch");
      const settings = migrateThemeSettings(pkg, current.settingsVersion, current.settings);
      return { settings };
    } catch (error) {
      return { settings: pkg.defaults, resetReason: String(error) };
    }
  }
  private active(id: string) {
    if (!this.#host.ready || this.snapshot.state.safeMode || this.snapshot.readOnly) return;
    const entry = this.snapshot.state.packages.find(p => p.id === id);
    if (!entry?.enabled || entry.api2 || entry.quarantined || !entry.current) return;
    try {
      const { version, pkg } = this.version(id, entry.current);
      if (pkg.manifest.capabilities.required.some(cap => !version.grants.includes(cap))) return;
      const settings = validateThemeSettings(pkg, version.settings);
      return { version, package: pkg, settings };
    } catch {
      return undefined;
    }
  }
  resolve(ref: ThemeRef | null): PlaybackContribution | undefined {
    if (!ref || ref.kind === "visual") return;
    const active = this.active(ref.packageId);
    if (!active) return;
    const { package: pkg, version, settings } = active;
    if (ref.kind === "skin") {
      const controls = pkg.skins.get(ref.id);
      if (controls) return { kind: "skin", controls };
      return;
    }
    const key = playbackSessionKey(this.snapshot, ref, version);
    if (!key) return;
    const target = { key, packageId: ref.packageId, digest: version.digest };
    if (ref.kind === "effect") {
      const definition = pkg.effects.get(ref.id);
      if (definition) return { kind: "effect", target: { ...target, definition } };
    } else if (version.grants.includes("lyrics.current")) {
      const lyric = pkg.lyrics.get(ref.id);
      if (lyric) return { kind: "lyrics", target: { ...target, definition: lyricAppearance(lyric, settings) } };
    }
  }
  configure(
    id: string,
    digest: string,
    grants: ThemeCapability[],
    values: ThemeSettings,
  ) {
    const settings = validateThemeSettings(this.version(id, digest).pkg, values);
    const approved = [...grants];
    // Instance bookkeeping can move the repository revision while the editor
    // waits. Never overwrite another save or a change of migration source.
    const scope = () => {
      const { entry, version } = this.version(id, digest);
      const source = !version.prepared && entry.candidate === digest
        ? entry.versions.find(v => v.digest === entry.current) : undefined;
      return JSON.stringify([this.snapshot.runtime.sessionId, entry.current, version, source]);
    };
    const before = scope();
    return this.#enqueue("configure", () => {
      if (scope() !== before) throw new Error("REVISION_CONFLICT: playback settings changed");
      return { id, digest, grants: approved, settings };
    });
  }
  activate(id: string, digest: string, reset = false) {
    return this.#enqueue("activate", () => {
      const { settings, resetReason } = this.draft(id, digest, reset);
      if (resetReason) throw new Error(resetReason);
      return { id, digest, settings };
    });
  }
  canApplyPreset(id: string, digest: string, name: string) {
    const active = this.active(id);
    if (!active || active.version.digest !== digest) return false;
    const presets = active.package.manifest.contributions.presets;
    const preset = presets?.find(p => p.id === name);
    if (!preset || (preset.lyrics && !active.version.grants.includes("lyrics.current"))) return false;
    try {
      validateThemeSettings(active.package, { ...active.settings, ...preset.settings });
      return true;
    } catch {
      return false;
    }
  }
  async applyPreset(id: string, digest: string, preset: string) {
    checkSavedSelection(this.snapshot.state.desired);
    if (!this.canApplyPreset(id, digest, preset)) throw new Error("INVALID_REFERENCE: preset unavailable");
    const revision = this.snapshot.state.revision;
    return this.#enqueue("preset", () => ({ id, digest, preset, revision }));
  }
}
