import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../../lib/nativeDialog.ts";
import { readPreference, writePreference } from "../../lib/preferences.ts";
import {
  validateThemePackage,
  validateThemeSettings,
  migrateThemeSettings,
} from "../package/validate.ts";
import {
  ThemeSession,
  type ThemeAssetBackend,
} from "../runtime/themeSession.ts";
import { prepareThemeMedia } from "../runtime/prepareMedia.ts";
import { readNativeThemeAsset } from "../runtime/readNativeAsset.ts";
import type {
  InspectedThemePackage,
  ValidatedThemePackage,
  ThemeSettings,
  ThemeCapability,
} from "../contracts/theme.ts";
import type { PluginSettingsPreview } from "../contracts/plugin.ts";
import {
  isThemeSelection,
  type ThemeSelectionV1,
  type ThemeRef,
  type PluginSelectionV2,
  emptyPluginSelection,
  isPluginSelection,
} from "./selection.ts";
export type Version = {
  digest: string;
  version: string;
  grants: ThemeCapability[];
  settings: ThemeSettings;
  settingsVersion: number;
  prepared: boolean;
};
export type PackageEntry = {
  id: string;
  api2?: boolean;
  sourceEpoch?: number;
  sourceRetry?: boolean;
  enabled: boolean;
  current: string | null;
  previous: string | null;
  candidate: string | null;
  versions: Version[];
  failures: number;
  quarantined: boolean;
  lastError: string | null;
};
export type PluginCapabilities = {
  updates: boolean;
  audioSources: boolean;
  downloadMode: "legacy" | "plugin" | "unavailable";
};
export type ManagerSnapshot = {
  state: {
    schemaVersion: 1;
    revision: number;
    generation: number;
    packages: PackageEntry[];
    desired: ThemeSelectionV1 | PluginSelectionV2 | null;
    effective: unknown;
    safeMode: boolean;
    recovery: unknown;
    journal: unknown;
  };
  reports: Record<string, InspectedThemePackage>;
  readOnly: boolean;
  runtime?: {
    instances: number;
    staging: number;
    playbackEpochs?: Partial<Record<"effect" | "lyrics", number>>;
    updating?: string[];
    deferredRecovery?: string[];
    stopping?: string[];
    pluginCapabilities?: PluginCapabilities;
    pluginMediaAndUpdates?: boolean;
    bundledBilibiliPackage?: string | null;
  };
};

export function pluginCapabilities(snapshot: ManagerSnapshot): PluginCapabilities {
  const runtime = snapshot.runtime;
  if (runtime?.pluginCapabilities) return runtime.pluginCapabilities;
  // Compatibility with snapshots from hosts predating independent capabilities.
  const combined = runtime?.pluginMediaAndUpdates;
  return {
    updates: combined === true,
    audioSources: combined === true,
    downloadMode: combined === true ? "plugin" : combined === false ? "legacy" : "unavailable",
  };
}

export function playbackSessionKey(snapshot: ManagerSnapshot, ref: ThemeRef | null, version?: Version) {
  if (!ref || !version || (ref.kind !== "effect" && ref.kind !== "lyrics")) return null;
  const epochs = snapshot.runtime?.playbackEpochs;
  const epoch = epochs ? epochs[ref.kind] ?? 0 : snapshot.state.generation;
  return JSON.stringify([ref.packageId, ref.kind, ref.id, version.digest, version.settings, version.grants, epoch]);
}
export const emptySnapshot = (): ManagerSnapshot => ({
  state: {
    schemaVersion: 1,
    revision: 0,
    generation: 0,
    packages: [],
    desired: null,
    effective: null,
    safeMode: false,
    recovery: null,
    journal: null,
  },
  reports: {},
  readOnly: false,
});
type Transport = (request: Record<string, unknown>) => Promise<unknown>;

export type PluginQuery = { id: string; packageId: string; scope: string };

export function pluginSourceScope(snapshot: ManagerSnapshot, packageId?: string) {
  if (!packageId || snapshot.readOnly || snapshot.state.safeMode) return;
  const entry = snapshot.state.packages.find(item => item.id === packageId);
  if (!entry?.enabled || entry.quarantined || entry.sourceRetry || !entry.current
    || snapshot.runtime?.updating?.includes(packageId) || snapshot.runtime?.stopping?.includes(packageId)) return;
  return JSON.stringify([entry.current, entry.sourceEpoch]);
}

