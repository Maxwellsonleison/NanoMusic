import assert from "node:assert/strict";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph, effectFramebufferDimensions, particleCutoutParameters, samplerIndex } from "../src/lib/scene/sceneRenderGraph.ts";
import { scheduleIndependentBases } from "../src/lib/scene/sceneBaseSchedule.ts";
import { validateRenderTargetAliases } from "../src/lib/scene/sceneRenderExecutor.ts";
import type { RenderPassIR, RenderResourceIR } from "../src/lib/scene/sceneRenderGraph.ts";
import { baseTextureNeedsNodeLocalRaster, builtinWpeSamplerDefault, genericImage4DirectLights, genericImageLightingProfile, isEmbeddedAudioMutedScript, shouldBootstrapPersistentEffectRead, wpeAuxiliarySamplerRepeats, wpeEffectQuadPointToThreeUv, wpeSamplerDefaultTexturePath, wpeTexelSize, wpeTextureResolution } from "../src/lib/scene/sceneGraphBackend.ts";
import { resolveWpeBaseTextureUvWindow, wpeAutosizeUvWindow } from "../src/lib/scene/sceneTextureUv.ts";

const manifest = {
  assets: [{ path: "materials/base.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
  dependencies: {
    nodes: [{ id: "base", materials: ["materials/base.json"], compatibility: "fully-supported" }],
    materials: [{
      path: "materials/base.json", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }],
      shaders: [{ path: "generic.frag", source: "builtin", role: "layer-required" }],
      passes: [{ index: 0, shader: "generic", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], combos: ["spritesheet"], constants: { opacity: 1 }, clear: false, target: undefined, colorSpace: "srgb" }],
      referencedByNodes: ["base"],
    }],
  },
} as never;

test("viewport-scaled scene outputs cannot inherit an authored layer's slot", () => {
  const ids = ["back", "middle", "front"];
  const layers = structuredClone<Parameters<typeof compileRenderGraph>[1]>(manifest);
  layers.dependencies.nodes = ids.map(id => ({ ...layers.dependencies.nodes[0]!, id }));
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: ids.map(id => ({ id, image: "models/base.json", origin: "160 90 0", size: "320 180" })),
  }, layers);
  const graph = compileRenderGraph(scene, layers);
  const outputs = graph.resources.filter(r => r.kind === "scene-output" && r.allocation);
  const intermediates = graph.resources.filter(r => r.kind === "temporary" && r.allocation && r.width === 320 && r.height === 180);
  assert.ok(outputs.length >= 3 && intermediates.length >= 3);
  const sceneSlots = new Set(outputs.map(r => r.allocation!.slot));
  assert.ok(intermediates.every(r => !sceneSlots.has(r.allocation!.slot)));
  assert.deepEqual(validateRenderTargetAliases(graph), []);
});

test("normalizes direct and bracketed WPE sampler slot spelling to one ABI index", () => {
  assert.equal(samplerIndex("g_Texture3", 0), 3);
  assert.equal(samplerIndex("effect0:pass1[3]", 0), 3);
  assert.equal(samplerIndex("g_texture12", 0), 12);
  assert.equal(samplerIndex("unindexed", 7), 7);
});

test("promotes shader sampler defaults to confined Engine material paths", () => {
  assert.equal(wpeSamplerDefaultTexturePath("pattern/voronoi_local"), "materials/pattern/voronoi_local.tex");
  assert.equal(wpeSamplerDefaultTexturePath("materials/gradient/gradient_ferro_fluid.tex"), "materials/gradient/gradient_ferro_fluid.tex");
  assert.equal(wpeSamplerDefaultTexturePath("../outside"), undefined);
  assert.equal(wpeSamplerDefaultTexturePath("C:/outside"), undefined);
});

test("bootstraps an unread unique effect framebuffer from the current effect image", () => {
  assert.equal(shouldBootstrapPersistentEffectRead("node:effect:history", false, true), true);
  assert.equal(shouldBootstrapPersistentEffectRead("node:effect:history", true, true), false);
  assert.equal(shouldBootstrapPersistentEffectRead(undefined, false, true), false);
  assert.equal(shouldBootstrapPersistentEffectRead("node:effect:history", false, false), false);
});

test("supplies the reciprocal WPE render-target texel size", () => {
  assert.deepEqual(wpeTexelSize(1920, 1080), [1 / 1920, 1 / 1080]);
  assert.deepEqual(wpeTexelSize(0, -1), [1, 1]);
});

test("repeats tiled WPE effect auxiliaries while clamping bounded data maps", () => {
  assert.equal(wpeAuxiliarySamplerRepeats("water-flow", "g_Texture2"), true, "phase tile repeats past UV 1");
  assert.equal(wpeAuxiliarySamplerRepeats("water-flow", "effect1:pass0[2]"), true, "authored bracket slots use the same sampler ABI");
  assert.equal(wpeAuxiliarySamplerRepeats("water-flow", "g_Texture1", "flowmask"), false);
  assert.equal(wpeAuxiliarySamplerRepeats("wpe-shader", "g_Texture1", "opacitymask"), false);
  assert.equal(wpeAuxiliarySamplerRepeats("base-texture", "g_Texture1"), false);
  assert.equal(wpeAuxiliarySamplerRepeats("lut-color-grade", "g_Texture2"), false);
});

test("compiles base, effect and final passes into a resource graph with temporary allocations", () => {
  const scene = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/swing/effect.json", passes: [{ constantshadervalues: { speed: 1 }, textures: [null, "masks/swing"] }] }] }] }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  assert.deepEqual(graph.passes.map((pass) => pass.kind), ["copy", "base-texture", "copy", "tint", "opacity", "swing", "final-composite"]);
  assert.equal(graph.passes[1]?.samplers[0]?.textureId, "materials/base.tex");
  assert.ok(graph.resources.some((resource) => resource.kind === "temporary" && resource.allocation));
  assert.equal(graph.coverage.visibleNodeCoverage, 1);
});

test("composites the authored object array in painter order", () => {
  const layerManifest = {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      nodes: ["front", "back"].map((id) => ({ id, materials: ["materials/base.json"], compatibility: "fully-supported" })),
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "back", image: "models/base.json", size: "320 180" },
      { id: "front", image: "models/base.json", size: "160 90" },
    ],
  }, layerManifest);
  const graph = compileRenderGraph(scene, layerManifest);
  assert.deepEqual(
    graph.passes.filter((pass) => pass.kind === "final-composite").map((pass) => pass.nodeId),
    ["back", "front"],
  );
});

test("registers parsed lights as graph inputs without adding a SceneColor pass", () => {
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "base", image: "models/base.json", size: "320 180" },
      { id: "lamp", light: "lpoint", origin: "20 30 40", intensity: 3, radius: 80 },
    ],
  }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  assert.deepEqual(graph.resources.filter((resource) => resource.kind === "external-light").map((resource) => resource.id), ["light:lamp"]);
  assert.equal(graph.passes.some((pass) => pass.nodeId === "lamp"), false);
});

test("models hidden raster text as the explicit source of a virtual text-buffer sampler", () => {
  const textEffectManifest = {
    assets: [{ path: "materials/base.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [
        { id: "base", materials: ["materials/base.json", "materials/circular.json"], shaders: [], compatibility: "fully-supported", effects: [{ index: 0, file: "effects/circular/effect.json", passes: [{ index: 0, textures: [{ path: "materials/_rt_imageLayerComposite_text_a.tex", slot: "pass0[1]" }], userTextures: [] }] }] },
        { id: "text", materials: [], shaders: [], compatibility: "fully-supported", effects: [] },
      ],
      materials: [
        manifest.dependencies.materials[0],
        {
          path: "materials/circular.json", blendMode: "normal", textures: [],
          shaders: [
            { path: "shaders/circular.vert", source: "package", role: "effect" },
            { path: "shaders/circular.frag", source: "package", role: "effect" },
          ],
          passes: [{ index: 0, shader: "workshop/circular", blendMode: "disabled", textures: [], combos: {}, constants: {} }],
          referencedByNodes: ["base"],
        },
      ],
      effects: [{ path: "effects/circular/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/circular.json", compose: false, binds: [] }], dependencies: [] }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "text", text: "Hello", visible: false, size: "300 60" },
      { id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/circular/effect.json", passes: [{ textures: [null, "_rt_imageLayerComposite_text_a"] }] }] },
    ],
  }, textEffectManifest);
  const graph = compileRenderGraph(scene, textEffectManifest);
  const resource = graph.resources.find((candidate) => candidate.id === "node:text:virtual-text");
  const sampler = graph.passes.find((candidate) => candidate.sourceShader === "workshop/circular")?.samplers[0];
  assert.equal(resource?.logicalName, "materials/_rt_imageLayerComposite_text_a.tex");
  assert.equal(resource?.width, 300);
  assert.equal(resource?.height, 60);
  assert.equal(sampler?.textureId, "materials/_rt_imageLayerComposite_text_a.tex");
  assert.equal(sampler?.resourceId, "node:text:virtual-text");
  assert.equal(graph.passes.some((candidate) => candidate.nodeId === "text" && candidate.kind === "final-composite"), false);
});

test("composes visible raster text through the resource graph without applying baked style twice", () => {
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "text", text: { value: "12:34" }, size: "120 40", color: "0.2 0.4 0.6", alpha: 0.5 }],
  });
  const graph = compileRenderGraph(scene);
  const base = graph.passes.find((candidate) => candidate.nodeId === "text" && candidate.kind === "base-texture");
  const tint = graph.passes.find((candidate) => candidate.nodeId === "text" && candidate.kind === "tint");
  const opacity = graph.passes.find((candidate) => candidate.nodeId === "text" && candidate.kind === "opacity");
  const composite = graph.passes.find((candidate) => candidate.nodeId === "text" && candidate.kind === "final-composite");
  assert.equal(base?.samplers[0]?.textureId, "runtime-text:text");
  assert.equal(base?.colorSpace, "linear");
  assert.deepEqual(tint?.constants.color, [1, 1, 1]);
  assert.equal(opacity?.constants.opacity, 1);
  assert.equal(composite?.supported, true);
  const display = graph.passes.find((candidate) => candidate.nodeId === "text" && candidate.id === "pass:text:text-display");
  assert.deepEqual(display?.constants, { from: ["srgb", "straight"], to: ["linear", "straight"] });
  assert.equal(composite?.inputs[0], display?.output);
  assert.equal(graph.resources.find((resource) => resource.id === "node:text:virtual-text")?.kind, "external-texture");
});

test("reports virtual text logical dimensions independently from supersampled backing pixels", () => {
  const texture = {
    image: { width: 12_329, height: 340 },
    userData: { sceneTextLogicalSize: [8119, 224] },
  };
  assert.deepEqual(wpeTextureResolution(texture as never), [8119, 224, 12_329, 340]);
  assert.deepEqual(wpeTextureResolution({ image: { width: 320, height: 180 }, userData: {} } as never, [0.5, 1]), [160, 180, 320, 180]);
});

test("registers normal image layers as virtual image-composite sampler sources", () => {
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180" }],
  }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  const resource = graph.resources.find((candidate) => candidate.id === "node:base:virtual-text");
  assert.equal(resource?.logicalName, "materials/_rt_imageLayerComposite_base_a.tex");
  assert.equal(resource?.kind, "external-texture");
});

test("binds composelayer virtual textures to their graph-owned scene-capture output", () => {
  const compositeManifest = {
    assets: [{ path: "materials/base.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [
        { id: "capture", model: { kind: "scene-composite", source: "builtin", solidLayer: false, fullscreen: false, passthrough: true, autosize: false, noPadding: false }, materials: [], shaders: [], effects: [], compatibility: "fully-supported" },
        { id: "consumer", materials: ["materials/base.json", "materials/effect.json"], shaders: [], compatibility: "fully-supported", effects: [{ index: 0, file: "effects/clip/effect.json", passes: [{ index: 0, textures: [{ path: "materials/_rt_imageLayerComposite_capture_a.tex", slot: "effect0:pass0[1]" }], userTextures: [] }] }] },
      ],
      materials: [
        manifest.dependencies.materials[0],
        { path: "materials/effect.json", blendMode: "normal", textures: [], shaders: [{ path: "shaders/effect.vert", source: "package", role: "effect" }, { path: "shaders/effect.frag", source: "package", role: "effect" }], passes: [{ index: 0, shader: "workshop/clip", blendMode: "disabled", textures: [], combos: {}, constants: {} }], referencedByNodes: ["consumer"] },
      ],
      effects: [{ path: "effects/clip/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effect.json", compose: false, binds: [] }], dependencies: [] }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "capture", image: "models/util/composelayer.json", size: "320 180" },
      { id: "consumer", image: "models/base.json", size: "320 180", effects: [{ file: "effects/clip/effect.json", passes: [{ textures: [null, "_rt_imageLayerComposite_capture_a"] }] }] },
    ],
  }, compositeManifest);
  const graph = compileRenderGraph(scene, compositeManifest);
  const capture = graph.passes.find((pass) => pass.id === "pass:capture:capture");
  const consumer = graph.passes.find((pass) => pass.sourceShader === "workshop/clip");
  assert.equal(capture?.output, "node:capture:base");
  assert.equal(consumer?.samplers.find((sampler) => sampler.name === "effect0:pass0[1]")?.resourceId, "node:capture:base");
  assert.ok(consumer?.inputs.includes("node:capture:base"), "virtual sampler resources must remain explicit graph dependencies");
  assert.ok(graph.passes.indexOf(capture!) < graph.passes.indexOf(consumer!), "the capture must be produced before its virtual sampler consumer");
  assert.equal(graph.resources.some((resource) => resource.logicalName === "materials/_rt_imageLayerComposite_capture_a.tex"), false, "runtime compositelayers are not filesystem assets");

  const processed = structuredClone(compositeManifest);
  const { nodes } = (processed as { dependencies: { nodes: Array<{ effects: unknown[] }> } }).dependencies;
  nodes[0].effects = [{ index: 0, file: "effects/clip/effect.json", passes: [{ index: 0, textures: [], userTextures: [] }] }];
  const filteredScene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "capture", image: "models/util/composelayer.json", size: "320 180", effects: [{ file: "effects/clip/effect.json", passes: [{}] }] },
      { id: "consumer", image: "models/base.json", size: "320 180", effects: [{ file: "effects/clip/effect.json", passes: [{ textures: [null, "_rt_imageLayerComposite_capture_a"] }] }] },
    ],
  }, processed);
  const filtered = compileRenderGraph(filteredScene, processed);
  const effect = filtered.passes.find(p => p.nodeId === "capture" && p.sourceShader === "workshop/clip");
  const reader = filtered.passes.find(p => p.nodeId === "consumer" && p.sourceShader === "workshop/clip");
  assert.ok(effect?.output && reader?.inputs.includes(effect.output), "a downstream layer must read the effect output, not the raw capture");
});

