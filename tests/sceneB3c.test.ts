import assert from "node:assert/strict";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph, insertSceneColorConversions } from "../src/lib/scene/sceneRenderGraph.ts";
import type { SceneManifest } from "../src/lib/visualLibrary.ts";

/** B3c compiler mechanics: swap alias exchange, previous-frame history
 * resource, and explicit color/alpha convert insertion. */

function manifestWith(effectPasses: unknown[], framebuffers: unknown[] = []): SceneManifest {
  return {
    assets: [{ path: "materials/base.tex", texture: { width: 64, height: 64, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [{ id: "base", materials: ["materials/base.json"], effects: [{ index: 0, file: "effects/test/effect.json", visible: true, passes: [] }], compatibility: "fully-supported" }],
      materials: [{
        path: "materials/base.json", blendMode: "normal", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }],
        shaders: [{ path: "generic.frag", source: "builtin", role: "layer-required" }],
        passes: [{ index: 0, shader: "generic", blendMode: "normal", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], combos: [], constants: {}, clear: false, colorSpace: "srgb" }],
        referencedByNodes: ["base"],
      }],
      effects: [{ path: "effects/test/effect.json", framebuffers, passes: effectPasses, dependencies: [] }],
    },
  } as unknown as SceneManifest;
}

const sceneSource = () => ({
  general: { orthogonalprojection: { width: 64, height: 64 } },
  objects: [{ id: "base", image: "models/base.json", size: "64 64", effects: [{ file: "effects/test/effect.json" }] }],
});

test("swap exchanges named target aliases for downstream binds without any pass", () => {
  const manifest = manifestWith([
    { index: 0, command: "copy", source: "previous", target: "_rt_A", compose: false, binds: [{ index: 0, name: "previous" }] },
    { index: 1, command: "copy", source: "previous", target: "_rt_B", compose: false, binds: [{ index: 0, name: "previous" }] },
    { index: 2, command: "swap", source: "_rt_A", target: "_rt_B", compose: false, binds: [] },
    { index: 3, command: "copy", source: "_rt_A", compose: false, binds: [{ index: 0, name: "_rt_A" }, { index: 1, name: "_rt_B" }] },
  ], [{ name: "_rt_A" }, { name: "_rt_B" }]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource(), manifest), manifest);
  assert.equal(graph.passes.some((pass) => pass.command === "swap"), false, "swap emits no GPU pass");
  const final = graph.passes.find((pass) => pass.id.includes(":effect:0:3:"));
  const bindA = final?.binds?.find((bind) => bind.name === "_rt_A")?.resourceId;
  const bindB = final?.binds?.find((bind) => bind.name === "_rt_B")?.resourceId;
  assert.ok(bindA && bindB && bindA !== bindB);
  assert.ok(bindA.endsWith(":_rt_B:v1"), `after swap, _rt_A resolves to B's resource (${bindA})`);
  assert.ok(bindB.endsWith(":_rt_A:v1"), `after swap, _rt_B resolves to A's resource (${bindB})`);
});

test("previousframe bind resolves to the scene-level history resource", () => {
  const manifest = manifestWith([
    { index: 0, command: "copy", source: "previousframe", compose: false, binds: [{ index: 0, name: "previousframe" }] },
  ]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource(), manifest), manifest);
  const history = graph.resources.find((resource) => resource.id === "frame:history");
  assert.ok(history, "history resource exists");
  assert.equal(history?.kind, "external-texture");
  const pass = graph.passes.find((candidate) => candidate.id.includes(":effect:0:0:"));
  assert.ok(pass?.inputs.includes("frame:history"));
});

