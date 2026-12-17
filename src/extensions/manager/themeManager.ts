import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../../lib/nativeDialog.ts";
import { migrateThemeSettings, validateThemePackage, validateThemeSettings } from "../package/validate.ts";
import type {
  InspectedThemePackage,
  PlaybackPackage,
  ThemeSettings,
  ThemeCapability,
} from "../contracts/theme.ts";
import {
  isThemeSelection,
  type ThemeRef,
  type PluginSelectionV2,
  emptyPluginSelection,
  isPluginSelection,
} from "./selection.ts";
import { emptySnapshot, newerSnapshot, type ManagerSnapshot, type PluginCapabilities } from "./pluginSnapshot.ts";
import { PluginClient, type PackageChanges, type UpdateApproval, type Transport } from "./pluginClient.ts";
export * from "./pluginSnapshot.ts";

function isRevisionConflict(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "REVISION_CONFLICT";
}

export class ThemeManager {
  snapshot = emptySnapshot();
  error = "";
  ready = false;
  #initializing?: Promise<void>;
  #subscribed = false;
  #mode: PluginCapabilities["downloadMode"] | "loading" = "loading";
  get downloadMode() {
    return this.#mode;
  }
  get pluginStoreStatus() {
    if (!this.ready) return "loading";
    return this.error || this.snapshot.readOnly ? "unavailable" : "ready";
  }
  #listeners = new Set<() => void>();
  #chain: Promise<unknown> = Promise.resolve();
  #packages = new Map<string, PlaybackPackage>();
  private transport: Transport;
  readonly plugins = new PluginClient(request => this.transport(request), () => this.refreshSources());
  constructor(
    transport: Transport = (request) => invoke("theme_repository", { request }),
  ) {
    this.transport = transport;
  }
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  notify = () => this.#listeners.forEach((fn) => fn());
  get selection(): PluginSelectionV2 {
    return isPluginSelection(this.snapshot.state.desired)
      ? this.snapshot.state.desired
      : emptyPluginSelection();
  }
  private package(digest: string) {
    const report = this.snapshot.reports[digest];
    if (!report) throw new Error("RESOURCE_MISSING: package version unavailable");
    if (report.archivedFormat || report.plugin || report.digest !== digest)
      throw new Error("INCOMPATIBLE: format 2 required");
    let pkg = this.#packages.get(digest);
    if (!pkg) {
      pkg = this.inspectPlayback(report);
      this.#packages.set(digest, pkg);
    }
    return pkg;
  }
  accept(value: unknown) {
    const snapshot = value as ManagerSnapshot;
    if (!snapshot?.state || !snapshot.reports || !snapshot.runtime?.sessionId || !Number.isSafeInteger(snapshot.runtime.sequence))
      throw new Error("Invalid repository response");
    if (!newerSnapshot(this.snapshot, snapshot))
      return this.snapshot;
    this.snapshot = snapshot;
    this.error = "";
    for (const digest of this.#packages.keys()) {
      const report = snapshot.reports[digest];
      if (!report || report.archivedFormat || report.plugin) this.#packages.delete(digest);
    }
    this.notify();
    return snapshot;
  }
  run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#chain.then(work);
    this.#chain = result.catch(() => undefined);
    return result;
  }
  async request(op: string, values: Record<string, unknown> = {}) {
    return this.accept(
      await this.transport({
        op,
        ...([
          "install",
          "sourceEnable",
          "pluginDiscardUpdate",
          "pluginSettings",
          "configure",
          "toggle",
          "remove",
          "select",
          "safe",
          "activate",
          "playbackFailed",
          "preset",
          "healthy",
        ].includes(op)
          ? { revision: this.snapshot.state.revision }
          : {}),
        ...values,
      }),
    );
  }
  async refreshSources() {
    return this.request("sourceSnapshot");
  }
  mutate(op: string, values: Record<string, unknown> = {}) {
    // Readiness and cleanup may wait on a native process. Keep those waits
    // out of the queue used for edits to unrelated packages.
    const send = () => this.sendMutation(op, values);
    if (op === "sourceEnable" || (op === "toggle" && values.enabled === false)) return send();
    if (op === "safe" && values.enabled === true) {
      // Enter immediately, but serialize later edits (including exit) with cleanup.
      const entering = send();
      this.#chain = Promise.allSettled([this.#chain, entering]);
      return entering;
    }
    return this.run(send);
  }
  private async sendMutation(op: string, values: Record<string, unknown>) {
    const before = this.snapshot.state;
    try {
      return await this.request(op, values);
    } catch (error) {
      if (!isRevisionConflict(error)) throw error;
      await this.refreshSources().catch(() => undefined);
      const after = this.snapshot.state;
      // A stale approval is never repeated. Retry revocation once, only
      // when the user saw the same version and source authority.
      if (op === "toggle" && values.enabled === false) {
        const target = before.packages.find(entry => entry.id === values.id);
        const current = after.packages.find(entry => entry.id === values.id);
        if ((values.revision !== undefined && values.revision !== before.revision)
          || !target || !current || current.current !== target.current || current.sourceEpoch !== target.sourceEpoch)
          throw error;
      } else if (op !== "safe" || values.enabled !== true) {
        throw error;
      }
      if (after.revision === before.revision) throw error;
      return this.request(op, { ...values, revision: after.revision });
    }
  }
  mutateAtRevision<K extends keyof PackageChanges>(op: K, revision: number, values: PackageChanges[K]) {
    return this.mutate(op, { ...values, revision });
  }
  // Wait for earlier edits without holding cancellation behind the native worker.
  async applyPluginUpdate(approval: UpdateApproval) {
    try {
      const snapshot = await this.#chain.then(() => this.plugins.request("pluginUpdate", approval));
      return this.accept(snapshot);
    } catch (error) {
      await this.refreshSources().catch(() => undefined);
      throw error;
    }
  }
  initialize() {
    if (this.#initializing) return this.#initializing;
    if (this.pluginStoreStatus === "ready" && this.#mode !== "unavailable") return Promise.resolve();
    this.#initializing = this.#initialize().finally(() => { this.#initializing = undefined; });
    return this.#initializing;
  }
  async #readCapabilities() {
    const capabilities = await this.transport({ op: "capabilities" }).catch(() => undefined) as PluginCapabilities | undefined;
    const mode = capabilities?.downloadMode;
    this.#mode = mode === "legacy" || mode === "plugin" ? mode : "unavailable";
    this.notify();
  }
  async #initialize() {
    if (!isTauriRuntime()) {
      this.ready = true;
      this.notify();
      return;
    }
    // This call bypasses the store. A failed or slow snapshot cannot hide
    // the built-in downloader in builds where the native host enables it.
    const capabilities = this.#mode === "loading" || this.#mode === "unavailable"
      ? this.#readCapabilities() : undefined;
    try {
      if (!this.#subscribed) {
        await listen<ManagerSnapshot>("plugin-update-state", ({ payload }) => this.accept(payload));
        this.#subscribed = true;
      }
      if (this.pluginStoreStatus !== "ready") await this.request("snapshot");
    } catch (error) {
      this.error = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
      this.snapshot = {
        ...this.snapshot,
        state: { ...this.snapshot.state, safeMode: true },
      };
    } finally {
      this.ready = true;
      this.notify();
    }
    await capabilities;
  }
  private inspectPlayback(report: InspectedThemePackage) {
    return validateThemePackage(report, /Windows/i.test(navigator.userAgent) ? "windows" : "macos");
  }
  inspect(path: string) {
    return this.inspectRequest({ op: "inspect", path }, report => this.inspectPlayback(report));
  }
  inspectExtension(input: { path: string } | { digest: string }) {
    const request = "path" in input
      ? { op: "inspect" as const, path: input.path }
      : { op: "inspectBundled" as const, digest: input.digest };
    return this.inspectRequest(request, report => {
      if (report.plugin) return report.plugin;
      if (import.meta.env?.DEV && request.op === "inspect")
        return this.inspectPlayback(report).manifest;
      throw new Error("Expected a Schema 3 .nmplugin package");
    });
  }
  private inspectRequest<T>(
    request: { op: "inspect"; path: string } | { op: "inspectBundled"; digest: string },
    validate: (report: InspectedThemePackage) => T,
  ) {
    return this.run(async () => {
      const result = await this.transport(request) as {
        ticket: string;
        report: InspectedThemePackage;
        repair?: boolean;
        replacingCandidate?: { digest: string; version: string } | null;
      };
      try {
        return { ...result, package: validate(result.report) };
      } catch (error) {
        await this.transport({ op: "discard", ticket: result.ticket });
        throw error;
      }
    });
  }
  async interfaceImage(id: string, digest: string, themeId?: string, signal?: AbortSignal) {
    const value = await this.transport({ op: "interfaceImage", id, digest, themeId });
    if (signal?.aborted) return;
    const image = typeof value === "string" && /^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/]+=*)$/.exec(value);
    if (!image) return;
    const decoded = atob(image[2]);
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index += 1) {
      bytes[index] = decoded.charCodeAt(index);
    }
    return new Blob([bytes], { type: image[1] });
  }
  availableInterfaceTheme(ref: ThemeRef | null) {
    if (!this.ready || !ref || ref.kind !== "skin" || this.snapshot.state.safeMode || this.snapshot.readOnly) return;
    const entry = this.snapshot.state.packages.find(p => p.id === ref.packageId && p.api2);
    if (!entry?.enabled || entry.quarantined || !entry.current) return;
    const theme = this.snapshot.reports[entry.current]?.plugin?.contributions.find(item => item.type === "ui.theme" && item.id === ref.id);
    return theme?.type === "ui.theme" ? { theme, digest: entry.current } : undefined;
  }
  discard(ticket: string) {
    return this.run(() => this.transport({ op: "discard", ticket }));
  }
  install(ticket: string) {
    return this.mutate("install", { ticket });
  }
  async select(desired: PluginSelectionV2) {
    if (!isPluginSelection(desired))
      throw new Error("Invalid plugin selection");
    this.checkSelection();
    await this.mutate("select", { desired });
  }
  private checkSelection() {
    const previous = this.snapshot.state.desired;
    if (previous && !isThemeSelection(previous) && !isPluginSelection(previous))
      throw new Error("INCOMPATIBLE: unknown saved selection retained");
  }
  private playbackVersion(id: string, digest: string) {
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
  playbackInventory(id: string, digest: string) {
    if (this.snapshot.reports[digest]?.archivedFormat) return;
    try {
      return this.playbackVersion(id, digest).pkg;
    } catch {
      return undefined;
    }
  }
  // Both the editor and queued approval resolve from the same immutable snapshots.
  playbackDraft(id: string, digest: string, reset = false) {
    const { entry, version, pkg } = this.playbackVersion(id, digest);
    if (!entry.current || entry.candidate !== digest || version.prepared)
      return { settings: validateThemeSettings(pkg, version.settings) };
    const current = entry.versions.find(v => v.digest === entry.current);
    if (!current) throw new Error("INVALID_REFERENCE: missing current version");
    if (reset) return { settings: pkg.defaults };
    try {
      if (this.snapshot.reports[current.digest]?.archivedFormat)
        throw new Error("INCOMPATIBLE: settings cannot cross package formats");
      const { pkg: source } = this.playbackVersion(id, current.digest);
      if (current.settingsVersion !== source.manifest.settings.version)
        throw new Error("INCOMPATIBLE: source settings version mismatch");
      const settings = migrateThemeSettings(pkg, current.settingsVersion, current.settings);
      return { settings };
    } catch (error) {
      return { settings: pkg.defaults, resetReason: String(error) };
    }
  }
  private playbackPackage(id: string) {
    if (!this.ready || this.snapshot.state.safeMode || this.snapshot.readOnly) return;
    const entry = this.snapshot.state.packages.find(p => p.id === id);
    if (!entry?.enabled || entry.api2 || entry.quarantined || !entry.current) return;
    try {
      const { version, pkg } = this.playbackVersion(id, entry.current);
      if (pkg.manifest.capabilities.required.some(cap => !version.grants.includes(cap))) return;
      const settings = validateThemeSettings(pkg, version.settings);
      return { entry, version, package: pkg, settings };
    } catch {
      return undefined;
    }
  }
  available(ref: ThemeRef | null) {
    if (!ref || ref.kind === "visual") return;
    const active = this.playbackPackage(ref.packageId);
    if (!active) return;
    if (ref.kind === "lyrics" && !active.version.grants.includes("lyrics.current")) return;
    const contributions = active.package;
    const items = ref.kind === "skin" ? contributions.skins
      : ref.kind === "effect" ? contributions.effects : contributions.lyrics;
    if (items.has(ref.id)) return active;
  }
  configure(
    id: string,
    digest: string,
    grants: ThemeCapability[],
    values: ThemeSettings,
  ) {
    const settings = validateThemeSettings(this.playbackVersion(id, digest).pkg, values);
    return this.mutate("configure", { id, digest, grants, settings });
  }
  activate(id: string, digest: string, reset = false) {
    return this.run(async () => {
      const { settings, resetReason } = this.playbackDraft(id, digest, reset);
      if (resetReason) throw new Error(resetReason);
      return this.request("activate", { id, digest, settings });
    });
  }
  async openPlayback(id: string, digest: string, slot: "effect" | "lyrics") {
    const opened = await this.transport({
      op: "openPlayback", revision: this.snapshot.state.revision, id, digest, slot,
    }) as { instance: string; revision: number };
    this.snapshot = {
      ...this.snapshot,
      state: { ...this.snapshot.state, revision: Math.max(this.snapshot.state.revision, opened.revision) },
    };
    this.notify();
    return opened;
  }
  canApplyPreset(id: string, digest: string, name: string) {
    const active = this.playbackPackage(id);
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
    this.checkSelection();
    if (!this.canApplyPreset(id, digest, preset)) throw new Error("INVALID_REFERENCE: preset unavailable");
    return this.mutate("preset", { id, digest, preset, revision: this.snapshot.state.revision });
  }
  failure(instance: string) {
    return this.mutate("playbackFailed", { instance });
  }
}
export const themeManager = new ThemeManager();