test("binds a generated solid-layer composite and schedules it before an earlier consumer", () => {
  const solidManifest = {
    assets: [{ path: "materials/base.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [
        { id: "consumer", materials: ["materials/base.json", "materials/effect.json"], shaders: [], compatibility: "fully-supported", effects: [{ index: 0, file: "effects/blend/effect.json", passes: [{ index: 0, textures: [{ path: "materials/_rt_imageLayerComposite_solid_a.tex", slot: "effect0:pass0[1]" }], userTextures: [{ path: "materials/customCover.tex", slot: "effect0:pass0:user[1]" }] }] }] },
        { id: "solid", model: { kind: "solid-layer", source: "builtin", solidLayer: true, fullscreen: false, passthrough: false, autosize: false, noPadding: false }, materials: [], shaders: [], effects: [], compatibility: "fully-supported" },
      ],
      materials: [
        manifest.dependencies.materials[0],
        { path: "materials/effect.json", blendMode: "normal", textures: [], shaders: [{ path: "shaders/effect.vert", source: "package", role: "effect" }, { path: "shaders/effect.frag", source: "package", role: "effect" }], passes: [{ index: 0, shader: "effects/blend", blendMode: "disabled", textures: [], combos: {}, constants: {} }], referencedByNodes: ["consumer"] },
      ],
      effects: [{ path: "effects/blend/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effect.json", compose: false, binds: [] }], dependencies: [] }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "consumer", image: "models/base.json", size: "320 180", effects: [{ file: "effects/blend/effect.json", passes: [{ textures: [null, "_rt_imageLayerComposite_solid_a"] }] }] },
      { id: "solid", image: "models/util/solidlayer.json", size: "64 64" },
    ],
  }, solidManifest, {}, { customCover: { type: "scenetexture", value: "" } });
  const graph = compileRenderGraph(scene, solidManifest);
  const producer = graph.passes.find((pass) => pass.id === "pass:solid:solid");
  const consumer = graph.passes.find((pass) => pass.sourceShader === "effects/blend");
  assert.equal(consumer?.samplers.find((sampler) => sampler.name === "effect0:pass0[1]")?.resourceId, "node:solid:base");
  assert.equal(consumer?.samplers.some((sampler) => sampler.textureId === "materials/customCover.tex"), false, "an empty user texture preserves the authored fallback sampler");
  assert.ok(consumer?.inputs.includes("node:solid:base"));
  assert.ok(graph.passes.indexOf(producer!) < graph.passes.indexOf(consumer!), "the generated solid texture must exist before the Blend draw");
});

test("recognises only explicit Wallpaper Engine utility sampler defaults", () => {
  assert.equal(builtinWpeSamplerDefault("util/white"), "white");
  assert.equal(builtinWpeSamplerDefault(".\\util\\noise"), "noise");
  assert.equal(builtinWpeSamplerDefault("util/clouds_256"), "clouds_256");
  assert.equal(builtinWpeSamplerDefault("util/perlin_256"), "perlin_256");
  assert.equal(builtinWpeSamplerDefault("materials/util/white.tex"), "white", "material JSON may spell engine utility textures as files");
  assert.equal(builtinWpeSamplerDefault("materials/util/noise.tex"), "noise");
  assert.equal(builtinWpeSamplerDefault("materials/masks/noise.tex"), undefined);
  assert.equal(builtinWpeSamplerDefault(undefined), undefined);
});

test("recognises only verified enabled generic-image lighting/reflection permutations", () => {
  assert.deepEqual(genericImageLightingProfile({ sourceShader: "genericimage4", combos: { LIGHTING: 1, REFLECTION: true } }), { lighting: true, reflection: true });
  assert.deepEqual(genericImageLightingProfile({ sourceShader: "genericimage4", combos: { LIGHTING: 0, REFLECTION: 0 } }), { lighting: false, reflection: false });
  assert.deepEqual(genericImageLightingProfile({ sourceShader: "genericimage2", combos: { VERSION: 2, LIGHTING: 1 } }), { lighting: true, reflection: false });
  assert.deepEqual(genericImageLightingProfile({ sourceShader: "genericimage2", combos: ["LIGHTING"] }), { lighting: false, reflection: false });
});

test("preserves genericimage2 lighting auxiliary samplers on the base pass", () => {
  const lightingManifest = {
    assets: [
      { path: "materials/character.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } },
      { path: "materials/character_normal.tex", texture: { width: 320, height: 180, channelLayout: "rg", colorSpace: "data", alphaMode: "opaque" } },
      { path: "materials/character_mask.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "data", alphaMode: "opaque" } },
    ],
    dependencies: {
      nodes: [{ id: "character", materials: ["materials/character.json"], puppetPath: "models/character.mdl", compatibility: "fully-supported" }],
      materials: [{
        path: "materials/character.json", blendMode: "translucent",
        textures: [
          { path: "materials/character.tex", slot: "pass0[0]" },
          { path: "materials/character_normal.tex", slot: "pass0[1]" },
          { path: "materials/character_mask.tex", slot: "pass0[2]" },
        ],
        shaders: [{ path: "shaders/genericimage2.frag", source: "builtin", role: "layer-required" }],
        passes: [{ shader: "genericimage2", blendMode: "translucent", textures: [
          { path: "materials/character.tex", slot: "pass0[0]" },
          { path: "materials/character_normal.tex", slot: "pass0[1]" },
          { path: "materials/character_mask.tex", slot: "pass0[2]" },
        ], combos: { VERSION: 2, LIGHTING: 1 }, constants: {} }],
      }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "character", image: "models/character.json", size: "320 180" }],
  }, lightingManifest);
  const base = compileRenderGraph(scene, lightingManifest).passes.find((pass) => pass.id === "pass:character:base");
  assert.deepEqual(base?.samplers.map((sampler) => [sampler.name, sampler.textureId, sampler.colorSpace]), [
    ["g_Texture0", "materials/character.tex", "srgb"],
    ["g_Texture1", "materials/character_normal.tex", "data"],
    ["g_Texture2", "materials/character_mask.tex", "data"],
  ]);
});

test("genericimage4 direct-light profile keeps only visible, positive lights in authored order", () => {
  const lights = genericImage4DirectLights([
    { id: "hidden", kind: "directional", visible: false, color: [1, 1, 1], intensity: 3, castShadow: false, worldPosition: [0, 0, 0], worldDirection: [0, 0, -1] },
    { id: "zero", kind: "point", visible: true, color: [1, 1, 1], intensity: 0, castShadow: false, worldPosition: [1, 2, 3], radius: 12 },
    { id: "sun", kind: "directional", visible: true, color: [0.5, 0.6, 0.7], intensity: 2, castShadow: true, worldPosition: [0, 0, 0], worldDirection: [0, -1, 0] },
    { id: "lamp", kind: "point", visible: true, color: [1, 0.5, 0.25], intensity: 1, castShadow: false, worldPosition: [4, 5, 6], radius: 100 },
  ]);
  assert.deepEqual(lights.map((light) => light.id), ["sun", "lamp"]);
  assert.equal(genericImage4DirectLights(lights, 1)[0]?.id, "sun");
});

test("converts authored generic WPE effect-quad points to Three's UV ABI", () => {
  const first = wpeEffectQuadPointToThreeUv("-0.58616 -0.37559") as number[];
  const second = wpeEffectQuadPointToThreeUv([1.01444, 0.89343]) as number[];
  assert.equal(first[0], -0.58616);
  assert.ok(Math.abs(first[1] - 1.37559) < 1e-12);
  assert.equal(second[0], 1.01444);
  assert.ok(Math.abs(second[1] - 0.10657) < 1e-12);
  assert.equal(wpeEffectQuadPointToThreeUv("not-a-point"), "not-a-point");
});

test("identifies only the silent embedded-audio script initialization pattern", () => {
  assert.equal(isEmbeddedAudioMutedScript({ script: "const audio = engine.registerAudioBuffers(16); function init() { return oldState ? maxOpacity : 0; }" }), true);
  assert.equal(isEmbeddedAudioMutedScript({ script: "const audio = engine.registerAudioBuffers(16); function init() { return 1; }" }), false);
  assert.equal(isEmbeddedAudioMutedScript({ value: 0 }), false);
});

test("compiles solid and passthrough models as generated/captured resources", () => {
  const virtualManifest = {
    assets: [],
    dependencies: {
      materials: [],
      nodes: [
        { id: "solid", model: { kind: "solid-layer", source: "builtin", solidLayer: true, fullscreen: false, passthrough: false, autosize: false, noPadding: false }, materials: [], shaders: [], effects: [], compatibility: "fully-supported" },
        { id: "composite", model: { kind: "scene-composite", source: "builtin", solidLayer: false, fullscreen: false, passthrough: true, autosize: false, noPadding: false }, materials: [], shaders: [], effects: [], compatibility: "fully-supported" },
      ],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "solid", image: "models/util/solidlayer.json", size: "320 180", color: "0.2 0.3 0.4" },
      { id: "composite", image: "models/util/composelayer.json", size: "160 90", origin: "160 90 0" },
    ],
  }, virtualManifest);
  const graph = compileRenderGraph(scene, virtualManifest);
  const solid = graph.passes.find((pass) => pass.kind === "solid-color");
  const capture = graph.passes.find((pass) => pass.kind === "scene-capture");
  assert.equal(solid?.supported, true);
  assert.equal(capture?.supported, true);
  assert.deepEqual(capture?.inputs, ["scene:color:1"]);
  assert.equal(capture?.constants.capture, "region");
  assert.equal(graph.resources.filter((resource) => resource.kind === "external-texture").length, 0);
  assert.ok(!graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphCycle"));
});

test("compiles a dynamically visible capture from its authored default state", () => {
  const virtualManifest = {
    assets: [],
    dependencies: {
      materials: [],
      nodes: [{ id: "project", model: { kind: "project-composite", source: "builtin", solidLayer: false, fullscreen: true, passthrough: true, autosize: true, noPadding: true }, materials: [], shaders: [], effects: [], compatibility: "fully-supported" }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "project", image: "models/util/projectlayer.json", visible: { script: "return value", value: true }, size: "320 180" }],
  }, virtualManifest);
  const graph = compileRenderGraph(scene, virtualManifest);
  assert.equal(graph.passes.some((pass) => pass.nodeId === "project" && pass.kind === "scene-capture"), true);
});

test("retains an unsupported post-material pass without blocking a verified base node", () => {
  const source = {
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "puppet", image: "models/puppet.json", size: "320 180" }],
  };
  const postMaterialManifest = {
    assets: [{ path: "materials/base.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [{ id: "puppet", puppetPath: "models/puppet.mdl", materials: ["materials/base.json", "materials/workshop/effect.json"], compatibility: "base-layer-only" }],
      materials: [
        { path: "materials/base.json", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }], passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], combos: [] }], referencedByNodes: ["puppet"] },
        { path: "materials/workshop/effect.json", blendMode: "normal", textures: [], shaders: [{ path: "shaders/workshop/effect.frag", source: "package", role: "layer-required" }], passes: [{ index: 0, shader: "workshop/effect", blendMode: "normal", textures: [], combos: ["MASK"], constants: { amount: .5 } }], referencedByNodes: ["puppet"] },
      ],
    },
  } as never;
  const graph = compileRenderGraph(parseSceneIr(source, postMaterialManifest), postMaterialManifest);
  const effectPass = graph.passes.find((pass) => pass.sourceShader === "workshop/effect");
  assert.equal(effectPass?.supported, false);
  assert.equal(effectPass?.blocksNode, false);
  assert.deepEqual(effectPass?.combos, ["MASK"]);
  assert.equal(effectPass?.constants.amount, .5);
  assert.ok(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphPassUnsupported"));
});

test("does not compile a disabled effect dependency as an independent material stage", () => {
  const hiddenEffectManifest = structuredClone(manifest) as any;
  hiddenEffectManifest.dependencies.materials.push({
    path: "materials/effects/tint.json", blendMode: "normal", textures: [],
    shaders: [{ path: "shaders/effects/tint.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/tint", blendMode: "normal", textures: [], combos: [], constants: {} }],
    referencedByNodes: ["base"],
  });
  hiddenEffectManifest.dependencies.effects = [{
    path: "effects/tint/effect.json", framebuffers: [],
    passes: [{ index: 0, material: "materials/effects/tint.json", compose: false, binds: [] }], dependencies: [],
  }];
  hiddenEffectManifest.dependencies.nodes[0].materials.push("materials/effects/tint.json");
  hiddenEffectManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/tint/effect.json", visible: false, passes: [] }];
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/tint/effect.json", visible: false }] }],
  }, hiddenEffectManifest);
  const graph = compileRenderGraph(scene, hiddenEffectManifest);
  assert.equal(graph.passes.some((pass) => pass.sourceShader === "effects/tint"), false);
  assert.equal(graph.passes.find((pass) => pass.nodeId === "base" && pass.kind === "final-composite")?.supported, true);
});

