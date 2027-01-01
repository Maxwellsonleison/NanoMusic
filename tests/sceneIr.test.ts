import assert from "node:assert/strict";
import test from "node:test";

import { evaluateIrisOffset, evaluateProperty, evaluateSceneCameraShake, evaluateSceneParticleEnvironment, evaluateScrollUv, evaluateSpriteSequenceFrame, isBuiltinEffectEnabled, materialConstantRuntimeProperty, parseSceneIr, partitionLocalShakeEffects, segmentOrderedLayerEffects, summarizeParticleCapabilities, wallpaperLayerHitOrder, wallpaperLayerPaintOrder } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";

const manifest = {
  dependencies: {
    nodes: [{ id: "16", materials: ["materials/bg.json"], compatibility: "supported-with-effect-fallback" }],
    materials: [{
      path: "materials/bg.json",
      blendMode: "translucent",
      textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }],
      shaders: [],
      referencedByNodes: ["16"],
    }],
  },
} as never;

test("Wallpaper Engine layer arrays paint in authored order and hit-test from the visual top", () => {
  const layers = [{ id: "back", zIndex: 0 }, { id: "middle", zIndex: 1 }, { id: "front", zIndex: 2 }];
  assert.deepEqual([...layers].sort(wallpaperLayerPaintOrder).map(({ id }) => id), ["back", "middle", "front"]);
  assert.deepEqual([...layers].sort(wallpaperLayerHitOrder).map(({ id }) => id), ["front", "middle", "back"]);
});

test("parses Wallpaper Engine string vectors and resolves the base texture", () => {
  const ir = parseSceneIr({
    general: { orthogonalprojection: { width: 8192, height: 4096 } },
    objects: [{ id: 16, image: "models/bg.json", origin: "4096 2048 0", size: "8192 4096" }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.position, { kind: "constant", value: [4096, 2048, 0] });
  assert.equal(node.textureId, "materials/bg.tex");
});

test("packaged image programs draw the mesh with all textures and skip incomplete materials", () => {
  const textures = ["sheet", "light", "mask"].map((name, i) => ({ path: `materials/${name}.tex`, slot: `pass0[${i}]` }));
  const shaders = ["vert", "frag"].map(ext => ({ path: `shaders/custom/lit.${ext}`, source: "package", role: "layer-required" }));
  const material = {
    path: "materials/sheet.json", textures, shaders, blendMode: "translucent",
    passes: [{ shader: "custom/lit", textures, blendMode: "translucent", combos: {}, constants: {} }],
  };
  const assets = textures.map(({ path }) => ({ path, texture: { width: 16, height: 16, channelLayout: "rgba", colorSpace: "srgb" } }));
  const fixture = { assets, dependencies: {
    nodes: [{ id: "3", materials: [material.path], puppetPath: "models/sheet.mdl" }], materials: [material],
  } };
  const scene = { objects: [{ id: 3, image: "models/sheet.json", size: "16 16", color: "0 0.65 0" }] };
  const parse = () => parseSceneIr(scene, fixture as never);
  const graph = compileRenderGraph(parse(), fixture as never);
  const draws = graph.passes.filter(pass => pass.nodeId === "3");
  assert.deepEqual(draws.map(pass => pass.kind), ["final-composite"]);
  assert.equal(draws[0].directImageMaterial, true);
  assert.deepEqual(draws[0].samplers.map(sampler => sampler.textureId), textures.map(t => t.path));
  assert.deepEqual(draws[0].inputs, ["node:3:albedo", "scene:color:0"]);
  const controller = `let info=shared.widget;
    timeText=two(o.hour24?h:(h%12||12))+':'+two(t.getMinutes());
    dateText=days[t.getDay()]+'   ·   '+two(t.getMonth()+1)+' / '+two(t.getDate());
    info.time=timeText;info.date=dateText;info.half=half;
    const gap=[24,29,26],cueLight=bound(s,0,14)/32;
    n.silk=new Vec3(cueLight,sun,state);n.field=new Vec3(cueLight,sun,0);`;
  const animated = parseSceneIr({ objects: [
    { ...scene.objects[0], visible: { value: true, script: controller },
      color: { value: "0 0.65 0", script: "const n=shared.widget;return n && n.silk ? n.silk : v;" } },
  ] }, fixture as never).nodes[0];
  assert.ok(animated.kind === "image");
  assert.deepEqual(evaluateProperty(animated.color, 0), [0.5, 0.65, 0]);
  assert.ok(evaluateProperty(animated.color, 8)[2] > 0.5);
  assert.deepEqual(evaluateProperty(animated.color, 25), [1 / 32, 0.65, 0.21]);
  assert.deepEqual(evaluateProperty(animated.color, 79), evaluateProperty(animated.color, 0));
  assets[2].texture.channelLayout = "rg";
  assert.equal(parse().nodes[0].kind, "unsupported");
  assets[2].texture.channelLayout = "rgba";
  shaders.pop();
  assert.equal(parse().nodes[0].kind, "unsupported");
});

test("does not report an effect fallback for a base-only image with no authored effects", () => {
  const baseOnlyManifest = {
    dependencies: {
      nodes: [{ id: "logo", materials: ["materials/logo.json"], effects: [], compatibility: "base-layer-only" }],
      materials: [{
        path: "materials/logo.json",
        blendMode: "translucent",
        textures: [{ path: "materials/logo.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: ["logo"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "logo", image: "models/logo.json", size: "64 64", effects: [] }] }, baseOnlyManifest);
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.equal(ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeEffectFallback"), false);
});

test("Blackhole SP's intro releases its backdrop and logo on their authored schedules", () => {
  const source = { objects: [
    { id: 16, name: "logo", image: "models/bg.json", size: "320 100" },
    { id: 17, name: "backdrop", image: "models/util/solidlayer.json", size: "1920 1080", visible: {
      value: true,
      script: "export function update(value) { state.elapsed += engine.frametime; thisScene.destroyLayer(layer); return value; }",
      scriptproperties: { layerNames: "backdrop, logo", fadeInSeconds: "0, 1", staySeconds: "3, 1.8", fadeOutSeconds: "1, 1", property: "logo" },
    } },
  ] };
  const blackholeManifest = {
    source: { projectId: "3849018998" },
    dependencies: {
      nodes: [
        { id: "16", materials: ["materials/bg.json"], compatibility: "fully-supported" },
        { id: "17", model: { kind: "solid-layer", solidLayer: true }, materials: [], compatibility: "fully-supported" },
      ],
      materials: [{ path: "materials/bg.json", textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }], shaders: [] }],
    },
  } as never;
  const [logo, backdrop] = parseSceneIr(source, blackholeManifest).nodes;
  assert.equal(logo.kind, "image");
  assert.equal(backdrop.kind, "solid-layer");
  if (logo.kind !== "image" || backdrop.kind !== "solid-layer") return;
  assert.equal(evaluateProperty(logo.opacity, 0.5), 0.5);
  assert.equal(evaluateProperty(backdrop.opacity, 3.5), 0.5);
  assert.equal(evaluateProperty(logo.visible, 3.8), false);
  assert.equal(evaluateProperty(backdrop.visible, 4), false);
  const disabled = parseSceneIr(source, blackholeManifest, {}, { logo: { type: "bool", value: false } }).nodes;
  assert.ok(disabled.every(node => "visible" in node && !evaluateProperty(node.visible, 0)));
});

test("keeps an extent-less solid SceneScript controller out of visual unsupported diagnostics", () => {
  const ir = parseSceneIr({
    objects: [{ id: 752, name: "global", solid: true, visible: { value: true, script: "export function update() { return true; }" } }],
  });
  assert.deepEqual(ir.nodes[0], {
    kind: "unsupported",
    id: "752",
    name: "global",
    sourceType: "script-host",
    reason: "Non-visual SceneScript host; handled by the script runtime.",
  });
  assert.equal(ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeTypeUnsupported"), false);
});

test("preserves general gravity and enabled wind as bounded particle forces", () => {
  const ir = parseSceneIr({
    general: {
      gravitydirection: "0 -2 0", gravitystrength: 12,
      winddirection: "3 4 0", windstrength: 20, windenabled: true,
    },
    objects: [],
  });
  assert.deepEqual(evaluateSceneParticleEnvironment(ir.particleEnvironment), {
    gravity: [0, -12, 0], wind: [12, 16, 0],
  });
});

test("disables scene wind without erasing authored gravity", () => {
  const ir = parseSceneIr({ general: { gravitydirection: "1 0 0", gravitystrength: 4, winddirection: "0 1 0", windstrength: 99, windenabled: false }, objects: [] });
  assert.deepEqual(evaluateSceneParticleEnvironment(ir.particleEnvironment), { gravity: [4, 0, 0], wind: [0, 0, 0] });
});

test("preserves dynamic scene camera-shake controls and evaluates a bounded deterministic offset", () => {
  const ir = parseSceneIr({
    general: {
      camerashake: { user: "enable_camera_motion", value: true },
      camerashakeamplitude: 0.5,
      camerashakeroughness: 1,
      camerashakespeed: 1,
    },
    objects: [],
  }, undefined, {}, {
    enable_camera_motion: { type: "bool", value: true },
  } as never);

  assert.deepEqual(ir.cameraShake.enabled, { kind: "user-property", propertyName: "enable_camera_motion", defaultValue: true });
  assert.deepEqual(ir.cameraShake.amplitude, { kind: "constant", value: 0.5 });
  const atOne = evaluateSceneCameraShake(ir.cameraShake, 1.25, { enable_camera_motion: true }, [5381, 2306]);
  const repeated = evaluateSceneCameraShake(ir.cameraShake, 1.25, { enable_camera_motion: true }, [5381, 2306]);
  const later = evaluateSceneCameraShake(ir.cameraShake, 2.25, { enable_camera_motion: true }, [5381, 2306]);
  assert.deepEqual(atOne, repeated);
  assert.notDeepEqual(atOne, later);
  assert.ok(Math.abs(atOne[0]) <= 5381 * 0.005);
  assert.ok(Math.abs(atOne[1]) <= 2306 * 0.005);
  assert.deepEqual(evaluateSceneCameraShake(ir.cameraShake, 1.25, { enable_camera_motion: false }, [5381, 2306]), [0, 0]);
});

test("camera-shake amplitude scales linearly while roughness changes the trajectory", () => {
  const base = parseSceneIr({ general: { camerashake: true, camerashakeamplitude: 0.25, camerashakeroughness: 1, camerashakespeed: 1 }, objects: [] }).cameraShake;
  const doubled = parseSceneIr({ general: { camerashake: true, camerashakeamplitude: 0.5, camerashakeroughness: 1, camerashakespeed: 1 }, objects: [] }).cameraShake;
  const rougher = parseSceneIr({ general: { camerashake: true, camerashakeamplitude: 0.25, camerashakeroughness: 2, camerashakespeed: 1 }, objects: [] }).cameraShake;
  const size: [number, number] = [1920, 1080];
  const low = evaluateSceneCameraShake(base, 3.75, {}, size);
  const high = evaluateSceneCameraShake(doubled, 3.75, {}, size);
  assert.ok(Math.abs(high[0] - low[0] * 2) < 1e-9);
  assert.ok(Math.abs(high[1] - low[1] * 2) < 1e-9);
  assert.notDeepEqual(evaluateSceneCameraShake(rougher, 3.75, {}, size), low);
});

test("maps engine virtual models without inventing an albedo texture", () => {
  const virtualManifest = {
    dependencies: {
      materials: [],
      nodes: [
        { id: "solid", model: { kind: "solid-layer", source: "builtin", solidLayer: true, fullscreen: false, passthrough: false, autosize: false, noPadding: false }, materials: [], shaders: [], compatibility: "fully-supported" },
        { id: "local", model: { kind: "scene-composite", source: "builtin", solidLayer: false, fullscreen: false, passthrough: true, autosize: false, noPadding: false }, materials: [], shaders: [], compatibility: "fully-supported" },
        { id: "project", model: { kind: "project-composite", source: "builtin", solidLayer: false, fullscreen: true, passthrough: true, autosize: true, noPadding: true }, materials: [], shaders: [], compatibility: "fully-supported" },
      ],
    },
  } as never;
  const ir = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [
      { id: "solid", image: "models/util/solidlayer.json", origin: "20 30 0", size: "40 50", color: "0.2 0.3 0.4" },
      { id: "local", image: "models/util/composelayer.json", origin: "100 90 0", size: "80 60", copybackground: false, effects: [] },
      { id: "project", image: "models/util/projectlayer.json", origin: "999 999 0", size: "1 1", effects: [] },
    ],
  }, virtualManifest);
  assert.deepEqual(ir.nodes.map((node) => node.kind), ["solid-layer", "scene-composite", "scene-composite"]);
  const local = ir.nodes[1];
  assert.equal(local.kind, "scene-composite");
  if (local.kind === "scene-composite") assert.equal(local.copyBackground, false);
  const project = ir.nodes[2];
  assert.equal(project.kind, "scene-composite");
  if (project.kind === "scene-composite") {
    assert.equal(project.capture, "project");
    assert.deepEqual(project.size, [320, 180]);
    assert.deepEqual(project.position, { kind: "constant", value: [160, 90, 0] });
  }
  assert.ok(!ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeTextureUnresolved"));
});

test("uses a local zero origin for a child image that omits its transform", () => {
  const ir = parseSceneIr({
    general: { orthogonalprojection: { width: 1920, height: 1080 } },
    objects: [{ id: "parent", name: "Parent", origin: "960 540 0" }, { id: "16", parent: "parent", image: "models/bg.json", size: "1920 1080" }],
  }, manifest);
  const child = ir.nodes.find((node) => node.id === "16");
  assert.equal(child?.kind, "image");
  if (child?.kind === "image") assert.deepEqual(child.position, { kind: "constant", value: [0, 0, 0] });
});

test("isolates a multi-pass or data-texture material instead of displaying its mask as an opaque layer", () => {
  const graphManifest = {
    assets: [{ path: "materials/fullscreen-mask.tex", texture: { channelLayout: "r", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{ id: "mask", materials: ["materials/fullscreen-mask.json"], compatibility: "base-layer-only" }],
      materials: [{
        path: "materials/fullscreen-mask.json",
        blendMode: "normal",
        textures: [{ path: "materials/fullscreen-mask.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/fullscreen.frag", source: "package", role: "layer-required" }],
        passes: [{ index: 0, shader: "shaders/fullscreen", blendMode: "normal", textures: [{ path: "materials/fullscreen-mask.tex", slot: "pass0[0]" }], combos: [], target: "_rt_composite" }],
        referencedByNodes: ["mask"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "mask", image: "models/fullscreen-mask.json", size: "1920 1080" }] }, graphManifest);
  assert.equal(ir.nodes[0]?.kind, "unsupported");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeMaterialGraphRequired"));
});

test("retains a one-pass RGBA builtin material as a direct raster layer", () => {
  const directManifest = {
    assets: [{ path: "materials/bg.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{ id: "bg", materials: ["materials/bg.json"], compatibility: "fully-supported" }],
      materials: [{
        path: "materials/bg.json",
        blendMode: "translucent",
        textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/generic.vert", source: "builtin", role: "layer-required" }],
        passes: [{ index: 0, shader: "generic", blendMode: "translucent", textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }], combos: [], target: undefined }],
        referencedByNodes: ["bg"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "bg", image: "models/bg.json", size: "1920 1080" }] }, directManifest);
  assert.equal(ir.nodes[0]?.kind, "image");
});

test("keeps the canonical external genericimage4 base raster-safe", () => {
  const externalGenericManifest = {
    assets: [{ path: "materials/bg.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{ id: "bg", materials: ["materials/bg.json"], compatibility: "supported-with-effect-fallback" }],
      materials: [{
        path: "materials/bg.json",
        blendMode: "translucent",
        textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }],
        shaders: [
          { path: "shaders/genericimage4.vert", source: "external", resolvedPath: "E:/wallpaper_engine/assets/shaders/genericimage4.vert", role: "layer-required" },
          { path: "shaders/genericimage4.frag", source: "external", resolvedPath: "E:/wallpaper_engine/assets/shaders/genericimage4.frag", role: "layer-required" },
        ],
        passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }], combos: [] }],
        referencedByNodes: ["bg"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "bg", image: "models/bg.json", size: "1920 1080" }] }, externalGenericManifest);
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.equal(ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeMaterialGraphRequired"), false);
});

test("keeps a one-texture genericimage4 LIGHTING/REFLECTION material as an explicit unlit base preview", () => {
  const previewManifest = {
    assets: [{ path: "materials/bg.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{ id: "bg", materials: ["materials/bg.json"], compatibility: "supported-with-effect-fallback" }],
      materials: [{
        path: "materials/bg.json",
        blendMode: "translucent",
        textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }],
        passes: [{
          index: 0,
          shader: "genericimage4",
          blendMode: "translucent",
          textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }],
          combos: ["LIGHTING", "REFLECTION"],
          constants: { metallic: 0, roughness: 0 },
        }],
        referencedByNodes: ["bg"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "bg", image: "models/bg.json", size: "1920 1080" }] }, previewManifest);
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "UnlitGenericLightingReflectionBasePreview"));
});

test("preserves point and directional lights as non-drawable SceneIR inputs", () => {
  const ir = parseSceneIr({
    objects: [
      { id: 10, light: "lpoint", parent: 7, origin: "10 20 30", color: "0.1 0.2 0.3", intensity: 25, radius: 512, castshadow: true },
      { id: 11, light: "ldirectional", angles: "0 45 0", cascadedistance0: 100, cascadedistance1: 200, cascadedistance2: 400 },
    ],
  });
  assert.equal(ir.nodes.length, 0, "lights must not become unsupported draw nodes");
  assert.equal(ir.lights.length, 2);
  assert.deepEqual(ir.lights[0], {
    kind: "point", id: "10", parentId: "7",
    visible: { kind: "constant", value: true },
    position: { kind: "constant", value: [10, 20, 30] },
    rotation: { kind: "constant", value: [0, 0, 0] },
    color: { kind: "constant", value: [0.1, 0.2, 0.3] },
    intensity: { kind: "constant", value: 25 },
    radius: { kind: "constant", value: 512 },
    castShadow: true,
  });
  assert.equal(ir.lights[1]?.kind, "directional");
  assert.deepEqual(ir.lights[1]?.cascadeDistances, [100, 200, 400]);
});

test("accepts compact serialized point and directional light spellings", () => {
  const ir = parseSceneIr({
    objects: [
      { id: "point", light: "point", origin: "1 2 3", radius: 256 },
      { id: "sun", light: "directional", angles: "0 90 0" },
    ],
  });
  assert.deepEqual(ir.lights.map((light) => [light.id, light.kind]), [["point", "point"], ["sun", "directional"]]);
  assert.equal(ir.diagnostics.some((diagnostic) => diagnostic.code === "LightTypeUnsupported"), false);
});

test("keeps ambient lighting separate from the scene clear colour", () => {
  const ir = parseSceneIr({
    general: { clearcolor: "0.7 0.7 0.7", ambientcolor: "0.3 0.2 0.1" },
    objects: [],
  });
  assert.deepEqual(ir.clearColor, [0.7, 0.7, 0.7, 1]);
  assert.deepEqual(ir.ambientColor, [0.3, 0.2, 0.1]);
});

test("does not flatten genericimage4 lighting/reflection when PBR controls are non-zero", () => {
  const ir = parseSceneIr({ objects: [{ id: "variant", image: "models/variant.json", size: "1920 1080" }] }, {
    assets: [{ path: "materials/variant.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{ id: "variant", materials: ["materials/variant.json"], compatibility: "fully-supported" }],
      materials: [{
        path: "materials/variant.json",
        blendMode: "translucent",
        textures: [{ path: "materials/variant.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }],
        passes: [{
          index: 0,
          shader: "genericimage4",
          blendMode: "translucent",
          textures: [{ path: "materials/variant.tex", slot: "pass0[0]" }],
          combos: ["lighting", "reflection"],
          constants: { metallic: .25, roughness: 0 },
        }],
        referencedByNodes: ["variant"],
      }],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "unsupported");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.message.includes("combo lighting, reflection")));
});

test("uses a decoded display preview for a verified single encoded base sampler only", () => {
  const encodedManifest = {
    assets: [{ path: "materials/bg.tex", texture: { channelLayout: "encoded", width: 1920, height: 1080 }, debugPreviews: ["materials/bg.display.png"] }],
    dependencies: {
      nodes: [{ id: "bg", materials: ["materials/bg.json"], compatibility: "fully-supported" }],
      materials: [{ path: "materials/bg.json", blendMode: "translucent", textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }], shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }], passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }], combos: [] }], referencedByNodes: ["bg"] }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "bg", image: "models/bg.json", size: "1920 1080" }] }, encodedManifest);
  assert.equal(ir.nodes[0]?.kind, "image");
});

