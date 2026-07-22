import assert from "node:assert/strict";
import test from "node:test";

import { evaluateProperty, parseSceneIr } from "../src/lib/scene/sceneIr.ts";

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

test("maps safe effects and sprite-sheet metadata without executing scripts", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      sequence: { columns: 4, rows: 2, frames: 8, fps: 12 },
      effects: [{ file: "effects/shake/effect.json", passes: [{ constantshadervalues: { speed: 2, strength: 0.1 } }] }],
      opacity: { value: 0.7, script: "throw new Error('must not run')" },
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.sequence, { columns: 4, rows: 2, frameCount: 8, fps: 12, loop: true });
  assert.deepEqual(node.effects, [{ kind: "shake", speed: 2, strength: 0.1 }]);
  assert.equal(evaluateProperty(node.opacity, 100), 0.7);
});

test("maps foliage and luminance adapters while leaving unknown shaders isolated", () => {
  const ir = parseSceneIr({
    objects: [{
      id: 16,
      image: "models/bg.json",
      effects: [
        { file: "effects/foliagesway/effect.json", passes: [{ constantshadervalues: { speeduv: 6.49, strength: 0.35 } }] },
        { file: "effects/glitter/effect.json", passes: [{ constantshadervalues: { speed: 0.69, density: 0.19 } }] },
        { file: "effects/godrays/effect.json", passes: [{ constantshadervalues: { noisespeed: 0.53, noiseamount: 0.5 } }] },
        { file: "effects/waterwaves/effect.json", passes: [{ constantshadervalues: { speed: 100 } }] },
      ],
    }],
  }, manifest);
  const node = ir.nodes[0];
  assert.equal(node.kind, "image");
  if (node.kind !== "image") return;
  assert.deepEqual(node.effects, [
    { kind: "sway", speed: 6.49, amount: 0.35 },
    { kind: "luminance", speed: 0.69, amount: 0.0228 },
    { kind: "luminance", speed: 0.53, amount: 0.03 },
  ]);
  assert.match(ir.diagnostics.find((item) => item.code === "BuiltinEffectMapped")?.message ?? "", /sway, luminance/);
});
