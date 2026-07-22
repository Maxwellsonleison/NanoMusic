import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";

export type ExternalVisualKind = "video" | "web" | "scene";

export type ExternalVisualResource = {
  id: string;
  libraryRoot: string;
  projectDirectory: string;
  kind: ExternalVisualKind;
  title: string;
  entryPath: string;
  previewPath?: string;
  supportsAudio: boolean;
  webUrl?: string;
};

export type VisualLibraryFolder = {
  path: string;
  available: boolean;
  resourceCount: number;
};

export type PreparedSceneWallpaper = {
  cacheKey: string;
  rootDir: string;
  sceneJsonPath?: string;
  previewPath?: string;
  manifestPath: string;
  compatibility: SceneCompatibility;
};

export type SceneCompatibility = {
  level: "full" | "partial" | "preview-only" | "failed";
  supportedFeatures: string[];
  unsupportedFeatures: string[];
  warnings: { code: string; severity: "warning" | "error"; message: string }[];
};

export async function listVisualLibraries() {
  return invoke<VisualLibraryFolder[]>("list_visual_libraries");
}

export async function listExternalVisualResources() {
  return invoke<ExternalVisualResource[]>("list_visual_resources");
}

export async function chooseAndScanVisualDirectory(title?: string) {
  const directory = await open({
    multiple: false,
    directory: true,
    title,
  });
  if (!directory || Array.isArray(directory)) return null;
  return invoke<ExternalVisualResource[]>("scan_visual_directory", { directory });
}

export async function syncVisualLibraries() {
  return invoke<ExternalVisualResource[]>("sync_visual_libraries");
}

export async function removeVisualLibrary(directory: string) {
  return invoke<ExternalVisualResource[]>("remove_visual_library", { directory });
}

export function prepareSceneWallpaper(wallpaperDirectory: string) {
  return invoke<PreparedSceneWallpaper>("prepare_scene_wallpaper", { wallpaperDirectory });
}

export function visualFileUrl(path?: string) {
  return path ? convertFileSrc(path) : undefined;
}
