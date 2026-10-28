import { invoke } from "@tauri-apps/api/core";
import { runtimePlatform } from "./platform.ts";
import type { DesktopLibraryTrack } from "./desktopLibrary.ts";
import type { ExternalVisualResource, SceneAssetRoot } from "./visualLibrary.ts";

export type MediaImportResult = { cancelled: boolean; tracks?: DesktopLibraryTrack[]; importedCount?: number; errors?: string[] };
/** Selection/URI ownership stays in native code. Shared UI consumes real indexed copies. */
export function platformMediaAccess() {
  if (runtimePlatform() !== "android") return undefined;
  return {
    importMusic: () => invoke<MediaImportResult>("android_media", { request: { op: "pickMusic" } }),
    importLyrics: (path: string) => invoke<MediaImportResult>("android_media", { request: { op: "pickLyrics", path } }),
    importVisuals: async (assets: boolean, kinds?: readonly string[]) => {
      const timer = window.setInterval(() => {
        void invoke<{ running: boolean; files: number; bytes: number }>("android_media", { request: { op: "importStatus" } })
          .then(progress => { if (progress.running) window.dispatchEvent(new CustomEvent("nanomusic:resource-import-progress", { detail: progress })); }).catch(() => undefined);
      }, 500);
      try { return await invoke<{ cancelled: boolean; resources?: ExternalVisualResource[]; roots?: SceneAssetRoot[]; files?: number; bytes?: number }>("android_media", { request: { op: "pickVisualFolder", assets, kinds } }); }
      finally { window.clearInterval(timer); }
    },
  };
}
