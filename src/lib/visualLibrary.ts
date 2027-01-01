import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { requireDesktopFileAccess } from "./platform.ts";
import { platformMediaAccess } from "./platformMedia.ts";
import { sceneCacheAssetPath } from "./scene/sceneAssetPath.ts";

export type ExternalVisualKind = "video" | "web" | "scene";

export const ALL_EXTERNAL_VISUAL_KINDS: readonly ExternalVisualKind[] = ["video", "scene", "web"];

export function normalizeExternalVisualKinds(kinds: readonly unknown[] | undefined): ExternalVisualKind[] {
  if (!Array.isArray(kinds)) return [...ALL_EXTERNAL_VISUAL_KINDS];
  const selected = new Set(kinds.filter((kind): kind is ExternalVisualKind => (
    kind === "video" || kind === "scene" || kind === "web"
  )));
  return ALL_EXTERNAL_VISUAL_KINDS.filter((kind) => selected.has(kind));
}

export type ExternalVisualResource = {
  id: string;
  libraryRoot: string;
  projectDirectory: string;
  kind: ExternalVisualKind;
  title: string;
  entryPath: string;
  previewPath?: string;
  /** Mac-only, verified compatibility cache supplied by the background queue. */
  macCompatibleVideoPath?: string;
  supportsAudio: boolean;
  webUrl?: string;
};

export type VisualLibraryFolder = {
  path: string;
  available: boolean;
  resourceCount: number;
};

export type PreparedSceneWallpaper = {
  gpuMemory?: { name: string; availableBytes: number }[];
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
  assetRoots?: SceneAssetRoot[];
};

export type SceneAssetRoot = {
  path: string;
  source: "we-assets" | "user-assets";
  available: boolean;
};

export type SceneAssetProvenance = {
  source: "scene-pkg" | "we-assets" | "user-assets";
  logicalPath: string;
  contentHash?: string;
};

export type SceneUserPropertyDefinition = {
  type: string;
  text?: string;
  value: unknown;
  options?: { label?: string; value: unknown }[];
  condition?: string;
  min?: number;
  max?: number;
  step?: number;
  order?: number;
  index?: number;
};

export type SceneTextureDescriptor = {
  clampUv?: boolean;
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
  embeddedMime?: string;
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
  /** Regular transparent-particle grid inferred by the native TEX decoder.
   * Omitted for opaque, sparse, malformed, or ambiguous packed textures. */
  alphaGrid?: {
    columns: number;
    rows: number;
    frameCount: number;
  };
};

export type SceneMaterialDependency = {
  path: string;
  blendMode: string;
  spriteSheet?: boolean;
  textures: { path: string; slot: string }[];
  shaders: {
    path: string;
    source: "package" | "external" | "builtin";
    role: string;
    /** Absolute, asset-root-confined source for an engine-owned shader. */
    resolvedPath?: string;
  }[];
  /**
   * Retains the source material's pass boundaries. A flattened texture list
   * cannot tell whether pass0[0] is an albedo image or an intermediate mask.
   */
  passes?: {
    index: number;
    shader?: string;
    blendMode: string;
    textures: { path: string; slot: string }[];
    /** Optional host/user overrides, retained on the Mac preparation path. */
    userTextures?: { path: string; slot: string }[];
    /** Exact combo values; string arrays are accepted for older cache manifests. */
    combos: Record<string, unknown> | string[];
    constants?: Record<string, unknown>;
    clear?: unknown;
    input?: string;
    target?: string;
    colorSpace?: string;
  }[];
  referencedByNodes: string[];
};

export type SceneEffectDependency = {
  path: string;
  replacementKey?: string;
  framebuffers: {
    name: string;
    format?: string;
    scale?: unknown;
    fit?: unknown;
    unique?: boolean;
  }[];
  passes: {
    index: number;
    material?: string;
    command?: string;
    source?: string;
    target?: string;
    compose: boolean;
    binds: { index: number; name: string }[];
  }[];
  dependencies: string[];
};

export type SceneEffectInstanceDependency = {
  index: number;
  id?: string;
  name?: string;
  file: string;
  visible?: unknown;
  passes: {
    index: number;
    id?: string;
    visible?: unknown;
    combos: Record<string, unknown>;
    constants: Record<string, unknown>;
    textures: { path: string; slot: string }[];
    userTextures: { path: string; slot: string }[];
  }[];
};