test("maps the allow-listed WaterWaves shader profile to a UV graph adapter", () => {
  const source = {
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "puppet", image: "models/puppet.json", size: "320 180", effects: [{ file: "effects/waterwaves/effect.json" }] }],
  };
  const waterWaveManifest = {
    assets: [{ path: "materials/base.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [{ id: "puppet", puppetPath: "models/puppet.mdl", materials: ["materials/base.json", "materials/effects/waterwaves.json"], compatibility: "base-layer-only", effects: [{ index: 0, file: "effects/waterwaves/effect.json", visible: true, passes: [] }] }],
      materials: [
        { path: "materials/base.json", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }], passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], combos: [] }], referencedByNodes: ["puppet"] },
        { path: "materials/effects/waterwaves.json", blendMode: "normal", textures: [], shaders: [{ path: "shaders/waterwaves.frag", source: "package", role: "layer-required" }], passes: [{ index: 0, shader: "effects/waterwaves", blendMode: "normal", textures: [], combos: [], constants: {} }], referencedByNodes: ["puppet"] },
      ],
      effects: [{ path: "effects/waterwaves/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effects/waterwaves.json", compose: false, binds: [] }], dependencies: [] }],
    },
  } as never;
  const graph = compileRenderGraph(parseSceneIr(source, waterWaveManifest), waterWaveManifest);
  const raster = graph.passes.find((candidate) => candidate.nodeId === "puppet" && candidate.kind === "puppet-raster");
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/waterwaves");
  const base = graph.passes.find((candidate) => candidate.nodeId === "puppet" && candidate.kind === "base-texture");
  const final = graph.passes.find((candidate) => candidate.nodeId === "puppet" && candidate.kind === "final-composite");
  assert.ok(raster?.output);
  assert.equal(pass?.inputs[0], raster?.output);
  assert.equal(pass?.kind, "uv-displacement");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.blocksNode, false);
  // The final graph adapter may need the sparse MDL atlas when an
  // image-domain effect is deferred. It must be a declared input, otherwise
  // target-slot reuse can replace it before final composition.
  assert.equal(final?.baseLayerInput, base?.output);
  assert.ok(final?.inputs.includes(base?.output ?? ""));
  assert.equal(
    graph.resources.find((resource) => resource.id === base?.output)?.allocation?.lastUse,
    graph.passes.findIndex((candidate) => candidate.id === final?.id),
  );
  // Painted waves use the atlas even without an opacity effect. Compile two
  // instances so the second also has to consume the first one's atlas FBO.
  const paintedWave = { file: "effects/waterwaves/effect.json", passes: [{ textures: [null, "masks/hair"] }] };
  const paintedSource = { ...source, objects: [{ ...source.objects[0], effects: [paintedWave, paintedWave] }] };
  const maskedManifest = structuredClone(waterWaveManifest) as any;
  maskedManifest.assets.push({ path: "materials/masks/hair.tex", texture: { width: 160, height: 90, channelLayout: "r", colorSpace: "linear", alphaMode: "none" } });
  maskedManifest.dependencies.nodes[0].effects = [0, 1].map(index => ({
    index, file: paintedWave.file, visible: true, passes: [{ index: 0, textures: [{ path: "materials/masks/hair.tex", slot: "pass0[1]" }] }],
  }));
  const masked = compileRenderGraph(parseSceneIr(paintedSource, maskedManifest), maskedManifest);
  const waves = masked.passes.filter(p => p.kind === "uv-displacement");
  const assembly = masked.passes.find(p => p.kind === "puppet-raster");
  assert.equal(waves.length, 2);
  assert.deepEqual(waves.map(p => p.inputDomain), ["puppet-atlas", "puppet-atlas"]);
  assert.equal(waves[1].inputs[0], waves[0].output);
  assert.equal(assembly?.inputs[0], waves[1].output);
  assert.equal(assembly?.inputDomain, "puppet-atlas");

  // A painted flow field or iris mask alone also selects atlas space for
  // the chain, even when the wave itself carries no mask.
  const motion = parseSceneIr(source, waterWaveManifest);
  const puppet = motion.nodes.find(node => node.id === "puppet");
  assert.ok(puppet?.kind === "image");
  const mask = "materials/masks/hair.tex";
  const fields: typeof puppet.effects = [
    { kind: "water-flow", speed: 1, feather: 1, phaseScale: 1, strength: 1, flowTextureId: mask, phaseTextureId: "phase.tex" },
    { kind: "iris", profile: "standard", speed: 1, roughness: 1, noiseAmount: 0, scale: [1, 1], phase: 0, maskTextureId: mask },
  ];
  for (const field of fields) {
    puppet.effects = [field];
    const chain = compileRenderGraph(motion, waterWaveManifest);
    const wave = chain.passes.find(p => p.kind === "uv-displacement");
    assert.equal(wave?.inputDomain, "puppet-atlas", field.kind);
    assert.equal(chain.passes.find(p => p.kind === "puppet-raster")?.inputs[0], wave?.output, field.kind);
  }
});

test("rasterizes a Puppet attachment even when it has no effect dependency", () => {
  const source = {
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "eye", image: "models/eye.json", size: "80 40" }],
  };
  const attachmentManifest = {
    assets: [{ path: "materials/eye.tex", texture: { width: 80, height: 40, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [{ id: "eye", puppetPath: "models/eye.mdl", materials: ["materials/eye.json"], compatibility: "base-layer-only", effects: [] }],
      materials: [{ path: "materials/eye.json", blendMode: "translucent", textures: [{ path: "materials/eye.tex", slot: "pass0[0]" }], shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }], passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/eye.tex", slot: "pass0[0]" }], combos: [] }], referencedByNodes: ["eye"] }],
      effects: [],
    },
  } as never;
  const graph = compileRenderGraph(parseSceneIr(source, attachmentManifest), attachmentManifest);
  const raster = graph.passes.find((pass) => pass.nodeId === "eye" && pass.kind === "puppet-raster");
  const final = graph.passes.find((pass) => pass.nodeId === "eye" && pass.kind === "final-composite");
  assert.ok(raster?.output);
  assert.equal(final?.inputs[0], raster?.output);
});

test("a painted Puppet opacity mask executes in atlas space before mesh parts overlap", () => {
  const maskedManifest = structuredClone(manifest) as any;
  const effectFile = "effects/opacity/effect.json";
  const materialPath = "materials/effects/opacity.json";
  maskedManifest.dependencies.nodes[0].puppetPath = "models/puppet.mdl";
  maskedManifest.dependencies.nodes[0].effects = [{ index: 0, file: effectFile, passes: [] }];
  maskedManifest.assets.push({ path: "materials/masks/opacity.tex", texture: { width: 160, height: 90, channelLayout: "r", colorSpace: "linear", alphaMode: "none" } });
  maskedManifest.dependencies.materials.push({
    path: materialPath, textures: [], referencedByNodes: ["base"],
    passes: [{ index: 0, shader: "effects/opacity", textures: [{ path: "materials/masks/opacity.tex", slot: "pass0[1]" }], combos: { MASK: 1 }, constants: { alpha: 1 } }],
    shaders: [{ path: "shaders/effects/opacity.frag", source: "package", role: "effect" }],
  });
  maskedManifest.dependencies.effects = [{ path: effectFile, framebuffers: [], dependencies: [],
    passes: [{ index: 0, material: materialPath, compose: false, binds: [] }] }];
  const scene = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{
    id: "base", image: "models/base.json", size: "320 180",
    effects: [{ file: effectFile, passes: [{ textures: [null, "masks/opacity"], combos: { MASK: 1 } }] }],
  }] }, maskedManifest);
  const graph = compileRenderGraph(scene, maskedManifest);
  const effect = graph.passes.find((pass) => pass.kind === "opacity-effect");
  const raster = graph.passes.find((pass) => pass.kind === "puppet-raster");
  const final = graph.passes.find((pass) => pass.kind === "final-composite");
  assert.ok(effect?.output);
  assert.equal(effect.inputDomain, "puppet-atlas");
  assert.equal(raster?.inputDomain, "puppet-atlas");
  assert.equal(raster?.inputs[0], effect.output);
  assert.equal(final?.inputs[0], raster?.output);
  assert.equal(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphInputMissing"), false);
});

test("preserves TEX logical/storage UV scale and releases only the exact Iris interface", () => {
  const irisManifest = structuredClone(manifest) as any;
  irisManifest.assets.push({
    path: "materials/masks/iris.tex",
    texture: { width: 40, height: 30, storageWidth: 64, storageHeight: 32, channelLayout: "r", colorSpace: "linear", alphaMode: "none" },
  });
  irisManifest.dependencies.materials.push({
    path: "materials/effects/iris.json", blendMode: "normal",
    textures: [{ path: "materials/masks/iris.tex", slot: "g_Texture1" }],
    shaders: [{ path: "shaders/effects/iris.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/iris", blendMode: "normal", textures: [{ path: "materials/masks/iris.tex", slot: "g_Texture1" }], combos: {}, constants: { speed: .6, rough: .3, noiseamount: .5, scale: ".9 .7", phase: 0 } }],
    referencedByNodes: ["base"],
  });
  irisManifest.dependencies.effects = [{
    path: "effects/iris/effect.json", framebuffers: [],
    passes: [{ index: 0, material: "materials/effects/iris.json", compose: false, binds: [] }], dependencies: [],
  }];
  irisManifest.dependencies.nodes[0].materials.push("materials/effects/iris.json");
  irisManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/iris/effect.json", visible: true, passes: [] }];
  const source = {
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/iris/effect.json", passes: [{ constantshadervalues: { speed: .6, rough: .3, noiseamount: .5, scale: ".9 .7", phase: 0 }, textures: [null, "masks/iris"] }] }] }],
  };
  const graph = compileRenderGraph(parseSceneIr(source, irisManifest), irisManifest);
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/iris");
  assert.equal(pass?.kind, "iris");
  assert.equal(pass?.supported, true);
  assert.deepEqual(pass?.samplers[0]?.uvScale, [40 / 64, 30 / 32]);

  const unsafeManifest = structuredClone(irisManifest) as any;
  delete unsafeManifest.dependencies.materials.find((material: any) => material.path === "materials/effects/iris.json").passes[0].constants.phase;
  const unsafe = compileRenderGraph(parseSceneIr(source, unsafeManifest), unsafeManifest);
  assert.equal(unsafe.passes.find((candidate) => candidate.sourceShader === "effects/iris")?.supported, false);
});

test("releases the non-perspective non-specular WaterRipple profile", () => {
  const rippleManifest = structuredClone(manifest) as any;
  rippleManifest.assets.push(
    { path: "materials/masks/ripple.tex", texture: { width: 32, height: 24, storageWidth: 64, storageHeight: 32, channelLayout: "r", colorSpace: "linear", alphaMode: "none" } },
    { path: "materials/effects/ripple-normal.tex", texture: { width: 48, height: 28, storageWidth: 64, storageHeight: 32, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "embedded" } },
  );
  rippleManifest.dependencies.materials.push({
    path: "materials/effects/ripple.json", blendMode: "normal",
    textures: [{ path: "materials/masks/ripple.tex", slot: "g_Texture1" }, { path: "materials/effects/ripple-normal.tex", slot: "g_Texture2" }],
    shaders: [{ path: "shaders/effects/waterripple.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/waterripple", blendMode: "normal", textures: [{ path: "materials/masks/ripple.tex", slot: "g_Texture1" }, { path: "materials/effects/ripple-normal.tex", slot: "g_Texture2" }], combos: {}, constants: { animationspeed: .15, scale: 1, scrollspeed: 0, scrolldirection: 0, ratio: 1, ripplestrength: .1 } }],
    referencedByNodes: ["base"],
  });
  rippleManifest.dependencies.effects = [{ path: "effects/waterripple/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effects/ripple.json", compose: false, binds: [] }], dependencies: [] }];
  rippleManifest.dependencies.nodes[0].materials.push("materials/effects/ripple.json");
  rippleManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/waterripple/effect.json", visible: true, passes: [] }];
  const source = { general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/waterripple/effect.json", passes: [{ constantshadervalues: { animationspeed: .15, scale: 1, scrollspeed: 0, scrolldirection: 0, ratio: 1, ripplestrength: .1 }, textures: [null, "masks/ripple", "effects/ripple-normal"] }] }] }] };
  const graph = compileRenderGraph(parseSceneIr(source, rippleManifest), rippleManifest);
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/waterripple");
  assert.equal(pass?.kind, "water-ripple");
  assert.equal(pass?.supported, true);
  assert.deepEqual(pass?.samplers[1]?.uvScale, [48 / 64, 28 / 32]);
});

test("routes the exact dynamic Opacity pass and its padded mask through the graph", () => {
  const opacityManifest = structuredClone(manifest) as any;
  opacityManifest.assets.push({ path: "materials/masks/opacity.tex", texture: { width: 24, height: 20, storageWidth: 32, storageHeight: 32, channelLayout: "r", colorSpace: "linear", alphaMode: "none" } });
  opacityManifest.dependencies.materials.push({
    path: "materials/effects/opacity.json", blendMode: "normal",
    textures: [{ path: "materials/masks/opacity.tex", slot: "g_Texture1" }],
    shaders: [{ path: "shaders/effects/opacity.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/opacity", blendMode: "normal", textures: [{ path: "materials/masks/opacity.tex", slot: "g_Texture1" }], combos: { MASK: 1 }, constants: { alpha: { value: .4, script: "export function update(value) { return value; }" } } }],
    referencedByNodes: ["base"],
  });
  opacityManifest.dependencies.effects = [{ path: "effects/opacity/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effects/opacity.json", compose: false, binds: [] }], dependencies: [] }];
  opacityManifest.dependencies.nodes[0].materials.push("materials/effects/opacity.json");
  opacityManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/opacity/effect.json", visible: true, passes: [] }];
  const alpha = { value: .4, script: "export function update(value) { return value; }" };
  const source = { general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/opacity/effect.json", passes: [{ combos: { MASK: 1 }, constantshadervalues: { alpha }, textures: [null, "masks/opacity"] }] }] }] };
  const scene = parseSceneIr(source, opacityManifest);
  const node = scene.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(node.effects[0]?.kind, "opacity-mask");
  assert.equal(node.effects[0]?.scriptBindings?.[0]?.targetProperty, "alpha");
  const graph = compileRenderGraph(scene, opacityManifest);
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/opacity");
  assert.equal(pass?.kind, "opacity-effect");
  assert.equal(pass?.supported, true);
  assert.deepEqual(pass?.samplers[0]?.uvScale, [24 / 32, 20 / 32]);
});

