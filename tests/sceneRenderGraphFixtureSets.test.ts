import assert from "node:assert/strict";
import test from "node:test";
import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";

const texture = { path: "textures/color.tex", texture: { width: 64, height: 64, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } };
const sceneSource = (id: string) => ({ general: { orthogonalprojection: { width: 64, height: 64 } }, objects: [{ id, image: `models/${id}.json`, size: "64 64" }] });
const material = (id: string, shader: string, passes: unknown[]) => ({
  assets: [texture],
  dependencies: {
    nodes: [{ id, materials: [`materials/${id}.json`], compatibility: "fully-supported" }],
    materials: [{
      path: `materials/${id}.json`, blendMode: "normal", textures: [{ path: texture.path, slot: "pass0[0]" }],
      shaders: [{ path: shader, source: "builtin", role: "layer-required" }], passes, referencedByNodes: [id],
    }],
  },
}) as never;

test("minimal synthetic fixture compiles a deterministic supported pass graph", () => {
  const manifest = material("minimal", "generic.frag", [{ index: 0, shader: "generic", blendMode: "normal", textures: [{ path: texture.path, slot: "pass0[0]" }], combos: [], constants: {}, clear: false, colorSpace: "srgb" }]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource("minimal"), manifest), manifest);
  assert.equal(graph.diagnostics.length, 0);
  assert.ok(graph.passes.every((pass) => pass.supported));
  assert.equal(graph.coverage.estimatedAreaCoverage, 1);
});

test("development fixture drops an unmapped builtin base shader instead of previewing its sampler", () => {
  const manifest = material("development", "unimplemented-lighting.frag", [{ index: 0, shader: "unimplemented-lighting", blendMode: "normal", textures: [{ path: texture.path, slot: "pass0[0]" }], combos: [], constants: {}, clear: false, colorSpace: "srgb" }]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource("development"), manifest), manifest);
  assert.ok(graph.passes.every((pass) => !pass.supported));
  assert.ok(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphNodeIsolated"));
});

test("blind fixture detects a target dependency cycle without source-specific routing", () => {
  const manifest = material("blind", "generic.frag", [
    { index: 0, shader: "generic", blendMode: "normal", textures: [{ path: texture.path, slot: "pass0[0]" }], combos: [], constants: {}, clear: false, input: "b", target: "a", colorSpace: "srgb" },
    { index: 1, shader: "generic", blendMode: "normal", textures: [{ path: texture.path, slot: "pass1[0]" }], combos: [], constants: {}, clear: false, input: "a", target: "b", colorSpace: "srgb" },
  ]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource("blind"), manifest), manifest);
  assert.ok(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphCycle"));
  assert.ok(graph.passes.every((pass) => !pass.supported));
});

test("feedback without an explicit ping-pong declaration is isolated", () => {
  const manifest = material("feedback", "generic.frag", [
    { index: 0, shader: "generic", blendMode: "normal", textures: [{ path: texture.path, slot: "pass0[0]" }], combos: [], constants: {}, clear: false, input: "feedback", target: "feedback", colorSpace: "srgb" },
  ]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource("feedback"), manifest), manifest);
  assert.ok(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphFeedbackMissing"));
  assert.ok(graph.passes.every((pass) => !pass.supported));
});