export type SceneManifest = {
  manifestVersion: number;
  decoderSchemaVersion: number;
  conversionProfile: string;
  source?: { projectId?: string | null };
  assets: {
    path: string;
    kind: string;
    size: number;
    texture?: SceneTextureDescriptor;
    textureCacheKey?: string;
    debugPreviews: string[];
    provenance?: SceneAssetProvenance;
    /** Canonical local path for a package-external asset resolved from an
     * explicitly configured/discovered local Wallpaper Engine asset root. */
    resolvedPath?: string;
    /** False when native preparation determined that Chromium cannot safely
     * parse this font. Consumers must use a deterministic system fallback and
     * must not issue a FontFace request that would produce OTS console noise. */
    fontWebCompatible?: boolean;
  }[];
  assetResolutions?: {
    path: string;
    status: "resolved" | "resolved-unconverted" | "missing" | "decode-failed";
    roles: string[];
    source?: SceneAssetProvenance["source"];
    contentHash?: string;
    message?: string;
  }[];
  dependencies: {
    materials: SceneMaterialDependency[];
    effects?: SceneEffectDependency[];
    nodes: {
      id: string;
      name: string;
      resourcePath?: string;
      puppetPath?: string;
      visualKind?: "static-raster" | "sprite-sequence" | "puppet-mesh" | "composition" | "solid-layer";
      cropOffset?: [number, number];
      /** Normalized model contract. Engine-owned virtual models deliberately
       * have no texture, so the graph must consume these flags instead of
       * guessing from an unresolved sampler. */
      model?: {
        kind: "texture-model" | "solid-layer" | "scene-composite" | "project-composite";
        source: "package" | "builtin";
        material?: string;
        solidLayer: boolean;
        fullscreen: boolean;
        passthrough: boolean;
        autosize: boolean;
        noPadding: boolean;
        width?: number;
        height?: number;
      };
      materials: string[];
      shaders: string[];
      effects?: SceneEffectInstanceDependency[];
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

export async function chooseAndScanVisualDirectory(title?: string, kinds: readonly ExternalVisualKind[] = ALL_EXTERNAL_VISUAL_KINDS) {
  const platform = platformMediaAccess();
  if (platform) {
    const result = await platform.importVisuals(false, normalizeExternalVisualKinds(kinds));
    return result.cancelled ? null : result.resources ?? [];
  }
  requireDesktopFileAccess();
  const directory = await open({
    multiple: false,
    directory: true,
    title,
  });
  if (!directory || Array.isArray(directory)) return null;
  return invoke<ExternalVisualResource[]>("scan_visual_directory", { directory, kinds: normalizeExternalVisualKinds(kinds) });
}

export async function syncVisualLibraries(kinds: readonly ExternalVisualKind[] = ALL_EXTERNAL_VISUAL_KINDS) {
  return invoke<ExternalVisualResource[]>("sync_visual_libraries", { kinds: normalizeExternalVisualKinds(kinds) });
}

export async function removeVisualLibrary(directory: string) {
  return invoke<ExternalVisualResource[]>("remove_visual_library", { directory });
}

export function prepareSceneWallpaper(wallpaperDirectory: string) {
  return invoke<PreparedSceneWallpaper>("prepare_scene_wallpaper", { wallpaperDirectory });
}

export function listSceneAssetRoots() {
  return invoke<SceneAssetRoot[]>("list_scene_asset_roots");
}

export function addSceneAssetRoot(directory: string) {
  return invoke<SceneAssetRoot[]>("add_scene_asset_root", { directory });
}

export function removeSceneAssetRoot(directory: string) {
  return invoke<SceneAssetRoot[]>("remove_scene_asset_root", { directory });
}

export async function chooseSceneAssetRoot(title?: string) {
  const platform = platformMediaAccess();
  if (platform) { const result = await platform.importVisuals(true); return result.cancelled ? null : result.roots ?? []; }
  requireDesktopFileAccess();
  const directory = await open({ multiple: false, directory: true, title });
  if (!directory || Array.isArray(directory)) return null;
  return addSceneAssetRoot(directory);
}

export function visualFileUrl(path?: string) {
  return path ? convertFileSrc(path) : undefined;
}

export function sceneCacheFileUrl(rootDir: string, path: string) {
  return visualFileUrl(sceneCacheAssetPath(rootDir, path));
}
