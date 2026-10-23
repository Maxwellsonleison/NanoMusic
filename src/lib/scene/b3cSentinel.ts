import { captureGraphDrawState } from "./sceneGraphDrawState.ts";
import { SceneFrameCommitClock } from "./sceneFrameCommit.ts";
import { invoke } from "@tauri-apps/api/core";
import * as THREE from "three";

import type { RenderGraphIR } from "./sceneRenderGraph.ts";
import { SceneRenderExecutor } from "./sceneRenderExecutor.ts";
import { ResourceGraphBackend } from "./sceneGraphBackend.ts";

/**
 * B3c desktop sentinel (see doc/WallpaperEngine_Scene_Shader_Pipeline.md §9):
 * executes a hand-built graph through the REAL backend to verify, at pixel
 * level:
 * - previous-frame history: frame 1 reads a transparent history, frame 2
 *   reads frame 1's completed scene:color;
 * - external sRGB textures are sampled as linear exactly once by their GPU
 *   storage format; the graph then round-trips that linear value through an
 *   explicit linear→sRGB conversion. Straight→premultiplied also produces the
 *   exact expected values.
 * swap is intentionally verified at compiler level (sceneB3c.test.ts): it is
 * an alias exchange with zero GPU traffic by design.
 * Trigger with `__nanomusicRunB3cSentinel()`.
 */

const SIZE = 256;

type Check = { name: string; pass: boolean; detail: string };

function makeSolidTexture(red: number, green: number, blue: number): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 4;
  const context = canvas.getContext("2d")!;
  context.fillStyle = `rgb(${red},${green},${blue})`;
  context.fillRect(0, 0, 4, 4);
  return new THREE.CanvasTexture(canvas);
}

function pass(partial: Record<string, unknown>): RenderGraphIR["passes"][number] {
  return {
    samplers: [], combos: [], constants: {}, blend: "normal", clear: false,
    colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [],
    ...partial,
  } as unknown as RenderGraphIR["passes"][number];
}

