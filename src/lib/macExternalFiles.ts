import { invoke } from "@tauri-apps/api/core";
import type { DesktopLibraryTrack } from "./desktopLibrary";
export const MAC_AUDIO_EXTENSIONS = ["mp3", "m4a", "aac", "flac", "wav", "ogg", "opus", "aiff", "aif"];
export type MacExternalOpenResult = { tracks: DesktopLibraryTrack[]; openedPaths: string[]; relocatedPaths: Record<string,string>; skippedPaths: string[] };
export function openMacExternalFiles(paths: string[]) { return invoke<MacExternalOpenResult>("open_macos_media_files", { paths }); }
export function takeMacExternalOpens() { return invoke<string[][]>("take_macos_media_opens"); }
export function relocateMacExternalFile(oldPath: string, newPath: string) { return invoke<MacExternalOpenResult>("relocate_macos_media_file", { oldPath, newPath }); }
