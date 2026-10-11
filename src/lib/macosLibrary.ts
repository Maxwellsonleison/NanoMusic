import { invoke } from "@tauri-apps/api/core";
import type { DesktopLibraryTrack } from "./desktopLibrary";
export function importMacMediaPaths(paths: string[]) {
  return invoke<{ tracks: DesktopLibraryTrack[]; importedCount: number; skippedPaths: string[] }>("import_macos_media_paths", { paths });
}
export function syncMacMediaLibrary() { return invoke<DesktopLibraryTrack[]>("sync_macos_media_library"); }
