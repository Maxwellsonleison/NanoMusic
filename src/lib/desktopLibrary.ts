import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export type DesktopLibraryTrack = {
  path: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  lyricPath?: string;
  favorite: boolean;
  playCount: number;
  progressMs: number;
};

export type DesktopLibraryFolder = { path: string; available: boolean };

export async function listDesktopLibrary() {
  return invoke<DesktopLibraryTrack[]>("list_library");
}

export async function listDesktopLibraryFolders() {
  return invoke<DesktopLibraryFolder[]>("list_media_directories");
}

export async function chooseAndScanDesktopDirectory() {
  const directory = await open({ multiple: false, directory: true, title: "选择音乐目录" });
  if (!directory || Array.isArray(directory)) return null;
  return invoke<DesktopLibraryTrack[]>("scan_media_directory", { directory });
}

export async function syncDesktopLibrary() {
  return invoke<DesktopLibraryTrack[]>("sync_media_library");
}

export async function removeDesktopLibraryFolder(directory: string) {
  return invoke<DesktopLibraryTrack[]>("remove_media_directory", { directory });
}

export async function loadDesktopTrackLyrics(path: string) {
  return invoke<string | null>("load_track_lyrics", { path });
}

export function desktopMediaUrl(path: string) {
  return convertFileSrc(path);
}

export async function persistDesktopFavorite(path: string, favorite: boolean) {
  await invoke("set_favorite", { path, favorite });
}

export async function recordDesktopPlayback(path: string) {
  await invoke("record_playback", { path });
}

export async function saveDesktopPlaybackProgress(path: string, progressMs: number) {
  await invoke("save_playback_progress", { path, progressMs: Math.max(0, Math.round(progressMs)) });
}