test("keeps a cropped autosized attachment node-local through opacity and mask before final placement", () => {
  assert.deepEqual(
    wpeAutosizeUvWindow([349, 204], [384, 256], [384, 256], true),
    { scale: [349 / 384, 204 / 256], offset: [0, 1 - 204 / 256] },
    "the Three UV transform is the top-left window seen in native event 188",
  );
  const attachmentManifest = {
    assets: [
      { path: "materials/eye.tex", texture: { width: 384, height: 256, storageWidth: 384, storageHeight: 256, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } },
      { path: "materials/masks/eye-opacity.tex", texture: { width: 349, height: 204, storageWidth: 349, storageHeight: 204, channelLayout: "r", colorSpace: "data", alphaMode: "none" } },
    ],
    dependencies: {
      nodes: [{
        id: "eye",
        cropOffset: [143.5, 370],
        model: { kind: "texture-model", source: "package", material: "materials/eye.json", solidLayer: false, fullscreen: false, passthrough: false, autosize: true, noPadding: false },
        materials: ["materials/eye.json", "materials/effects/opacity.json"],
        effects: [{ index: 0, file: "effects/opacity/effect.json", visible: true, passes: [] }],
        compatibility: "base-layer-only",
      }],
      materials: [
        {
          path: "materials/eye.json", blendMode: "translucent", textures: [{ path: "materials/eye.tex", slot: "pass0[0]" }],
          shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }],
          passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/eye.tex", slot: "pass0[0]" }], combos: {}, constants: {} }],
          referencedByNodes: ["eye"],
        },
        {
          path: "materials/effects/opacity.json", blendMode: "normal", textures: [{ path: "materials/masks/eye-opacity.tex", slot: "g_Texture1" }],
          shaders: [{ path: "shaders/effects/opacity.frag", source: "package", role: "effect" }],
          passes: [{ index: 0, shader: "effects/opacity", blendMode: "normal", textures: [{ path: "materials/masks/eye-opacity.tex", slot: "g_Texture1" }], combos: { MASK: 1 }, constants: { alpha: 1 } }],
          referencedByNodes: ["eye"],
        },
      ],
      effects: [{
        path: "effects/opacity/effect.json", framebuffers: [],
        passes: [{ index: 0, material: "materials/effects/opacity.json", compose: false, binds: [] }], dependencies: [],
      }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 5010, height: 2206 } },
    objects: [
      { id: "head-details", parent: "body", attachment: "头", origin: "130 -443.156 0" },
      { id: "eye", parent: "head-details", image: "models/eye.json", origin: "269.04883 395.62219 0", size: "349 204", effects: [{ file: "effects/opacity/effect.json", passes: [{ textures: [null, "masks/eye-opacity"] }] }] },
    ],
  }, attachmentManifest);
  const group = scene.nodes.find((node) => node.id === "head-details");
  const eye = scene.nodes.find((node) => node.id === "eye");
  assert.equal(group?.kind === "group" ? group.puppetAttachment : undefined, "头");
  assert.equal(eye?.kind, "image");
  if (eye?.kind !== "image") return;
  assert.deepEqual(eye.modelCropOffset, [143.5, 370]);
  assert.equal(eye.modelAutosize, true);
  assert.deepEqual(eye.size, [349, 204], "autosize output is already represented by the authored cropped node size");
  assert.deepEqual(eye.position.kind === "constant" ? eye.position.value : undefined, [269.04883, 395.62219, 0]);

  const graph = compileRenderGraph(scene, attachmentManifest);
  const base = graph.passes.find((pass) => pass.nodeId === "eye" && pass.kind === "base-texture");
  const opacity = graph.passes.find((pass) => pass.nodeId === "eye" && pass.sourceShader === "effects/opacity");
  const final = graph.passes.find((pass) => pass.nodeId === "eye" && pass.kind === "final-composite");
  assert.ok(base?.output && opacity?.output);
  assert.equal(baseTextureNeedsNodeLocalRaster(graph, base.output, "eye"), true);
  assert.deepEqual(
    base.samplers.find((sampler) => sampler.name === "g_Texture0")?.uvScale,
    [349 / 384, 204 / 256],
    "native event 188 crops the autosized node window instead of stretching all 384x256 texels into 349x204",
  );
  assert.deepEqual(graph.resources.find((resource) => resource.id === base.output)?.width, 349);
  assert.deepEqual(graph.resources.find((resource) => resource.id === base.output)?.height, 204);
  assert.equal(opacity.kind, "opacity-effect");
  assert.equal(opacity.samplers.find((sampler) => sampler.textureId === "materials/masks/eye-opacity.tex")?.name, "g_Texture1");
  assert.equal(final?.inputs[0], opacity.output, "the final draw uses the processed node-local texture");
  assert.equal(graph.passes.some((pass) => pass.nodeId === "eye" && pass.kind === "puppet-raster"), false, "the attachment relation does not turn an ordinary eye raster into a Puppet mesh");
});

test("recovers a compiled autosize window when an effect fallback exposes identity runtime UVs", () => {
  assert.deepEqual(
    resolveWpeBaseTextureUvWindow([1, 1], [0, 0], [3840 / 4096, 2160 / 4096]),
    {
      scale: [3840 / 4096, 2160 / 4096],
      offset: [0, 1 - 2160 / 4096],
    },
  );
  assert.deepEqual(
    resolveWpeBaseTextureUvWindow([0.25, 0.5], [0.5, 0.25], [0.9, 0.8]),
    { scale: [0.25, 0.5], offset: [0.5, 0.25] },
    "sequence/scroll runtime UVs take precedence over the static autosize declaration",
  );
});

test("routes only the verified Spin permutation through the unified graph", () => {
  const spinManifest = structuredClone(manifest) as any;
  spinManifest.dependencies.materials.push({
    path: "materials/effects/spin.json", blendMode: "normal", textures: [],
    shaders: [{ path: "shaders/effects/spin.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/spin", blendMode: "normal", textures: [], combos: { ELLIPTICAL: 1, REPEAT: 1, NOISE: 0 }, constants: { speed: .25, center: ".4 .6", ratio: 1.5, angle: .2, phase: .1, size: .8, feather: .02 } }],
    referencedByNodes: ["base"],
  });
  spinManifest.dependencies.effects = [{ path: "effects/spin/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effects/spin.json", compose: false, binds: [] }], dependencies: [] }];
  spinManifest.dependencies.nodes[0].materials.push("materials/effects/spin.json");
  spinManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/spin/effect.json", visible: true, passes: [] }];
  const source = { general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/spin/effect.json", passes: [{ combos: { ELLIPTICAL: 1, REPEAT: 1, NOISE: 0 }, constantshadervalues: { speed: .25, center: ".4 .6", ratio: 1.5, angle: .2, phase: .1, size: .8, feather: .02 } }] }] }] };
  const scene = parseSceneIr(source, spinManifest);
  const node = scene.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects[0], { kind: "spin", speed: .25, center: [.4, .6], ratio: 1.5, axis: .2, phase: .1, size: .8, feather: .02, elliptical: true, repeat: true });
  const graph = compileRenderGraph(scene, spinManifest);
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/spin");
  assert.equal(pass?.kind, "spin");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.executionMode, "executor");

  const unsafeManifest = structuredClone(spinManifest) as any;
  unsafeManifest.dependencies.materials.find((material: any) => material.path === "materials/effects/spin.json").passes[0].combos.NOISE = 1;
  const unsafe = compileRenderGraph(parseSceneIr(source, unsafeManifest), unsafeManifest);
  assert.equal(unsafe.passes.find((candidate) => candidate.sourceShader === "effects/spin")?.supported, false);
});

test("routes the exact dynamic Fisheye pass through the unified graph", () => {
  const fisheyeManifest = structuredClone(manifest) as any;
  fisheyeManifest.dependencies.materials.push({
    path: "materials/effects/fisheye.json", blendMode: "normal", textures: [],
    shaders: [{ path: "shaders/effects/fisheye.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/fisheye", blendMode: "normal", textures: [], combos: { BACKGROUND: 1 }, constants: { size: 1.5, distortion: { value: .45, script: "export function update(value) { return value; }" }, center: ".45 .55" } }],
    referencedByNodes: ["base"],
  });
  fisheyeManifest.dependencies.effects = [{ path: "effects/fisheye/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effects/fisheye.json", compose: false, binds: [] }], dependencies: [] }];
  fisheyeManifest.dependencies.nodes[0].materials.push("materials/effects/fisheye.json");
  fisheyeManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/fisheye/effect.json", visible: true, passes: [] }];
  const distortion = { value: .45, script: "export function update(value) { return value; }" };
  const source = { general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/fisheye/effect.json", passes: [{ combos: { BACKGROUND: 1 }, constantshadervalues: { size: 1.5, distortion, center: ".45 .55" } }] }] }] };
  const scene = parseSceneIr(source, fisheyeManifest);
  const node = scene.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(node.effects[0]?.kind, "fisheye");
  assert.equal(node.effects[0]?.scriptBindings?.[0]?.targetProperty, "distortion");
  const pass = compileRenderGraph(scene, fisheyeManifest).passes.find((candidate) => candidate.sourceShader === "effects/fisheye");
  assert.equal(pass?.kind, "fisheye");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.executionMode, "executor");
});

test("routes the verified local Shake permutation through the unified graph", () => {
  const shakeManifest = structuredClone(manifest) as any;
  shakeManifest.assets.push({ path: "materials/masks/shake-flow.tex", texture: { width: 64, height: 64, channelLayout: "rg", colorSpace: "linear", alphaMode: "straight" } });
  shakeManifest.dependencies.materials.push({
    path: "materials/effects/shake.json", blendMode: "normal",
    textures: [{ path: "materials/masks/shake-flow.tex", slot: "g_Texture1" }],
    shaders: [{ path: "shaders/effects/shake.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/shake", blendMode: "normal", textures: [{ path: "materials/masks/shake-flow.tex", slot: "g_Texture1" }], combos: { AUDIOPROCESSING: 0, NOISE: 0, TIMEOFFSET: 0, DIRECTION: 1 }, constants: { speed: 2, strength: .1, friction: "1 1", bounds: "0 1" } }],
    referencedByNodes: ["base"],
  });
  shakeManifest.dependencies.effects = [{
    path: "effects/shake/effect.json", framebuffers: [],
    passes: [{ index: 0, material: "materials/effects/shake.json", compose: false, binds: [] }], dependencies: [],
  }];
  shakeManifest.dependencies.nodes[0].materials.push("materials/effects/shake.json");
  shakeManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/shake/effect.json", visible: true, passes: [{ index: 0, combos: { AUDIOPROCESSING: 0, NOISE: 0, TIMEOFFSET: 0, DIRECTION: 1 }, textures: [{ path: "materials/masks/shake-flow.tex", slot: "g_Texture1" }] }] }];
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{
      file: "effects/shake/effect.json",
      passes: [{ combos: { AUDIOPROCESSING: 0, NOISE: 0, TIMEOFFSET: 0, DIRECTION: 1 }, constantshadervalues: { speed: 2, strength: .1, friction: "1 1", bounds: "0 1" }, textures: [null, "masks/shake-flow"] }],
    }] }],
  }, shakeManifest);
  const graph = compileRenderGraph(scene, shakeManifest);
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/shake");
  assert.equal(pass?.kind, "shake");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.executionMode, "executor");
  assert.equal(pass?.samplers[0]?.colorSpace, "data");
  assert.equal(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphEffectPassUnsupported"), false);
});

test("routes only the standard Scroll shader profile through the graph", () => {
  const scrollManifest = structuredClone(manifest) as any;
  scrollManifest.dependencies.materials.push({
    path: "materials/effects/scroll.json", blendMode: "normal", textures: [],
    shaders: [{ path: "shaders/effects/scroll.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/scroll", blendMode: "normal", textures: [], combos: {}, constants: { speedx: .2, speedy: -.1, repeat: "2 3" } }],
    referencedByNodes: ["base"],
  });
  scrollManifest.dependencies.effects = [{
    path: "effects/scroll/effect.json", framebuffers: [],
    passes: [{ index: 0, material: "materials/effects/scroll.json", compose: false, binds: [] }], dependencies: [],
  }];
  scrollManifest.dependencies.nodes[0].materials.push("materials/effects/scroll.json");
  scrollManifest.dependencies.nodes[0].effects = [{ index: 0, file: "effects/scroll/effect.json", visible: true, passes: [] }];
  const source = {
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/scroll/effect.json", passes: [{ constantshadervalues: { speedx: .2, speedy: -.1, repeat: "2 3" } }] }] }],
  };
  const graph = compileRenderGraph(parseSceneIr(source, scrollManifest), scrollManifest);
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/scroll");
  assert.equal(pass?.kind, "scroll");
  assert.equal(pass?.supported, true);

  const unsafeManifest = structuredClone(scrollManifest) as any;
  unsafeManifest.dependencies.materials.find((material: any) => material.path === "materials/effects/scroll.json").passes[0].combos = { UNKNOWN_MODE: 1 };
  const unsafe = compileRenderGraph(parseSceneIr(source, unsafeManifest), unsafeManifest);
  assert.equal(unsafe.passes.find((candidate) => candidate.sourceShader === "effects/scroll")?.supported, false);
});

test("retains the strict multi-stage-wave mask contract as an executable graph pass", () => {
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{
      file: "not-used-for-dispatch.json",
      passes: [{ combos: { FEATHER: 0, GLOBAL_ROTATION: 1, TIMEOFFSET: 0 }, textures: [null, "masks/wave"], constantshadervalues: {
        center1: "0 0", center2: "1 1", size1: 0.2, size2: 0.4, speed: 6, scale: 8, exponent: 1, strength: 0.2, directionOffset: 0,
      } }],
    }] }],
  }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  const pass = graph.passes.find((candidate) => candidate.kind === "multi-stage-wave");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.samplers[0]?.textureId, "materials/masks/wave.tex");
  assert.equal(pass?.samplers[0]?.colorSpace, "data");
});

