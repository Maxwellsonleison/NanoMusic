import type { ExternalVisualResource } from "./visualLibrary.ts";

export type MacVideoInspection = { id: string; status: "direct" | "compatibility" | "failed"; error?: string };
export type MacVideoRecord = { sourcePath: string; status: "checking" | "direct" | "blocked" | "pending" | "preparing" | "ready" | "failed"; path?: string; error?: string };
export type MacVideoRecords = Record<string, MacVideoRecord>;
export type MacVideoSummary = { checking: number; blocked: number; pending: number; preparing: number; ready: number; failed: number };
export type MacVideoApi = {
  configure(enabled: boolean): Promise<number>;
  cancel(generation: number): Promise<unknown>;
  inspect(ids: string[]): Promise<MacVideoInspection[]>;
  prepare(id: string, generation: number): Promise<string>;
};

export function checkingMacVideos(resources: readonly ExternalVisualResource[]): MacVideoRecords {
  return Object.fromEntries(resources.filter(r => r.kind === "video").map(r => [r.id, { sourcePath: r.entryPath, status: "checking" }]));
}

/** Risky/unknown videos never enter the selectable or active render list.
 * Windows returns the exact original array. A previously prepared copy is
 * still hidden when the Mac switch is off. */
export function selectableMacVisuals(resources: ExternalVisualResource[], isMac: boolean, enabled: boolean, records: MacVideoRecords) {
  if (!isMac) return resources;
  return resources.flatMap(resource => {
    if (resource.kind !== "video") return [resource];
    const record = records[resource.id];
    if (!record || record.sourcePath !== resource.entryPath) return [];
    if (record.status === "direct") return [resource];
    if (enabled && record.status === "ready" && record.path) return [{ ...resource, macCompatibleVideoPath: record.path }];
    return [];
  });
}

export function summarizeMacVideos(records: MacVideoRecords): MacVideoSummary {
  const counts: MacVideoSummary = { checking: 0, blocked: 0, pending: 0, preparing: 0, ready: 0, failed: 0 };
  for (const record of Object.values(records)) if (record.status !== "direct") counts[record.status]++;
  return counts;
}

/** Sequential preparation: at most one converter requested by this queue.
 * A generation also cancels native work and rejects stale completions. */
export async function runMacVideoQueue(resources: readonly ExternalVisualResource[], enabled: boolean, api: MacVideoApi,
  changed: (records: MacVideoRecords) => void, stopped: () => boolean) {
  const generation = await api.configure(enabled);
  const cancelIfStopped = async () => { if (!stopped()) return false; await api.cancel(generation); return true; };
  if (await cancelIfStopped()) return;
  const videos = resources.filter(r => r.kind === "video");
  const inspections = await api.inspect(videos.map(r => r.id));
  if (await cancelIfStopped()) return;
  const byId = new Map(inspections.map(r => [r.id, r]));
  const records: MacVideoRecords = {};
  for (const video of videos) {
    const inspection = byId.get(video.id);
    records[video.id] = { sourcePath: video.entryPath,
      status: inspection?.status === "direct" ? "direct" : inspection?.status === "compatibility" ? enabled ? "pending" : "blocked" : "failed",
      error: inspection?.error ?? (!inspection ? "Video inspection returned no result" : undefined) };
  }
  changed({ ...records });
  if (!enabled) return;
  for (const video of videos) {
    if (await cancelIfStopped()) return;
    if (records[video.id].status !== "pending") continue;
    records[video.id] = { ...records[video.id], status: "preparing" }; changed({ ...records });
    try {
      const path = await api.prepare(video.id, generation);
      if (await cancelIfStopped()) return;
      if (!path) throw new Error("Video preparation returned no file");
      records[video.id] = { sourcePath: video.entryPath, status: "ready", path };
    } catch (error) {
      if (await cancelIfStopped()) return;
      records[video.id] = { sourcePath: video.entryPath, status: "failed", error: String(error) };
    }
    changed({ ...records });
  }
}
