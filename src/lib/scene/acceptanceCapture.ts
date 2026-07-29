import { invoke } from "@tauri-apps/api/core";

import { listExternalVisualResources, prepareSceneWallpaper, sceneCacheFileUrl } from "../visualLibrary.ts";
import type { PreparedSceneWallpaper } from "../visualLibrary.ts";
import { parseSceneIr } from "./sceneIr.ts";
import { compileRenderGraph } from "./sceneRenderGraph.ts";
import { SceneRuntime } from "./sceneRuntime.ts";
import type { TextureArtifact } from "./sceneRuntime.ts";

/**
 * B3a acceptance capture (see doc/WallpaperEngine_Scene_B3a_Acceptance.md).
 * Renders every requested scene with both backends on an offscreen canvas and
 * writes PNG + JSON artifacts to `tests/.scene-acceptance/<scene-id>/` via the
 * `write_acceptance_artifact` Tauri command, so the review agent only has to
 * read a local directory. Trigger from the dev console with
 * `__nanomusicRunAcceptance()`.
 */

export type AcceptanceCaptureResult = {
  sceneId: string;
  directory: string;
  title?: string;
  status: "captured" | "failed";
  backendAccepted?: boolean;
  files?: string[];
  report?: Record<string, unknown>;
  error?: string;
};

const CAPTURE_WIDTH = 1280;
const CAPTURE_HEIGHT = 720;
const LEGACY_SETTLE_MS = 600;
const GRAPH_SETTLE_MS = 300;

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

async function saveArtifact(sceneId: string, fileName: string, bytes: Uint8Array): Promise<string> {
  return invoke<string>("write_acceptance_artifact", { sceneId, fileName, contents: Array.from(bytes) });
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** RGBA render-target pixels (bottom-up) -> PNG bytes via a scratch 2D canvas. */
function pixelsToPng(pixels: Uint8Array, width: number, height: number): Uint8Array {
  // Large targets (scene:color at design size) are downscaled so a full-scene
  // dump stays fast and small enough to complete in one capture run.
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d")!;
  const source = document.createElement("canvas");
  source.width = width;
  source.height = height;
  const sourceContext = source.getContext("2d")!;
  const image = sourceContext.createImageData(width, height);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row += 1) {
    image.data.set(pixels.subarray((height - 1 - row) * rowBytes, (height - row) * rowBytes), row * rowBytes);
  }
  sourceContext.putImageData(image, 0, 0);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return dataUrlToBytes(canvas.toDataURL("image/png"));
}

function buildArtifacts(prepared: PreparedSceneWallpaper): Map<string, TextureArtifact> {
  const artifacts = new Map<string, TextureArtifact>();
  for (const asset of prepared.manifest.assets) {
    if (!asset.texture) {
      if (/\.(?:mp3|ogg|wav|m4a|aac|flac|mdl)$/i.test(asset.path)) {
        const url = sceneCacheFileUrl(prepared.rootDir, asset.path);
        if (url) artifacts.set(asset.path.toLocaleLowerCase(), { id: asset.path, url, colorSpace: "linear" });
      }
      continue;
    }
    const display = asset.debugPreviews.find((candidate) => /(?:display\.png|embedded\.(?:png|jpe?g|gif))$/i.test(candidate));
    if (!display) continue;
    const url = sceneCacheFileUrl(prepared.rootDir, display);
    const rawR = asset.debugPreviews.find((candidate) => /(?:^|[\\/])r\.png$/i.test(candidate));
    const channelUrl = rawR ? sceneCacheFileUrl(prepared.rootDir, rawR) : undefined;
    if (url) artifacts.set(asset.path.toLocaleLowerCase(), { id: asset.path, url, channelUrl, colorSpace: asset.texture.colorSpace });
  }
  for (const material of prepared.manifest.dependencies.materials) {
    for (const shader of material.shaders) {
      if (shader.source !== "package") continue;
      const url = sceneCacheFileUrl(prepared.rootDir, shader.path);
      if (url) artifacts.set(shader.path.toLocaleLowerCase(), { id: shader.path, url, colorSpace: "linear" });
    }
  }
  return artifacts;
}

function summarizeGraph(graph: ReturnType<typeof compileRenderGraph>) {
  const kindCounts: Record<string, number> = {};
  for (const pass of graph.passes) kindCounts[pass.kind] = (kindCounts[pass.kind] ?? 0) + 1;
  return {
    passes: graph.passes.length,
    resources: graph.resources.length,
    kindCounts,
    unsupportedPasses: graph.passes.filter((pass) => !pass.supported).map((pass) => ({ id: pass.id, kind: pass.kind, source: pass.sourceEffectPath ?? pass.sourceMaterialPath })),
    diagnostics: graph.diagnostics.map((diagnostic) => `${diagnostic.severity}:${diagnostic.code}:${diagnostic.nodeId ?? ""}`),
  };
}

