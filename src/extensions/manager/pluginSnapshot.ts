import { THEME_CAPABILITIES, type InspectedThemePackage, type ThemeCapability, type ThemeSettings } from "../contracts/theme.ts";
import type { Task } from "./pluginClient.ts";
import type { PluginManifest } from "../contracts/plugin.ts";
import type { ThemeRef, PluginSelectionV2, ThemeSelectionV1 } from "./selection.ts";

export type Version = {
  digest: string;
  version: string;
  grants: string[];
  mediaGrants?: PluginManifest["mediaDelivery"];
  settings: ThemeSettings;
  settingsVersion: number;
  prepared: boolean;
};
type PlaybackVersion = Omit<Version, "grants" | "mediaGrants"> & {
  grants: ThemeCapability[];
  mediaGrants?: never;
};

export type PackageEntry = {
  id: string;
  sourceEpoch?: number;
  sourceRetry?: boolean;
  enabled: boolean;
  current: string | null;
  previous: string | null;
  candidate: string | null;
  failures: number;
  quarantined: boolean;
  lastError: string | null;
} & (
  | { api2: true; versions: Version[] }
  | { api2?: false; versions: PlaybackVersion[] }
);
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
    safeMode: boolean;
    recovery: unknown;
    journal: unknown;
  };
  reports: Record<string, InspectedThemePackage>;
  readOnly: boolean;
  runtime: {
    sessionId: string;
    sequence: number;
    instances: number;
    staging: number;
    playbackEpochs: Partial<Record<"effect" | "lyrics", number>>;
    updating: string[];
    deferredRecovery: string[];
    stopping: string[];
    pluginCapabilities: PluginCapabilities;
    bundledPackages: {
      id: string;
      digest: string;
      version: string;
      name: PluginManifest["name"];
      action: "install" | "repair" | "update" | null;
    }[];
  };
};

export function pluginCapabilities(snapshot: ManagerSnapshot): PluginCapabilities {
  return snapshot.runtime.pluginCapabilities;
}

export function playbackSessionKey(snapshot: ManagerSnapshot, ref: ThemeRef | null, version?: Version) {
  if (!ref || !version || (ref.kind !== "effect" && ref.kind !== "lyrics")) return null;
  const epoch = snapshot.runtime.playbackEpochs[ref.kind] ?? 0;
  return JSON.stringify([ref.packageId, ref.kind, ref.id, version.digest, version.settings, version.grants, epoch]);
}
export const emptySnapshot = (): ManagerSnapshot => ({
  state: {
    schemaVersion: 1,
    revision: 0,
    generation: 0,
    packages: [],
    desired: null,
    safeMode: false,
    recovery: null,
    journal: null,
  },
  runtime: {
    sessionId: "", sequence: 0, instances: 0, staging: 0, playbackEpochs: {},
    updating: [], stopping: [], deferredRecovery: [], bundledPackages: [],
    pluginCapabilities: { updates: false, audioSources: false, downloadMode: "unavailable" },
  },
  reports: {},
  readOnly: false,
});
export type PluginQuery = { id: string; packageId: string; scope: string };

// A valid locator is not permission to use a source. Catalog, queries and
// existing tasks must see the same live authority, including during cleanup.
type SourceBlock = "uninstalled" | "readOnly" | "safe" | "updating" | "stopping" | "quarantined"
  | "retry" | "disabled" | "unavailable" | "unsupported" | "permission";