test("retains every isolated material pass for inspection without executing an arbitrary sampler", () => {
  const unsupportedManifest = {
    ...manifest,
    dependencies: {
      nodes: [{ id: "unsafe", materials: ["materials/unsafe.json"], compatibility: "base-layer-only" }],
      materials: [{ path: "materials/unsafe.json", blendMode: "normal", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], shaders: [{ path: "custom.frag", source: "package", role: "layer-required" }], passes: [
        { index: 0, shader: "custom", blendMode: "normal", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], combos: [], constants: { threshold: 0.2 }, clear: [0, 0, 0, 0], target: "_rt_a", colorSpace: "linear" },
        { index: 1, shader: "custom2", blendMode: "additive", textures: [{ path: "materials/base.tex", slot: "pass1[0]" }], combos: ["bloom"], constants: {}, clear: false, input: "_rt_a", target: "_rt_b", colorSpace: "srgb" },
      ], referencedByNodes: ["unsafe"] }],
    },
  } as never;
  const scene = parseSceneIr({ objects: [{ id: "unsafe", image: "models/unsafe.json", size: "320 180" }] }, unsupportedManifest);
  const graph = compileRenderGraph(scene, unsupportedManifest);
  const isolated = graph.passes.filter((pass) => pass.kind === "unsupported");
  assert.equal(isolated.length, 2);
  assert.equal(isolated[1]?.constants.threshold, undefined);
  assert.equal(isolated[0]?.target, "_rt_a");
  assert.equal(isolated[0]?.sourceMaterialPath, "materials/unsafe.json");
  assert.equal(isolated[1]?.input, "_rt_a");
  assert.ok(graph.resources.some((resource) => resource.kind === "target" && resource.allocation));
  assert.ok(graph.diagnostics.some((item) => item.code === "RenderGraphNodeIsolated"));
});

test("only supported flat alpha effects request display-space source-over", () => {
  function compile(name: string, combos: Record<string, number>, options: { mode?: number; visible?: boolean; additive?: boolean } = {}) {
    const data = structuredClone(manifest) as any;
    const file = `effects/${name}/effect.json`;
    const shader = `effects/${name}`;
    const material = `materials/${shader}.json`;
    data.dependencies.materials.push({
      path: material, textures: [], referencedByNodes: ["base"],
      shaders: ["vert", "frag"].map(ext => ({ path: `shaders/${shader}.${ext}`, source: "package", role: "effect" })),
      passes: [{ index: 0, shader, textures: [], combos, constants: { alpha: 0.5 } }],
    });
    data.dependencies.nodes[0].effects = [{ index: 0, file, visible: options.visible ?? true, passes: [] }];
    data.dependencies.effects = [{ path: file, framebuffers: [], dependencies: [],
      passes: [{ index: 0, material, compose: false, binds: [] }] }];
    const scene = parseSceneIr({ objects: [{ id: "base", image: "models/base.json", size: "320 180",
      colorBlendMode: options.mode, effects: [{ file, passes: [{ combos }] }] }] }, data);
    const node = scene.nodes[0];
    assert.ok(node.kind === "image");
    if (options.additive) node.blendMode = "additive";
    const graph = compileRenderGraph(scene, data);
    return graph.passes.find(p => p.kind === "color-blend");
  }
  assert.equal(compile("opacity", {})?.colorBlendMode, 0);
  assert.equal(compile("pulse", { PULSEALPHA: 1, PULSECOLOR: 0 })?.colorBlendMode, 0);
  assert.equal(compile("pulse", { PULSEALPHA: 0 }), undefined);
  assert.equal(compile("opacity", {}, { visible: false }), undefined);
  assert.equal(compile("opacity", {}, { additive: true }), undefined);
  assert.equal(compile("pulse", { PULSEALPHA: 1 }, { mode: 2 })?.colorBlendMode, 2);
});

test("models image colorBlendMode as an explicit framebuffer pass instead of source-over", () => {
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", colorBlendMode: 31 }],
  }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  const pass = graph.passes.find((candidate) => candidate.kind === "color-blend");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.colorBlendMode, 31);
  assert.equal(pass?.sourceShader, "genericimage2/effectpassthrough");
  assert.equal(pass?.inputs[1], "scene:color:0");
  assert.equal(pass?.output, "scene:color:1");
  assert.equal(pass?.feedback, "ping-pong");
  assert.ok(graph.diagnostics.some((item) => item.code === "RenderGraphColorBlendMapped"));
});

test("executes only verified image color blend equations with SceneColor ping-pong", () => {
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", colorBlendMode: 2 }],
  }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  const pass = graph.passes.find((candidate) => candidate.kind === "color-blend");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.blocksNode, false);
  assert.equal(pass?.feedback, "ping-pong");
  assert.ok(graph.diagnostics.some((item) => item.code === "RenderGraphColorBlendMapped"));
});

test("an unsupported image blend drops only its node and preserves SceneColor for following layers", () => {
  const twoNodeManifest = {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      nodes: [
        ...manifest.dependencies.nodes,
        { id: "top", materials: ["materials/base.json"], compatibility: "fully-supported" },
      ],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "base", image: "models/base.json", size: "320 180", colorBlendMode: 33 },
      { id: "top", image: "models/base.json", size: "320 180" },
    ],
  }, twoNodeManifest);
  const graph = compileRenderGraph(scene, twoNodeManifest);
  const unsupportedBlend = graph.passes.find((pass) => pass.id === "pass:base:color-blend");
  const followingComposite = graph.passes.find((pass) => pass.id === "pass:top:final");
  assert.equal(unsupportedBlend?.supported, false);
  assert.equal(followingComposite?.supported, true);
  assert.equal(followingComposite?.inputs[1], "scene:color:0");
});

test("versions scene output for deterministic compositing instead of multiple writers", () => {
  const twoNodeManifest = {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      nodes: [
        ...manifest.dependencies.nodes,
        { id: "top", materials: ["materials/base.json"], compatibility: "fully-supported" },
      ],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "base", image: "models/base.json", size: "320 180" },
      { id: "top", image: "models/base.json", size: "160 90" },
    ],
  }, twoNodeManifest);
  const graph = compileRenderGraph(scene, twoNodeManifest);
  const finals = graph.passes.filter((pass) => pass.kind === "final-composite");
  assert.deepEqual(finals.map((pass) => pass.output), ["scene:color:1", "scene:color:2"]);
  assert.deepEqual(finals.map((pass) => pass.inputs[1]), ["scene:color:0", "scene:color:1"]);
  assert.ok(graph.passes.find((pass) => pass.id === "pass:scene:clear"));
});

test("preserves copybackground false as a transparent effect canvas", () => {
  const virtualManifest = {
    assets: [],
    dependencies: {
      materials: [],
      nodes: [{ id: "overlay", model: { kind: "scene-composite", source: "builtin", solidLayer: false, fullscreen: false, passthrough: true, autosize: false, noPadding: false }, materials: [], shaders: [], effects: [], compatibility: "fully-supported" }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "overlay", image: "models/util/composelayer.json", size: "160 90", origin: "160 90 0", copybackground: false }],
  }, virtualManifest);
  const graph = compileRenderGraph(scene, virtualManifest);
  const capture = graph.passes.find((pass) => pass.nodeId === "overlay" && pass.kind === "scene-capture");
  assert.deepEqual(capture?.inputs, []);
  assert.deepEqual(capture?.samplers, []);
  assert.equal(capture?.constants.copyBackground, false);
});

test("initialises linear SceneColor from the authored display clear colour", () => {
  const scene = parseSceneIr({
    general: {
      orthogonalprojection: { width: 320, height: 180 },
      clearcolor: { user: "schemeColor", value: "0 0 0" },
      clearenabled: true,
    },
    objects: [{ id: "base", image: "models/base.json", size: "320 180" }],
  }, manifest, {}, {
    schemeColor: { type: "color", value: "0.5 0.125 0.25" },
  });
  const graph = compileRenderGraph(scene, manifest);
  const clear = graph.passes.find((pass) => pass.id === "pass:scene:clear");
  assert.deepEqual(clear?.clear, [0.21404114048223255, 0.014349874706802563, 0.05087608817155679, 1]);
});

test("keeps an explicitly disabled scene clear transparent", () => {
  const scene = parseSceneIr({
    general: {
      orthogonalprojection: { width: 320, height: 180 },
      clearcolor: "0.5 0.125 0.25",
      clearenabled: false,
    },
    objects: [{ id: "base", image: "models/base.json", size: "320 180" }],
  }, manifest);
  const graph = compileRenderGraph(scene, manifest);
  const clear = graph.passes.find((pass) => pass.id === "pass:scene:clear");
  assert.deepEqual(clear?.clear, [0.21404114048223255, 0.014349874706802563, 0.05087608817155679, 0]);
});

test("compiles authored effect FBO routing with immutable previous and versioned targets", () => {
  const effectMaterials = ["downsample", "gaussian-x", "gaussian-y", "combine"].map((name) => ({
    path: `materials/effects/${name}.json`,
    blendMode: "disabled",
    textures: [],
    shaders: [{ path: `shaders/effects/${name}.frag`, source: "package", role: "effect" }],
    passes: [{ index: 0, shader: `effects/${name}`, blendMode: "disabled", textures: [], combos: { KERNEL: name.startsWith("gaussian") ? 1 : 0 }, constants: {} }],
    referencedByNodes: ["base"],
  }));
  const effectManifest = {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      materials: [...manifest.dependencies.materials, ...effectMaterials],
      effects: [{
        path: "effects/localcontrast/effect.json",
        framebuffers: [
          { name: "_rt_QuarterCompoBuffer1", scale: 4, format: "rgba8888" },
          { name: "_rt_QuarterCompoBuffer2", scale: 4, format: "rgba8888" },
        ],
        passes: [
          { index: 0, material: "materials/effects/downsample.json", target: "_rt_QuarterCompoBuffer1", compose: false, binds: [{ index: 0, name: "previous" }] },
          { index: 1, material: "materials/effects/gaussian-x.json", target: "_rt_QuarterCompoBuffer2", compose: false, binds: [{ index: 0, name: "_rt_QuarterCompoBuffer1" }] },
          { index: 2, material: "materials/effects/gaussian-y.json", target: "_rt_QuarterCompoBuffer1", compose: false, binds: [{ index: 0, name: "_rt_QuarterCompoBuffer2" }] },
          { index: 3, material: "materials/effects/combine.json", compose: false, binds: [{ index: 0, name: "_rt_QuarterCompoBuffer1" }, { index: 2, name: "previous" }] },
        ],
        dependencies: [],
      }],
      nodes: [{
        ...manifest.dependencies.nodes[0],
        materials: ["materials/base.json", ...effectMaterials.map((material) => material.path)],
        effects: [{ index: 0, file: "effects/localcontrast/effect.json", passes: [{ index: 3, combos: { SHARPEN: 1 }, constants: { amount: 0.6 }, textures: [], userTextures: [] }] }],
      }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/localcontrast/effect.json" }] }],
  }, effectManifest);
  const graph = compileRenderGraph(scene, effectManifest);
  const authored = graph.passes.filter((pass) => pass.sourceEffectPath === "effects/localcontrast/effect.json");
  assert.equal(graph.schemaVersion, 2);
  assert.equal(authored.length, 4);
  assert.equal(authored[0]?.binds?.[0]?.resourceId, authored[0]?.originalEffectInput);
  assert.equal(authored[3]?.binds?.[1]?.resourceId, authored[3]?.originalEffectInput);
  assert.notEqual(authored[3]?.binds?.[0]?.resourceId, authored[3]?.originalEffectInput);
  assert.equal((authored[3]?.combos as Record<string, unknown>).SHARPEN, 1);
  assert.equal(authored[3]?.constants.amount, 0.6);
  const quarterTargets = graph.resources.filter((resource) => resource.logicalName?.startsWith("_rt_Quarter"));
  assert.ok(quarterTargets.length >= 3);
  assert.ok(quarterTargets.every((resource) => resource.width === 80 && resource.height === 45));
  assert.deepEqual(
    graph.resources.filter((resource) => resource.logicalName === "_rt_QuarterCompoBuffer1").map((resource) => resource.version),
    [1, 2],
  );
  assert.equal(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphInputMissing"), false);
});

test("maps an authored unique framebuffer read-before-write to persistent SSA resources", () => {
  const effectMaterials = ["accumulation", "combine"].map((name) => ({
    path: `materials/effects/history-${name}.json`,
    blendMode: "normal",
    textures: [],
    shaders: [
      { path: `shaders/effects/history-${name}.vert`, source: "package", role: "ignorable-effect" },
      { path: `shaders/effects/history-${name}.frag`, source: "package", role: "ignorable-effect" },
    ],
    passes: [{ index: 0, shader: `effects/history-${name}`, blendMode: "normal", textures: [], combos: {}, constants: {} }],
    referencedByNodes: ["base"],
  }));
  const effectManifest = {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      materials: [...manifest.dependencies.materials, ...effectMaterials],
      effects: [{
        path: "effects/history/effect.json",
        framebuffers: [
          { name: "_history", scale: 1, format: "rgba8888", unique: true },
          { name: "_current", scale: 1, format: "rgba8888" },
        ],
        passes: [
          {
            index: 0,
            material: "materials/effects/history-accumulation.json",
            target: "_current",
            compose: false,
            binds: [{ index: 0, name: "previous" }, { index: 1, name: "_history" }],
          },
          { index: 1, command: "copy", source: "_current", target: "_history", compose: false, binds: [] },
          {
            index: 2,
            material: "materials/effects/history-combine.json",
            compose: false,
            binds: [{ index: 0, name: "_current" }],
          },
        ],
        dependencies: [],
      }],
      nodes: [{
        ...manifest.dependencies.nodes[0],
        materials: ["materials/base.json", ...effectMaterials.map((material) => material.path)],
        effects: [{ index: 0, file: "effects/history/effect.json", passes: [] }],
      }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180" }],
  }, effectManifest);
  const graph = compileRenderGraph(scene, effectManifest);
  const history = graph.resources.filter((resource) => resource.logicalName === "_history");
  assert.deepEqual(history.map((resource) => resource.version), [0, 1]);
  assert.deepEqual(history.map((resource) => resource.kind), ["external-texture", "target"]);
  assert.equal(history[0]?.persistenceKey, "base:0:_history");
  assert.equal(history[1]?.persistenceKey, history[0]?.persistenceKey);
  assert.equal(history[0]?.allocation, undefined);
  assert.equal(history[1]?.allocation, undefined, "persistent history must never alias a transient render-target slot");
  const accumulation = graph.passes.find((pass) => pass.effectPassIndex === 0);
  const copy = graph.passes.find((pass) => pass.effectPassIndex === 1);
  assert.equal(accumulation?.binds?.[1]?.resourceId, history[0]?.id);
  assert.equal(copy?.output, history[1]?.id);
  assert.equal(graph.diagnostics.some((diagnostic) => diagnostic.code === "RenderGraphEffectTargetReadBeforeWrite"), false);
});

test("isolates an entire effect that reads a declared target which is never written while preserving the original layer", () => {
  const materials = ["feedback", "combine"].map((name) => ({
    path: `materials/effects/${name}.json`, blendMode: "normal", textures: [],
    shaders: [
      { path: `shaders/effects/${name}.vert`, source: "package", role: "ignorable-effect" },
      { path: `shaders/effects/${name}.frag`, source: "package", role: "ignorable-effect" },
    ],
    passes: [{ index: 0, shader: `effects/${name}`, blendMode: "normal", textures: [], combos: {}, constants: {} }],
    referencedByNodes: ["base"],
  }));
  const feedbackManifest = {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      materials: [...manifest.dependencies.materials, ...materials],
      effects: [{
        path: "effects/feedback/effect.json",
        framebuffers: [{ name: "history", format: "rgba8888" }, { name: "current", format: "rgba8888" }],
        passes: [
          { index: 0, material: materials[0].path, target: "current", compose: false, binds: [{ index: 0, name: "history" }] },
          { index: 1, material: materials[1].path, compose: false, binds: [{ index: 0, name: "current" }, { index: 1, name: "previous" }] },
        ], dependencies: [],
      }],
      nodes: [{ ...manifest.dependencies.nodes[0], materials: ["materials/base.json", ...materials.map(({ path }) => path)], effects: [{ index: 0, file: "effects/feedback/effect.json", passes: [] }] }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180" }],
  }, feedbackManifest);
  const graph = compileRenderGraph(scene, feedbackManifest);
  const chain = graph.passes.filter(({ sourceEffectPath }) => sourceEffectPath === "effects/feedback/effect.json");
  assert.equal(chain.length, 2);
  assert.ok(chain.every(({ kind, supported, executionMode, blocksNode }) =>
    kind === "unsupported" && !supported && executionMode === "isolated" && blocksNode === false));
  assert.ok(graph.diagnostics.some(({ code }) => code === "RenderGraphEffectTargetReadUnsupported"));
  const outputs = new Set(chain.map(({ output }) => output));
  assert.ok(graph.passes.filter(({ kind }) => kind === "layer-composite" || kind === "final-composite")
    .every(({ inputs }) => inputs.every((input) => !outputs.has(input))), "isolated effect output must not feed final composition");
  assert.ok(graph.passes.some(({ kind, supported }) => kind === "base-texture" && supported));
});

test("admits exactly resolved engine-owned shader stages through the generic WPE path", () => {
  const engineEffectManifest = {
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      materials: [
        ...manifest.dependencies.materials,
        {
          path: "materials/effects/twirl.json", blendMode: "normal", textures: [],
          shaders: [
            { path: "shaders/effects/twirl.vert", source: "external", resolvedPath: "E:/we/assets/effects/twirl/shaders/shaders/effects/twirl.vert", role: "effect" },
            { path: "shaders/effects/twirl.frag", source: "external", resolvedPath: "E:/we/assets/effects/twirl/shaders/shaders/effects/twirl.frag", role: "effect" },
          ],
          passes: [{ index: 0, shader: "effects/twirl", blendMode: "normal", textures: [], combos: {}, constants: {} }],
          referencedByNodes: ["base"],
        },
      ],
      effects: [{ path: "effects/twirl/effect.json", framebuffers: [], passes: [{ index: 0, material: "materials/effects/twirl.json", compose: false, binds: [] }], dependencies: [] }],
      nodes: [{ ...manifest.dependencies.nodes[0], effects: [{ index: 0, file: "effects/twirl/effect.json", passes: [] }] }],
    },
  } as never;
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/twirl/effect.json" }] }],
  }, engineEffectManifest);
  const graph = compileRenderGraph(scene, engineEffectManifest);
  const pass = graph.passes.find((candidate) => candidate.sourceShader === "effects/twirl");
  assert.equal(pass?.kind, "wpe-shader");
  assert.deepEqual(pass?.sourceShaderPaths, {
    vertex: "E:/we/assets/effects/twirl/shaders/shaders/effects/twirl.vert",
    fragment: "E:/we/assets/effects/twirl/shaders/shaders/effects/twirl.frag",
  });
});