test("evaluates looping typed timelines with interpolation", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      alpha: {
        value: 0,
        timeline: { duration: 2, loop: true, keyframes: [{ time: 0, value: 0 }, { time: 2, value: 1 }] },
      },
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(evaluateProperty(node.opacity, 1), 0.5);
  assert.equal(evaluateProperty(node.opacity, 2.5), 0.25);
});

test("animated effect constants follow the scene clock independently of their editor preview", () => {
  const animation = { options: { fps: 30, length: 90, mode: "single" }, c0: [{ frame: 0, value: 0 }, { frame: 60, value: 1 }] };
  const amount = materialConstantRuntimeProperty({ value: 0.958, animation });
  assert.equal(amount?.kind, "timeline");
  for (const [t, expected] of [[0, 0], [1, 0.5], [2, 1], [8, 1]]) assert.equal(evaluateProperty(amount!, t), expected);
  assert.equal(materialConstantRuntimeProperty({ value: 1, user: "amount" }), undefined);
  assert.equal(materialConstantRuntimeProperty({ value: 1, animation: { ...animation, options: { startpaused: true } } }), undefined);
});

test("scalar component tracks animate opacity and hold their last key for a single run", () => {
  const ir = parseSceneIr({ objects: [{ id: 16, image: "models/bg.json", alpha: {
    value: 0.83, animation: { options: { fps: 30, length: 600, mode: "single" },
      c0: [{ frame: 0, value: 0 }, { frame: 297, value: 0 }, { frame: 327, value: 0.8 }, { frame: 555, value: 0.1 }] },
  } }] }, manifest);
  const node = ir.nodes[0];
  assert.ok(node.kind === "image");
  assert.equal(evaluateProperty(node.opacity, 2), 0);
  assert.ok(Math.abs(evaluateProperty(node.opacity, 10.4) - 0.4) < 1e-6);
  assert.equal(evaluateProperty(node.opacity, 22), 0.1);
});

test("preserves bounded component timelines as the input stage of SceneScript composition", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      origin: {
        value: "960 540 0",
        animation: {
          c0: [{ frame: 0, value: 490, front: { enabled: true } }, { frame: 180, value: 0 }],
          c1: [{ frame: 0, value: 0 }, { frame: 180, value: 0 }],
          c2: [{ frame: 0, value: 0 }, { frame: 180, value: 0 }],
          options: { fps: 60, length: 180, mode: "single" },
          relative: true,
        },
        script: "export function cursorMove(event) { thisLayer.origin = event.worldPosition; }",
      },
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(node.position.kind, "script");
  if (node.position.kind !== "script") return;
  assert.equal(node.position.timeline?.tracks.length, 1);
  assert.deepEqual(evaluateProperty(node.position, 0), [1450, 540, 0]);
  assert.deepEqual(evaluateProperty(node.position, 1.5), [1205, 540, 0]);
  assert.deepEqual(evaluateProperty(node.position, 3), [960, 540, 0]);
  assert.deepEqual(evaluateProperty(node.position, 4), [960, 540, 0]);
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "TimelineScriptCompositionMapped" && diagnostic.nodeId === "16"));
});

test("maps standard Scroll with user-controlled speed and visibility", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      effects: [{
        file: "effects/scroll/effect.json",
        visible: { user: "scrollEnabled", value: true },
        passes: [{ constantshadervalues: {
          repeat: "2 3",
          speedx: { user: "sdx", value: 0.1 },
          speedy: { user: "sdy", value: 0 },
        } }],
      }],
    }],
  }, manifest, {}, {
    scrollEnabled: { type: "bool", value: true },
    sdx: { type: "slider", value: 0.25 },
    sdy: { type: "slider", value: 0.125 },
  } as never);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const scroll = node.effects.find((effect) => effect.kind === "scroll");
  assert.equal(scroll?.kind, "scroll");
  if (!scroll || scroll.kind !== "scroll") return;
  assert.deepEqual(evaluateScrollUv(scroll, 2, ir.userPropertyValues), { offset: [0.25, 0.09375], repeat: [2, 3] });
  assert.deepEqual(evaluateScrollUv(scroll, 2, { ...ir.userPropertyValues, scrollEnabled: false }), { offset: [0, 0], repeat: [1, 1] });
});