function sourceState(snapshot: ManagerSnapshot, entry?: PackageEntry): PluginManifest | SourceBlock {
  if (!entry?.api2) return "uninstalled";
  if (snapshot.readOnly) return "readOnly";
  if (snapshot.state.safeMode) return "safe";
  if (snapshot.runtime.updating.includes(entry.id)) return "updating";
  if (snapshot.runtime.stopping.includes(entry.id)) return "stopping";
  if (entry.quarantined) return "quarantined";
  if (entry.sourceRetry) return "retry";
  if (!entry.enabled) return "disabled";
  const plugin = entry.current && snapshot.reports[entry.current]?.plugin;
  const version = entry.versions.find(v => v.digest === entry.current);
  if (!plugin || !version || plugin.id !== entry.id) return "unavailable";
  if (!pluginCapabilities(snapshot).audioSources && plugin.contributions.some(c => c.type === "source.download"))
    return "unsupported";
  const domains = plugin.networkDomains ?? [];
  const media = plugin.mediaDelivery ?? [];
  if (domains.length !== version.grants.length || domains.some((domain, i) => version.grants[i] !== domain)
    || media.length !== (version.mediaGrants?.length ?? 0) || media.some((rule, i) => {
      const grant = version.mediaGrants?.[i];
      return grant?.domain !== rule.domain || grant.refererOrigin !== rule.refererOrigin;
    })) return "permission";
  return plugin;
}

export function pluginSourceScope(snapshot: ManagerSnapshot, packageId?: string) {
  const entry = snapshot.state.packages.find(item => item.id === packageId);
  if (!entry) return;
  const state = sourceState(snapshot, entry);
  if (typeof state === "string" || !state.contributions.some(item => item.type !== "ui.theme")) return;
  return JSON.stringify([entry.current, entry.sourceEpoch]);
}

export type TaskBlock = SourceBlock | "removed" | "checking";
export type TaskAction = "continue" | "reparse" | "save" | "retrySave";

export function taskAvailability(snapshot: ManagerSnapshot, task: Task): { action?: TaskAction; blocked?: TaskBlock } {
  if (task.state === "attention" && task.reason === "PUBLICATION_CONFLICT") return { action: "retrySave" };
  if (task.state !== "paused") return {};
  if (task.reason === "PUBLICATION_PENDING") return { action: "save" };
  const entry = snapshot.state.packages.find(item => item.id === task.packageId);
  const state = sourceState(snapshot, entry);
  if (typeof state === "string") return { blocked: state };
  if (!state.contributions.some(c => c.type === "source.download" && c.id === task.sourceId))
    return { blocked: "removed" };
  // Polls can arrive after an upgrade. Never apply an old format decision to a new version.
  if (!task.compatibility || task.sourceDigest !== entry?.current) return { blocked: "checking" };
  if (task.compatibility === "missingSource") return { blocked: "removed" };
  return { action: task.compatibility === "reparse" ? "reparse" : "continue" };
}

export function playbackGrants(version: Version) {
  return THEME_CAPABILITIES.filter(capability => version.grants.includes(capability));
}

export function newerSnapshot(current: ManagerSnapshot, next: ManagerSnapshot) {
  const a = current.runtime, b = next.runtime;
  if (!b?.sessionId || !Number.isSafeInteger(b.sequence) || b.sequence < 1) return false;
  if (a.sessionId === b.sessionId && b.sequence <= a.sequence) return false;
  return next.readOnly || next.state.revision >= current.state.revision;
}

export function sourceCatalog(snapshot: ManagerSnapshot, type: "source.lyrics" | "source.download", language: string) {
  return snapshot.state.packages.flatMap(entry => {
    const state = sourceState(snapshot, entry);
    if (typeof state === "string") return [];
    const contributions = state.contributions;
    return contributions.flatMap(item => item.type === type ? [{
      key: `${entry.id}/${item.id}`, package: entry.id, id: item.id,
      name: item.name[language] ?? item.name.en ?? Object.values(item.name)[0] ?? item.id,
    }] : []);
  });
}

// Use the saved version, including grants and configuration, never a global revision.
// The native review also binds tasks that are deliberately absent from snapshots.
export function updateScope(snapshot: ManagerSnapshot, entry: PackageEntry) {
  const skin = snapshot.state.desired?.skin;
  return JSON.stringify([
    entry.id, entry.current, entry.candidate, entry.sourceEpoch, entry.enabled, entry.sourceRetry,
    entry.quarantined, entry.versions.find(version => version.digest === entry.current),
    skin?.packageId === entry.id ? skin.id : null, snapshot.state.safeMode, snapshot.readOnly,
  ]);
}