function buildGraph(): RenderGraphIR {
  return {
    schemaVersion: 2,
    diagnostics: [],
    coverage: { visibleImageNodes: 1, graphVisibleNodes: 1, visibleNodeCoverage: 1, estimatedVisibleArea: 1, graphArea: 1, estimatedAreaCoverage: 1, isolatedPrimaryLayers: 0, bypassedOptionalEffects: 0 },
    resources: [
      { id: "scene:color:0", kind: "scene-output", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      // The PNG/canvas bytes are sRGB, but the hardware sampler returns
      // linear values because the runtime texture is SRGBColorSpace.
      { id: "node:1:albedo", kind: "external-texture", width: 4, height: 4, colorSpace: "linear", alphaMode: "straight" },
      { id: "node:1:base", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "node:1:external-sampled", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "linear", alphaMode: "straight" },
      { id: "node:1:external-roundtrip", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "frame:history", kind: "external-texture", logicalName: "previousframe", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "node:1:histResult", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "scene:color:1", kind: "scene-output", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "scene:color:2", kind: "scene-output", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "node:1:gray", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "linear", alphaMode: "straight" },
      { id: "node:1:gray-srgb", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "node:1:gray-premult-src", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "straight" },
      { id: "node:1:gray-premult", kind: "temporary", width: SIZE, height: SIZE, colorSpace: "srgb", alphaMode: "premultiplied" },
    ],
    passes: [
      pass({ id: "pass:scene:clear", kind: "copy", inputs: [], output: "scene:color:0", clear: [0, 0, 0, 0], target: "scene:color:0", blend: "disabled" }),
      pass({ id: "pass:1:base", nodeId: "1", kind: "base-texture", geometry: "layer", inputs: ["node:1:albedo"], output: "node:1:base", samplers: [{ name: "g_Texture0", textureId: "node:1:albedo", colorSpace: "srgb", alphaMode: "straight" }] }),
      pass({ id: "pass:1:external-sampled", nodeId: "1", kind: "copy", inputs: ["node:1:albedo"], output: "node:1:external-sampled", executionMode: "command", blend: "disabled", colorSpace: "linear" }),
      pass({ id: "pass:1:external-encode", nodeId: "1", kind: "color-convert", inputs: ["node:1:external-sampled"], output: "node:1:external-roundtrip", constants: { from: ["linear", "straight"], to: ["srgb", "straight"] } }),
      pass({ id: "pass:1:history", nodeId: "1", kind: "copy", inputs: ["frame:history"], output: "node:1:histResult", executionMode: "command", blend: "disabled" }),
      pass({ id: "pass:1:final-base", nodeId: "1", kind: "final-composite", inputs: ["node:1:base", "scene:color:0"], output: "scene:color:1", target: "scene:color:1" }),
      pass({ id: "pass:1:final-history", nodeId: "1", kind: "final-composite", inputs: ["node:1:histResult", "scene:color:1"], output: "scene:color:2", target: "scene:color:2", blend: "disabled" }),
      pass({ id: "pass:1:gray", nodeId: "1", kind: "solid-color", inputs: [], output: "node:1:gray", constants: { color: [0.5, 0.5, 0.5, 1] }, colorSpace: "linear", clear: [0.5, 0.5, 0.5, 1] }),
      pass({ id: "pass:1:convert-srgb", nodeId: "1", kind: "color-convert", inputs: ["node:1:gray"], output: "node:1:gray-srgb", constants: { from: ["linear", "straight"], to: ["srgb", "straight"] } }),
      pass({ id: "pass:1:gray-half", nodeId: "1", kind: "solid-color", inputs: [], output: "node:1:gray-premult-src", constants: { color: [0.4, 0.4, 0.4, 0.5] }, clear: [0.4, 0.4, 0.4, 0.5] }),
      pass({ id: "pass:1:convert-premult", nodeId: "1", kind: "color-convert", inputs: ["node:1:gray-premult-src"], output: "node:1:gray-premult", constants: { from: ["srgb", "straight"], to: ["srgb", "premultiplied"] } }),
    ],
  };
}

export async function runB3cSentinel(
  onProgress: (message: string) => void = (message) => console.info(`[b3c-sentinel] ${message}`),
): Promise<{ pass: boolean; checks: Check[] }> {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setSize(SIZE, SIZE, false);

  const texture = makeSolidTexture(128, 128, 128);
  texture.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), new THREE.MeshBasicMaterial({ map: texture }));
  mesh.position.set(SIZE / 2, SIZE / 2, 0);
  mesh.updateMatrixWorld(true);

  const clock = new SceneFrameCommitClock();
  clock.commit(0);
  const targets = new Set<THREE.WebGLRenderTarget>();
  const backend = new ResourceGraphBackend({
    renderer,
    designSize: () => [SIZE, SIZE],
    sceneTimeSeconds: () => 0,
    sceneFrameCommit: () => clock.snapshot,
    nodeTexture: () => texture,
    nodeState: () => captureGraphDrawState(mesh),
    registerTarget: target => { targets.add(target); target.addEventListener("dispose", () => targets.delete(target)); },
    userPropertyValues: () => ({}),
    artifactUrl: () => undefined,
    registerTexture: () => {},
  });
  backend.recordPassDumps = true;
  const graph = buildGraph();
  const executor = new SceneRenderExecutor();
  executor.prepare(graph);
  backend.prepare(executor, graph);
  const finalTarget = new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false, stencilBuffer: false });

  backend.renderFrame(finalTarget);
  const frame1 = new Map(backend.readDebugTargets().map((dump) => [dump.resourceId, dump.pixels]));
  clock.commit(0, true);
  backend.renderFrame(finalTarget);
  const frame2 = new Map(backend.readDebugTargets().map((dump) => [dump.resourceId, dump.pixels]));

  const mean = (pixels: Uint8Array | undefined): number[] => {
    if (!pixels) return [-1, -1, -1, -1];
    const sums = [0, 0, 0, 0];
    for (let index = 0; index < pixels.length; index += 1) sums[index % 4] += pixels[index];
    return sums.map((sum) => Math.round((sum / (pixels.length / 4)) * 100) / 100);
  };
  const checks: Check[] = [];
  const historyF1 = mean(frame1.get("node:1:histResult"));
  const historyF2 = mean(frame2.get("node:1:histResult"));
  checks.push({
    name: "previous-frame-history-frame1-transparent",
    pass: historyF1[3] < 4,
    detail: `frame1 histResult mean=${historyF1.join(",")} (expected transparent)`,
  });
  checks.push({
    name: "previous-frame-history-frame2-carries-prior-scene",
    pass: Math.abs(historyF2[0] - 55) < 8 && historyF2[3] > 250,
    detail: `frame2 histResult mean=${historyF2.join(",")} (expected ≈ frame1 linear scene, gray 55)`,
  });
  const externalLinear = mean(frame2.get("node:1:external-sampled"));
  checks.push({
    name: "external-srgb-samples-linear-once",
    pass: Math.abs(externalLinear[0] - 55) <= 4 && Math.abs(externalLinear[1] - 55) <= 4 && Math.abs(externalLinear[2] - 55) <= 4,
    detail: `external-sampled mean=${externalLinear.join(",")} (expected ≈55 from sRGB byte 128)`,
  });
  const externalRoundtrip = mean(frame2.get("node:1:external-roundtrip"));
  checks.push({
    name: "external-linear-srgb-roundtrip",
    pass: Math.abs(externalRoundtrip[0] - 128) <= 4 && Math.abs(externalRoundtrip[1] - 128) <= 4 && Math.abs(externalRoundtrip[2] - 128) <= 4,
    detail: `external-roundtrip mean=${externalRoundtrip.join(",")} (expected ≈128)`,
  });
  const srgb = mean(frame2.get("node:1:gray-srgb"));
  checks.push({
    name: "convert-linear-to-srgb-pixel-value",
    pass: Math.abs(srgb[0] - 188) <= 4 && Math.abs(srgb[1] - 188) <= 4 && Math.abs(srgb[2] - 188) <= 4,
    detail: `gray-srgb mean=${srgb.join(",")} (expected ≈188 from linear 0.5)`,
  });
  const premult = mean(frame2.get("node:1:gray-premult"));
  checks.push({
    name: "convert-straight-to-premultiplied-pixel-value",
    pass: Math.abs(premult[0] - 51) <= 5 && Math.abs(premult[3] - 128) <= 5,
    detail: `gray-premult mean=${premult.join(",")} (expected rgb≈51 from 0.4×0.5, a≈128)`,
  });

  const report = {
    capturedAt: new Date().toISOString(),
    verdict: checks.every((check) => check.pass) ? "PASS" : "FAIL",
    checks,
    note: "swap is an alias exchange with zero GPU traffic; covered by tests/sceneB3c.test.ts at compiler level.",
  };
  try {
    await invoke<string>("write_acceptance_artifact", { sceneId: "_b3c-sentinel", fileName: "b3c_report.json", contents: Array.from(new TextEncoder().encode(JSON.stringify(report, null, 2))) });
  } finally {
    backend.dispose();
    for (const target of targets) target.dispose();
    finalTarget.dispose(); texture.dispose(); mesh.geometry.dispose(); mesh.material.dispose();
    renderer.dispose(); canvas.remove();
  }
  onProgress(`B3c sentinel: ${report.verdict}（${checks.filter((check) => check.pass).length}/${checks.length}）→ tests/.scene-acceptance/_b3c-sentinel/`);
  return { pass: report.verdict === "PASS", checks };
}
