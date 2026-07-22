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

test("maps a bounded sprite snow particle preset", () => {
  const presetPath = "particles/presets/snowperspective.json";
  const ir = parseSceneIr({
    general: { orthogonalprojection: { width: 8192, height: 4096 } },
    objects: [{ id: 61, name: "Snow", particle: presetPath, origin: "4132 3544 0" }],
  }, manifest, {
    [presetPath]: {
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
  assert.deepEqual(node.position, [4132, 3544, 0]);
  assert.equal(node.preset.maxCount, 360);
  assert.deepEqual(node.preset.velocity, [[-10, -50, 0], [-37, -90, 0]]);
  assert.deepEqual(node.preset.oscillation?.mask, [1, 0.5, 0]);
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

test("maps Wallpaper Engine flare color blend modes without opaque black backgrounds", () => {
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
  assert.equal(ir.nodes[1]?.kind === "image" ? ir.nodes[1].blendMode : undefined, "screen");
  assert.equal(ir.nodes[2]?.kind === "image" ? ir.nodes[2].blendMode : undefined, "additive");
});