test("accepts only the verified tiled-LUT shader interface", () => {
  const lutMaterial = {
    path: "materials/package/effects/lut.json",
    blendMode: "normal",
    textures: [],
    shaders: [{ path: "shaders/package/effects/lut_loader.frag", source: "package", role: "effect" }],
    passes: [{ index: 0, shader: "package/effects/lut_loader", blendMode: "normal", textures: [], combos: {}, constants: {} }],
    referencedByNodes: ["project"],
  };
  const lutManifest = {
    assets: [{ path: "materials/lut.tex", texture: { width: 512, height: 512, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      materials: [lutMaterial],
      effects: [{ path: "effects/lut/effect.json", framebuffers: [], passes: [{ index: 0, material: lutMaterial.path, compose: false, binds: [{ index: 0, name: "previous" }] }], dependencies: [] }],
      nodes: [{
        id: "project",
        model: { kind: "project-composite", source: "builtin", solidLayer: false, fullscreen: true, passthrough: true, autosize: true, noPadding: true },
        materials: [lutMaterial.path], shaders: [], compatibility: "base-layer-only",
        effects: [{ index: 0, file: "effects/lut/effect.json", passes: [{ index: 0, combos: { QUAD_SIZE: 64 }, constants: { multiply1: 1, tc: 0 }, textures: [{ path: "materials/lut.tex", slot: "pass0[1]" }], userTextures: [] }] }],
      }],
    },
  } as never;
  const source = { general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "project", image: "models/util/projectlayer.json", size: "320 180", effects: [{ file: "effects/lut/effect.json", passes: [{ combos: { QUAD_SIZE: 64 }, constantshadervalues: { multiply1: 1, tc: 0 }, textures: [null, "lut"] }] }] }] };
  const graph = compileRenderGraph(parseSceneIr(source, lutManifest), lutManifest);
  const lutPass = graph.passes.find((pass) => pass.nodeId === "project" && pass.sourceShader === "package/effects/lut_loader");
  assert.equal(lutPass?.kind, "lut-color-grade");
  assert.equal(lutPass?.supported, true);
  assert.equal(lutPass?.samplers[0]?.textureId, "materials/lut.tex");

  const wrongSize = structuredClone(lutManifest) as any;
  wrongSize.assets[0].texture.width = 256;
  const rejected = compileRenderGraph(parseSceneIr(source, wrongSize), wrongSize).passes.find((pass) => pass.sourceShader === "package/effects/lut_loader");
  assert.equal(rejected?.supported, false);
});

test("accepts only the verified procedural Worley shader interface", () => {
  const material = {
    path: "materials/package/effects/clouds.json",
    blendMode: "normal",
    textures: [],
    shaders: [{ path: "shaders/package/effects/procedural_noise.frag", source: "package", role: "effect" }],
    passes: [{ index: 0, shader: "package/effects/procedural_noise", blendMode: "normal", textures: [], combos: {}, constants: {} }],
    referencedByNodes: ["clouds"],
  };
  const combos = {
    AA_CATEGORY: 0, AB_TYPECOLOR: 3, PERSPSWITCH: 1, WORLEYMIX: 1, WRITEALPHA: 1,
    LAYERED: 0, AC_COLORMODE: 0, BLENDMODE: 0, F_TRANSPARENCY: 0, AD_PERSPECTIVE: 1, TILE: 0,
  };
  const constants = Object.fromEntries([
    "Color high", "Color low", "Depth fade", "Exponent", "Fractal influence", "Fractal scaling", "Fractals", "Gradient",
    "Magnitude", "Offset", "Opacity", "Scale", "Seed", "Thresholds", "Thresholds offset", "animationspeed",
    "point0", "point1", "point2", "point3", "scrollirection", "scrollspeed",
  ].map((name) => [name, 1]));
  const proceduralManifest = {
    assets: [],
    dependencies: {
      materials: [material],
      effects: [{ path: "effects/clouds/effect.json", framebuffers: [], passes: [{ index: 0, material: material.path, compose: false, binds: [{ index: 0, name: "previous" }] }], dependencies: [] }],
      nodes: [{
        id: "clouds",
        model: { kind: "scene-composite", source: "builtin", solidLayer: false, fullscreen: false, passthrough: true, autosize: true, noPadding: true },
        materials: [material.path], shaders: [], compatibility: "base-layer-only",
        effects: [{ index: 0, file: "effects/clouds/effect.json", passes: [{ index: 0, combos, constants, textures: [], userTextures: [] }] }],
      }],
    },
  } as never;
  const source = {
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "clouds", image: "models/util/composelayer.json", size: "320 180", effects: [{ file: "effects/clouds/effect.json", passes: [{ combos, constantshadervalues: constants }] }] }],
  };
  const graph = compileRenderGraph(parseSceneIr(source, proceduralManifest), proceduralManifest);
  const pass = graph.passes.find((candidate) => candidate.nodeId === "clouds" && candidate.sourceShader === "package/effects/procedural_noise");
  assert.equal(pass?.kind, "procedural-worley");
  assert.equal(pass?.supported, true);

  const rejectedManifest = structuredClone(proceduralManifest) as any;
  rejectedManifest.dependencies.nodes[0].effects[0].passes[0].combos.AB_TYPECOLOR = 2;
  const rejected = compileRenderGraph(parseSceneIr(source, rejectedManifest), rejectedManifest).passes.find((candidate) => candidate.sourceShader === "package/effects/procedural_noise");
  assert.equal(rejected?.supported, false);
});