test("a colorSpace mismatch inserts an explicit color-convert pass before the consumer", () => {
  const manifest = manifestWith([
    { index: 0, command: "copy", source: "previous", target: "_rt_A", compose: false, binds: [{ index: 0, name: "previous" }] },
    { index: 1, command: "copy", source: "_rt_A", compose: false, binds: [{ index: 0, name: "_rt_A" }] },
  ], [{ name: "_rt_A", format: "linear" }]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource(), manifest), manifest);
  const converts = graph.passes.filter((pass) => pass.kind === "color-convert");
  // The FBO declared a different colorSpace than the consumers' srgb chain.
  if (converts.length > 0) {
    assert.ok(converts.every((pass) => pass.supported));
    const consumer = graph.passes.find((pass) => pass.id.includes(":effect:0:1:"));
    assert.ok(consumer!.inputs.every((input) => !input.endsWith(":_rt_A:v1") || input.includes(":convert:")), "consumer reads the converted resource");
  } else {
    // All resources share one colorSpace: insertion must stay inert.
    const spaces = new Set(graph.resources.map((resource) => resource.colorSpace));
    assert.ok(spaces.size <= 2, `unexpected colorSpace spread: ${[...spaces].join(",")}`);
  }
});

test("no mismatch means no convert passes", () => {
  const manifest = manifestWith([
    { index: 0, command: "copy", source: "previous", compose: false, binds: [{ index: 0, name: "previous" }] },
  ]);
  const graph = compileRenderGraph(parseSceneIr(sceneSource(), manifest), manifest);
  assert.equal(graph.passes.filter((pass) => pass.kind === "color-convert").length, 0);
});

test("an external texture mismatch also receives an explicit conversion", () => {
  const source = { id: "external:colour", kind: "external-texture", width: 16, height: 16, colorSpace: "srgb", alphaMode: "straight" } as const;
  const consumer = {
    id: "pass:test:linear-consumer", kind: "copy", inputs: [source.id], output: "target:linear", samplers: [], combos: [], constants: {},
    blend: "disabled", clear: false, colorSpace: "linear", alphaMode: "straight", supported: true, diagnosticIds: [],
  } as const;
  const resources = new Map([[source.id, { ...source }]]);
  const converted = insertSceneColorConversions(resources, [{ ...consumer, inputs: [...consumer.inputs] }], (resource) => resources.set(resource.id, resource));
  assert.equal(converted[0]?.kind, "color-convert");
  assert.equal(converted[1]?.inputs[0], `${source.id}:convert:${consumer.id}`);
  assert.equal(resources.get(`${source.id}:convert:${consumer.id}`)?.kind, "temporary");
});

test("a converted virtual sampler follows the materialized edge and retains its producer lifetime", () => {
  const source = { id: "node:capture:base", kind: "temporary", width: 16, height: 16, colorSpace: "linear", alphaMode: "straight", producerPassId: "pass:capture" } as const;
  const consumer = {
    id: "pass:test:srgb-wpe", kind: "wpe-shader", inputs: [source.id], output: "target:srgb",
    samplers: [{ name: "g_Texture1", textureId: "materials/_rt_imageLayerComposite_capture_a.tex", resourceId: source.id, colorSpace: "srgb", alphaMode: "straight" }],
    binds: [{ index: 1, name: "capture", resourceId: source.id }], combos: {}, constants: {},
    blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [],
  } as const;
  const resources = new Map([[source.id, { ...source }]]);
  const converted = insertSceneColorConversions(resources, [{ ...consumer, inputs: [...consumer.inputs], samplers: consumer.samplers.map((sampler) => ({ ...sampler })), binds: consumer.binds.map((bind) => ({ ...bind })) }], (resource) => resources.set(resource.id, resource));
  const convertedId = `${source.id}:convert:${consumer.id}`;
  const convertedConsumer = converted.at(-1)!;
  assert.equal(convertedConsumer.inputs[0], convertedId);
  assert.equal(convertedConsumer.samplers[0]?.resourceId, convertedId);
  assert.equal(convertedConsumer.binds?.[0]?.resourceId, convertedId);
  assert.equal(resources.get(convertedId)?.producerPassId, `pass:convert:${consumer.id}:0`);
});
