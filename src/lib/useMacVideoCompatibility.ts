import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import type { ExternalVisualResource } from "./visualLibrary";
import { checkingMacVideos, runMacVideoQueue, selectableMacVisuals, summarizeMacVideos, type MacVideoInspection, type MacVideoRecords } from "./macVideoCompatibility";

export function useMacVideoCompatibility(resources: ExternalVisualResource[], isMac: boolean, enabled: boolean, preferenceReady: boolean) {
  const [records, setRecords] = useState<MacVideoRecords>({});
  useEffect(() => {
    if (!isMac || !preferenceReady) return;
    let disposed = false;
    let generation: number | undefined;
    setRecords(checkingMacVideos(resources));
    const api = {
      configure: async (value: boolean) => { generation = await invoke<number>("configure_macos_video_compatibility", { enabled: value }); return generation; },
      cancel: (value: number) => invoke("cancel_macos_video_compatibility", { generation: value }),
      inspect: (ids: string[]) => invoke<MacVideoInspection[]>("inspect_macos_visual_videos", { resourceIds: ids }),
      prepare: (id: string, value: number) => invoke<string>("prepare_macos_visual_video", { resourceId: id, compatibilityGeneration: value }),
    };
    void runMacVideoQueue(resources, enabled, api, next => { if (!disposed) setRecords(next); }, () => disposed).catch(error => {
      if (!disposed) setRecords(Object.fromEntries(resources.filter(r => r.kind === "video").map(r => [r.id, { sourcePath: r.entryPath, status: "failed", error: String(error) }])));
    });
    return () => { disposed = true; if (generation !== undefined) void api.cancel(generation).catch(() => undefined); };
  }, [resources, isMac, enabled, preferenceReady]);
  const visuals = useMemo(() => selectableMacVisuals(resources, isMac, enabled, records), [resources, isMac, enabled, records]);
  const summary = useMemo(() => summarizeMacVideos(records), [records]);
  const inspectionReady = !isMac || preferenceReady && resources.filter(r => r.kind === "video").every(r => records[r.id]?.sourcePath === r.entryPath && records[r.id].status !== "checking");
  return { visuals, summary, inspectionReady };
}