test("routes only verified genericparticle color and refract interfaces through the graph", () => {
  const particleMaterial = {
    path: "materials/particles/rain.json",
    blendMode: "additive",
    textures: [{ path: "materials/particles/drop.tex", slot: "pass0[0]" }],
    shaders: [{ path: "shaders/genericparticle.frag", source: "builtin", role: "layer-required" }],
    passes: [{ index: 0, shader: "genericparticle", blendMode: "additive", textures: [{ path: "materials/particles/drop.tex", slot: "pass0[0]" }], combos: {}, constants: {} }],
    referencedByNodes: [],
  };
  const particleManifest = {
    assets: [{ path: "materials/particles/drop.tex", texture: { width: 64, height: 64, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: { materials: [particleMaterial], effects: [], nodes: [] },
  } as never;
  const presetPath = "particles/presets/rain.json";
  const preset = {
    material: particleMaterial.path, maxcount: 64,
    renderer: [{ name: "spritetrail", length: 0.1, minlength: 1, maxlength: 4 }],
    emitter: [{ name: "sphererandom", rate: 20, distancemin: 0, distancemax: 100 }],
    initializer: [{ name: "lifetimerandom", min: 1, max: 2 }, { name: "sizerandom", min: 2, max: 4 }],
    operator: [{ name: "movement", gravity: "0 -10 0" }],
  };
  const source = { general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "rain", particle: presetPath }] };
  const graph = compileRenderGraph(parseSceneIr(source, particleManifest, { [presetPath]: preset }), particleManifest);
  const pass = graph.passes.find((candidate) => candidate.nodeId === "rain");
  assert.equal(pass?.kind, "particle-sprite");
  assert.equal(pass?.supported, true);
  assert.equal(pass?.samplers[0]?.textureId, "materials/particles/drop.tex");
  assert.equal(pass?.feedback, "ping-pong");

  const cutout = structuredClone(particleMaterial);
  const sprite = cutout.passes[0];
  sprite.combos = { CUTOUT: 1 };
  const compileCutout = () => {
    const input = { ...structuredClone(particleManifest as object), dependencies: { materials: [cutout], effects: [], nodes: [] } } as never;
    const scene = parseSceneIr(source, input, { [presetPath]: preset });
    return compileRenderGraph(scene, input).passes.find(candidate => candidate.nodeId === "rain");
  };
  assert.equal(compileCutout()?.kind, "particle-sprite");
  const params = () => particleCutoutParameters({ path: cutout.path, constants: sprite.constants, combos: sprite.combos, textures: [] });
  assert.deepEqual(params(), [0.1, 0.2, 1]);
  sprite.constants = { ui_editor_properties_cutout_start: 0.25, ui_editor_properties_cutout_end: "0.75", ui_editor_properties_cutout_opacity: 0.8 };
  assert.deepEqual(params(), [0.25, 0.75, 0.8]);
  assert.equal(compileCutout()?.kind, "particle-sprite");
  sprite.combos = { CUTOUT: 1, REFRACT: 1 };
  assert.equal(compileCutout()?.supported, false);
  sprite.combos = { CUTOUT: 1 };
  for (const end of [0.25, 0.2, 1.1, "invalid"]) {
    sprite.constants = { ...sprite.constants, ui_editor_properties_cutout_end: end };
    assert.equal(compileCutout()?.supported, false);
  }
  sprite.combos = { CUTOUT: 0 };
  assert.equal(params(), undefined);
  assert.equal(compileCutout()?.kind, "particle-sprite");

  const refractManifest = structuredClone(particleManifest) as any;
  const material = refractManifest.dependencies.materials[0];
  material.passes[0].combos = { REFRACT: 1 };
  material.passes[0].constants = { ui_editor_properties_refract_amount: 0.05 };
  material.passes[0].textures.push({ path: "materials/particles/drop-normal.tex", slot: "pass0[1]" });
  material.textures.push({ path: "materials/particles/drop-normal.tex", slot: "pass0[1]" });
  refractManifest.assets.push({ path: "materials/particles/drop-normal.tex", texture: { width: 64, height: 64, channelLayout: "rg", colorSpace: "linear", alphaMode: "straight" }, debugPreviews: ["converted/normal/r.png", "converted/normal/g.png"] });
  const refract = compileRenderGraph(parseSceneIr(source, refractManifest, { [presetPath]: preset }), refractManifest).passes.find((candidate) => candidate.nodeId === "rain");
  assert.equal(refract?.kind, "particle-refract");
  assert.equal(refract?.supported, true);
  assert.deepEqual(refract?.samplers.map((sampler) => sampler.textureId), ["materials/particles/drop.tex", "materials/particles/drop-normal.tex"]);

  const inactiveNormal = structuredClone(refractManifest);
  inactiveNormal.dependencies.materials[0].passes[0].combos = {};
  const ordinary = compileRenderGraph(parseSceneIr(source, inactiveNormal, { [presetPath]: preset }), inactiveNormal);
  assert.equal(ordinary.passes.find(candidate => candidate.nodeId === "rain")?.kind, "particle-sprite");

  const noNormalManifest = structuredClone(refractManifest) as any;
  noNormalManifest.dependencies.materials[0].textures.pop();
  noNormalManifest.dependencies.materials[0].passes[0].textures.pop();
  const noNormal = compileRenderGraph(parseSceneIr(source, noNormalManifest, { [presetPath]: preset }), noNormalManifest).passes.find((candidate) => candidate.nodeId === "rain");
  assert.equal(noNormal?.kind, "particle-refract");
  assert.equal(noNormal?.supported, true);
  const incompleteNormal = structuredClone(refractManifest) as any;
  incompleteNormal.assets[1].debugPreviews = ["converted/normal/r.png"];
  assert.equal(compileRenderGraph(parseSceneIr(source, incompleteNormal, { [presetPath]: preset }), incompleteNormal).passes.find((candidate) => candidate.nodeId === "rain")?.supported, false);

  const rgAlbedoManifest = structuredClone(refractManifest) as any;
  rgAlbedoManifest.assets[0].texture.channelLayout = "rg";
  rgAlbedoManifest.assets[0].texture.colorSpace = "linear";
  rgAlbedoManifest.assets[0].debugPreviews = ["converted/drop/r.png", "converted/drop/g.png"];
  const rgAlbedo = compileRenderGraph(parseSceneIr(source, rgAlbedoManifest, { [presetPath]: preset }), rgAlbedoManifest).passes.find((candidate) => candidate.nodeId === "rain");
  assert.equal(rgAlbedo?.kind, "particle-refract");
  assert.equal(rgAlbedo?.supported, true);

  const incompleteRgAlbedoManifest = structuredClone(rgAlbedoManifest) as any;
  incompleteRgAlbedoManifest.assets[0].debugPreviews = ["converted/drop/r.png"];
  const incompleteRgAlbedo = compileRenderGraph(parseSceneIr(source, incompleteRgAlbedoManifest, { [presetPath]: preset }), incompleteRgAlbedoManifest).passes.find((candidate) => candidate.nodeId === "rain");
  assert.equal(incompleteRgAlbedo?.supported, false);

  const unsupportedManifest = structuredClone(refractManifest) as any;
  unsupportedManifest.dependencies.materials[0].passes[0].combos.LIGHTING = 1;
  const rejected = compileRenderGraph(parseSceneIr(source, unsupportedManifest, { [presetPath]: preset }), unsupportedManifest).passes.find((candidate) => candidate.nodeId === "rain");
  assert.equal(rejected?.supported, false);
});

test("executes canonical compose plus refraction against the graph-owned SceneColor", () => {
  const refractMaterial = {
    path: "materials/effects/refract.json",
    blendMode: "normal",
    textures: [{ path: "materials/effects/refractnormal.tex", slot: "pass0[1]" }],
    shaders: [{ path: "shaders/effects/refract.frag", source: "package", role: "ignorable-effect" }],
    passes: [{ index: 0, shader: "effects/refract", blendMode: "normal", textures: [{ path: "materials/effects/refractnormal.tex", slot: "pass0[1]" }], combos: {}, constants: {} }],
    referencedByNodes: ["base", "top"],
  };
  const effectInstance = {
    index: 0,
    file: "effects/refraction/effect.json",
    passes: [{ index: 1, constants: { scale: "0.5 0.5", strength: 0.25 }, textures: [{ path: "materials/effects/refractnormal.tex", slot: "pass1[1]" }], userTextures: [], combos: {} }],
  };
  const effectManifest = {
    ...manifest,
    assets: [...manifest.assets, { path: "materials/effects/refractnormal.tex", texture: { width: 64, height: 64, channelLayout: "rg", colorSpace: "linear", alphaMode: "straight" } }],
    dependencies: {
      ...manifest.dependencies,
      materials: [...manifest.dependencies.materials, {
        path: "materials/util/effectcomposebackground.json",
        blendMode: "normal",
        textures: [],
        shaders: [],
        passes: [{ index: 0, shader: "util/effectcomposebackground", blendMode: "normal", textures: [], combos: {}, constants: {} }],
        referencedByNodes: ["base", "top"],
      }, refractMaterial],
      effects: [{
        path: "effects/refraction/effect.json",
        framebuffers: [],
        passes: [
          { index: 0, material: "materials/util/effectcomposebackground.json", compose: true, binds: [] },
          { index: 1, material: "materials/effects/refract.json", compose: false, binds: [] },
        ],
        dependencies: [],
      }],
      nodes: [
        { ...manifest.dependencies.nodes[0], materials: ["materials/base.json", "materials/effects/refract.json"], effects: [effectInstance] },
        { id: "top", materials: ["materials/base.json", "materials/effects/refract.json"], effects: [effectInstance], compatibility: "base-layer-only" },
      ],
    },
  } as never;
  const scene = parseSceneIr({
    // The first pass begins from transparent, while the second pass must use
    // the graph-owned accumulator produced by the base layer.
    general: { orthogonalprojection: { width: 320, height: 180 }, clearenabled: false },
    objects: [
      { id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/refraction/effect.json", passes: [{}, { constantshadervalues: { scale: "0.5 0.5", strength: 0.25 }, textures: [null, "effects/refractnormal"] }] }] },
      { id: "top", image: "models/base.json", size: "320 180", effects: [{ file: "effects/refraction/effect.json", passes: [{}, { constantshadervalues: { scale: "0.5 0.5", strength: 0.25 }, textures: [null, "effects/refractnormal"] }] }] },
    ],
  }, effectManifest);
  const graph = compileRenderGraph(scene, effectManifest);
  const baseEffectPasses = graph.passes.filter((pass) => pass.nodeId === "base" && pass.sourceEffectPath === "effects/refraction/effect.json");
  assert.deepEqual(baseEffectPasses.map((pass) => [pass.kind, pass.supported]), [
    ["effect-compose", true],
    ["refraction", true],
  ]);
  assert.equal(baseEffectPasses[1]?.inputs[0], baseEffectPasses[0]?.output);
  assert.equal(graph.passes.find((pass) => pass.id === "pass:base:final")?.inputs[0], baseEffectPasses[1]?.output);

  const topEffectPasses = graph.passes.filter((pass) => pass.nodeId === "top" && pass.sourceEffectPath === "effects/refraction/effect.json");
  assert.deepEqual(topEffectPasses.map((pass) => [pass.kind, pass.supported]), [
    ["effect-compose", true],
    ["refraction", true],
  ]);
  const baseFinal = graph.passes.find((pass) => pass.id === "pass:base:final");
  assert.equal(topEffectPasses[0]?.inputs[1], baseFinal?.output);
  assert.equal(topEffectPasses[1]?.inputs[0], topEffectPasses[0]?.output);
  assert.equal(graph.passes.find((pass) => pass.id === "pass:top:final")?.inputs[0], topEffectPasses[1]?.output);
});


test("fits authored feedback targets independently of the viewport scale", () => {
  assert.deepEqual(effectFramebufferDimensions(4000, 2267, 1, 256), [256, 145]);
  assert.deepEqual(effectFramebufferDimensions(320, 180, 2), [160, 90]);
  assert.deepEqual(effectFramebufferDimensions(320, 180, 2, "invalid"), [160, 90]);
  assert.equal(shouldBootstrapPersistentEffectRead("feedback", false, true, "transparent"), false);
});

test("declared feedback without unique has transparent history and immutable SSA writes", () => {
  const m = { ...manifest, dependencies: { ...manifest.dependencies, effects: [{
    path: "effects/ripple/effect.json",
    framebuffers: [{ name: "a", fit: 256 }, { name: "b", fit: 256 }],
    passes: [
      { index: 0, command: "copy", source: "b", target: "a", compose: false, binds: [] },
      { index: 1, command: "copy", source: "a", target: "b", compose: false, binds: [] },
      { index: 2, command: "copy", source: "b", compose: false, binds: [] },
    ], dependencies: [],
  }], nodes: [{ ...manifest.dependencies.nodes[0], effects: [{ index: 0, file: "effects/ripple/effect.json", passes: [] }] }] } } as never;
  const ir = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180" }] }, m);
  const graph = compileRenderGraph(ir, m);
  const history = graph.resources.filter((r) => r.logicalName === "b");
  assert.deepEqual(history.map((r) => r.kind), ["external-texture", "target"]);
  assert.ok(history.every((r) => r.persistenceKey === "base:0:b" && r.historyInitial === "transparent" && !r.allocation));
  assert.ok(history.every((r) => r.width === 256 && r.height === 144));
  assert.ok(graph.resources.filter((r) => r.logicalName === "a").every((r) => !r.persistenceKey), "ordinary intermediates retain pooling");
  assert.ok(graph.passes.filter((p) => p.sourceEffectPath).every((p) => p.supported));
  const effect = (m as typeof manifest & { dependencies: { effects: { passes: unknown[] }[] } }).dependencies.effects[0];
  effect.passes.splice(2, 0, { index: 99, command: "swap", source: "a", target: "b", compose: false, binds: [] });
  const swapped = compileRenderGraph(ir, m);
  const commit = swapped.passes.find((p) => p.id.endsWith("history-write:b"));
  assert.deepEqual(commit?.inputs, ["node:base:effect:0:target:a:v1"], "history commit retains the final named identity after swap");
  const disabled = structuredClone(m) as unknown as { dependencies: { nodes: { effects: { passes: unknown[] }[] }[] } };
  disabled.dependencies.nodes[0].effects[0].passes = [{ index: 1, visible: false, combos: {}, constants: {}, textures: [] }];
  const withoutWriter = compileRenderGraph(ir, disabled as never);
  assert.ok(withoutWriter.diagnostics.some((d) => d.code === "RenderGraphEffectTargetReadUnsupported"), "a statically disabled writer cannot establish feedback");
});

test("embedded MP4 becomes an explicit video surface and graph base pass", () => {
  const m = { ...manifest, assets: [{ path: "materials/base.tex", debugPreviews: ["converted/movie/embedded.mp4"], texture: { width: 320, height: 180, channelLayout: "encoded", colorSpace: "srgb", alphaMode: "opaque", embeddedMime: "video/mp4" } }] } as never;
  const ir = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180" }] }, m);
  assert.ok(ir.nodes.some((n) => n.id === "base" && n.kind === "image"));
  const graph = compileRenderGraph(ir, m);
  assert.ok(graph.resources.some((r) => r.mediaKind === "video" && r.kind === "external-texture"));
  assert.ok(graph.passes.some((p) => p.kind === "video-texture" && p.supported));
});


test("hidden solid sampler producers keep their effect output without entering SceneColor", () => {
  const m = {
    assets: [], dependencies: {
      nodes: [
        { id: "buffer", model: { kind: "solid-layer", source: "builtin" }, materials: ["materials/buffer.json"], effects: [{ index: 0, file: "effects/buffer.json", passes: [] }] },
        { id: "screen", model: { kind: "scene-composite", source: "builtin" }, materials: ["materials/bars.json"], effects: [{ index: 0, file: "effects/bars.json", passes: [] }] },
        { id: "unused", model: { kind: "solid-layer", source: "builtin" }, materials: [], effects: [] },
      ],
      materials: [
        { path: "materials/buffer.json", textures: [], shaders: [{ path: "shaders/buffer.vert", source: "package" }, { path: "shaders/buffer.frag", source: "package" }], passes: [{ index: 0, shader: "buffer", textures: [], combos: {}, constants: {}, blendMode: "disabled" }] },
        { path: "materials/bars.json", textures: [{ path: "materials/_rt_imageLayerComposite_buffer_a.tex", slot: "g_Texture1" }], shaders: [{ path: "shaders/bars.vert", source: "package" }, { path: "shaders/bars.frag", source: "package" }], passes: [{ index: 0, shader: "bars", textures: [{ path: "materials/_rt_imageLayerComposite_buffer_a.tex", slot: "g_Texture1" }], combos: {}, constants: {}, blendMode: "disabled" }] },
      ],
      effects: [
        { path: "effects/buffer.json", framebuffers: [], passes: [{ index: 0, material: "materials/buffer.json", binds: [], compose: false }] },
        { path: "effects/bars.json", framebuffers: [], passes: [{ index: 0, material: "materials/bars.json", binds: [], compose: false }] },
      ],
    },
  } as never;
  const scene = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [
    { id: "buffer", image: "models/util/solidlayer.json", visible: false, alpha: 0, scale: "0 0 0", size: "64 0" },
    { id: "screen", image: "models/util/composelayer.json", size: "320 180" },
    { id: "unused", image: "models/util/solidlayer.json", visible: false },
  ] }, m);
  const graph = compileRenderGraph(scene, m);
  const output = graph.passes.find((p) => p.id === "pass:buffer:layer-output");
  const consumer = graph.passes.find((p) => p.nodeId === "screen" && p.sourceShader === "bars");
  assert.ok(output);
  assert.equal(graph.passes.some((p) => p.nodeId === "buffer" && p.kind === "final-composite"), false);
  assert.equal(graph.passes.some((p) => p.nodeId === "unused"), false);
  assert.equal(consumer?.samplers[0]?.resourceId, "node:buffer:layer-output");
  assert.ok(consumer?.inputs.includes("node:buffer:layer-output"));
  assert.ok(output.inputs[0]?.includes("effect:0"));
  assert.ok(graph.passes.indexOf(output) < graph.passes.indexOf(consumer!));
  assert.equal(graph.diagnostics.some((d) => d.code === "RenderGraphInputMissing" || d.code === "RenderGraphCycle"), false);
});

