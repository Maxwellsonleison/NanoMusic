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
  manifest: SceneManifest;
  scene?: unknown;
  particlePresets?: Record<string, unknown>;
  projectProperties?: Record<string, SceneUserPropertyDefinition>;
};

export type SceneUserPropertyDefinition = {
  type: string;
  text?: string;
  value: unknown;
  min?: number;
  max?: number;
  step?: number;
  order?: number;
  index?: number;
};

export type SceneTextureDescriptor = {
  containerVersion: string;
  imageVersion: string;
  blockVersion: string;
  width: number;
  height: number;
  storageWidth: number;
  storageHeight: number;
  format: string | { unknown: number };
  imageCount: number;
  mipmapCount?: number;
  mipLevel: number;
  lz4Compressed: boolean;
  payloadSize: number;
  decompressedSize?: number;
  channelLayout: string;
  colorSpace: string;
  alphaMode: string;
  origin: string;
  animation?: {
    version: string;
    frameWidth: number;
    frameHeight: number;
    totalDuration: number;
    frames: {
      imageIndex: number;
      duration: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }[];
  };
  animationDiagnostic?: string;
};

export type SceneMaterialDependency = {
  path: string;
  blendMode: string;
  spriteSheet?: boolean;
  textures: { path: string; slot: string }[];
  shaders: { path: string; source: "package" | "external" | "builtin"; role: string }[];
  referencedByNodes: string[];
};

export type SceneManifest = {
  manifestVersion: number;
  decoderSchemaVersion: number;
  conversionProfile: string;
  assets: {
    path: string;
    kind: string;
    size: number;
    texture?: SceneTextureDescriptor;
    textureCacheKey?: string;
    debugPreviews: string[];
  }[];
  dependencies: {
    materials: SceneMaterialDependency[];
    nodes: {
      id: string;
      name: string;
      resourcePath?: string;
      puppetPath?: string;
      visualKind?: "static-raster" | "sprite-sequence" | "puppet-mesh" | "composition";
      cropOffset?: [number, number];
      materials: string[];
      shaders: string[];
      compatibility: "fully-supported" | "supported-with-effect-fallback" | "base-layer-only" | "unsupported";
    }[];
  };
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

export function sceneCacheFileUrl(rootDir: string, path: string) {
  if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(path)) return visualFileUrl(path);
  return visualFileUrl(`${rootDir}\\${path.replaceAll("/", "\\")}`);
}