test("preserves Scroll audio speed as a bounded SceneScript effect binding", () => {
  const audioScript = `
    const audioBuffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    export function update() { return audioBuffer.average[0] * 0.1; }
  `;
  const ir = parseSceneIr({ objects: [{
    id: 16,
    image: "models/bg.json",
    effects: [{ file: "effects/scroll/effect.json", passes: [{ constantshadervalues: {
      speedx: 0,
      speedy: { value: 0.1, script: audioScript },
    } }] }],
  }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const scroll = node.effects.find((effect) => effect.kind === "scroll");
  assert.equal(scroll?.kind, "scroll");
  if (!scroll || scroll.kind !== "scroll") return;
  assert.equal(scroll.speedY.kind, "script");
  assert.equal(scroll.scriptBindings?.[0]?.bindingPath, "effects[0].passes[0].constantshadervalues.speedy");
  assert.equal(scroll.scriptBindings?.[0]?.value, scroll.speedY);
});

test("maps safe effects and sprite-sheet metadata without executing scripts", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      sequence: { columns: 4, rows: 2, frames: 8, fps: 12 },
      effects: [{ file: "effects/shake/effect.json", passes: [{ constantshadervalues: { speed: 2, strength: 0.1, friction: "1 1", bounds: "0 1" }, textures: [null, "masks/shake-flow"] }] }],
      opacity: { value: 0.7, script: "throw new Error('must not run')" },
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.sequence, { columns: 4, rows: 2, frameCount: 8, fps: 12, loop: true });
  assert.deepEqual(node.effects, [{ kind: "shake-local", speed: 2, strength: 0.1, friction: [1, 1], bounds: [0, 1], direction: 0, flowTextureId: "materials/masks/shake-flow.tex", opacityTextureId: undefined }]);
  assert.equal(evaluateProperty(node.opacity, 100), 0.7);
});

test("keeps a material-declared Puppet atlas in mesh space while preserving its texture frame selection", () => {
  const puppetManifest = {
    assets: [{ path: "materials/c010_idle00.tex", texture: { width: 4190, height: 7200 } }],
    dependencies: {
      nodes: [{
        id: "13",
        materials: ["materials/c010_idle00.json"],
        puppetPath: "models/c010_idle00_puppet.mdl",
        compatibility: "supported-with-effect-fallback",
      }],
      materials: [{
        path: "materials/c010_idle00.json",
        blendMode: "translucent",
        spriteSheet: true,
        textures: [{ path: "materials/c010_idle00.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: ["13"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 13, image: "models/c010_idle00.json", size: "419 900", sequence: { columns: 10, rows: 8, frames: 80 } }] }, puppetManifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(node.sequence, undefined);
  assert.deepEqual(node.puppetSequence, { columns: 10, rows: 8, frameCount: 80, fps: 30, loop: true });
  assert.equal(node.puppetPath, "models/c010_idle00_puppet.mdl");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "PuppetSpriteSequenceMapped"));
});

test("preserves bounded Puppet animation layer controls for the runtime", () => {
  const puppetManifest = {
    dependencies: {
      nodes: [{ id: "107", materials: ["materials/eyes.json"], puppetPath: "models/eyes_puppet.mdl", visualKind: "puppet-mesh", cropOffset: [31.5, -12], compatibility: "supported-with-effect-fallback" }],
      materials: [{
        path: "materials/eyes.json", blendMode: "translucent",
        textures: [{ path: "materials/eyes.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["107"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{
    id: 107,
    image: "models/eyes.json",
    size: "176 183",
    animationlayers: [{ animation: 274, name: "blink", rate: { user: "blinkRate", value: 1 }, blend: 0.75, visible: true, additive: false }],
  }] }, puppetManifest, {}, { blinkRate: { type: "slider", value: 1.2 } } as never);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(node.puppetPath, "models/eyes_puppet.mdl");
  assert.deepEqual(node.puppetCropOffset, [31.5, -12]);
  assert.equal(node.puppetAnimationLayers?.[0]?.animationId, 274);
  assert.deepEqual(node.puppetAnimationLayers?.[0]?.rate, { kind: "user-property", defaultValue: 1, propertyName: "blinkRate" });
  assert.deepEqual(node.puppetAnimationLayers?.[0]?.blend, { kind: "constant", value: 0.75 });
  assert.equal(ir.diagnostics.some((diagnostic) => diagnostic.code === "PuppetStaticFallback"), false);
});

test("preserves static model crop offsets separately from Puppet mesh metadata", () => {
  const manifest = {
    dependencies: {
      nodes: [{ id: "crop", materials: ["materials/overlay.json"], cropOffset: [143.5, 370], visualKind: "static-raster", compatibility: "fully-supported" }],
      materials: [{ path: "materials/overlay.json", blendMode: "translucent", textures: [{ path: "materials/overlay.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["crop"] }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "crop", image: "models/overlay.json", size: "349 204" }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.modelCropOffset, [143.5, 370]);
  assert.equal(node.puppetCropOffset, undefined);
});

test("recognizes explicit init-time Puppet animation stops without executing SceneScript", () => {
  const puppetManifest = {
    dependencies: {
      nodes: [{ id: "108", materials: ["materials/body.json"], puppetPath: "models/body_puppet.mdl", visualKind: "puppet-mesh", compatibility: "fully-supported" }],
      materials: [{ path: "materials/body.json", blendMode: "translucent", textures: [{ path: "materials/body.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["108"] }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{
    id: 108,
    image: "models/body.json",
    size: "100 100",
    animationlayers: [
      { animation: 1, name: "body", visible: true, blend: 1, rate: 1, additive: false },
      {
        animation: 2,
        name: "head",
        visible: {
          value: true,
          scriptproperties: { name: "head" },
          script: "export function init(value) { thisLayer.getAnimationLayer(scriptProperties.name).stop(); return value; }",
        },
        blend: 1,
        rate: 1,
        additive: true,
      },
    ],
  }] }, puppetManifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(node.puppetAnimationLayers?.[0]?.initialPlayback, undefined);
  assert.equal(node.puppetAnimationLayers?.[1]?.initialPlayback, "stopped");
});

test("maps a static MDLA event gate without executing SceneScript", () => {
  const puppetManifest = {
    dependencies: {
      nodes: [{ id: "109", materials: ["materials/body.json"], puppetPath: "models/body_puppet.mdl", visualKind: "puppet-mesh", compatibility: "fully-supported" }],
      materials: [{ path: "materials/body.json", blendMode: "translucent", textures: [{ path: "materials/body.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["109"] }],
    },
  } as never;
  const source = "let wait = true; export function init() { thisLayer.getAnimationLayer(scriptProperties.name).stop(); } export function animationEvent(event) { if (wait && event.name == scriptProperties.event) { wait = false; thisLayer.getAnimationLayer(scriptProperties.name).play(); } }";
  const ir = parseSceneIr({ objects: [{
    id: 109,
    image: "models/body.json",
    size: "100 100",
    animationlayers: [{ animation: 2, name: "head", visible: { value: true, scriptproperties: { event: "start-head", name: "head" }, script: source }, blend: 1, rate: 1, additive: true }],
  }] }, puppetManifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.puppetAnimationLayers?.[0]?.startOnAnimationEvent, { name: "start-head", once: true });
});

test("maps only an unconditional self-animation startup seek and retains additive motion strength", () => {
  const manifest = { dependencies: {
    nodes: [{ id: "36", materials: ["materials/body.json"], puppetPath: "models/body_puppet.mdl", visualKind: "puppet-mesh", compatibility: "fully-supported" }],
    materials: [{ path: "materials/body.json", blendMode: "translucent", textures: [{ path: "materials/body.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["36"] }],
  } } as never;
  const helper = `function seek(a, progress=1) { a.play(); a.setFrame(a.frameCount * progress); }
    shared.startAt = seek;`;
  const caller = `export function init(value) {
    shared.startAt('addEndedCallback' in thisObject ? thisObject : thisObject.getAnimation(), scriptProperties.progress);
    return value;
  }`;
  function initialFraction(definition: string, script: string) {
    const node = parseSceneIr({ objects: [{ id: 36, image: "models/body.json", size: "64 64",
      animationlayers: [{ animation: 1, visible: { value: true, scriptproperties: { progress: 0.15 }, script } }],
    }, { id: 37, visible: { script: definition } }] }, manifest).nodes[0];
    assert.ok(node.kind === "image");
    return node.puppetAnimationLayers![0].initialFrameFraction;
  }
  assert.equal(initialFraction(helper, caller), 0.15);
  assert.equal(initialFraction("", caller), undefined);
  assert.equal(initialFraction(helper.replace("* progress", "+ progress"), caller), undefined);
  assert.equal(initialFraction(helper, caller.replace("shared.", "if (value) shared.")), undefined);
  assert.equal(initialFraction(helper, caller.replace("thisObject.getAnimation()", "other.getAnimation()")), undefined);
  assert.equal(initialFraction(helper + " shared.startAt = other;", caller), undefined);
  const seek = "a.setFrame(a.frameCount * scriptProperties.offset)";
  const script = `export function init(value) { const a = 'addEndedCallback' in thisObject ? thisObject : thisObject.getAnimation(); a.play(); ${seek}; return value; }`;
  const scripts = [script, script.replace("init(value)", "update(value)"), script.replace(seek, `if (value) ${seek}`), script.replace(seek, seek.replace("a.frameCount", "b.frameCount"))];
  const node = parseSceneIr({ objects: [{
    id: 36, image: "models/body.json", size: "64 64",
    animationlayers: scripts.map((script, animation) => ({
      animation, additive: animation === 0, blend: { user: "amount", value: 1.3 },
      visible: { value: true, scriptproperties: { offset: 0.93 }, script },
    })),
  }] }, manifest).nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const layers = node.puppetAnimationLayers!;
  assert.deepEqual(layers.map(layer => layer.initialFrameFraction), [0.93, undefined, undefined, undefined]);
  assert.deepEqual(layers[0].blend, { kind: "user-property", propertyName: "amount", defaultValue: 1.3 });
  assert.deepEqual(layers[1].blend, { kind: "user-property", propertyName: "amount", defaultValue: 1 });
});

test("prefers TEXS frame rectangles and variable durations over grid FPS inference", () => {
  const texsManifest = {
    assets: [{ path: "materials/c010_idle00.tex", texture: {
      width: 12,
      height: 4,
      animation: {
        version: "TEXS0003",
        frameWidth: 4,
        frameHeight: 4,
        totalDuration: 0.12,
        frames: [
          { imageIndex: 0, duration: 0.03, x: 0, y: 0, width: 4, height: 4 },
          { imageIndex: 0, duration: 0.07, x: 4, y: 0, width: 4, height: 4 },
          { imageIndex: 0, duration: 0.02, x: 8, y: 0, width: 4, height: 4 },
        ],
      },
    } }],
    dependencies: {
      nodes: [{ id: "13", materials: ["materials/c010_idle00.json"], compatibility: "supported-with-effect-fallback" }],
      materials: [{
        path: "materials/c010_idle00.json", blendMode: "translucent", spriteSheet: true,
        textures: [{ path: "materials/c010_idle00.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["13"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 13, image: "models/c010_idle00.json", size: "4 4" }] }, texsManifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image" || !node.sequence) return;
  assert.equal(node.sequence.frameCount, 3);
  assert.equal(node.sequence.totalDuration, 0.12000000000000001);
  assert.deepEqual(node.sequence.textureSize, [12, 4]);
  assert.equal(evaluateSpriteSequenceFrame(node.sequence, 0.029).index, 0);
  assert.equal(evaluateSpriteSequenceFrame(node.sequence, 0.03).index, 1);
  assert.equal(evaluateSpriteSequenceFrame(node.sequence, 0.099).index, 1);
  assert.equal(evaluateSpriteSequenceFrame(node.sequence, 0.1).index, 2);
  assert.equal(evaluateSpriteSequenceFrame(node.sequence, 0.121).index, 0);
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "SpriteSheetMetadataMapped"));
});

test("isolates a declared sprite sheet whose texture is not an exact node-sized grid", () => {
  const invalidManifest = {
    assets: [{ path: "materials/atlas.tex", texture: { width: 1000, height: 700 } }],
    dependencies: {
      nodes: [{ id: "atlas", materials: ["materials/atlas.json"], compatibility: "supported-with-effect-fallback" }],
      materials: [{
        path: "materials/atlas.json", blendMode: "translucent", spriteSheet: true,
        textures: [{ path: "materials/atlas.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["atlas"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: "atlas", image: "models/atlas.json", size: "333 350" }] }, invalidManifest);
  assert.equal(ir.nodes[0].kind, "unsupported");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "SpriteSheetGridUnsupported"));
});

test("keeps local Shake groups on their original sides of WaterFlow", () => {
  const shake = (speed: number) => ({
    kind: "shake-local", speed, strength: 0.1, friction: [1, 1], bounds: [0, 1], direction: 0,
    flowTextureId: `materials/masks/shake-${speed}.tex`,
  });
  const partition = partitionLocalShakeEffects([
    { kind: "iris" }, shake(1), { kind: "water-wave" }, shake(2),
    { kind: "water-flow" }, { kind: "water-wave" }, shake(3), shake(4), { kind: "foliage-sway" }, shake(5),
  ] as never);
  assert.equal(partition.waterFlowIndex, 4);
  assert.deepEqual(partition.before.map(({ effect }) => effect.speed), [1, 2]);
  assert.deepEqual(partition.after.map(({ effect }) => effect.speed), [3, 4, 5]);
});

test("segments mapped UV effects in their original Wallpaper Engine order", () => {
  const displacement = (kind: "iris" | "water-wave" | "foliage-sway" | "water-ripple") => ({ kind });
  const shake = { kind: "shake-local" };
  const effects = [
    displacement("iris"), shake,
    displacement("water-wave"), displacement("water-wave"), displacement("water-wave"), shake,
    { kind: "water-flow" },
    displacement("water-wave"), displacement("water-wave"), shake, shake,
    displacement("foliage-sway"), shake,
    { kind: "glitter" }, { kind: "god-rays" },
    displacement("water-ripple"), displacement("water-wave"), displacement("water-wave"), displacement("iris"),
  ] as never;
  const segments = segmentOrderedLayerEffects(effects);
  assert.deepEqual(segments.map(({ kind, effectIndexes }) => [kind, effectIndexes.length]), [
    ["displacement", 1], ["shake", 1], ["displacement", 3], ["shake", 1], ["water-flow", 1],
    ["displacement", 2], ["shake", 2], ["displacement", 1], ["shake", 1], ["glitter", 1], ["god-rays", 1], ["displacement", 4],
  ]);
});

test("unmasked UV effects retain motion and explicit masks still require their texture", () => {
  const ir = parseSceneIr({ objects: [{ id: 16, image: "models/bg.json", effects: [
    { file: "effects/foliagesway/effect.json", passes: [{ constantshadervalues: { speeduv: 0 }, textures: [null, null, "customnoise"] }] },
    { file: "effects/waterripple/effect.json", passes: [{ textures: [null, null, "normal"] }] },
    { file: "effects/foliagesway/effect.json", passes: [{ combos: { MASK: 1 } }] },
    { file: "effects/waterripple/effect.json", passes: [{ combos: { MASK: 1 }, textures: [null, null, "normal"] }] },
    { file: "effects/waterripple/effect.json", passes: [{ textures: [null, "mask"] }] },
  ] }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects.map(e => e.kind), ["foliage-sway", "water-ripple"]);
  const [sway, ripple] = node.effects;
  assert.ok(sway.kind === "foliage-sway" && !sway.maskTextureId && sway.speed === 0);
  assert.equal(sway.noiseTextureId, "materials/customnoise.tex");
  assert.ok(ripple.kind === "water-ripple" && !ripple.maskTextureId);
  assert.equal(ripple.normalTextureId, "materials/normal.tex");
  assert.equal(ir.diagnostics.filter(d => d.code === "FoliageSwayMaskMissing").length, 1);
  assert.equal(ir.diagnostics.filter(d => d.code === "WaterRippleTextureMissing").length, 2);
});

test("maps masked foliage, Glitter, and GodRays fallback while honoring effect visibility", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      effects: [
        { file: "effects/foliagesway/effect.json", passes: [{ constantshadervalues: { speeduv: 6.49, strength: 0.35, phase: 0.69, power: 1.42, scale: 0.14, ratio: 0.3, scrolldirection: -0.90296964 }, textures: [null, "masks/foliage"] }] },
        { file: "effects/glitter/effect.json", passes: [
          { constantshadervalues: { speed: 0.69, density: 0.19 } },
          { constantshadervalues: { alpha: 0.71, color: "1 0.5 0.25", scale: 2.88 }, textures: [null, null, "masks/glitter"] },
        ] },
        { file: "effects/glitter/effect.json", visible: { user: "disabled", value: false }, passes: [{ constantshadervalues: { speed: 2, density: 1 } }] },
        { file: "effects/godrays/effect.json", passes: [
          { constantshadervalues: { raythreshold: 0.06, noisespeed: 0.53, noiseamount: 0.5, noisescale: 4.47, noisesmoothness: 0.205 }, textures: [null, "masks/godrays"] },
          { constantshadervalues: { center: "0.5 0.5", color: "1 1 1", rayintensity: 0.55, raylength: 0.01 } },
        ] },
        { file: "effects/waterwaves/effect.json", passes: [{ constantshadervalues: { speed: 100 } }] },
      ],
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const activeEffects = node.effects.filter((effect) => isBuiltinEffectEnabled(effect, ir.userPropertyValues));
  assert.deepEqual(activeEffects, [
    { kind: "foliage-sway", speed: 6.49, strength: 0.35, phase: 0.69, power: 1.42, noiseScale: 0.14, ratio: 0.3, direction: -0.90296964, maskTextureId: "materials/masks/foliage.tex" },
    { kind: "glitter", speed: 0.69, density: 0.19, scale: 2.88, opacity: 0.71, color: [1, 0.5, 0.25], maskTextureId: "materials/masks/glitter.tex" },
    { kind: "god-rays", threshold: 0.06, noiseAmount: 0.5, noiseScale: 4.47, noiseSmoothness: 0.205, noiseSpeed: 0.53, center: [0.5, 0.5], rayLength: 0.01, intensity: 0.55, color: [1, 1, 1], samples: 30, maskTextureId: "materials/masks/godrays.tex" },
    { kind: "water-wave", speed: 50, scale: 200, exponent: 1, strength: 0.1, direction: 0, scriptBindings: [] },
  ]);
  const gatedEffect = node.effects.find((effect) => effect.gate?.propertyName === "disabled");
  assert.equal(gatedEffect?.kind, "glitter");
  assert.equal(gatedEffect ? isBuiltinEffectEnabled(gatedEffect, ir.userPropertyValues) : true, false);
  assert.match(ir.diagnostics.find((item) => item.code === "BuiltinEffectMapped")?.message ?? "", /foliage-sway, glitter, god-rays/);
});

test("maps a bounded masked Swing layer deformation", () => {
  const ir = parseSceneIr({ objects: [{
    id: 16,
    image: "models/bg.json",
    effects: [{
      file: "effects/swing/effect.json",
      passes: [{
        constantshadervalues: { amount: 0.15, center: 1.7857699, feather: 0.01, phase: 0, point0: "0.76329 0.00244", point1: "0.81797 -0.01991", size: 0.21052422, speed: 1.26 },
        textures: [null, "masks/swing_mask"],
      }],
    }],
  }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects, [{
    kind: "swing",
    speed: 1.26,
    amount: 0.15,
    phase: 0,
    center: 1.7857699,
    feather: 0.01,
    point0: [0.76329, 0.00244],
    point1: [0.81797, -0.01991],
    size: 0.21052422,
    maskTextureId: "materials/masks/swing_mask.tex",
  }]);
  assert.deepEqual(segmentOrderedLayerEffects(node.effects).map(({ kind }) => kind), ["displacement"]);
});

test("maps directional GodRays to a bounded off-canvas caster", () => {
  const ir = parseSceneIr({ objects: [{
    id: 16,
    image: "models/bg.json",
    effects: [{ file: "effects/godrays/effect.json", passes: [
      { constantshadervalues: { raythreshold: 0.16 }, textures: [null, "masks/rays"] },
      { combos: { CASTER: 1 }, constantshadervalues: { direction: Math.PI, color: "1 1 1", rayintensity: 0.41, raylength: 0.01 } },
    ] }],
  }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const rays = node.effects.find((effect) => effect.kind === "god-rays");
  assert.equal(rays?.kind, "god-rays");
  assert.ok(rays?.kind === "god-rays" && rays.center[0] > 3);
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "GodRaysDirectionalApproximated"));
});

test("maps standard Blur and resolves its Wallpaper Engine user-property gate", () => {
  const source = { objects: [{
    id: 16,
    image: "models/bg.json",
    effects: [{
      file: "effects/blur/effect.json",
      visible: { user: "rain", value: false },
      passes: [
        { id: 1 },
        { constantshadervalues: { scale: "0.8 1.2" }, combos: { KERNEL: 0 } },
        { constantshadervalues: { scale: "0.8 1.2" }, combos: { VERTICAL: 1 } },
        { combos: { BLURALPHA: 1 }, textures: [null, "masks/blur"] },
      ],
    }],
  }] };
  const disabled = parseSceneIr(source, manifest, {}, { rain: { type: "bool", text: "雨滴", value: false } });
  const disabledNode = disabled.nodes[0];
  assert.equal(disabledNode.kind, "image");
  if (disabledNode.kind !== "image") return;
  assert.deepEqual(disabledNode.effects[0], {
    kind: "blur",
    scale: [0.8, 1.2],
    kernel: 13,
    blurAlpha: true,
    maskTextureId: "materials/masks/blur.tex",
    gate: { propertyName: "rain", defaultValue: false },
  });
  assert.equal(isBuiltinEffectEnabled(disabledNode.effects[0], disabled.userPropertyValues), false);

  const enabled = parseSceneIr(source, manifest, {}, { rain: { type: "bool", text: "雨滴", value: true } });
  const enabledNode = enabled.nodes[0];
  assert.equal(enabledNode.kind, "image");
  if (enabledNode.kind !== "image") return;
  assert.equal(isBuiltinEffectEnabled(enabledNode.effects[0], enabled.userPropertyValues), true);
  assert.deepEqual(segmentOrderedLayerEffects(enabledNode.effects).map(({ kind }) => kind), ["blur"]);
});

test("maps BlurPrecise on a safe raster-text fallback without executing SceneScript", () => {
  const ir = parseSceneIr({
    general: { orthogonalprojection: { width: 8192, height: 4096 } },
    objects: [{
      id: 26,
      name: "Clock",
      text: { value: "12:34", script: "throw new Error('must not run')" },
      font: "fonts/workshop/clock.otf",
      pointsize: 32,
      padding: 32,
      horizontalalign: "center",
      verticalalign: "center",
      origin: "4098 3542 0",
      size: "387 219",
      effects: [{
        file: "effects/workshop/2981960200/blurprecise/effect.json",
        visible: true,
        passes: [
          { constantshadervalues: { scale: "1.28 1.1" } },
          { combos: { ENABLEMASK: 1, VERTICAL: 1 }, constantshadervalues: { scale: "1.2 1.33" } },
        ],
      }],
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.rasterText, {
    value: "12:34",
    valueProperty: {
      kind: "script",
      defaultValue: "12:34",
      scriptRef: "throw new Error('must not run')",
      scriptProperties: {},
    },
    fontPath: "fonts/workshop/clock.otf",
    pointSize: 32,
    padding: [32, 32],
    spacing: [0, 0],
    horizontalAlign: "center",
    verticalAlign: "center",
    anchor: "none",
    scripted: true,
    dynamicBinding: undefined,
  });
  assert.deepEqual(node.effects, [{
    kind: "blur-precise",
    scale: [1.28, 1.33],
    kernel: 13,
    blurAlpha: true,
    maskTextureId: undefined,
  }]);
  assert.deepEqual(segmentOrderedLayerEffects(node.effects).map(({ kind }) => kind), ["blur-precise"]);
  assert.ok(ir.diagnostics.some((item) => item.code === "TextScriptStaticFallback"));
});

test("resolves a user-bound raster text point size from the project default", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 23,
      text: "UNCLE.",
      pointsize: { user: "title_size", value: 32 },
      size: "970 332",
    }],
  }, undefined, {}, {
    title_size: { type: "slider", text: "Title size", value: 60 },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  assert.equal(node.kind === "image" ? node.rasterText?.pointSize : undefined, 60);
});

test("preserves raster text width and row limits", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 253,
      text: "Fashion trends Personalization Young and fashionable Individualistic trends distinctive",
      pointsize: 6,
      size: "293 165",
      limitwidth: true,
      maxwidth: 306.26855,
      limitrows: true,
      maxrows: 5,
      limituseellipsis: false,
    }],
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  assert.deepEqual(node.kind === "image" ? {
    limitWidth: node.rasterText?.limitWidth,
    maxWidth: node.rasterText?.maxWidth,
    limitRows: node.rasterText?.limitRows,
    maxRows: node.rasterText?.maxRows,
    ellipsis: node.rasterText?.ellipsis,
  } : undefined, { limitWidth: true, maxWidth: 306.26855, limitRows: true, maxRows: 5, ellipsis: false });
});

test("preserves a user-controlled transform group for nested raster text", () => {
  const ir = parseSceneIr({ objects: [{
    id: 159,
    name: "Calendar Group",
    origin: "1468 1667 0",
    visible: { user: "calendar", value: true },
  }, {
    id: 160,
    parent: 159,
    text: { value: "年\n月\n日" },
    origin: "1406 -39 0",
    size: "293 543",
    anchor: "topleft",
  }] }, manifest, {}, { calendar: { type: "bool", value: false } });
  const group = ir.nodes[0];
  assert.equal(group.kind, "group");
  if (group.kind !== "group") return;
  assert.equal(evaluateProperty(group.visible, 0, ir.userPropertyValues), false);
  assert.deepEqual(evaluateProperty(group.position), [1468, 1667, 0]);
  const text = ir.nodes[1];
  assert.equal(text.kind, "image");
  assert.equal(text.kind === "image" ? text.parentId : undefined, "159");
  assert.equal(text.kind === "image" ? text.rasterText?.anchor : undefined, "topleft");
});

test("preserves Puppet attachments authored on transform-only groups", () => {
  const ir = parseSceneIr({ objects: [{
    id: "head-details",
    name: "Head details",
    parent: "body-puppet",
    attachment: "头",
    origin: "15 20 0",
  }, {
    id: "eye",
    parent: "head-details",
    image: "models/eye.json",
    origin: "5 6 0",
    size: "20 20",
  }] }, manifest);
  const group = ir.nodes.find((node) => node.id === "head-details");
  assert.equal(group?.kind, "group");
  assert.equal(group?.kind === "group" ? group.puppetAttachment : undefined, "头");
});

test("keeps an image parent as a visible image layer", () => {
  const ir = parseSceneIr({ objects: [{
    id: 107,
    name: "Body",
    image: "models/body.json",
    origin: "960 540 0",
    size: "1920 1080",
  }, {
    id: 108,
    parent: 107,
    image: "models/eyes.json",
    origin: "0 0 0",
    size: "200 100",
  }] }, {
    dependencies: {
      nodes: [
        { id: "107", materials: ["materials/body.json"], compatibility: "fully-supported" },
        { id: "108", materials: ["materials/eyes.json"], compatibility: "fully-supported" },
      ],
      materials: [
        { path: "materials/body.json", blendMode: "normal", textures: [{ path: "materials/body.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["107"] },
        { path: "materials/eyes.json", blendMode: "translucent", textures: [{ path: "materials/eyes.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: ["108"] },
      ],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.equal(ir.nodes[1]?.kind, "image");
  assert.equal(ir.nodes[1]?.kind === "image" ? ir.nodes[1].parentId : undefined, "107");
});

test("isolates workshop effect materials instead of exposing auxiliary textures as image layers", () => {
  const ir = parseSceneIr({ objects: [{
    id: 114,
    image: "models/audio-bars.json",
    size: "3840 2160",
  }] }, {
    dependencies: {
      nodes: [{ id: "114", materials: ["materials/workshop/3021673417/effects/Simple_Audio_Bars.json"], compatibility: "supported-with-effect-fallback" }],
      materials: [{
        path: "materials/workshop/3021673417/effects/Simple_Audio_Bars.json",
        blendMode: "translucent",
        textures: [{ path: "materials/workshop/3021673417/effects/noise.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: ["114"],
      }],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "unsupported");
  assert.equal(ir.primaryLayerId, undefined);
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeTextureUnresolved"));
});

test("does not treat a null puppetPath as a Puppet base-pass exception", () => {
  const ir = parseSceneIr({ objects: [{ id: "ribbon", image: "models/ribbon.json", size: "1920 1080" }] }, {
    assets: [{ path: "materials/ribbon.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{
        id: "ribbon",
        puppetPath: null,
        materials: ["materials/ribbon.json", "materials/workshop/effects/required-wave.json"],
        compatibility: "base-layer-only",
      }],
      materials: [
        {
          path: "materials/ribbon.json",
          blendMode: "translucent",
          textures: [{ path: "materials/ribbon.tex", slot: "pass0[0]" }],
          shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }],
          passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/ribbon.tex", slot: "pass0[0]" }], combos: [] }],
          referencedByNodes: ["ribbon"],
        },
        {
          path: "materials/workshop/effects/required-wave.json",
          blendMode: "normal",
          textures: [],
          shaders: [{ path: "shaders/workshop/effects/required-wave.frag", source: "package", role: "layer-required" }],
          passes: [{ index: 0, shader: "workshop/effects/required-wave", blendMode: "normal", textures: [], combos: [] }],
          referencedByNodes: ["ribbon"],
        },
      ],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "unsupported");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeMaterialGraphRequired"));
});

test("keeps an image node when a multi-pass Workshop effect has executable package shader stages", () => {
  const ir = parseSceneIr({ objects: [{ id: "layer", image: "models/layer.json", size: "1920 1080" }] }, {
    assets: [{ path: "materials/layer.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{
        id: "layer",
        materials: [
          "materials/layer.json",
          "materials/workshop/123/effects/blur_x.json",
          "materials/workshop/123/effects/blur_y.json",
        ],
        effects: [{ index: 0, file: "effects/workshop/123/blur/effect.json", visible: true, passes: [] }],
        compatibility: "supported-with-effect-fallback",
      }],
      effects: [{
        path: "effects/workshop/123/blur/effect.json",
        framebuffers: [{ name: "_rt", scale: 0.5 }],
        dependencies: [],
        passes: [
          { index: 0, material: "materials/workshop/123/effects/blur_x.json", target: "_rt", compose: false, binds: [] },
          { index: 1, material: "materials/workshop/123/effects/blur_y.json", compose: false, binds: [{ index: 0, name: "_rt" }] },
        ],
      }],
      materials: [
        {
          path: "materials/layer.json",
          blendMode: "translucent",
          textures: [{ path: "materials/layer.tex", slot: "pass0[0]" }],
          shaders: [
            { path: "shaders/genericimage2.vert", source: "external", resolvedPath: "E:/wallpaper_engine/assets/shaders/genericimage2.vert", role: "layer-required" },
            { path: "shaders/genericimage2.frag", source: "external", resolvedPath: "E:/wallpaper_engine/assets/shaders/genericimage2.frag", role: "layer-required" },
          ],
          passes: [{ index: 0, shader: "genericimage2", blendMode: "translucent", textures: [{ path: "materials/layer.tex", slot: "pass0[0]" }], combos: { VERSION: 2 } }],
          referencedByNodes: ["layer"],
        },
        ...["x", "y"].map((axis) => ({
          path: `materials/workshop/123/effects/blur_${axis}.json`,
          blendMode: "normal",
          textures: [],
          shaders: [
            { path: "shaders/workshop/123/effects/blur.vert", source: "package", role: "layer-required" },
            { path: "shaders/workshop/123/effects/blur.frag", source: "package", role: "layer-required" },
          ],
          passes: [{ index: 0, shader: "workshop/123/effects/blur", blendMode: "normal", textures: [], combos: axis === "y" ? { VERTICAL: 1 } : {} }],
          referencedByNodes: ["layer"],
        })),
      ],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.equal(ir.diagnostics.some((diagnostic) => diagnostic.code === "NodeMaterialGraphRequired"), false);
});

test("isolates generic base shader variants with an unmapped combo", () => {
  const ir = parseSceneIr({ objects: [{ id: "variant", image: "models/variant.json", size: "1920 1080" }] }, {
    assets: [{ path: "materials/variant.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{ id: "variant", materials: ["materials/variant.json"], compatibility: "fully-supported" }],
      materials: [{
        path: "materials/variant.json",
        blendMode: "translucent",
        textures: [{ path: "materials/variant.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/genericimage2.frag", source: "builtin", role: "layer-required" }],
        passes: [{ index: 0, shader: "genericimage2", blendMode: "translucent", textures: [{ path: "materials/variant.tex", slot: "pass0[0]" }], combos: ["version"] }],
        referencedByNodes: ["variant"],
      }],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "unsupported");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.message.includes("combo version")));
});

test("maps the verified single-texture genericimage2 VERSION=2 base profile", () => {
  const ir = parseSceneIr({ objects: [{ id: "legacy-base", image: "models/legacy-base.json", size: "1920 1080" }] }, {
    assets: [{ path: "materials/legacy-base.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
    dependencies: {
      nodes: [{ id: "legacy-base", materials: ["materials/legacy-base.json"], compatibility: "fully-supported" }],
      materials: [{
        path: "materials/legacy-base.json",
        blendMode: "translucent",
        textures: [{ path: "materials/legacy-base.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/genericimage2.frag", source: "builtin", role: "layer-required" }],
        passes: [{ index: 0, shader: "genericimage2", blendMode: "translucent", textures: [{ path: "materials/legacy-base.tex", slot: "pass0[0]" }], combos: { VERSION: 2 }, constants: {} }],
        referencedByNodes: ["legacy-base"],
      }],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.ok(ir.diagnostics.some((diagnostic) => diagnostic.code === "GenericImage2Version2BaseMapped"));
});

test("preserves the verified genericimage2 lighting base only for an authored Puppet mesh", () => {
  const material = {
    path: "materials/puppet.json",
    blendMode: "translucent",
    textures: [
      { path: "materials/albedo.tex", slot: "pass0[0]" },
      { path: "materials/normal.tex", slot: "pass0[1]" },
      { path: "materials/mask.tex", slot: "pass0[2]" },
    ],
    shaders: [{ path: "shaders/genericimage2.frag", source: "builtin", role: "layer-required" }],
    passes: [{
      index: 0,
      shader: "genericimage2",
      blendMode: "translucent",
      textures: [
        { path: "materials/albedo.tex", slot: "pass0[0]" },
        { path: "materials/normal.tex", slot: "pass0[1]" },
        { path: "materials/mask.tex", slot: "pass0[2]" },
      ],
      combos: { VERSION: 2, LIGHTING: 1 },
      constants: {},
    }],
    referencedByNodes: ["character"],
  };
  const assets = ["albedo", "normal", "mask"].map((name) => ({
    path: `materials/${name}.tex`,
    texture: { channelLayout: "rgba", width: 1024, height: 1024 },
  }));
  const scene = { objects: [{ id: "character", image: "models/character.json", size: "1920 1080" }] };
  const withPuppet = parseSceneIr(scene, {
    assets,
    dependencies: {
      nodes: [{ id: "character", materials: [material.path], puppetPath: "models/character_puppet.mdl", compatibility: "fully-supported" }],
      materials: [material],
    },
  } as never);
  assert.equal(withPuppet.nodes[0]?.kind, "image");
  assert.ok(withPuppet.diagnostics.some((diagnostic) => diagnostic.code === "PuppetGenericImage2LightingBaseMapped"));

  const withoutPuppet = parseSceneIr(scene, {
    assets,
    dependencies: {
      nodes: [{ id: "character", materials: [material.path], compatibility: "fully-supported" }],
      materials: [material],
    },
  } as never);
  assert.equal(withoutPuppet.nodes[0]?.kind, "unsupported");
});

test("keeps unknown genericimage2 revisions and active variants isolated", () => {
  for (const combos of [{ VERSION: 3 }, { VERSION: 2, LIGHTING: 1 }]) {
    const ir = parseSceneIr({ objects: [{ id: "variant", image: "models/variant.json", size: "1920 1080" }] }, {
      assets: [{ path: "materials/variant.tex", texture: { channelLayout: "rgba", width: 1920, height: 1080 } }],
      dependencies: {
        nodes: [{ id: "variant", materials: ["materials/variant.json"], compatibility: "fully-supported" }],
        materials: [{
          path: "materials/variant.json",
          blendMode: "translucent",
          textures: [{ path: "materials/variant.tex", slot: "pass0[0]" }],
          shaders: [{ path: "shaders/genericimage2.frag", source: "builtin", role: "layer-required" }],
          passes: [{ index: 0, shader: "genericimage2", blendMode: "translucent", textures: [{ path: "materials/variant.tex", slot: "pass0[0]" }], combos, constants: {} }],
          referencedByNodes: ["variant"],
        }],
      },
    } as never);
    assert.equal(ir.nodes[0]?.kind, "unsupported");
  }
});

test("resolves node runtime properties from project user-property values", () => {
  const ir = parseSceneIr({ objects: [{ id: 16, image: "models/bg.json", visible: { user: "layer", value: false } }] }, manifest, {}, {
    layer: { type: "bool", value: true },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.visible, { kind: "user-property", defaultValue: false, propertyName: "layer" });
  assert.equal(evaluateProperty(node.visible, 0, ir.userPropertyValues), true);
});

test("decodes Wallpaper Engine scalar and string user properties into typed vectors", () => {
  const ir = parseSceneIr({
    general: { clearcolor: { user: "schemeColor", value: "0 0 0" }, clearenabled: true },
    objects: [{
    id: 16,
    image: "models/character.json",
    size: "419 900",
    scale: { user: "characterScale", value: "1 1 1" },
    color: { user: "backgroundColor", value: "1 1 1" },
    }],
  }, manifest, {}, {
    characterScale: { type: "slider", value: 0.75 },
    backgroundColor: { type: "color", value: "0.25 0.5 0.75" },
    schemeColor: { type: "color", value: "0.5 0.125 0.25" },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(evaluateProperty(node.scale, 0, ir.userPropertyValues), [0.75, 0.75, 0.75]);
  assert.deepEqual(evaluateProperty(node.color, 0, ir.userPropertyValues), [0.25, 0.5, 0.75]);
  assert.deepEqual(ir.clearColor, [0.5, 0.125, 0.25, 1]);
});

test("preserves safe script-property values and user-property links for input profiles", () => {
  const script = `
    let dragOffset;
    export function cursorDown(event) { dragOffset = thisLayer.origin.subtract(event.worldPosition); }
    export function cursorMove(event) { thisLayer.origin = event.worldPosition.add(dragOffset); }
    export function cursorUp(event) {}
  `;
  const ir = parseSceneIr({ objects: [{
    id: 16,
    image: "models/bg.json",
    origin: {
      value: "10 20 0",
      script,
      scriptproperties: { gifMove: { user: "dragEnabled", value: false }, weizhix: 10 },
    },
  }] }, manifest, {}, { dragEnabled: { type: "bool", value: true } });
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.equal(node.position.kind, "script");
  if (node.position.kind !== "script") return;
  assert.deepEqual(node.position.scriptProperties, { gifMove: false, weizhix: 10 });
  assert.deepEqual(node.position.scriptPropertyLinks, { gifMove: "dragEnabled" });
});

test("maps bounded non-perspective WaterRipple with mask and normal textures", () => {
  const ir = parseSceneIr({ objects: [{
    id: 16,
    image: "models/bg.json",
    effects: [{ file: "effects/waterripple/effect.json", passes: [{
      constantshadervalues: { animationspeed: 0.12, ratio: 1, ripplestrength: 0.07, scale: 1, scrolldirection: -1.2876644, scrollspeed: 0 },
      textures: [null, "masks/ripple", "effects/waterripplenormal"],
    }] }],
  }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects[0], {
    kind: "water-ripple",
    animationSpeed: 0.12,
    scale: 1,
    scrollSpeed: 0,
    direction: -1.2876644,
    ratio: 1,
    strength: 0.07,
    maskTextureId: "materials/masks/ripple.tex",
    normalTextureId: "materials/effects/waterripplenormal.tex",
  });
});

test("maps bounded Center-mode WaterFlow with RG flow and phase textures", () => {
  const ir = parseSceneIr({ objects: [{
    id: 16,
    image: "models/bg.json",
    effects: [{ file: "effects/waterflow/effect.json", passes: [{
      constantshadervalues: { feather: 0.4, phasescale: 2, speed: 0.3, strength: 0.7 },
      textures: [null, "masks/waterflow_mask_db533cd8", "effects/waterflowphase"],
    }] }],
  }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects[0], {
    kind: "water-flow",
    speed: 0.3,
    feather: 0.4,
    phaseScale: 2,
    strength: 0.7,
    flowTextureId: "materials/masks/waterflow_mask_db533cd8.tex",
    phaseTextureId: "materials/effects/waterflowphase.tex",
  });
});

test("retains Perspective corners and Refraction normal contract as distinct effect semantics", () => {
  const ir = parseSceneIr({
    objects: [{
      id: "16",
      image: "models/base.json",
      effects: [
        { file: "effects/perspective/effect.json", passes: [{ constantshadervalues: { point0: "-0.5 -0.25", point1: "1.5 -0.2", point2: "1.1 0.9", point3: "0 1.1" } }] },
        { file: "effects/refraction/effect.json", passes: [{}, { constantshadervalues: { scale: "0.49 0.5", strength: 0.29 }, textures: [null, "effects/refractnormal"] }] },
      ],
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects, [
    { kind: "perspective", points: [[-0.5, -0.25], [1.5, -0.2], [1.1, 0.9], [0, 1.1]] },
    { kind: "refraction", scale: [0.49, 0.5], strength: 0.29, normalTextureId: "materials/effects/refractnormal.tex" },
  ]);
  const graph = compileRenderGraph(ir, manifest);
  assert.ok(graph.passes.some((pass) => pass.kind === "perspective" && pass.supported));
  assert.equal(graph.passes.some((pass) => pass.kind === "refraction" && pass.executionMode === "executor"), false);
});

test("maps an Iris layer effect to a bounded R8 mask displacement", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      effects: [{
        file: "effects/iris/effect.json",
        passes: [{
          constantshadervalues: { speed: 0.81, rough: 0.82, noiseamount: 0.5, scale: "1.34 1", phase: 0 },
          textures: [null, "masks/iris_mask_ec8c7ecc"],
        }],
      }],
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const effect = node.effects[0];
  assert.deepEqual(effect, {
    kind: "iris",
    profile: "standard",
    speed: 0.81,
    roughness: 0.82,
    noiseAmount: 0.5,
    scale: [1.34, 1],
    phase: 0,
    maskTextureId: "materials/masks/iris_mask_ec8c7ecc.tex",
  });
  assert.ok(effect?.kind === "iris");
  if (effect?.kind !== "iris") return;
  const offset = evaluateIrisOffset(effect, 1.25);
  assert.ok(offset.every((value) => Number.isFinite(value) && Math.abs(value) < 0.01));
});

test("maps noise-only Iris Movement+ while cursor mode remains on the exact Graph shader path", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      effects: [{
        file: "effects/workshop/2973943998/iris_movement__/effect.json",
        passes: [{
          combos: { FOLLOWCURSOR: 0 },
          constantshadervalues: { speed: 0.8, rough: 1, noiseamount: 3, scale: "1.2 1.2", scalemultiplier: "1.5 2", phase: -0.31 },
          textures: [null, "masks/iris_movement___mask_bc79a2d7"],
        }],
      }, {
        file: "effects/workshop/2973943998/iris_movement__/effect.json",
        passes: [{ combos: { FOLLOWCURSOR: 1 }, textures: [null, "masks/pointer"] }],
      }],
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects, [{
    kind: "iris",
    profile: "movement-noise",
    speed: 0.8,
    roughness: 1,
    noiseAmount: 3,
    scale: [1.8, 2.4],
    phase: -0.31,
    maskTextureId: "materials/masks/iris_movement___mask_bc79a2d7.tex",
  }]);
  assert.equal(ir.diagnostics.some((item) => item.code === "IrisMovementModeUnsupported"), false);
});

test("maps bounded single and dual WaterWaves and preserves authored masks", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      effects: [{
        file: "effects/waterwaves/effect.json",
        passes: [{
          constantshadervalues: { direction: -2.4754357, exponent: 1, scale: 23, speed: 0.8, strength: 0.1 },
          textures: [null, "masks/waterwaves_mask_70660db8"],
        }],
      }, {
        file: "effects/waterwaves/effect.json",
        passes: [{ combos: { DUALWAVES: 1 }, textures: [null, "masks/dual"] }],
      }],
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const wave = node.effects.find((effect) => effect.kind === "water-wave");
  assert.ok(wave?.kind === "water-wave");
  if (wave?.kind !== "water-wave") return;
  assert.equal(wave.speed, 0.8);
  assert.equal(wave.scale, 23);
  assert.equal(wave.exponent, 1);
  assert.equal(wave.strength, 0.1);
  assert.ok(Math.abs(wave.direction - -2.4754357) < 1e-6);
  assert.equal(wave.maskTextureId, "materials/masks/waterwaves_mask_70660db8.tex");
  const dual = node.effects[1];
  assert.equal(dual.kind, "water-wave");
  if (dual.kind !== "water-wave") return;
  assert.deepEqual(dual.secondWave, { speed: 3, scale: 66, direction: 0, exponent: 1, offset: 0 });
  assert.equal(dual.maskTextureId, "materials/masks/dual.tex");
  assert.ok(!ir.diagnostics.some(item => item.code === "WaterWaveModeUnsupported"));
});

test("WaterWaves distinguishes disabled mask from a missing required texture and preserves phase inputs", () => {
  const passes = [
    { combos: { MASK: 0, PERSPECTIVE: 1, TIMEOFFSET: 1, DUALWAVES: 1 }, textures: [null, "stale", "masks/phase"],
      constantshadervalues: { speed: 0, speed2: 0, offset2: 3, point0: "0 .2", scale2: 24 } },
    { combos: { MASK: 1 } }, { combos: { DUALWAVES: 2 } },
  ];
  const ir = parseSceneIr({ objects: [{ id: 16, image: "models/bg.json",
    effects: passes.map(pass => ({ file: "effects/waterwaves/effect.json", passes: [pass] })) }] }, manifest);
  const node = ir.nodes[0];
  assert.ok(node.kind === "image" && node.effects.length === 1);
  const wave = node.effects[0];
  assert.ok(wave.kind === "water-wave");
  assert.equal(wave.speed, 0);
  assert.equal(wave.maskTextureId, undefined);
  assert.equal(wave.timeOffsetTextureId, "materials/masks/phase.tex");
  assert.deepEqual(wave.points, [[0, 0.2], [1, 0], [1, 1], [0, 1]]);
  assert.deepEqual(wave.secondWave, { speed: 0, scale: 24, direction: 0, exponent: 1, offset: 3 });
  assert.ok(ir.diagnostics.some(item => item.code === "WaterWaveMaskMissing"));
  assert.ok(ir.diagnostics.some(item => item.code === "WaterWaveModeUnsupported"));
});

test("maps the strict two-node multi-stage-wave contract without consulting its file path", () => {
  const ir = parseSceneIr({
    objects: [{
      id: "16", image: "models/bg.json", size: "320 180", effects: [{
        file: "unrelated/custom-material.json",
        passes: [{
          combos: { FEATHER: 0, GLOBAL_ROTATION: 1, TIMEOFFSET: 0 },
          textures: [null, "masks/hair-wave"],
          constantshadervalues: {
            center1: "0.1 0.2", center2: "0.8 0.9", size1: 0.3, size2: 0.4,
            speed: 6, scale: 9, exponent: 1, strength: 0.2, directionOffset: 0.5,
          },
        }],
      }],
    }],
  }, manifest);
  const effect = ir.nodes[0]?.kind === "image" ? ir.nodes[0].effects[0] : undefined;
  assert.deepEqual(effect, {
    kind: "multi-stage-wave", speed: 6, scale: 9, exponent: 1, strength: 0.2, directionOffset: 0.5,
    centers: [[0.1, 0.2], [0.8, 0.9]], sizes: [0.3, 0.4], timeOffsets: [0, 0], timeOffset: false, globalRotation: true,
    maskTextureId: "materials/masks/hair-wave.tex",
  });
  assert.deepEqual(segmentOrderedLayerEffects([effect!]).map(({ kind }) => kind), ["multi-stage-wave"]);
});

test("maps the shader-default time-offset branch with an authored global mask", () => {
  const ir = parseSceneIr({
    objects: [{
      id: "16", image: "models/bg.json", size: "320 180", effects: [{
        file: "vendor/effect.json",
        passes: [{
          combos: { FEATHER: 0, GLOBAL_ROTATION: 1 },
          textures: [],
          constantshadervalues: {
            center1: "0.1 0.2", center2: "0.8 0.9", size1: 0.3, size2: 0.4,
            angle1: 1, speed: 6, scale: 9, exponent: 1, strength: 0.2, directionOffset: 0.5,
          },
        }],
      }],
    }],
  }, manifest);
  const effect = ir.nodes[0]?.kind === "image" ? ir.nodes[0].effects[0] : undefined;
  assert.equal(effect?.kind, "multi-stage-wave");
  if (effect?.kind !== "multi-stage-wave") return;
  assert.equal(effect.timeOffset, true);
  assert.equal(effect.maskTextureId, undefined);
  assert.deepEqual(effect.timeOffsets, [1, 0]);
});

test("releases a package layer-required material only when its exact single-pass effect contract is mapped", () => {
  const effectFile = "effects/vendor/wave/effect.json";
  const effectMaterial = "materials/vendor/wave.json";
  const rawEffect = {
    file: effectFile,
    passes: [{
      combos: { NODE_COUNT: 2, FEATHER: 0, TIMEOFFSET: 0, DAMPING: 0, VERTICAL_LINKAGE: 0 },
      textures: [null, "masks/wave"],
      constantshadervalues: {
        center1: "0.1 0.2", center2: "0.8 0.9", size1: 0.3, size2: 0.4,
        speed: 6, scale: 9, exponent: 1, strength: 0.2, directionOffset: 0.5,
      },
    }],
  };
  const ir = parseSceneIr({ objects: [{ id: "ribbon", image: "models/ribbon.json", size: "320 180", effects: [rawEffect] }] }, {
    assets: [{ path: "materials/ribbon.tex", debugPreviews: ["materials/ribbon.tex.display.png"], texture: { channelLayout: "rgba", width: 320, height: 180, colorSpace: "srgb", alphaMode: "straight" } }],
    dependencies: {
      nodes: [{
        id: "ribbon", materials: ["materials/ribbon.json", effectMaterial], compatibility: "base-layer-only",
        effects: [{ index: 0, file: effectFile, passes: [{ index: 0, combos: rawEffect.passes[0].combos, constants: rawEffect.passes[0].constantshadervalues, textures: [], userTextures: [] }] }],
      }],
      materials: [{
        path: "materials/ribbon.json", blendMode: "translucent",
        textures: [{ path: "materials/ribbon.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }],
        passes: [{ index: 0, shader: "genericimage4", blendMode: "translucent", textures: [{ path: "materials/ribbon.tex", slot: "pass0[0]" }], combos: [] }], referencedByNodes: ["ribbon"],
      }, {
        path: effectMaterial, blendMode: "normal", textures: [],
        shaders: [{ path: "shaders/vendor/wave.frag", source: "package", role: "layer-required" }],
        passes: [{ index: 0, shader: "vendor/wave", blendMode: "normal", textures: [], combos: [] }], referencedByNodes: ["ribbon"],
      }],
      effects: [{ path: effectFile, framebuffers: [], passes: [{ index: 0, material: effectMaterial, compose: false, binds: [] }], dependencies: [effectMaterial] }],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.equal(ir.nodes[0]?.kind === "image" ? ir.nodes[0].effects[0]?.kind : undefined, "multi-stage-wave");
});

test("preserves supported WaterWaves audio constants as script bindings", () => {
  const audioScript = `
    const audioBuffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    let smoothValue = 0; let initialValue;
    export function update() {
      const valueDelta = scriptProperties.maxvalue - scriptProperties.minvalue;
      const audioDelta = audioBuffer.average[scriptProperties.frequency] - smoothValue;
      smoothValue += audioDelta * Math.min(1.0, engine.frametime * scriptProperties.smoothing);
      smoothValue = Math.min(1.0, smoothValue);
      return initialValue * (smoothValue * valueDelta + scriptProperties.minvalue);
    }
    export function init(value) { initialValue = (typeof value === 'number') ? value : value.x; }
  `;
  const ir = parseSceneIr({ objects: [{
    id: 16,
    image: "models/bg.json",
    size: "1920 1080",
    effects: [{
      file: "effects/waterwaves/effect.json",
      passes: [{
        textures: ["", "masks/wave-mask"],
        constantshadervalues: {
          direction: { value: Math.PI / 2, script: audioScript, scriptproperties: { frequency: 0, smoothing: 15, minvalue: 0.8, maxvalue: 1.2 } },
          strength: { value: 0.1, script: audioScript, scriptproperties: { frequency: 1, smoothing: 15, minvalue: 0.1, maxvalue: 1 } },
        },
      }],
    }],
  }] }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  const effect = node.effects.find((candidate) => candidate.kind === "water-wave");
  assert.equal(effect?.kind, "water-wave");
  if (!effect || effect.kind !== "water-wave") return;
  assert.ok(Math.abs(effect.direction - Math.PI / 2) < 1e-6);
  assert.equal(effect.strength, 0.1);
  assert.deepEqual(effect.scriptBindings?.map((binding) => [binding.targetProperty, binding.bindingPath]), [
    ["direction", "effects[0].passes[0].constantshadervalues.direction"],
    ["strength", "effects[0].passes[0].constantshadervalues.strength"],
  ]);
});

test("maps a bounded sprite snow particle preset", () => {
  const presetPath = "particles/presets/snowperspective.json";
  const particleManifest = {
    dependencies: {
      nodes: [],
      materials: [{
        path: "materials/presets/snowperspective.json",
        blendMode: "additive",
        textures: [{ path: "materials/particle/chromaticdot.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: [],
      }],
    },
  } as never;
  const ir = parseSceneIr({
    general: { orthogonalprojection: { width: 8192, height: 4096 } },
    objects: [{ id: 61, name: "Snow", particle: presetPath, origin: "4132 3544 0", visible: { user: { name: "snow", condition: "1" }, value: true } }],
  }, particleManifest, {
    [presetPath]: {
      material: "materials/presets/snowperspective.json",
      emitter: [{ name: "sphererandom", origin: "150 550 0", rate: 25, distancemin: 10, distancemax: 1000 }],
      initializer: [
        { name: "lifetimerandom", min: 8, max: 20 },
        { name: "sizerandom", min: 2, max: 30 },
        { name: "velocityrandom", min: "-10 -50 0", max: "-37 -90 0" },
        { name: "colorrandom", min: "255 255 255", max: "95 98 100" },
      ],
      operator: [
        { name: "oscillateposition", frequencymin: 0.8, frequencymax: 1, scalemin: 20, scalemax: 35, mask: "1 0.5 0" },
        { name: "alphafade", fadeintime: 0.1 },
      ],
      renderer: [{ name: "sprite" }],
      maxcount: 360,
      starttime: 15,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(evaluateProperty(node.position), [4132, 3544, 0]);
  assert.deepEqual(node.visible, { kind: "user-condition", defaultValue: true, inactiveValue: false, propertyName: "snow", condition: "1" });
  assert.equal(evaluateProperty(node.visible, 0, { snow: true }), true);
  assert.equal(evaluateProperty(node.visible, 0, { snow: false }), false);
  assert.equal(node.textureId, "materials/particle/chromaticdot.tex");
  assert.equal(node.fallbackShape, "soft-circle");
  assert.equal(node.blendMode, "additive");
  assert.equal(node.preset.maxCount, 360);
  assert.deepEqual(node.preset.velocity, [[-10, -50, 0], [-37, -90, 0]]);
  assert.deepEqual(node.preset.oscillation?.mask, [1, 0.5, 0]);
});

test("maps bounded advanced particle operators and a BoxRandom emitter", () => {
  const path = "particles/workshop/advanced.json";
  const ir = parseSceneIr({ objects: [{ id: 90, particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "boxrandom", rate: 2, origin: "10 20 0", min: "-30 -40 0", max: "30 40 0" }],
      initializer: [
        { name: "lifetimerandom", min: 1, max: 3 },
        { name: "sizerandom", min: 50, max: 750 },
        { name: "hsvcolorrandom", huemin: 0.4, huemax: 0.9, saturationmin: 0.8, valuemin: 1 },
        { name: "rotationrandom", min: "0 0 -1", max: "0 0 1" },
        { name: "angularvelocityrandom", min: "0 0 -2", max: "0 0 2" },
        { name: "turbulentvelocityrandom", speedmin: 35, speedmax: 100, scale: 0.5, offset: 3 },
      ],
      operator: [
        { name: "movement", gravity: "30 0 55", drag: 20 },
        { name: "alphafade", fadeintime: 0.1, fadeouttime: 0.9 },
        { name: "oscillatealpha", frequencymin: 2, frequencymax: 15, scalemin: 0.5, scalemax: 0.8 },
        { name: "oscillatesize", frequencymin: 10, frequencymax: 25 },
        { name: "sizechange" },
        { name: "controlpointattract", controlpoint: 1, origin: "0 0 0", scale: -2000, threshold: 1000 },
      ],
      controlpoint: [
        { id: 0, flags: 0, offset: "1 2 3" },
        { id: 1, flags: 3, offset: "4 5 6" },
      ],
      renderer: [{ name: "sprite" }],
      maxcount: 500,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.equal(node.preset.emitterShape, "box");
  assert.deepEqual(node.preset.emitterBox, [[-30, -40, 0], [30, 40, 0]]);
  assert.deepEqual(node.preset.gravity, [30, 0, 55]);
  assert.equal(node.preset.drag, 20);
  assert.deepEqual(node.preset.alphaOscillation, { frequency: [2, 15], scale: [0.5, 0.8], phase: [0, 2 * Math.PI] });
  assert.deepEqual(node.preset.sizeOscillation, { frequency: [10, 25], scale: [0.8, 1.2], phase: [0, 2 * Math.PI] });
  assert.deepEqual(node.preset.rotation, [-1, 1]);
  assert.deepEqual(node.preset.angularVelocity, [-2, 2]);
  assert.deepEqual(node.preset.turbulence, { speed: [35, 100], scale: 0.5, offset: 3, phase: [0, 0.1], timeScale: 0.1, forward: [0, 1, 0], normal: [0, 0, 1] });
  assert.equal(node.preset.sizeOverLife, true);
  assert.equal(node.preset.fadeOutTime, 0.9);
  assert.deepEqual(node.preset.controlPoints, [
    { offset: [1, 2, 3], linkMouse: false, worldSpace: false },
    { offset: [4, 5, 6], linkMouse: true, worldSpace: true },
  ]);
  assert.deepEqual(node.preset.attractor, { afterMovement: true, controlPoint: 1, origin: [0, 0, 0], scale: -2000, threshold: 1000 });
  assert.deepEqual(node.preset.hsvColor, { hue: [0.4, 0.9], saturation: [0.8, 1], value: [1, 1] });
});

test("maps an unbounded RotationRandom initializer to Wallpaper Engine's full turn", () => {
  const path = "particles/presets/random-rotation.json";
  const ir = parseSceneIr({ objects: [{ id: 91, particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "sphererandom", rate: 2 }],
      initializer: [{ name: "rotationrandom" }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.preset.rotation, [-Math.PI, Math.PI]);
});

test("maps an explicitly counted horizontal particle sequence atlas", () => {
  const path = "particles/workshop/butterflies.json";
  const atlasManifest = {
    assets: [{ path: "materials/workshop/particle/butterfly-spritesheet-20BW.tex", texture: { width: 1940, height: 80 } }],
    dependencies: {
      nodes: [],
      materials: [{
        path: "materials/workshop/particle/butterfly.json",
        blendMode: "translucent",
        textures: [{ path: "materials/workshop/particle/butterfly-spritesheet-20BW.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: [],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 91, particle: path }] }, atlasManifest, {
    [path]: {
      animationmode: "sequence",
      sequencemultiplier: 10,
      material: "materials/workshop/particle/butterfly.json",
      emitter: [{ name: "boxrandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 10, max: 12 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
      maxcount: 20,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.sequence, { frameCount: 20, columns: 20, rows: 1, fps: 10, mode: "sequence" });
  assert.equal(node.fallbackShape, "skip");
});

test("infers an exact particle strip grid from TEX dimensions when playback mode is authored", () => {
  const path = "particles/workshop/refractive-drops.json";
  const atlasPath = "materials/workshop/particle/refractive-drops.tex";
  const atlasManifest = {
    assets: [{ path: atlasPath, texture: { width: 1280, height: 256 } }],
    dependencies: {
      nodes: [],
      materials: [{
        path: "materials/workshop/particle/refractive.json",
        blendMode: "translucent",
        textures: [{ path: atlasPath, slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: [],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 92, particle: path }] }, atlasManifest, {
    [path]: {
      animationmode: "randomframe",
      material: "materials/workshop/particle/refractive.json",
      emitter: [{ name: "boxrandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 10, max: 12 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
      maxcount: 20,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.sequence, { frameCount: 5, columns: 5, rows: 1, fps: 10, mode: "random-frame" });
  assert.equal(ir.diagnostics.some((entry) => entry.code === "ParticleSequenceGridInferred" && entry.nodeId === "92"), true);
});

test("keeps a numbered square randomframe texture as a single sprite", () => {
  const path = "particles/workshop/splash.json";
  const texturePath = "materials/particle/chromaticdot_5.tex";
  const atlasManifest = {
    assets: [{ path: texturePath, texture: { width: 64, height: 64, channelLayout: "rgba" } }],
    dependencies: { nodes: [], materials: [{
      path: "materials/workshop/particle/splash.json",
      blendMode: "additive",
      textures: [{ path: texturePath, slot: "pass0[0]" }],
      shaders: [],
      referencedByNodes: [],
    }] },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 921, particle: path }] }, atlasManifest, {
    [path]: {
      animationmode: "randomframe",
      material: "materials/workshop/particle/splash.json",
      emitter: [{ name: "boxrandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 0.05, max: 0.1 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
      maxcount: 5,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node?.kind, "particle");
  if (node?.kind !== "particle") return;
  assert.equal(node.sequence, undefined);
  assert.equal(ir.diagnostics.some((entry) => entry.code === "ParticleSequenceAtlasUnsupported" && entry.nodeId === "921"), false);
});

test("maps a regular R8 square particle atlas to one random birth frame", () => {
  const path = "particles/presets/fog.json";
  const atlasPath = "materials/particle/fog.tex";
  const atlasManifest = {
    assets: [{ path: atlasPath, texture: { width: 1024, height: 1024, channelLayout: "r" } }],
    dependencies: {
      nodes: [],
      materials: [{
        path: "materials/presets/fog.json",
        blendMode: "additive",
        textures: [{ path: atlasPath, slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: [],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 94, particle: path }] }, atlasManifest, {
    [path]: {
      animationmode: null,
      material: "materials/presets/fog.json",
      emitter: [{ name: "sphererandom", rate: 2, directions: "1 0.4 0" }],
      initializer: [{ name: "lifetimerandom", min: 3, max: 5 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
      maxcount: 20,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.sequence, { frameCount: 64, columns: 8, rows: 8, fps: 1, mode: "random-frame" });
  assert.equal(ir.diagnostics.some((entry) => entry.code === "ParticleImplicitR8AtlasMapped" && entry.nodeId === "94"), true);
});

test("preserves particle initializer alpha and object instance multipliers", () => {
  const path = "particles/presets/fog.json";
  const ir = parseSceneIr({ objects: [{
    id: 95,
    particle: path,
    origin: "10 20 0",
    scale: "1.5 2 1",
    angles: "0 0 0.25",
    instanceoverride: { alpha: 0.6, colorn: "0.75 0.5 0.25", count: 1.5, lifetime: 1.25, rate: 0.75, speed: 0.5 },
  }] }, manifest, {
    [path]: {
      emitter: [{ name: "sphererandom", rate: 2, directions: "1 0.4 0" }],
      initializer: [{ name: "lifetimerandom", min: 3, max: 5 }, { name: "alpharandom", min: 0.15, max: 0.2 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.preset.alpha, [0.15, 0.2]);
  assert.deepEqual(node.instanceOverride, {
    alpha: 0.6,
    color: [0.75, 0.5, 0.25],
    replaceColor: true,
    count: 1.5,
    size: 1,
    lifetime: 1.25,
    rate: 0.75,
    speed: 0.5,
  });
  assert.deepEqual(evaluateProperty(node.scale), [1.5, 2, 1]);
  assert.deepEqual(evaluateProperty(node.rotation), [0, 0, 0.25]);
});

test("isolates a declared particle atlas without a verifiable frame grid", () => {
  const path = "particles/workshop/bird.json";
  const atlasPath = "materials/workshop/particle/bird sprite sheet.tex";
  const atlasManifest = {
    assets: [{ path: atlasPath, texture: { width: 1603, height: 616 } }],
    dependencies: {
      nodes: [],
      materials: [{
        path: "materials/workshop/particle/bird.json",
        blendMode: "translucent",
        textures: [{ path: atlasPath, slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: [],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 93, name: "Bird", particle: path }] }, atlasManifest, {
    [path]: {
      animationmode: "sequence",
      material: "materials/workshop/particle/bird.json",
      emitter: [{ name: "boxrandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 10, max: 12 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
      maxcount: 20,
    },
  });
  assert.equal(ir.nodes[0]?.kind, "unsupported");
  assert.ok(ir.diagnostics.some((entry) => entry.code === "ParticleSequenceAtlasUnsupported" && entry.nodeId === "93"));
});

test("maps a decoded near-square padded particle texture as one static sprite", () => {
  const path = "particles/workshop/bokeh.json";
  const texturePath = "materials/workshop/particle/bokeh.tex";
  const paddedManifest = {
    assets: [{ path: texturePath, texture: { width: 59, height: 57, channelLayout: "rgba" } }],
    dependencies: { nodes: [], materials: [{
      path: "materials/workshop/particle/bokeh.json",
      blendMode: "translucent",
      textures: [{ path: texturePath, slot: "pass0[0]" }],
      shaders: [], referencedByNodes: [],
    }] },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 330, name: "bokeh", particle: path }] }, paddedManifest, {
    [path]: {
      animationmode: "sequence",
      material: "materials/workshop/particle/bokeh.json",
      emitter: [{ name: "boxrandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 3, max: 5 }],
      operator: [{ name: "movement" }], renderer: [{ name: "sprite" }], maxcount: 20,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.equal(node.sequence, undefined);
  assert.ok(ir.diagnostics.some((entry) => entry.code === "ParticlePaddedStaticSpriteMapped" && entry.nodeId === "330"));
});

test("maps a padded particle atlas only when native alpha coverage verifies its grid", () => {
  const path = "particles/workshop/bird.json";
  const atlasPath = "materials/workshop/particle/bird sprite sheet.tex";
  const atlasManifest = {
    assets: [{ path: atlasPath, texture: {
      width: 1603, height: 616,
      // This is deliberately non-divisible. A filename/aspect heuristic is
      // not enough; the native decoder must have verified all 8×3 cells.
      alphaGrid: { columns: 8, rows: 3, frameCount: 24 },
    } }],
    dependencies: { nodes: [], materials: [{
      path: "materials/workshop/particle/bird.json",
      blendMode: "translucent",
      textures: [{ path: atlasPath, slot: "pass0[0]" }],
      shaders: [], referencedByNodes: [],
    }] },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 94, name: "Bird", particle: path }] }, atlasManifest, {
    [path]: {
      animationmode: "sequence", sequencemultiplier: 10,
      material: "materials/workshop/particle/bird.json",
      emitter: [{ name: "boxrandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 10, max: 12 }],
      operator: [{ name: "movement" }], renderer: [{ name: "sprite" }], maxcount: 20,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.sequence, { frameCount: 24, columns: 8, rows: 3, fps: 10, mode: "sequence" });
  assert.ok(ir.diagnostics.some((entry) => entry.code === "ParticleSequenceAlphaGridMapped" && entry.nodeId === "94"));
});

test("a padded particle sheet uses the declared cells and inherits its parent color and opacity", () => {
  const parent = "particles/controller.json", child = "particles/letters.json";
  const texture = "materials/letters.tex", material = "materials/letters.json";
  const frames = Array.from({ length: 71 }, (_, i) => ({
    x: (i % 10) * 50, y: Math.floor(i / 10) * 50, imageIndex: 0, width: 50, height: 50, duration: 0.05,
  }));
  const ir = parseSceneIr({ objects: [{
    id: 2, particle: parent, instanceoverride: { colorn: "0.68 0.36 0.36", alpha: 0.19 },
  }] }, {
    assets: [{ path: texture, texture: { width: 512, height: 512,
      alphaGrid: { columns: 2, rows: 2, frameCount: 4 },
      animation: { version: "TEXS0003", frames, totalDuration: 3.55, frameWidth: 50, frameHeight: 50 },
    } }],
    dependencies: { nodes: [], materials: [{ path: material, textures: [{ path: texture, slot: "pass0[0]" }], shaders: [], referencedByNodes: [] }] },
  } as never, {
    [parent]: { children: [{ name: child }], emitter: [{ name: "sphererandom", rate: 1 }] },
    [child]: { material, emitter: [{ name: "sphererandom", rate: 2 }], renderer: [{ name: "sprite" }],
      initializer: [{ name: "colorrandom", min: "15 255 0", max: "28 146 0" }] },
  });
  const node = ir.nodes[1];
  assert.ok(node?.kind === "particle");
  assert.equal(node.sequence?.frameCount, 71);
  assert.equal(node.sequence?.columns, 10);
  assert.equal(node.sequence?.rows, 8);
  assert.deepEqual(node.sequence?.cellUv, [50 / 512, 50 / 512]);
  assert.equal(node.instanceOverride.replaceColor, true);
  assert.deepEqual(node.instanceOverride.color, [0.68, 0.36, 0.36]);
  assert.equal(node.instanceOverride.alpha, 0.19);
});

test("maps a static transparent particle shape library to a random birth cell", () => {
  const path = "particles/workshop/leaves.json";
  const atlasPath = "materials/particle/nature/leaves.tex";
  const manifest = {
    assets: [{ path: atlasPath, texture: {
      width: 512, height: 512,
      alphaGrid: { columns: 6, rows: 6, frameCount: 36 },
    } }],
    dependencies: { nodes: [], materials: [{
      path: "materials/particle/nature/leaves.json",
      blendMode: "translucent",
      textures: [{ path: atlasPath, slot: "pass0[0]" }],
      shaders: [], referencedByNodes: [],
    }] },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 95, name: "Leaves", particle: path }] }, manifest, {
    [path]: {
      material: "materials/particle/nature/leaves.json",
      emitter: [{ name: "boxrandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 3, max: 5 }],
      operator: [{ name: "movement" }], renderer: [{ name: "sprite" }], maxcount: 20,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.sequence, { frameCount: 36, columns: 6, rows: 6, fps: 10, mode: "random-frame" });
  assert.ok(ir.diagnostics.some((entry) => entry.code === "ParticleStaticAlphaGridMapped" && entry.nodeId === "95"));
});

test("prefers fractional TEX sidecar sprite metadata over an alpha-grid guess", () => {
  const path = "particles/workshop/leaves.json";
  const atlasPath = "materials/particle/nature/leaves2.tex";
  const frameWidth = 512 / 6;
  const frameHeight = 512 / 5;
  const manifest = {
    assets: [{ path: atlasPath, texture: {
      width: 512, height: 512,
      // Decoder heuristics can see coverage in all 36 6x6 cells. The
      // native .tex-json contract is instead a 30-frame 6x5 sheet.
      alphaGrid: { columns: 6, rows: 6, frameCount: 36 },
      animation: {
        version: "tex-json-spritesheet", frameWidth: 85, frameHeight: 102,
        totalDuration: 1,
        frames: Array.from({ length: 30 }, (_, index) => ({
          imageIndex: 0, duration: 1 / 30,
          x: (index % 6) * frameWidth, y: Math.floor(index / 6) * frameHeight,
          width: frameWidth, height: frameHeight,
        })),
      },
    } }],
    dependencies: { nodes: [], materials: [{
      path: "materials/particle/nature/leaves2.json",
      blendMode: "translucent",
      textures: [{ path: atlasPath, slot: "pass0[0]" }],
      shaders: [], referencedByNodes: [],
    }] },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 96, name: "Leaves", particle: path }] }, manifest, {
    [path]: {
      material: "materials/particle/nature/leaves2.json",
      emitter: [{ name: "sphererandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 3, max: 5 }],
      operator: [{ name: "movement" }], renderer: [{ name: "sprite" }], maxcount: 20,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.sequence, { frameCount: 30, columns: 6, rows: 5, fps: 30, mode: "random-frame" });
  assert.ok(ir.diagnostics.some((entry) => entry.code === "ParticleTextureAnimationMetadataMapped" && entry.nodeId === "96"));
});

test("skips a missing built-in sparkle texture instead of drawing a giant fallback", () => {
  const path = "particles/presets/sparkle.json";
  const starManifest = {
    dependencies: {
      nodes: [],
      materials: [{
        path: "materials/presets/sparkle.json",
        blendMode: "additive",
        textures: [{ path: "materials/particle/shape/star_4_glow.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: [],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 453, particle: path }] }, starManifest, {
    [path]: {
      material: "materials/presets/sparkle.json",
      emitter: [{ name: "sphererandom", rate: 20 }],
      initializer: [{ name: "sizerandom", min: 50, max: 750 }],
      renderer: [{ name: "sprite" }],
      maxcount: 500,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.equal(node.fallbackShape, "skip");
  assert.deepEqual(node.preset.size, [50, 512]);
});

test("uses only recognised global smoke and lightning masks as bounded particle fallbacks", () => {
  const smokePath = "particles/presets/smoke.json";
  const lightningPath = "particles/presets/lightning.json";
  const fallbackManifest = {
    dependencies: {
      nodes: [],
      materials: [
        { path: "materials/presets/smoke.json", blendMode: "translucent", textures: [{ path: "materials/particle/smoke/smoke2light.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: [] },
        { path: "materials/presets/lightning.json", blendMode: "additive", textures: [{ path: "materials/particle/lightning/lightning3.tex", slot: "pass0[0]" }], shaders: [], referencedByNodes: [] },
      ],
    },
  } as never;
  const presets = {
    [smokePath]: { material: "materials/presets/smoke.json", emitter: [{ name: "boxrandom", rate: 2 }], renderer: [{ name: "sprite" }], maxcount: 10 },
    [lightningPath]: { material: "materials/presets/lightning.json", emitter: [{ name: "boxrandom", rate: 2 }], renderer: [{ name: "sprite" }], maxcount: 10 },
  };
  const ir = parseSceneIr({ objects: [{ id: 454, particle: smokePath }, { id: 455, particle: lightningPath }] }, fallbackManifest, presets);
  const [smoke, lightning] = ir.nodes;
  assert.equal(smoke?.kind, "particle");
  assert.equal(lightning?.kind, "particle");
  if (smoke?.kind === "particle") assert.equal(smoke.fallbackShape, "soft-circle");
  if (lightning?.kind === "particle") assert.equal(lightning.fallbackShape, "soft-trail");
});

test("maps the engine-owned white particle primitive without requiring a packaged texture", () => {
  const presetPath = "particles/presets/stars.json";
  const whiteManifest = {
    dependencies: {
      nodes: [],
      materials: [{
        path: "materials/presets/stars.json",
        blendMode: "additive",
        textures: [{ path: "materials/util/white.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: [],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [{ id: 456, particle: presetPath }] }, whiteManifest, {
    [presetPath]: {
      material: "materials/presets/stars.json",
      emitter: [{ name: "sphererandom", rate: 4 }],
      renderer: [{ name: "sprite" }],
      maxcount: 16,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind === "particle") assert.equal(node.fallbackShape, "solid-square");
});

test("preserves an audio-driven particle instance rate for the bounded Script Core", () => {
  const presetPath = "particles/presets/audio-stars.json";
  const script = `
    const audioBuffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    let initialValue;
    export function update() { return initialValue * (audioBuffer.average[0] * 2.5 + 0.5); }
    export function init(value) { initialValue = value; }
  `;
  const ir = parseSceneIr({ objects: [{
    id: 4570,
    particle: presetPath,
    instanceoverride: { rate: { value: 1, script, scriptproperties: { frequency: 0 } } },
  }] }, manifest, {
    [presetPath]: { emitter: [{ name: "boxrandom", rate: 3 }], renderer: [{ name: "sprite" }] },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.equal(node.instanceOverride.rate, 1);
  assert.equal(node.instanceOverride.rateProperty?.kind, "script");
  assert.equal(node.instanceOverride.rateProperty?.kind === "script" ? node.instanceOverride.rateProperty.defaultValue : undefined, 1);
});

test("retains RopeTrail as a trajectory ribbon with explicit tessellation debt", () => {
  const path = "particles/presets/shootingstar.json";
  const ir = parseSceneIr({ objects: [{ id: 457, particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "sphererandom", rate: 1 }],
      initializer: [{ name: "lifetimerandom", min: 1, max: 2 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "ropetrail", length: 0.2, minlength: 1, maxlength: 6 }],
      maxcount: 8,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.preset.renderer, { kind: "rope-trail", length: 0.2, minLength: 1, maxLength: 6 });
  assert.ok(node.preset.capability.approximatedOperators.includes("renderer:ropetrail-tessellation"));
  assert.equal(node.fallbackShape, "soft-trail");
});

test("maps the native rope alias and control-point ring initializer without dropping the system", () => {
  const path = "particles/presets/cursor-petals.json";
  const ir = parseSceneIr({ objects: [{ id: 349, particle: path }] }, manifest, {
    [path]: {
      controlpoint: [{ id: 0, flags: 1, offset: "0 0 0" }],
      emitter: [{ name: "sphererandom", rate: 100, distancemin: 1, distancemax: 1, speedmin: 0, speedmax: 20 }],
      initializer: [
        { name: "lifetimerandom", min: 1, max: 2.25 },
        { name: "mapsequencearoundcontrolpoint", controlpoint: 0, count: 5, bounds: "0 1", speedmin: "0 100 0", speedmax: "0 100 0" },
      ],
      operator: [{ name: "movement" }],
      renderer: [{ name: "rope" }],
      maxcount: 128,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.preset.renderer, { kind: "sprite-trail", length: 0.05, minLength: 0, maxLength: 10 });
  assert.equal(node.preset.emitterControlPoint, 0);
  assert.deepEqual(node.preset.emitterSpeed, [0, 20]);
  assert.deepEqual(node.preset.velocity, [[0, 0, 0], [0, 0, 0]]);
  assert.deepEqual(node.preset.mapSequenceAroundControlPoint, {
    controlPoint: 0,
    count: 5,
    bounds: [0, 1],
    axis: [0, 0, 1],
    speed: [[0, 100, 0], [0, 100, 0]],
  });
  assert.ok(node.preset.capability.approximatedOperators.includes("renderer:rope"));
  assert.equal(node.preset.capability.unsupportedModules.includes("initializer:mapsequencearoundcontrolpoint"), false);
  assert.equal(node.fallbackShape, "soft-trail");
});

test("maps DNA-style birth sequences between control points", () => {
  const path = "particles/presets/dna.json";
  const ir = parseSceneIr({ objects: [{ id: 98, particle: path }] }, manifest, {
    [path]: {
      controlpoint: [
        { id: 0, offset: "0 0 0" },
        { id: 1, offset: "0 500 0" },
      ],
      emitter: [{ name: "sphererandom", rate: 32, directions: "1 0 1", distancemin: 32, distancemax: 32 }],
      initializer: [
        { name: "mapsequencearoundcontrolpoint", axis: "0 1 0", count: 2.2 },
        { name: "mapsequencebetweencontrolpoints", count: 64, limitbehavior: "mirror" },
      ],
      renderer: [{ name: "sprite" }],
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.preset.mapSequenceBetweenControlPoints, {
    controlPointStart: 0,
    controlPointEnd: 1,
    count: 64,
    limitBehavior: "mirror",
  });
  assert.equal(node.preset.capability.unsupportedModules.includes("initializer:mapsequencebetweencontrolpoints"), false);
});

test("maps a bounded SpriteTrail and approximates an explicit velocity remap", () => {
  const path = "particles/presets/rain_screen_4k.json";
  const fastPath = "particles/presets/rain_fast.json";
  const eventPath = "particles/presets/rain_event.json";
  const ir = parseSceneIr({ objects: [{ id: 363, name: "Rain", particle: path }] }, manifest, {
    [path]: {
      children: [{ name: fastPath, origin: "60 20 0" }],
      emitter: [{ name: "boxrandom", origin: "0 1000 0", distancemax: "2000 800 0", rate: 8 }],
      initializer: [
        { name: "lifetimerandom", min: 4, max: 6 },
        { name: "sizerandom", min: 50, max: 180 },
      ],
      operator: [
        { name: "remapvalue", operation: "remap", output: "velocity", outputrangemin: "-200 -100 0", outputrangemax: "200 -1000 0" },
        { name: "movement", gravity: "0 -100 0" },
      ],
      renderer: [{ name: "spritetrail", length: 0.01, minlength: 1, maxlength: 1.5 }],
      maxcount: 60,
    },
    [fastPath]: {
      children: [{ name: eventPath, type: "eventfollow" }],
      emitter: [{ name: "boxrandom", rate: 1 }],
      initializer: [{ name: "lifetimerandom", min: 2, max: 2 }],
      operator: [{ name: "movement", gravity: "0 -1000 0" }],
      renderer: [{ name: "spritetrail", length: 0.002, minlength: 1, maxlength: 2 }],
      maxcount: 8,
    },
    [eventPath]: {
      emitter: [{ name: "sphererandom", rate: 15 }],
      initializer: [{ name: "lifetimerandom", min: 1, max: 2 }],
      operator: [{ name: "alphafade" }],
      renderer: [{ name: "sprite" }],
      maxcount: 64,
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.preset.renderer, { kind: "sprite-trail", length: 0.01, minLength: 1, maxLength: 1.5 });
  assert.equal(node.fallbackShape, "soft-trail");
  assert.deepEqual(node.preset.velocity, [[-200, -100, 0], [200, -1000, 0]]);
  assert.deepEqual(node.preset.emitterBox, [[-2000, -800, 0], [2000, 800, 0]]);
  assert.deepEqual(node.preset.gravity, [0, -100, 0]);
  assert.equal(ir.nodes.length, 3);
  const fast = ir.nodes[1];
  const event = ir.nodes[2];
  assert.equal(fast.kind, "particle");
  assert.equal(event.kind, "particle");
  if (fast.kind !== "particle" || event.kind !== "particle") return;
  assert.equal(fast.parentId, "363");
  assert.equal(fast.spawnMode, "independent");
  assert.deepEqual(fast.position, { kind: "constant", value: [60, 20, 0] });
  assert.equal(event.parentId, fast.id);
  assert.equal(event.spawnMode, "event-follow");
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleSpriteTrailMapped"));
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleVelocityRemapApproximated"));
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleChildSystemMapped"));
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleChildSystemMapped" && item.nodeId === event.id && item.message.includes("EventFollow")));
});

test("maps eventspawn particle children to a bounded birth event", () => {
  const parentPath = "particles/presets/splash.json";
  const childPath = "particles/presets/splash_drops.json";
  const ir = parseSceneIr({ objects: [{
    id: 364,
    name: "Splash",
    particle: parentPath,
    instanceoverride: { alpha: 0.5, colorn: "0.8 0.7 0.6", count: 0.4, size: 0.75, lifetime: 1.2, rate: 0.8, speed: 0.6 },
  }] }, manifest, {
    [parentPath]: {
      children: [{ name: childPath, type: "eventspawn", probability: 0.25, scale: "0.2 0.2 0.2" }],
      emitter: [{ name: "sphererandom", rate: 10 }],
      initializer: [{ name: "lifetimerandom", min: 1, max: 1 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
      maxcount: 16,
    },
    [childPath]: {
      emitter: [{ name: "sphererandom", rate: 0, instantaneous: 3 }],
      initializer: [{ name: "lifetimerandom", min: 0.1, max: 1 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
      maxcount: 32,
    },
  });
  const child = ir.nodes.find((node) => node.kind === "particle" && node.parentId === "364");
  assert.equal(child?.kind, "particle");
  if (child?.kind !== "particle") return;
  assert.equal(child.spawnMode, "event-spawn");
  assert.equal(child.preset.rate, 0);
  assert.equal(child.preset.instantaneous, 3);
  assert.deepEqual(child.eventSpawn, { probability: 0.25, sizeScale: 0.2 });
  assert.deepEqual(child.instanceOverride, {
    alpha: 0.5,
    color: [0.8, 0.7, 0.6],
    replaceColor: true,
    count: 0.4,
    size: 0.75 * 0.2,
    lifetime: 1.2,
    rate: 0.8,
    speed: 0.6,
  });
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleEventSpawnMapped"));
  assert.ok(!ir.diagnostics.some((item) => item.code === "ParticleChildRelationUnsupported"));
});

test("maps eventdeath separately from eventspawn and preserves particle worldspace", () => {
  const parentPath = "particles/presets/rocket.json";
  const childPath = "particles/presets/explosion.json";
  const ir = parseSceneIr({ objects: [{ id: 365, name: "Rocket", particle: parentPath }] }, manifest, {
    [parentPath]: {
      children: [{ name: childPath, type: "eventdeath", probability: 0.75, scale: "0.5 0.25 1" }],
      emitter: [{ name: "sphererandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 1, max: 1 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
    },
    [childPath]: {
      flags: 1,
      emitter: [{ name: "sphererandom", rate: 1 }],
      initializer: [{ name: "lifetimerandom", min: 0.5, max: 0.5 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "sprite" }],
    },
  });
  const child = ir.nodes.find((node) => node.kind === "particle" && node.parentId === "365");
  assert.equal(child?.kind, "particle");
  if (child?.kind !== "particle") return;
  assert.equal(child.spawnMode, "event-death");
  assert.equal(child.preset.worldSpace, true);
  assert.deepEqual(child.eventSpawn, { probability: 0.75, sizeScale: Math.sqrt(0.5 * 0.25) });
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleEventDeathMapped"));
  assert.ok(!ir.diagnostics.some((item) => item.code === "ParticleEventSpawnMapped"));
});

test("stops cyclic particle child graphs", () => {
  const rootPath = "particles/presets/root.json";
  const childPath = "particles/presets/child.json";
  const base = {
    emitter: [{ name: "sphererandom", rate: 1 }],
    initializer: [{ name: "lifetimerandom", min: 1, max: 2 }],
    operator: [{ name: "movement" }],
    renderer: [{ name: "sprite" }],
  };
  const ir = parseSceneIr({ objects: [{ id: 1, particle: rootPath }] }, manifest, {
    [rootPath]: { ...base, children: [{ name: childPath }] },
    [childPath]: { ...base, children: [{ name: rootPath }] },
  });
  assert.equal(ir.nodes.filter((node) => node.kind === "particle").length, 2);
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleChildCycle"));
});

test("maps a structurally complete implicit-renderer particle to the engine default sprite", () => {
  const path = "particles/presets/light_shafts.json";
  const ir = parseSceneIr({ objects: [{ id: 445, name: "Light shafts", particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "sphererandom", rate: 0.3 }],
      initializer: [{ name: "lifetimerandom", min: 8, max: 20 }],
      operator: [{ name: "movement" }],
    },
  });
  assert.equal(ir.nodes[0].kind, "particle");
  if (ir.nodes[0]?.kind !== "particle") return;
  assert.equal(ir.nodes[0].preset.renderer.kind, "sprite");
  assert.equal(ir.nodes[0].preset.rendererSource, "engine-default");
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleDefaultSpriteRendererMapped"));
});

test("uses Wallpaper Engine parser defaults for a fieldless SpriteTrail renderer", () => {
  const path = "particles/presets/default-trail.json";
  const ir = parseSceneIr({ objects: [{ id: 447, name: "Default trail", particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "sphererandom", rate: 2 }],
      initializer: [{ name: "lifetimerandom", min: 1, max: 2 }],
      operator: [{ name: "movement" }],
      renderer: [{ name: "spritetrail" }],
    },
  });
  assert.equal(ir.nodes[0]?.kind, "particle");
  if (ir.nodes[0]?.kind !== "particle") return;
  assert.deepEqual(ir.nodes[0].preset.renderer, { kind: "sprite-trail", length: 0.05, minLength: 0, maxLength: 10 });
});

test("keeps an empty-renderer particle parent as a child-system controller", () => {
  const rootPath = "particles/presets/controller.json";
  const childPath = "particles/presets/trail.json";
  const ir = parseSceneIr({ objects: [{ id: 454, name: "Power up", particle: rootPath }] }, manifest, {
    [rootPath]: {
      emitter: [{ name: "sphererandom", rate: 2, audioprocessingmode: 3, audioprocessingbounds: "0.5 1", audioprocessingfrequencystart: 0.1, audioprocessingfrequencyend: 0.8 }],
      initializer: [{ name: "lifetimerandom", min: 3, max: 5 }],
      renderer: [],
      children: [{ name: childPath, type: "eventfollow" }],
    },
    [childPath]: {
      emitter: [{ name: "sphererandom", rate: 6 }],
      initializer: [{ name: "lifetimerandom", min: 1, max: 1 }],
      renderer: [{ name: "sprite" }],
    },
  });
  const particles = ir.nodes.filter((node) => node.kind === "particle");
  assert.equal(particles.length, 2);
  assert.equal(particles[0]?.preset.rendererSource, "controller-only");
  assert.deepEqual(particles[0]?.preset.audioEmission, { mode: 3, bounds: [0.5, 1], frequency: [0.1, 0.8] });
  assert.equal(particles[1]?.spawnMode, "event-follow");
  assert.ok(ir.diagnostics.some((item) => item.code === "ParticleControllerOnlyMapped"));
  assert.ok(!ir.diagnostics.some((item) => item.nodeId === "454" && item.code === "ParticleDefaultSpriteRendererMapped"));
});

test("preserves rain splash orientation, 3D angular motion, emitter half-space and size curve", () => {
  const path = "particles/presets/splash-contract.json";
  const ir = parseSceneIr({ objects: [{ id: 12951, particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "boxrandom", directions: "2 0.6 0", sign: "0 0 1" }],
      initializer: [
        { name: "rotationrandom", min: "1 0 0", max: "1 0 6.283" },
        { name: "angularvelocityrandom", min: "2 3 4", max: "2 3 4" },
        { name: "sizerandom", min: 10, max: 25, exponent: 2 },
      ],
      operator: [{ name: "sizechange", starttime: 0, endtime: 0.75, startvalue: 1, endvalue: 2 }],
      renderer: [{ name: "sprite", orientation: "upright", axis: "0 0 1", flags: 1 }],
    },
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "particle");
  if (node.kind !== "particle") return;
  assert.deepEqual(node.preset.orientation, { mode: "upright", axis: [0, 0, 1], worldSpace: true });
  assert.deepEqual(node.preset.rotation3D, [[1, 0, 0], [1, 0, 6.283]]);
  assert.deepEqual(node.preset.angularVelocity3D, [[2, 3, 4], [2, 3, 4]]);
  assert.deepEqual(node.preset.emitterSign, [0, 0, 1]);
  assert.equal(node.preset.sizeExponent, 2);
  assert.deepEqual(node.preset.sizeChange, { startTime: 0, endTime: 0.75, startValue: 1, endValue: 2 });
});

test("records explicit particle module support and bounded operator semantics", () => {
  const path = "particles/presets/operator-matrix.json";
  const ir = parseSceneIr({ objects: [{ id: 446, name: "operator matrix", particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "sphererandom", rate: 2, directions: "1 0.4 0" }],
      initializer: [{ name: "lifetimerandom", min: 1, max: 2 }, { name: "angularvelocityrandom", min: "0 0 2", max: "0 0 4" }],
      operator: [
        { name: "movement" },
        { name: "angularmovement", force: "0 0 -1", drag: 2 },
        { name: "turbulence", speedmin: 25, speedmax: 50, scale: 0.005, timescale: 5, mask: "1 0 0" },
        { name: "vortex", flags: 1, axis: "0 0 1", distanceinner: 32, distanceouter: 128, speedinner: 128, audioprocessingmode: 3, audioprocessingbounds: "0.5 1" },
        { name: "alphachange", starttime: 0.2, endtime: 0.8, startvalue: 1, endvalue: 0 },
        { name: "futureoperator" },
      ],
      renderer: [{ name: "sprite" }],
    },
  });
  const node = ir.nodes[0];
  assert.equal(node?.kind, "particle");
  if (node?.kind !== "particle") return;
  assert.deepEqual(node.preset.angularMotion, { force: -1, force3D: [0, 0, -1], drag: 2 });
  assert.deepEqual(node.preset.emitterDirections, [1, 0.4, 0]);
  assert.deepEqual(node.preset.velocityTurbulence?.mask, [1, 0, 0]);
  assert.deepEqual(node.preset.vortex, {
    controlPoint: 0,
    flags: 1,
    axis: [0, 0, 1],
    offset: [0, 0, 0],
    distanceInner: 32,
    distanceOuter: 128,
    speedInner: 128,
    speedOuter: 0,
    centerForce: 1,
    ringRadius: 300,
    ringWidth: 50,
    ringPullDistance: 50,
    ringPullForce: 10,
    audio: { mode: 3, bounds: [0.5, 1], frequency: [0, 1] },
  });
  assert.deepEqual(node.preset.alphaChange, { startTime: 0.2, endTime: 0.8, startValue: 1, endValue: 0 });
  assert.deepEqual(node.preset.capability.approximatedOperators, ["turbulence:curl-noise-kernel", "vortex"]);
  assert.deepEqual(node.preset.capability.unsupportedModules, ["operator:futureoperator"]);
  assert.deepEqual(summarizeParticleCapabilities(ir)[0]?.unsupportedModules, ["operator:futureoperator"]);
});

test("keeps the largest source image as the primary layer even when decoration is scaled up", () => {
  const dependencyManifest = {
    dependencies: {
      nodes: [
        { id: "17", materials: ["materials/background.json"], compatibility: "unsupported" },
        { id: "320", materials: ["materials/decoration.json"], compatibility: "supported-with-effect-fallback" },
      ],
      materials: [{
        path: "materials/background.json",
        blendMode: "normal",
        textures: [{ path: "materials/background.tex", slot: "pass0[0]" }],
        shaders: [{ path: "shaders/composition.frag", source: "package", role: "composition" }],
        referencedByNodes: ["17"],
      }, {
        path: "materials/decoration.json",
        blendMode: "normal",
        textures: [{ path: "materials/decoration.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: ["320"],
      }],
    },
  } as never;
  const ir = parseSceneIr({ objects: [
    { id: 17, image: "models/background.json", size: "3840 2160", scale: "1 1 1" },
    { id: 320, image: "models/decoration.json", size: "1200 844", scale: "-2.96 -2.96 6" },
  ] }, dependencyManifest);
  assert.equal(ir.primaryLayerId, "17");
  assert.equal(ir.nodes[0]?.kind, "image");
  assert.equal(ir.nodes[0]?.kind === "image" ? ir.nodes[0].compatibility : undefined, "base-layer-only");
  assert.equal(ir.nodes[0]?.kind === "image" ? ir.nodes[0].textureId : undefined, "materials/background.tex");
  assert.equal(ir.nodes[1]?.kind, "image");
});

test("keeps Wallpaper Engine image color blend modes separate from low-level material blending", () => {
  const ir = parseSceneIr({ objects: [
    { id: 16, image: "models/bg.json", size: "1920 1080" },
    { id: 17, image: "models/bg.json", size: "512 512", colorBlendMode: 6 },
    { id: 18, image: "models/bg.json", size: "512 512", colorBlendMode: 7 },
  ] }, {
    dependencies: {
      nodes: [16, 17, 18].map((id) => ({ id: String(id), materials: ["materials/bg.json"], compatibility: "fully-supported" })),
      materials: [{
        path: "materials/bg.json",
        blendMode: "translucent",
        textures: [{ path: "materials/bg.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: ["16", "17", "18"],
      }],
    },
  } as never);
  assert.equal(ir.nodes[0]?.kind === "image" ? ir.nodes[0].blendMode : undefined, "translucent");
  assert.equal(ir.nodes[1]?.kind === "image" ? ir.nodes[1].blendMode : undefined, "translucent");
  assert.equal(ir.nodes[2]?.kind === "image" ? ir.nodes[2].blendMode : undefined, "translucent");
  assert.equal(ir.nodes[1]?.kind === "image" ? ir.nodes[1].colorBlendMode : undefined, 6);
  assert.equal(ir.nodes[2]?.kind === "image" ? ir.nodes[2].colorBlendMode : undefined, 7);
});

test("maps bounded Scene audio layers without treating them as music analysis input", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 102,
      name: "voice.mp3",
      sound: ["sounds/voice.mp3"],
      playbackmode: "single",
      startsilent: true,
      volume: 0.75,
    }],
  });
  const node = ir.nodes[0];
  assert.equal(node.kind, "audio");
  if (node.kind !== "audio") return;
  assert.deepEqual(node.sourcePaths, ["sounds/voice.mp3"]);
  assert.equal(node.volume, 0.75);
  assert.equal(node.startSilent, true);
  assert.equal(node.loop, false);
});


test("keeps repeated authored particle operators and distinguishes absent alpha from default AlphaRandom", () => {
  const path = "particles/presets/cherry-operator-chain.json";
  const parse = (initializer: unknown[]) => parseSceneIr({ objects: [{ id: 321, particle: path }] }, manifest, {
    [path]: {
      emitter: [{ name: "sphererandom" }], renderer: [{ name: "sprite" }], initializer,
      operator: [
        { name: "sizechange", startvalue: 0, endvalue: 1, endtime: 0.05 },
        { name: "sizechange", starttime: 0.2 },
        { name: "controlpointattract", scale: -600, threshold: 50 },
        { name: "controlpointattract", scale: 500, threshold: 5000 },
      ],
    },
  }).nodes[0];
  const node = parse([{ name: "alpharandom", max: 1 }]);
  if (node.kind !== "particle") throw new Error("particle missing");
  assert.deepEqual(node.preset.alpha, [0.05, 1]);
  assert.equal(node.preset.sizeChanges?.length, 2);
  assert.deepEqual(node.preset.capability.approximatedOperators, []);
  assert.deepEqual(node.preset.attractors?.map(a => a.scale), [-600, 500]);
  assert.ok(!node.preset.capability.approximatedOperators.includes("initializer:alpharandom-default-min"));
  const opaque = parse([]);
  if (opaque.kind !== "particle") throw new Error("particle missing");
  assert.deepEqual(opaque.preset.alpha, [1, 1]);
});

test("particle waves preserve authored phase, lifetime windows and bounded repetitions", () => {
  const path = "particles/test.json";
  const node = parseSceneIr({ objects: [{ id: 1, particle: path }] }, manifest, {
    [path]: { emitter: [{ name: "sphererandom" }], renderer: [{ name: "sprite" }],
      operator: [{ name: "oscillateposition", onlywhenmoving: true, phasemin: -0.5, phasemax: -0.5,
        blendinstart: 0.2, blendinend: 0.5, blendoutstart: 0.7, blendoutend: 1 },
        { name: "oscillateposition", mask: "-1 0 0" },
        ...Array.from({ length: 9 }, () => ({ name: "oscillatealpha", frequencymax: 100 }))] },
  }).nodes[0];
  assert.ok(node.kind === "particle");
  assert.deepEqual(node.preset.oscillation, {
    frequency: [1, 5], scale: [0, 10], mask: [1, 1, 0], phase: [-0.5, -0.5],
    onlyWhenMoving: true, blendIn: [0.2, 0.5], blendOut: [0.7, 1],
  });
  assert.deepEqual(node.preset.additionalOscillations?.[0].mask, [-1, 0, 0]);
  assert.deepEqual(node.preset.alphaOscillation?.scale, [0, 1]);
  assert.equal(node.preset.alphaOscillation?.frequency[1], 100);
  assert.equal(node.preset.additionalAlphaOscillations?.length, 7);
  assert.deepEqual(node.preset.capability.approximatedOperators, ["oscillatealpha-chain"]);
});

test("long particle chains and uncalibrated vortex modes retain approximation diagnostics", () => {
  const path = "particles/presets/extended-fields.json";
  const approximations = (...operator: unknown[]) => {
    const node = parseSceneIr({ objects: [{ id: 1, particle: path }] }, manifest, {
      [path]: { emitter: [{ name: "sphererandom" }], renderer: [{ name: "sprite" }], operator },
    }).nodes[0];
    if (node.kind !== "particle") throw new Error("particle missing");
    return node.preset.capability.approximatedOperators;
  };
  const vortex = { name: "vortex", distanceinner: 0, distanceouter: 100 };
  assert.deepEqual(approximations(vortex), []);
  for (const variant of [{ flags: 1 }, { axis: "1 0 0" }, { audioprocessingmode: 1 },
    { name: "vortex_v2" }, { distanceouter: 0 }]) {
    assert.ok(approximations({ ...vortex, ...variant }).includes("vortex"));
  }
  assert.ok(approximations(vortex, vortex).includes("vortex"));
  for (const name of ["controlpointattract", "sizechange"]) {
    assert.ok(approximations({ name }, { name }, { name }).includes(name + "-chain"));
  }
});

test("an empty AlphaFade module uses a lifetime envelope while an absent module stays opaque", () => {
  const path = "particles/presets/fade-default.json";
  const parse = (operator: unknown[]) => parseSceneIr({ objects: [{ id: 188, particle: path }] }, manifest, {
    [path]: { emitter: [{ name: "sphererandom" }], renderer: [{ name: "sprite" }], operator },
  }).nodes[0];
  const fade = parse([{ name: "alphafade" }]);
  const opaque = parse([]);
  if (fade.kind !== "particle" || opaque.kind !== "particle") throw new Error("particle missing");
  assert.deepEqual([fade.preset.fadeInTime, fade.preset.fadeOutTime], [0.5, 0.5]);
  assert.deepEqual([opaque.preset.fadeInTime, opaque.preset.fadeOutTime], [0, 1]);
  assert.deepEqual(fade.preset.capability.approximatedOperators, []);
  const overlap = parse([{ name: "alphafade", fadeintime: 0.8, fadeouttime: 0.2 }]);
  assert.ok(overlap.kind === "particle");
  assert.deepEqual(overlap.preset.capability.approximatedOperators, []);
  const stack = parse(["alphachange", "colorchange", "alphafade"].flatMap(name =>
    Array.from({ length: 9 }, () => ({ name }))));
  assert.ok(stack.kind === "particle");
  assert.deepEqual(stack.preset.colorChange?.endValue, [0, 0, 0]);
  assert.equal(stack.preset.additionalAlphaChanges?.length, 7);
  assert.equal(stack.preset.additionalColorChanges?.length, 7);
  assert.equal(stack.preset.additionalFades?.length, 7);
  assert.deepEqual(stack.preset.capability.approximatedOperators,
    ["alphafade-chain", "alphachange-chain", "colorchange-chain"]);
});
test("reports an authored perspective camera without flagging ordinary default 2D scenes", () => {
  const perspective = parseSceneIr({ camera: { eye: "0 0 10", center: "0 0 0" }, general: { orthogonalprojection: null, fov: 50 }, objects: [] });
  assert.ok(perspective.diagnostics.some((diagnostic) => diagnostic.code === "ScenePerspectiveCameraUnsupported"));
  for (const general of [{}, { orthogonalprojection: { width: 320, height: 180 }, fov: 50 }]) {
    assert.ok(!parseSceneIr({ camera: { eye: "0 0 10" }, general, objects: [] }).diagnostics.some((diagnostic) => diagnostic.code === "ScenePerspectiveCameraUnsupported"));
  }
});

test("unsupported particles explain resource and renderer limits while perspective remains explicitly bounded", () => {
  const objects = [{ id: "missing", particle: "missing.json" }, { id: "mesh", particle: "cube.json" },
    { id: "depth", particle: "depth.json" }];
  const ir = parseSceneIr({ objects }, undefined, {
    "cube.json": { renderer: [{ name: "cube" }], emitter: [{ name: "boxrandom" }] },
    "depth.json": { flags: 4, renderer: [{ name: "sprite" }], emitter: [{ name: "boxrandom" }] },
  });
  assert.match(ir.diagnostics.find((d) => d.nodeId === "missing")?.message ?? "", /未找到或未解析/);
  assert.match(ir.diagnostics.find((d) => d.nodeId === "mesh")?.message ?? "", /renderer=cube/);
  assert.ok(ir.diagnostics.some((d) => d.nodeId === "depth" && d.code === "ParticlePerspectiveProjectionApproximated"));
  assert.equal(ir.nodes.find((n) => n.id === "depth")?.kind, "particle");
});

test("admits the stock matte emissive plate and preserves its sparse sampler slots", () => {
  const albedo = { path: "materials/sky.tex", slot: "pass0[0]" };
  const mask = { path: "materials/sky-mask.tex", slot: "pass0[2]" };
  const pass = {
    index: 0, shader: "genericimage4", blendMode: "translucent",
    textures: [albedo, mask], combos: { LIGHTING: 1 },
    constants: { roughness: 1, emissivecolor: "1 0.5 0.25", emissivebrightness: { user: "glow", value: 2 } },
  };
  const fixture = {
    assets: [albedo, mask].map(({ path }) => ({ path, texture: { channelLayout: "rgba", width: 256, height: 128 } })),
    dependencies: {
      nodes: [{ id: "sky", materials: ["materials/sky.json"] }],
      materials: [{
        path: "materials/sky.json", blendMode: "translucent", textures: pass.textures,
        shaders: [{ path: "shaders/genericimage4.frag", source: "builtin", role: "layer-required" }],
        passes: [pass],
      }],
    },
  };
  const source = { general: { hdr: true }, objects: [{
    id: "sky", image: "models/sky.json", colorBlendMode: 31,
    visible: { user: { name: "preset", condition: "1" }, value: false },
  }] };
  const project = { glow: { value: 0.4 }, preset: { value: "1" } };
  const ir = parseSceneIr(source, fixture as never, {}, project);
  assert.equal(ir.nodes[0]?.kind, "unsupported", "unopted-in paths keep the prior policy");

  const enabled = parseSceneIr(source, fixture as never, {}, project, { standaloneModels: true });
  const node = enabled.nodes[0];
  assert.equal(node?.kind, "image");
  assert.ok(node?.kind === "image");
  assert.equal(evaluateProperty(node.visible), false);
  assert.equal(evaluateProperty(node.visible, 0, { preset: "2" }), false);
  assert.equal(evaluateProperty(node.visible, 0, { preset: "1" }), true);
  const graph = compileRenderGraph(enabled, fixture as never);
  const base = graph.passes.find(p => p.id === "pass:sky:base");
  assert.deepEqual(base?.samplers.map(s => [s.name, s.colorSpace]), [["g_Texture0", "srgb"], ["g_Texture2", "data"]]);
  assert.deepEqual(base?.emissiveBase?.color, [1, 0.5, 0.25]);
  assert.equal(base?.emissiveBase?.hdr, true);
  assert.equal(evaluateProperty(base!.emissiveBase!.brightness, 0, enabled.userPropertyValues), 0.4);
  assert.ok(graph.passes.some(p => p.kind === "color-blend" && p.colorBlendMode === 31));

  mask.slot = "pass0[1]";
  const unsupported = parseSceneIr(source, fixture as never, {}, project, { standaloneModels: true });
  assert.equal(unsupported.nodes[0]?.kind, "unsupported", "a normal-map slot cannot be reused as an emissive mask");
});
