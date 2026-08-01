import assert from "node:assert/strict";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";
import type { SceneManifest } from "../src/lib/visualLibrary.ts";

/**
 * GPU budget regression (see doc/WallpaperEngine_Scene_Shader_Pipeline.md §8):
 * every scene:color SSA version used to allocate its own design-sized FBO
 * (30 × 5120×1440 exhausted the GL context on 3351179520). The compiler must
 * instead serve the whole accumulator chain from a ping-pong slot pair.
 */

const NODE_COUNT = 30;

function buildManifest(): SceneManifest {
  const material = (id: string) => ({
    path: `materials/${id}.json`, blendMode: "normal", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }],
    shaders: [{ path: "generic.frag", source: "builtin", role: "layer-required" }],
    passes: [{ index: 0, shader: "generic", blendMode: "normal", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], combos: [], constants: {}, clear: false, colorSpace: "srgb" }],
    referencedByNodes: [id],
  });
  return {
    assets: [{ path: "materials/base.tex", texture: { width: 5120, height: 1440, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: Array.from({ length: NODE_COUNT }, (_, index) => ({ id: `n${index}`, materials: [`materials/n${index}.json`], compatibility: "fully-supported" })),
      materials: Array.from({ length: NODE_COUNT }, (_, index) => material(`n${index}`)),
    },
  } as unknown as SceneManifest;
}

test("30 scene:color versions share a two-slot ping-pong pair", () => {
  const manifest = buildManifest();
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 5120, height: 1440 } },
    objects: Array.from({ length: NODE_COUNT }, (_, index) => ({ id: `n${index}`, image: `models/n${index}.json`, size: "5120 1440" })),
  }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  const sceneOutputs = graph.resources.filter((resource) => resource.kind === "scene-output");
  assert.equal(sceneOutputs.length, NODE_COUNT + 1, "scene:clear plus one version per layer");
  const slots = new Set(sceneOutputs.map((resource) => resource.allocation?.slot));
  assert.ok(sceneOutputs.every((resource) => resource.allocation !== undefined), "every scene-output must have an allocation");
  // A design-sized node temporary interleaved between two versions may claim
  // one extra slot; the budget is a small bounded set, never per-version FBOs.
  assert.ok(slots.size <= 3, `expected a bounded ping-pong slot set (<=3), got ${[...slots].join(",")}`);
  assert.ok(slots.size >= 2, "ping-pong needs at least two slots");
  const pingPongPairs = sceneOutputs.filter((resource) => resource.allocation?.pingPongWith);
  assert.ok(pingPongPairs.length >= NODE_COUNT - 1, "versions alternate slots via pingPongWith");
  const fullBytes = sceneOutputs.reduce((total, resource) => total + resource.width * resource.height * 4, 0);
  const pooledBytes = [...slots].length * 5120 * 1440 * 4;
  assert.ok(pooledBytes < fullBytes / 10, `slot reuse must beat naive per-version allocation (${pooledBytes} vs ${fullBytes})`);
});
