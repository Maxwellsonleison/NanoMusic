import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../../lib/nativeDialog.ts";
import { readPreference, writePreference } from "../../lib/preferences.ts";
import { validateThemePackage, validateThemeSettings } from "../package/validate.ts";
import type { ThemeAssetBackend } from "../runtime/themeSession.ts";
import { activateLegacy, openLegacy } from "./legacySessions.ts";
import { readNativeThemeAsset } from "../runtime/readNativeAsset.ts";
import type {
  InspectedThemePackage,
  ValidatedThemePackage,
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
  #packages = new Map<string, ValidatedThemePackage>();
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
    if (!newerSnapshot(this.snapshot, snapshot))
      return this.snapshot;
    this.snapshot = snapshot;
    this.error = "";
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
    await this.preserveLegacySelection();
    await this.mutate("select", { desired });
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
  activate(id: string, digest: string, reset = false) {
    return this.run(() => activateLegacy(this, id, digest, reset));
  }
  async beginLegacy(id: string, digest: string, trial: boolean, slot?: "effect" | "lyrics") {
    const opened = await this.transport({
      op: "begin", revision: this.snapshot.state.revision, id, digest, trial,
      ...(slot && this.snapshot.runtime?.playbackEpochs ? { slot } : {}),
    }) as { instance: string; revision: number; settings: ThemeSettings };
    this.snapshot = {
      ...this.snapshot,
      state: { ...this.snapshot.state, revision: Math.max(this.snapshot.state.revision, opened.revision) },
    };
    this.notify();
    return opened;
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
  }
  open(id: string, digest: string, slot?: "effect" | "lyrics") {
    return this.run(() => openLegacy(this, id, digest, slot));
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