function summarizeEvents(events: { passId: string; executed: boolean; reason?: string }[] | undefined) {
  if (!events) return undefined;
  const summary: Record<string, number> = { executed: 0 };
  for (const event of events) {
    if (event.executed) summary.executed += 1;
    else summary[event.reason ?? "skipped"] = (summary[event.reason ?? "skipped"] ?? 0) + 1;
  }
  return summary;
}

export type AcceptanceVariant = { suffix: string; properties: Record<string, unknown> };

function withPropertyOverrides(prepared: PreparedSceneWallpaper, overrides: Record<string, unknown>) {
  const properties = Object.fromEntries(Object.entries(prepared.projectProperties ?? {}).map(([name, definition]) => [
    name,
    Object.prototype.hasOwnProperty.call(overrides, name) ? { ...definition, value: overrides[name] } : definition,
  ]));
  return properties;
}

/** Renders one property variant with both backends and captures the PNG pair. */
async function renderVariant(
  sceneId: string,
  prepared: PreparedSceneWallpaper,
  overrides: Record<string, unknown>,
  prefix: string,
  files: string[],
  onProgress: (message: string) => void,
  dumpPasses: boolean,
): Promise<{ backendAccepted: boolean; status?: ReturnType<SceneRuntime["graphBackendStatus"]>; graph: ReturnType<typeof compileRenderGraph> }> {
  const projectProperties = withPropertyOverrides(prepared, overrides);
  const ir = parseSceneIr(prepared.scene, prepared.manifest, prepared.particlePresets, projectProperties);
  const graph = compileRenderGraph(ir, prepared.manifest);
  const canvas = document.createElement("canvas");
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;
  const runtime = new SceneRuntime(canvas, { enableParticles: true, renderBackend: "legacy-node-pipeline" });
  try {
    runtime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT);
    await runtime.load(ir, buildArtifacts(prepared), graph);
    await sleep(LEGACY_SETTLE_MS);
    runtime.render(true);
    files.push(await saveArtifact(sceneId, `${prefix}_legacy.png`, dataUrlToBytes(canvas.toDataURL("image/png"))));
    const backendAccepted = runtime.setRenderBackend("resource-graph");
    runtime.render(true);
    await sleep(GRAPH_SETTLE_MS);
    runtime.render(true);
    files.push(await saveArtifact(sceneId, `${prefix}_graph.png`, dataUrlToBytes(canvas.toDataURL("image/png"))));
    // Per-variant report: the effective property snapshot (so a gate that
    // silently failed to apply is visible), event summary and pass states.
    const status = runtime.graphBackendStatus();
    files.push(await saveArtifact(sceneId, `${prefix}_report.json`, new TextEncoder().encode(JSON.stringify({
      variant: prefix,
      propertyOverrides: overrides,
      effectiveUserPropertyValues: runtime.userPropertySnapshot,
      backend: {
        accepted: backendAccepted,
        unimplementedKinds: status?.unimplementedKinds ?? [],
        eventSummary: summarizeEvents(status?.events),
        passStates: status?.passStates ?? [],
      },
    }, null, 2))));
    // The default project property can deliberately keep an effect disabled.
    // Keep the variant's FBO outputs as separate artifacts so an enabled
    // multi-pass shader chain can be inspected instead of being overwritten
    // by the default (often empty) pass dumps.
    if (dumpPasses) {
      for (const dump of runtime.dumpGraphPassTargets()) {
        const safeName = dump.resourceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-96);
        files.push(await saveArtifact(sceneId, `${prefix}_pass_${safeName}.png`, pixelsToPng(dump.pixels, dump.width, dump.height)));
      }
    }
    onProgress(`${sceneId}: ${prefix} 已捕获`);
    return { backendAccepted, status: runtime.graphBackendStatus(), graph };
  } finally {
    runtime.dispose();
    canvas.remove();
  }
}