export function queryHasCurrentScope(query: PluginQuery) {
  return pluginSourceScope(themeManager.snapshot, query.packageId) === query.scope;
}

export class ThemeManager {
  snapshot = emptySnapshot();
  error = "";
  ready = false;
  #initializing?: Promise<void>;
  #listeners = new Set<() => void>();
  #chain: Promise<unknown> = Promise.resolve();
  #packages = new Map<string, ValidatedThemePackage>();
  private transport: Transport;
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
  package(digest: string) {
    let pkg = this.#packages.get(digest);
    if (!pkg) {
      const report = this.snapshot.reports[digest];
      if (!report)
        throw new Error("RESOURCE_MISSING: package version unavailable");
      pkg = validateThemePackage(
        report,
        /Windows/i.test(navigator.userAgent) ? "windows" : "macos",
      );
      this.#packages.set(digest, pkg);
    }
    return pkg;
  }
  accept(value: unknown) {
    const snapshot = value as ManagerSnapshot;
    if (!snapshot?.state || !snapshot.reports)
      throw new Error("Invalid repository response");
    if (!snapshot.readOnly && snapshot.state.revision < this.snapshot.state.revision)
      return this.snapshot;
    this.snapshot = snapshot;
    for (const digest of this.#packages.keys()) {
      if (!snapshot.reports[digest]) this.#packages.delete(digest);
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
          "pluginUpdate",
          "pluginDiscardUpdate",
          "pluginSettings",
          "configure",
          "toggle",
          "remove",
          "select",
          "safe",
          "begin",
          "finish",
          "effective",
          "preset",
          "healthy",
        ].includes(op)
          ? { revision: this.snapshot.state.revision }
          : {}),
        ...values,
      }),
    );
  }
  async sourceRequest<T>(op: "sourceSearch" | "sourceFetch" | "sourceApply" | "sourceCancel", values: Record<string, unknown>): Promise<T> {
    if (op !== "sourceSearch" && op !== "sourceFetch") {
      return await this.transport({ op, ...values }) as T;
    }
    let result: T;
    try {
      result = await this.transport({ op, ...values }) as T;
    } catch (error) {
      await this.refreshSources().catch(() => undefined);
      throw error;
    }
    // The caller checks its original digest and epoch against this fresh state
    // before it can display a result. Fail closed if authority cannot be read.
    await this.refreshSources();
    return result;
  }
  async refreshSources() {
    const before = this.snapshot;
    const legacy = !before.runtime?.pluginCapabilities && before.runtime?.pluginMediaAndUpdates !== undefined;
    const value = await this.transport({ op: legacy ? "snapshot" : "sourceSnapshot" }) as ManagerSnapshot;
    // A stop-completed event can supersede this read without changing revision.
    if (before !== this.snapshot && value?.state?.revision <= this.snapshot.state.revision)
      return this.snapshot;
    return this.accept(value);
  }
  mutate(op: string, values: Record<string, unknown> = {}) {
    // Rust owns the package lock and publishes the maintenance epoch before
    // waiting for workers. Do not hold the UI queue for the lifetime of that
    // wait. The reviewed revision is still checked at the native boundary.
    if (op === "pluginUpdate") return this.#chain.then(() => this.request(op, values));
    return this.run(() => this.request(op, values));
  }
  async mutateAtRevision(op: string, revision: number, values: Record<string, unknown>) {
    try {
      return await this.mutate(op, { ...values, revision });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "REVISION_CONFLICT") {
        await this.refreshSources().catch(() => undefined);
      }
      throw error;
    }
  }
  reviewPluginUpdate(id: string, digest: string) {
    return this.run(async () => {
      const revision = this.snapshot.state.revision;
      const preview = await this.transport({ op: "pluginUpdateSettings", revision, id, digest }) as PluginSettingsPreview;
      return { preview, revision, digest };
    });
  }
  initialize() {
    return (this.#initializing ??= this.#initialize());
  }
  async #initialize() {
    if (!isTauriRuntime()) {
      this.ready = true;
      this.notify();
      return;
    }
    try {
      await listen<ManagerSnapshot>("plugin-update-state", ({ payload }) => {
        this.accept(payload);
      }).catch(() => undefined);
      await this.run(async () => {
        await this.request("snapshot");
        // Legacy selections and background preferences remain untouched. Only
        // an explicit new plugin choice replaces the repository selection.
      });
    } catch (error) {
      this.error = String(error);
      this.snapshot = {
        ...this.snapshot,
        state: { ...this.snapshot.state, safeMode: true },
      };
      this.notify();
    } finally {
      this.ready = true;
      this.notify();
    }
  }
  inspect(path: string) {
    return this.inspectRequest({ op: "inspect", path }, (report) => validateThemePackage(
      report, /Windows/i.test(navigator.userAgent) ? "windows" : "macos",
    ));
  }
  inspectExtension(path: string) {
    return this.inspectRequest({ op: "inspect", path }, (report) => report.plugin ?? validateThemePackage(
      report, /Windows/i.test(navigator.userAgent) ? "windows" : "macos",
    ).manifest);
  }
  inspectBundledBilibili() {
    return this.inspectRequest({ op: "inspectBundledBilibili" }, report => {
      if (!report.plugin) throw new Error("Invalid bundled extension report");
      return report.plugin;
    });
  }
  private inspectRequest<T>(
    request: { op: "inspect"; path: string } | { op: "inspectBundledBilibili" },
    validate: (report: InspectedThemePackage) => T,
  ) {
    return this.run(async () => {
      const result = await this.transport(request) as {
        ticket: string;
        report: InspectedThemePackage;
        repair?: boolean;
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
    await this.preserveLegacySelection();
    await this.mutate("select", { desired });
    await writePreference("themeSelection.v2", desired);
  }
  async preserveLegacySelection() {
    const previous = this.snapshot.state.desired;
    if (previous && !isThemeSelection(previous) && !isPluginSelection(previous))
      throw new Error("INCOMPATIBLE: unknown saved selection retained");
    if (
      previous &&
      isThemeSelection(previous) &&
      (await readPreference("themeSelection.legacy-repository.v1")) ===
        undefined
    )
      await writePreference("themeSelection.legacy-repository.v1", previous);
  }
  legacy(_mode: string, _theme: string) {
    // Kept for old tooling only: plugin management never writes background selection.
    return;
  }
  available(ref: ThemeRef | null) {
    if (
      !this.ready ||
      !ref ||
      this.snapshot.state.safeMode ||
      this.snapshot.readOnly
    )
      return undefined;
    const p = this.snapshot.state.packages.find((p) => p.id === ref.packageId);
    if (!p?.enabled || p.quarantined || !p.current) return;
    try {
      const pkg = this.package(p.current),
        v = p.versions.find((v) => v.digest === p.current)!;
      if (!pkg.coexistence || ref.kind === "visual") return;
      if (pkg.manifest.capabilities.required.some((c) => !v.grants.includes(c)))
        return;
      if (ref.kind === "lyrics" && !v.grants.includes("lyrics.current")) return;
      validateThemeSettings(pkg, v.settings);
      const items =
        ref.kind === "skin"
          ? pkg.coexistence.skins
          : ref.kind === "effect"
            ? pkg.coexistence.effects
            : pkg.coexistence.lyrics;
      if (!items.has(ref.id)) return;
      return { entry: p, version: v, package: pkg };
    } catch {
      return undefined;
    }
  }
  configure(
    id: string,
    digest: string,
    grants: ThemeCapability[],
    values: ThemeSettings,
  ) {
    const settings = validateThemeSettings(this.package(digest), values);
    return this.mutate("configure", { id, digest, grants, settings });
  }
  async activate(id: string, digest: string, reset = false) {
    return this.run(async () => {
      const p = this.snapshot.state.packages.find((p) => p.id === id)!;
      const next = this.package(digest),
        v = p.versions.find((v) => v.digest === digest)!;
      if (!next.coexistence)
        throw new Error(
          "INCOMPATIBLE: format 1 is retained for migration; activation is disabled",
        );
      let settings = v.settings;
      // Only a new candidate migrates forward. Previous approved versions retain their own snapshot.
      if (p.current && p.candidate === digest && !v.prepared) {
        const old = p.versions.find((v) => v.digest === p.current)!;
        settings = reset
          ? next.defaults
          : migrateThemeSettings(next, old.settingsVersion, old.settings);
      }
      await this.request("configure", {
        id,
        digest,
        grants: v.grants,
        settings: validateThemeSettings(next, settings),
      });
      const opened = (await this.transport({
        op: "begin",
        revision: this.snapshot.state.revision,
        id,
        digest,
        trial: true,
      })) as { instance: string; revision: number };
      this.snapshot = {
        ...this.snapshot,
        state: { ...this.snapshot.state, revision: Math.max(this.snapshot.state.revision, opened.revision) },
      };
      this.notify();
      const session = new ThemeSession(
        next,
        v.grants,
        this.backend(opened.instance),
      );
      session.restoreSettings(settings);
      const abort = new AbortController(),
        timer = setTimeout(() => abort.abort(), 5000);
      try {
        for (const file of next.files.values()) {
          if (
            session.has("assets.read-own") &&
            /^(image|video)\//.test(file.mime) &&
            (!file.mime.startsWith("video/") || session.has("media.current"))
          ) {
            const url = await session.asset(file.path);
            await prepareThemeMedia(url, file.mime, abort.signal);
            session.releaseAssets();
          }
        }
        await this.request("finish", {
          instance: opened.instance,
          success: true,
          error: "",
        });
      } catch (error) {
        await this.request("finish", {
          instance: opened.instance,
          success: false,
          error: "PREPARE_FAILED",
        });
        throw error;
      } finally {
        clearTimeout(timer);
        await session.dispose();
      }
    });
  }
  backend(instance: string): ThemeAssetBackend {
    return {
      readAsset: async (path, signal) => {
        return readNativeThemeAsset(request => this.transport(request), instance, path, signal);
      },
      writeSettings: async () => {
        throw new Error("Use host configuration transaction");
      },
      revoke: async () => {
        // Disposal is queued after any active mutation; never recursively await the manager queue.
        void this.mutate("close", { instance }).catch(() => undefined);
      },
    };
  }
  async applyPreset(
    id: string,
    digest: string,
    settings: ThemeSettings,
    desired: PluginSelectionV2,
  ) {
    if (!isPluginSelection(desired) || !this.package(digest).coexistence)
      throw new Error("INCOMPATIBLE: coexistence preset required");
    if (
      [desired.skin, desired.effect, desired.lyrics].some(
        (ref) => ref && ref.packageId !== id,
      )
    )
      throw new Error("INVALID_REFERENCE: preset must remain in its package");
    await this.preserveLegacySelection();
    const values = validateThemeSettings(this.package(digest), settings);
    await this.mutate("preset", { id, digest, settings: values, desired });
    await writePreference("themeSelection.v2", desired);
  }
  async open(id: string, digest: string, slot?: "effect" | "lyrics") {
    if (!this.package(digest).coexistence)
      throw new Error("INCOMPATIBLE: legacy format cannot activate");
    return this.run(async () => {
      const result = (await this.transport({
        op: "begin",
        revision: this.snapshot.state.revision,
        id,
        digest,
        trial: false,
        ...(slot && this.snapshot.runtime?.playbackEpochs ? { slot } : {}),
      })) as { instance: string; revision: number; settings: ThemeSettings };
      this.snapshot = {
        ...this.snapshot,
        state: { ...this.snapshot.state, revision: Math.max(this.snapshot.state.revision, result.revision) },
      };
      this.notify();
      const p = this.snapshot.state.packages.find((p) => p.id === id)!,
        v = p.versions.find((v) => v.digest === digest)!;
      const session = new ThemeSession(
        this.package(digest),
        v.grants,
        this.backend(result.instance),
      );
      session.restoreSettings(result.settings);
      return { session, instance: result.instance };
    });
  }
  failure(instance: string) {
    return this.mutate("finish", {
      instance,
      success: false,
      error: "RUNTIME_FAILED",
    });
  }
}
export const themeManager = new ThemeManager();

export function listenForPluginQueryExpiry(expire: (query: string) => void) {
  let active = true;
  const subscription = listen<string>("plugin-query-expired", ({ payload }) => {
    if (active) expire(payload);
  });
  return () => {
    active = false;
    void subscription.then(unlisten => unlisten()).catch(() => undefined);
  };
}
