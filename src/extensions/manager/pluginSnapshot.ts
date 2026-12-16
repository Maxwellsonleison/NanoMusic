import { THEME_CAPABILITIES, type InspectedThemePackage, type ThemeCapability, type ThemeSettings } from "../contracts/theme.ts";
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
type LegacyVersion = Omit<Version, "grants" | "mediaGrants"> & {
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
  | { api2?: false; versions: LegacyVersion[] }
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
    effective: unknown;
    safeMode: boolean;
    recovery: unknown;
    journal: unknown;
  };
  reports: Record<string, InspectedThemePackage>;
  readOnly: boolean;
  runtime?: {
    sessionId?: string;
    sequence?: number;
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
export type PluginQuery = { id: string; packageId: string; scope: string };

export function pluginSourceScope(snapshot: ManagerSnapshot, packageId?: string) {
  if (!packageId || snapshot.readOnly || snapshot.state.safeMode) return;
  const entry = snapshot.state.packages.find(item => item.id === packageId);
  if (!entry) return;
  return sourceScope(snapshot, entry);
}

function sourceScope(snapshot: ManagerSnapshot, entry: PackageEntry) {
  const packageId = entry.id;
  if (!entry.enabled || entry.quarantined || entry.sourceRetry || !entry.current
    || snapshot.runtime?.updating?.includes(packageId) || snapshot.runtime?.stopping?.includes(packageId)) return;
  return JSON.stringify([entry.current, entry.sourceEpoch]);
}

export function legacyGrants(version: Version) {
  return THEME_CAPABILITIES.filter(capability => version.grants.includes(capability));
}

export function newerSnapshot(current: ManagerSnapshot, next: ManagerSnapshot) {
  const a = current.runtime, b = next.runtime;
  if (a?.sessionId && b?.sessionId === a.sessionId && a.sequence !== undefined && b.sequence !== undefined) {
    if (b.sequence <= a.sequence) return false;
  }
  return next.readOnly || next.state.revision >= current.state.revision;
}

export function sourceCatalog(snapshot: ManagerSnapshot, type: "source.lyrics" | "source.download", language: string) {
  if (snapshot.readOnly || snapshot.state.safeMode) return [];
  const audio = pluginCapabilities(snapshot).audioSources;
  return snapshot.state.packages.flatMap(entry => {
    if (!entry.current || !sourceScope(snapshot, entry)) return [];
    const contributions = snapshot.reports[entry.current]?.plugin?.contributions ?? [];
    if (!audio && contributions.some(item => item.type === "source.download")) return [];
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