function hiddenCompositionFixture(consumerFirst = false, copyBackground = true) {
  const virtualMask = "materials/_rt_imageLayerComposite_mask_a.tex";
  const m = {
    ...manifest,
    dependencies: {
      nodes: [
        ...((manifest as any).dependencies.nodes),
        { id: "mask", model: { kind: "scene-composite", source: "builtin" }, materials: [], effects: [] },
        { id: "unused", model: { kind: "scene-composite", source: "builtin" }, materials: [], effects: [] },
        { id: "screen", model: { kind: "solid-layer", source: "builtin" }, materials: [], effects: [{ index: 0, file: "effects/clip.json", passes: [{ index: 0, textures: [{ path: virtualMask, slot: "g_Texture1" }], combos: {}, constants: {} }] }] },
      ],
      materials: [
        ...((manifest as any).dependencies.materials),
        { path: "materials/clip.json", textures: [{ path: virtualMask, slot: "g_Texture1" }], shaders: [{ path: "shaders/clip.vert", source: "package" }, { path: "shaders/clip.frag", source: "package" }], passes: [{ index: 0, shader: "clip", textures: [{ path: virtualMask, slot: "g_Texture1" }], combos: {}, constants: {}, blendMode: "disabled" }] },
      ],
      effects: [{ path: "effects/clip.json", framebuffers: [], passes: [{ index: 0, material: "materials/clip.json", binds: [], compose: false }] }],
    },
  } as never;
  const mask = { id: "mask", image: "models/util/composelayer.json", visible: false, size: "80 100", origin: "120 90 0", copybackground: copyBackground };
  const screen = { id: "screen", image: "models/util/solidlayer.json", size: "320 180", effects: [{ file: "effects/clip.json", passes: [{ textures: [null, virtualMask] }] }] };
  const scene = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [
    { id: "base", image: "models/base.json", size: "320 180" },
    ...(consumerFirst ? [screen, mask] : [mask, screen]),
    { id: "unused", image: "models/util/composelayer.json", visible: false },
  ] }, m);
  return { scene, m };
}

test("Mac hidden composition masks capture prior SceneColor and keep sampler output alive", () => {
  const { scene, m } = hiddenCompositionFixture();
  const graph = compileRenderGraph(scene, m, { hiddenCompositionProducers: true });
  const capture = graph.passes.find(p => p.id === "pass:mask:capture")!;
  const output = graph.passes.find(p => p.id === "pass:mask:layer-output")!;
  const consumer = graph.passes.find(p => p.nodeId === "screen" && p.sourceShader === "clip")!;
  const background = graph.passes.find(p => p.id === "pass:base:final")!;
  assert.deepEqual(capture.inputs, [background.output]);
  assert.equal(capture.constants.capture, "region");
  assert.deepEqual(capture.constants.size, [80, 100]);
  assert.equal(consumer.samplers[0]?.resourceId, output.output);
  assert.ok(consumer.inputs.includes(output.output!));
  assert.ok(graph.passes.indexOf(capture) < graph.passes.indexOf(output));
  assert.ok(graph.passes.indexOf(output) < graph.passes.indexOf(consumer));
  assert.equal(graph.passes.some(p => p.id === "pass:mask:final" || p.nodeId === "unused"), false);
  assert.equal(graph.passes.some(p => !p.supported), false);
  assert.equal(graph.diagnostics.some(d => d.code === "RenderGraphInputMissing" || d.code === "RenderGraphCycle"), false);
});

test("hidden composition compatibility is opt-in and respects transparent captures", () => {
  const { scene, m } = hiddenCompositionFixture(false, false);
  assert.deepEqual(compileRenderGraph(scene, m), compileRenderGraph(scene, m, { hiddenCompositionProducers: false }));
  assert.equal(compileRenderGraph(scene, m).passes.some(p => p.nodeId === "mask"), false);
  const graph = compileRenderGraph(scene, m, { hiddenCompositionProducers: true });
  const capture = graph.passes.find(p => p.id === "pass:mask:capture")!;
  assert.deepEqual(capture.inputs, []);
  assert.deepEqual(capture.clear, [0, 0, 0, 0]);
  assert.equal(capture.constants.copyBackground, false);
});

test("a hidden composition mask cannot capture its own consumer through SceneColor", () => {
  const { scene, m } = hiddenCompositionFixture(true);
  const graph = compileRenderGraph(scene, m, { hiddenCompositionProducers: true });
  assert.ok(graph.diagnostics.some(d => d.code === "RenderGraphCycle"));
  assert.equal(graph.passes.find(p => p.nodeId === "screen" && p.sourceShader === "clip")?.supported, false);
});

test("Mac exact project-copy final preserves the accumulator only for an identity capture", () => {
  const m = { assets: [], dependencies: { materials: [], nodes: [{ id: "project", model: { kind: "project-composite", source: "builtin", autosize: false }, materials: [], shaders: [], effects: [] }] } } as never;
  const make = (overrides: Record<string, unknown> = {}) => parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "project", image: "models/util/composelayer.json", size: "320 180", origin: "160 90 0", ...overrides }] }, m);
  const graph = compileRenderGraph(make(), m, { identityProjectCopies: true });
  const final = graph.passes.find(p => p.id === "pass:project:final")!;
  assert.equal(final.kind, "copy");
  assert.deepEqual(final.inputs, ["scene:color:0"]);
  assert.ok(graph.passes.some(p => p.kind === "scene-capture"), "sampler consumers retain the authored capture");
  assert.equal(compileRenderGraph(make(), m).passes.find(p => p.id === final.id)?.kind, "final-composite", "Windows default remains unchanged");
  for (const overrides of [{ scale: "0.5 1 1" }, { color: "0.5 1 1" }, { copybackground: false }, { alpha: 0.5 }]) {
    assert.equal(compileRenderGraph(make(overrides), m, { identityProjectCopies: true }).passes.find(p => p.id === final.id)?.kind, "final-composite");
  }
});

test("Mac logical layer aliases extend source lifetime through tint and opacity consumers", () => {
  const { scene, m } = hiddenCompositionFixture(false, true);
  const before = compileRenderGraph(scene, m, { hiddenCompositionProducers: true });
  assert.deepEqual(before, compileRenderGraph(scene, m, { hiddenCompositionProducers: true, logicalLayerAliases: false }), "Windows graph stays identical");
  const graph = compileRenderGraph(scene, m, { hiddenCompositionProducers: true, logicalLayerAliases: true });
  const resources = new Map(graph.resources.map(r => [r.id, r]));
  const aliases = graph.passes.filter(p => p.physicalAlias);
  assert.ok(aliases.some(p => p.kind === "tint") && aliases.some(p => p.kind === "opacity"));
  for (const pass of aliases) {
    const output = resources.get(pass.output!)!;
    assert.equal(output.allocation, undefined, "logical outputs do not reserve empty physical slots");
    const consumers = graph.passes.flatMap((p, index) => p.inputs.includes(output.id) ? [index] : []);
    for (const inputId of pass.inputs) {
      let source = resources.get(inputId)!;
      let producer = graph.passes.find(p => p.output === source.id);
      while (producer?.physicalAlias) {
        source = resources.get(producer.inputs[0])!;
        producer = graph.passes.find(p => p.output === source.id);
      }
      if (source.allocation) assert.ok(source.allocation.lastUse >= Math.max(...consumers), `${source.id} must outlive ${output.id}`);
    }
  }
  assert.ok(graph.passes.every(p => p.kind !== "copy" || graph.passes.find(source => source.output === p.inputs[0])?.kind !== "scene-capture" || !p.physicalAlias), "captured-scene sampler boundaries stay materialized");
  assert.ok(graph.passes.every(p => p.executionMode !== "command" || !p.physicalAlias), "authored framebuffer operations remain physical");
  assert.ok(graph.passes.every(p => resources.get(p.output ?? "")?.kind !== "scene-output" || !p.physicalAlias), "SceneColor remains an immutable materialized accumulator");
});


test("Mac keeps the base sampler boundary for layers displayed without a pixel command", () => {
  const scene = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } }, objects: [{ id: "base", image: "models/base.json", size: "320 180" }] }, manifest);
  const graph = compileRenderGraph(scene, manifest, { logicalLayerAliases: true });
  const base = graph.passes.find(pass => pass.kind === "base-texture")!;
  const copy = graph.passes.find(pass => pass.kind === "copy" && pass.inputs[0] === base.output)!;
  assert.equal(copy.physicalAlias, undefined, "final material sampler boundary stays physical");
  assert.ok(graph.resources.find(resource => resource.id === copy.output)?.allocation);
});

test('mobile independent image prefixes shorten lifetimes without dropping passes or reordering effects/composites', () => {
  const m = { ...manifest, dependencies: { ...manifest.dependencies,
    nodes: ['a','b','c'].map(id => ({ id, materials: ['materials/base.json'], compatibility: 'fully-supported' })),
  }} as never;
  const ir = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: ['a','b','c'].map(id => ({ id, image: 'models/base.json', size: '160 90' })),
  }, m);
  const old = compileRenderGraph(ir,m), next = compileRenderGraph(ir,m,{deferIndependentBases:true});
  const prefix = (p: RenderPassIR) => ['base-texture','copy','tint','opacity'].includes(p.kind) && !p.output?.startsWith('scene:');
  assert.deepEqual(next.passes.map(p=>p.id).sort(),old.passes.map(p=>p.id).sort());
  assert.deepEqual(next.passes.filter(p=>!prefix(p)).map(p=>p.id),old.passes.filter(p=>!prefix(p)).map(p=>p.id));
  const descriptors = (resources: RenderResourceIR[]) => resources.map(({allocation, ...r})=>r);
  assert.deepEqual(descriptors(next.resources),descriptors(old.resources));
  assert.deepEqual(validateRenderTargetAliases(next),[]);
  const idx = (graph: typeof next,id: string) => graph.passes.findIndex(p=>p.id===id);
  assert(idx(next,'pass:c:base') > idx(old,'pass:c:base'));
  for (const p of next.passes) for (const id of p.inputs) {
    const producer=next.resources.find(r=>r.id===id)?.producerPassId;
    if(producer) assert(idx(next,producer)<idx(next,p.id));
  }
  assert.deepEqual(compileRenderGraph(ir,m),old,'default desktop graph remains exact');
});

test('mobile keeps the original graph and allocations when Puppet rasters share the target pool', () => {
  const m = { ...manifest, dependencies: { ...manifest.dependencies,
    nodes: ['a','b','c'].map(id => ({ id, materials: ['materials/base.json'], compatibility: 'fully-supported' })),
  }} as never;
  const ir = parseSceneIr({ general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: ['a','b','c'].map(id => ({ id, image: 'models/base.json', size: '160 90' })),
  }, m);
  const image = ir.nodes.find(node => node.kind === 'image')!;
  assert.equal(image.kind, 'image');
  image.puppetPath = 'models/actor.json';
  const original = compileRenderGraph(ir,m);
  assert(original.passes.some(pass => pass.kind === 'puppet-raster'), 'fixture exercises a real compiler raster boundary');
  assert.deepEqual(compileRenderGraph(ir,m,{deferIndependentBases:true}),original,
    'both pass order and every allocation remain exact, not just the drawn pass count');
});

test('base scheduling respects sampler-only readers, persistence, video and package command barriers', () => {
  const resource = (id: string, extra = {}) => ({id,kind:'temporary',width:8,height:8,colorSpace:'linear',alphaMode:'straight',...extra}) as RenderResourceIR;
  const resources = new Map([resource('image',{kind:'external-texture'}),resource('video',{kind:'external-texture',mediaKind:'video'}),...['a','b','h','v','cmd'].map(id=>resource(id,id==='h'?{persistenceKey:'history'}:{}))].map(r=>[r.id,r]));
  const pass = (id: string,kind: RenderPassIR['kind'],inputs: string[],extra={}) => ({id,kind,inputs,output:id,samplers:[],combos:[],constants:{},blend:'disabled',clear:false,colorSpace:'linear',alphaMode:'straight',supported:true,diagnosticIds:[],...extra}) as RenderPassIR;
  const a=pass('a','base-texture',['image']),b=pass('b','copy',['a']),history=pass('h','base-texture',['image']),video=pass('v','base-texture',['video']),cmd=pass('cmd','copy',['image'],{executionMode:'command'});
  const consume=pass('effect','wpe-shader',[],{samplers:[{name:'g_Texture1',textureId:'virtual',resourceId:'b'}]});
  const original=[a,b,history,video,cmd,consume];
  assert.deepEqual(scheduleIndependentBases(original,resources).map(p=>p.id),['h','v','cmd','a','b','effect']);
  assert.deepEqual(original.map(p=>p.id),['a','b','h','v','cmd','effect'],'input not mutated');
  const dangling=[...original,pass('unused','base-texture',['image'])];
  resources.set('unused',resource('unused'));
  assert.deepEqual(scheduleIndependentBases(dangling,resources),dangling,
    'unused outputs preserve the complete original order, never extend beyond final presentation');
  resources.set('scene:color:0',resource('scene:color:0',{kind:'scene-output'}));
  assert.deepEqual(scheduleIndependentBases(original,resources),original,
    'SceneColor-compatible descriptors preserve original first-slot physical size inheritance');
});
