import type { PreparedSceneWallpaper } from "../visualLibrary.ts";
import type { RuntimeLoadResult } from "./sceneRuntime.ts";

/** Inventory compatibility is advisory; decoded runtime coverage is authoritative. */
export function canStartSceneRuntime(scene: Pick<PreparedSceneWallpaper, "scene" | "compatibility"> | undefined): boolean {
  return Boolean(scene?.scene && scene.compatibility.level !== "failed");
}

export type ScenePresentation = { kind: "scene" | "overlay"; nodes: number } | { kind: "preview"; reason: string };
export function resolveScenePresentation(result: Pick<RuntimeLoadResult, "renderedNodes" | "renderedParticleNodes" | "hasPrimaryLayer" | "overlayOnly" | "diagnostics">): ScenePresentation {
  if (!result.renderedNodes) return { kind: "preview", reason: "没有可渲染的静态图片图层" };
  if (result.hasPrimaryLayer) return { kind: "scene", nodes: result.renderedNodes };
  if (result.overlayOnly) return { kind: "overlay", nodes: result.renderedParticleNodes };
  return { kind: "preview", reason: result.diagnostics.find(item => item.code.startsWith("Primary"))?.message
    ?? "关键背景层不可渲染，已保持完整预览回退" };
}