async function captureScene(directory: string, onProgress: (message: string) => void, options?: { dumpPasses?: boolean; variants?: AcceptanceVariant[] }): Promise<AcceptanceCaptureResult> {
  // Pass dumps default to on: without them a black frame cannot be attributed
  // to the first broken pass. Opt out explicitly with { dumpPasses: false }.
  const dumpPasses = options?.dumpPasses !== false;
  const sceneId = directory.replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? directory;
  const files: string[] = [];
  const prepared = await prepareSceneWallpaper(directory);
  const properties = Object.fromEntries(Object.entries(prepared.projectProperties ?? {}).map(([name, definition]) => [name, definition.value]));
  const ir = parseSceneIr(prepared.scene, prepared.manifest, prepared.particlePresets, prepared.projectProperties);
  const graph = compileRenderGraph(ir, prepared.manifest);
  const canvas = document.createElement("canvas");
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;
  const runtime = new SceneRuntime(canvas, { enableParticles: true, renderBackend: "legacy-node-pipeline" });
  try {
    runtime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT);
    const loadResult = await runtime.load(ir, buildArtifacts(prepared), graph);
    // Legacy capture.
    await sleep(LEGACY_SETTLE_MS);
    runtime.render(true);
    const legacyBytes = dataUrlToBytes(canvas.toDataURL("image/png"));
    files.push(await saveArtifact(sceneId, "batch1_legacy.png", legacyBytes));
    onProgress(`${sceneId}: legacy 已捕获`);
    // Graph-backend capture.
    const backendAccepted = runtime.setRenderBackend("resource-graph");
    runtime.render(true);
    await sleep(GRAPH_SETTLE_MS);
    runtime.render(true);
    const graphBytes = dataUrlToBytes(canvas.toDataURL("image/png"));
    files.push(await saveArtifact(sceneId, "batch1_graph.png", graphBytes));
    const status = runtime.graphBackendStatus();
    onProgress(`${sceneId}: graph 已捕获`);
    const variantSummaries: Record<string, unknown>[] = [];
    for (const variant of options?.variants ?? []) {
      try {
        const result = await renderVariant(sceneId, prepared, variant.properties, variant.suffix, files, onProgress, dumpPasses);
        variantSummaries.push({
          suffix: variant.suffix,
          properties: variant.properties,
          backendAccepted: result.backendAccepted,
          eventSummary: summarizeEvents(result.status?.events),
        });
      } catch (error) {
        variantSummaries.push({ suffix: variant.suffix, properties: variant.properties, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const report: Record<string, unknown> = {
      batch: "B3a-1-static-layers",
      sceneId,
      directory,
      capturedAt: new Date().toISOString(),
      captureSize: [CAPTURE_WIDTH, CAPTURE_HEIGHT],
      backend: {
        requested: "resource-graph",
        accepted: backendAccepted,
        unimplementedKinds: status?.unimplementedKinds ?? [],
        eventSummary: summarizeEvents(status?.events),
        passStates: status?.passStates ?? [],
      },
      variants: variantSummaries,
      load: {
        renderedNodes: loadResult.renderedNodes,
        renderedImageNodes: loadResult.renderedImageNodes,
        renderedParticleNodes: loadResult.renderedParticleNodes,
        executionPaths: loadResult.executionPaths,
        diagnostics: loadResult.diagnostics.map((diagnostic) => `${diagnostic.severity}:${diagnostic.code}`),
      },
      graph: summarizeGraph(graph),
      userPropertyDefaults: properties,
    };
    files.push(await saveArtifact(sceneId, "batch1_report.json", new TextEncoder().encode(JSON.stringify(report, null, 2))));
    if (dumpPasses) {
      for (const dump of runtime.dumpGraphPassTargets()) {
        const safeName = dump.resourceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-96);
        files.push(await saveArtifact(sceneId, `pass_${safeName}.png`, pixelsToPng(dump.pixels, dump.width, dump.height)));
      }
      onProgress(`${sceneId}: ${files.length - 3} 个 pass 目标已导出`);
    }
    onProgress(`${sceneId}: graph 已捕获`);
    return { sceneId, directory, status: "captured", backendAccepted, files, report };
  } finally {
    runtime.dispose();
    canvas.remove();
  }
}

/**
 * Renders each scene with both backends and writes artifacts. With no
 * argument, every registered scene visual is captured.
 */
export async function runSceneAcceptanceCapture(
  sceneDirectories?: string[],
  onProgress: (message: string) => void = (message) => console.info(`[acceptance] ${message}`),
  options?: { dumpPasses?: boolean; variants?: AcceptanceVariant[] },
): Promise<AcceptanceCaptureResult[]> {
  const directories = sceneDirectories ?? (await listExternalVisualResources())
    .filter((resource) => resource.kind === "scene")
    .map((resource) => resource.projectDirectory);
  if (directories.length === 0) throw new Error("没有可用的 scene 视觉资源；请先添加视觉库目录。");
  const results: AcceptanceCaptureResult[] = [];
  for (const directory of directories) {
    onProgress(`开始捕获 ${directory}`);
    try {
      results.push(await captureScene(directory, onProgress, options));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[acceptance] ${directory} 失败:`, error);
      const sceneId = directory.replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? directory;
      try {
        await saveArtifact(sceneId, "batch1_error.txt", new TextEncoder().encode(message));
      } catch { /* ignore secondary failure */ }
      results.push({ sceneId, directory, status: "failed", error: message });
    }
  }
  onProgress(`全部完成：${results.filter((result) => result.status === "captured").length}/${results.length} 成功，产物在 tests/.scene-acceptance/`);
  // The index makes silently-missing scenes visible to the review agent.
  try {
    await saveArtifact("_index", "batch1_index.json", new TextEncoder().encode(JSON.stringify({
      capturedAt: new Date().toISOString(),
      attemptedDirectories: directories,
      results: results.map((result) => ({ sceneId: result.sceneId, status: result.status, error: result.error })),
    }, null, 2)));
  } catch { /* the per-scene artifacts still stand */ }
  return results;
}
