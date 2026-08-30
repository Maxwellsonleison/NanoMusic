import assert from "node:assert/strict";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";

const audioBarScript = `
  var bars = [];
  let audioData = engine.registerAudioBuffers(64);
  export function update() {
    var origin = baseOrigin.copy();
    var scale = new Vec3(scriptProperties.barWidth);
    for (var i = 0; i < 64; ++i) {
      let amt = audioData.average[i];
      let bar = bars[i];
      scale.y = amt * scriptProperties.scaleY;
      origin.x -= scriptProperties.originX;
      bar.scale = scale;
      bar.origin = origin;
    }
  }
  export function init() {
    bars.push(thisLayer);
    for (var i = 1; i < 64; ++i) bars.push(thisScene.createLayer('models/bar.json'));
    baseOrigin = thisLayer.origin;
  }
`;

const manifest = {
  assets: [{
    path: "materials/bar.tex", kind: "texture", size: 1,
    texture: { width: 128, height: 128, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" },
    debugPreviews: ["converted/bar/display.png"],
  }],
  dependencies: {
    nodes: [{ id: "bar", materials: ["materials/bar.json"], compatibility: "fully-supported" }],
    materials: [{
      path: "materials/bar.json", blendMode: "translucent",
      textures: [{ path: "materials/bar.tex", slot: "pass0[0]" }],
      shaders: [
        { path: "shaders/custom/tint.vert", source: "package", role: "layer-required" },
        { path: "shaders/custom/tint.frag", source: "package", role: "layer-required" },
      ],
      passes: [{
        index: 0, shader: "custom/tint", blendMode: "translucent",
        textures: [{ path: "materials/bar.tex", slot: "pass0[0]" }],
        combos: { VERSION: 2 }, constants: { Alpha: 0.8 }, clear: false,
      }],
      referencedByNodes: ["bar"],
    }],
  },
} as never;

test("maps bounded createLayer audio bars to GPU instances without executing SceneScript", () => {
  const ir = parseSceneIr({
    objects: [{
      id: "bar", name: "Audio bars", image: "models/bar.json", size: "128 128", origin: "100 200 0",
      visible: {
        value: true,
        script: audioBarScript,
        scriptproperties: {
          barWidth: { user: "width", value: 0.5 },
          scaleY: { user: "strength", value: 1.5 },
          originX: { user: "spacing", value: 12 },
        },
      },
    }],
  }, manifest, {}, {
    width: { type: "slider", value: 0.25 },
    strength: { type: "slider", value: 2 },
    spacing: { type: "slider", value: 14 },
  });
  const node = ir.nodes.find((candidate) => candidate.id === "bar");
  assert.equal(node?.kind, "image");
  if (!node || node.kind !== "image") return;
  assert.equal(node.audioBarInstances?.count, 64);
  assert.deepEqual(node.audioBarInstances?.direction, [-1, 0]);
  assert.equal(node.audioBarInstances?.scaleAxis, "y");
  assert.equal(node.audioBarInstances?.barWidth.kind, "user-property");
  assert.equal(node.audioBarInstances?.amplitude.kind, "user-property");
  assert.equal(node.audioBarInstances?.spacing.kind, "user-property");
  assert.ok(ir.diagnostics.some((entry) => entry.code === "SceneScriptAudioBarInstancesMapped"));
});

test("routes a self-contained custom base material through the generic WPE compiler", () => {
  const ir = parseSceneIr({
    objects: [{ id: "bar", image: "models/bar.json", size: "128 128", visible: { value: true, script: audioBarScript } }],
  }, manifest);
  const graph = compileRenderGraph(ir, manifest);
  const base = graph.passes.find((pass) => pass.id === "pass:bar:base");
  assert.equal(base?.kind, "wpe-shader");
  assert.equal(base?.supported, true);
  assert.deepEqual(base?.sourceShaderPaths, {
    vertex: "shaders/custom/tint.vert",
    fragment: "shaders/custom/tint.frag",
  });
  assert.equal(graph.passes.some((pass) => !pass.supported), false);
});

