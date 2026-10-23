import { captureGraphDrawState } from "./sceneGraphDrawState.ts";
import { invoke } from "@tauri-apps/api/core";
import * as THREE from "three";

import { parseSceneIr } from "./sceneIr.ts";
import { compileRenderGraph } from "./sceneRenderGraph.ts";
import { SceneRenderExecutor } from "./sceneRenderExecutor.ts";
import { ResourceGraphBackend } from "./sceneGraphBackend.ts";
import type { SceneManifest } from "../visualLibrary.ts";

/**
 * B3a batch-3 sentinel: exercises the four-pass FBO topology that mirrors
 * localcontrast (downsample -> copy -> copy -> combine, with a self-rewrite
 * version bump on _rt_B1 and quarter-scale FBOs) using only identity copy
 * passes, so every intermediate target is pixel-predictable. The graph is
 * produced by the REAL compiler (compileRenderGraph) and executed by the REAL
 * backend (ResourceGraphBackend) on the desktop GPU — no scene package, no
 * effect-name code path. Trigger with `__nanomusicRunSentinel()`.
 */

const SIZE = 512;
const QUARTER = SIZE / 4;

type SentinelCheck = { name: string; pass: boolean; detail: string };

function makePatternTexture(): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext("2d")!;
  const blocks = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#42d4f4", "#f032e6", "#bfef45"];
  const grid = 8;
  const cell = SIZE / grid;
  for (let y = 0; y < grid; y += 1) {
    for (let x = 0; x < grid; x += 1) {
      context.fillStyle = blocks[(x + y * grid) % blocks.length];
      context.fillRect(x * cell, y * cell, cell, cell);
      context.fillStyle = "rgba(255,255,255,0.55)";
      context.font = "bold 18px monospace";
      context.fillText(`${x},${y}`, x * cell + 6, y * cell + 24);
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  return texture;
}

function buildSentinelGraph() {
  const manifest = {
    assets: [{ path: "materials/pattern.tex", texture: { width: SIZE, height: SIZE, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [{
        id: "1",
        materials: ["materials/base.json"],
        effects: [{ index: 0, file: "effects/sentinel/effect.json", visible: true, passes: [] }],
        compatibility: "fully-supported",
      }],
      materials: [{
        path: "materials/base.json", blendMode: "normal", textures: [{ path: "materials/pattern.tex", slot: "pass0[0]" }],
        shaders: [{ path: "generic.frag", source: "builtin", role: "layer-required" }],
        passes: [{ index: 0, shader: "generic", blendMode: "normal", textures: [{ path: "materials/pattern.tex", slot: "pass0[0]" }], combos: [], constants: {}, clear: false, colorSpace: "srgb" }],
        referencedByNodes: ["1"],
      }],
      effects: [{
        path: "effects/sentinel/effect.json",
        framebuffers: [
          { name: "_rt_B1", scale: 4 },
          { name: "_rt_B2", scale: 4 },
        ],
        passes: [
          { index: 0, command: "copy", source: "previous", target: "_rt_B1", compose: false, binds: [{ index: 0, name: "previous" }] },
          { index: 1, command: "copy", source: "_rt_B1", target: "_rt_B2", compose: false, binds: [{ index: 0, name: "_rt_B1" }] },
          { index: 2, command: "copy", source: "_rt_B2", target: "_rt_B1", compose: false, binds: [{ index: 0, name: "_rt_B2" }] },
          { index: 3, command: "copy", source: "_rt_B1", compose: false, binds: [{ index: 0, name: "_rt_B1" }, { index: 1, name: "previous" }] },
        ],
        dependencies: [],
      }],
    },
  } as unknown as SceneManifest;
  const ir = parseSceneIr({
    general: { orthogonalprojection: { width: SIZE, height: SIZE } },
    objects: [{ id: "1", image: "models/pattern.json", size: `${SIZE} ${SIZE}`, effects: [{ file: "effects/sentinel/effect.json" }] }],
  }, manifest);
  return compileRenderGraph(ir, manifest);
}

function pixelsEqual(left: Uint8Array, right: Uint8Array, tolerance = 2): { equal: boolean; maxDelta: number } {
  let maxDelta = 0;
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const delta = Math.abs(left[index] - right[index]);
    if (delta > maxDelta) maxDelta = delta;
    if (maxDelta > tolerance) return { equal: false, maxDelta };
  }
  return { equal: left.length === right.length, maxDelta };
}

function meanColor(pixels: Uint8Array): [number, number, number, number] {
  const sums = [0, 0, 0, 0];
  const count = pixels.length / 4;
  for (let index = 0; index < pixels.length; index += 1) sums[index % 4] += pixels[index];
  return sums.map((sum) => Math.round((sum / count) * 10) / 10) as [number, number, number, number];
}

export async function runSentinelGraphCheck(
  onProgress: (message: string) => void = (message) => console.info(`[sentinel] ${message}`),
): Promise<{ pass: boolean; checks: SentinelCheck[] }> {
  const graph = buildSentinelGraph();
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setSize(SIZE, SIZE, false);

  const patternTexture = makePatternTexture();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SIZE, SIZE), new THREE.MeshBasicMaterial({ map: patternTexture }));
  mesh.position.set(SIZE / 2, SIZE / 2, 0);
  mesh.updateMatrixWorld(true);

  const backend = new ResourceGraphBackend({
    renderer,
    designSize: () => [SIZE, SIZE],
    nodeTexture: () => patternTexture,
    sceneTimeSeconds: () => 0,
    sceneFrameCommit: () => ({ epoch: 0, step: 1, revision: 1 }),
    nodeState: () => captureGraphDrawState(mesh),
    registerTarget: () => {},
    userPropertyValues: () => ({}),
    artifactUrl: () => undefined,
    registerTexture: () => {},
  });
  const executor = new SceneRenderExecutor();
  const prepareDiagnostics = executor.prepare(graph);
  backend.prepare(executor, graph);

  const finalTarget = new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false, stencilBuffer: false });
  backend.renderFrame(finalTarget);
  const dumps = new Map(backend.readDebugTargets().map((dump) => [dump.resourceId, dump]));

  const read = (id: string) => dumps.get(id);
  const checks: SentinelCheck[] = [];
  const b1v1 = read("node:1:effect:0:target:_rt_B1:v1");
  const b2v1 = read("node:1:effect:0:target:_rt_B2:v1");
  const b1v2 = read("node:1:effect:0:target:_rt_B1:v2");
  const result = read("node:1:effect:0:pass:3:0:result");
  const sceneColor = dumps.get("scene:color:1");

  checks.push({
    name: "quarter-fbo-dimensions",
    pass: Boolean(b1v1 && b2v1 && b1v1.target.width === QUARTER && b1v1.target.height === QUARTER && b2v1.target.width === QUARTER),
    detail: `B1v1=${b1v1 ? `${b1v1.target.width}x${b1v1.target.height}` : "missing"} B2v1=${b2v1 ? `${b2v1.target.width}x${b2v1.target.height}` : "missing"}`,
  });
  if (b1v1 && b2v1) {
    const comparison = pixelsEqual(b1v1.pixels, b2v1.pixels);
    checks.push({ name: "copy-b1-to-b2-exact", pass: comparison.equal, detail: `maxDelta=${comparison.maxDelta}` });
  }
  if (b2v1 && b1v2) {
    const comparison = pixelsEqual(b2v1.pixels, b1v2.pixels);
    checks.push({ name: "self-rewrite-b2-to-b1v2-exact", pass: comparison.equal, detail: `maxDelta=${comparison.maxDelta} (自读写 B1 v1→v2 经 B2 中转)` });
  }
  if (b1v1 && b1v2) {
    const b1v1Mean = meanColor(b1v1.pixels);
    const b1v2Mean = meanColor(b1v2.pixels);
    const delta = b1v1Mean.map((value, index) => Math.abs(value - b1v2Mean[index]));
    const hasColorContent = b1v1.pixels.some((value, index) => index % 4 !== 3 && value > 8);
    checks.push({
      name: "quarter-content-preserved",
      pass: hasColorContent && delta.every((value) => value <= 4),
      detail: `B1v1 mean=${b1v1Mean.join(",")} B1v2 mean=${b1v2Mean.join(",")} content=${hasColorContent ? "present" : "missing"}`,
    });
  }
  if (result && b1v2) {
    const resultMean = meanColor(result.pixels);
    const b1v2Mean = meanColor(b1v2.pixels);
    const delta = resultMean.map((value, index) => Math.abs(value - b1v2Mean[index]));
    checks.push({
      name: "combine-output-matches-chain",
      pass: delta.every((value) => value <= 6),
      detail: `combine mean=${resultMean.join(",")} B1v2 mean=${b1v2Mean.join(",")}`,
    });
  }
  if (sceneColor && result) {
    const sceneMean = meanColor(sceneColor.pixels);
    const resultMean = meanColor(result.pixels);
    const delta = sceneMean.map((value, index) => Math.abs(value - resultMean[index]));
    checks.push({
      name: "scene-accumulator-carries-result",
      pass: delta.every((value) => value <= 6),
      detail: `scene:color:1 mean=${sceneMean.join(",")} combine mean=${resultMean.join(",")}`,
    });
  }
  checks.push({ name: "no-unsupported-passes", pass: graph.passes.every((pass) => pass.supported), detail: `${graph.passes.filter((pass) => !pass.supported).length} unsupported` });
  checks.push({ name: "no-prepare-diagnostics", pass: prepareDiagnostics.length === 0, detail: prepareDiagnostics.map((diagnostic) => diagnostic.code).join(",") || "none" });

  // Artifacts: graph JSON, per-target dumps, verdict report.
  const save = (fileName: string, bytes: Uint8Array) => invoke<string>("write_acceptance_artifact", { sceneId: "_sentinel", fileName, contents: Array.from(bytes) });
  await save("sentinel_graph.json", new TextEncoder().encode(JSON.stringify(graph, null, 2)));
  const encodePng = (pixels: Uint8Array, width: number, height: number) => {
    const target = document.createElement("canvas");
    target.width = width;
    target.height = height;
    const context = target.getContext("2d")!;
    const image = context.createImageData(width, height);
    const rowBytes = width * 4;
    for (let row = 0; row < height; row += 1) image.data.set(pixels.subarray((height - 1 - row) * rowBytes, (height - row) * rowBytes), row * rowBytes);
    context.putImageData(image, 0, 0);
    const base64 = target.toDataURL("image/png").split(",")[1];
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  };
  for (const [resourceId, dump] of dumps) {
    const safeName = resourceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-96);
    await save(`target_${safeName}.png`, encodePng(dump.pixels, dump.target.width, dump.target.height));
  }
  const pass = checks.every((check) => check.pass);
  await save("sentinel_report.json", new TextEncoder().encode(JSON.stringify({
    capturedAt: new Date().toISOString(),
    verdict: pass ? "PASS" : "FAIL",
    checks,
    passEvents: backend.executionEvents.map((event) => [event.passId, event.executed, event.reason ?? ""]),
  }, null, 2)));
  renderer.dispose();
  canvas.remove();
  onProgress(`sentinel 判定：${pass ? "PASS" : "FAIL"}（${checks.filter((check) => check.pass).length}/${checks.length}）→ tests/.scene-acceptance/_sentinel/`);
  return { pass, checks };
}
