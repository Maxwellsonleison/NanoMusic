import assert from "node:assert/strict";
import test from "node:test";

import { lightingV1ContributionsAtSurface, mayExecuteLightingV1Candidate, packLightingV1Uniforms, wpeMulVectorMat3 } from "../src/lib/scene/sceneLightingV1.ts";
import { hasNativeGenericImageLightingWitness, nativeMaterialWitnessesFromJson, parseNativeMaterialShaderWitness } from "../src/lib/scene/sceneNativeMaterialWitness.ts";

test("LightingV1 refuses to infer a live PBR shader solely from material metadata", () => {
  assert.equal(mayExecuteLightingV1Candidate(false, false), false);
  assert.equal(mayExecuteLightingV1Candidate(true, false), false);
  assert.equal(mayExecuteLightingV1Candidate(false, true), false);
  assert.equal(mayExecuteLightingV1Candidate(true, true), true);
});

test("native material witness requires both the light buffer and normal sampler", () => {
  const pass = { sourceShader: "genericimage2", sourceMaterialPath: "materials/character.json", combos: { VERSION: 2, LIGHTING: 1 } };
  const unlitPuppetDraw = [{ materialPath: "materials/character.json", shader: "genericimage2", puppet: true, vertex: { constantBuffers: ["g_bufDynamic", "g_bufAnimation"] }, pixel: { constantBuffers: ["g_bufDynamic"], sampledTextures: ["g_Texture0"] } }];
  assert.equal(hasNativeGenericImageLightingWitness(pass, true, unlitPuppetDraw), false);
  const litPuppetDraw = [{ materialPath: "materials/character.json", shader: "genericimage2", puppet: true, vertex: { constantBuffers: ["g_bufDynamic", "g_bufLights"] }, pixel: { constantBuffers: ["g_bufDynamic"], sampledTextures: ["g_Texture0", "g_Texture1"] } }];
  assert.equal(hasNativeGenericImageLightingWitness(pass, true, litPuppetDraw), true);
  assert.equal(hasNativeGenericImageLightingWitness({ ...pass, sourceMaterialPath: "materials/other.json" }, true, litPuppetDraw), false);
});

test("native material witness input is bounded and rejects malformed DevTools records", () => {
  const witness = parseNativeMaterialShaderWitness({ materialPath: "materials/test.json", shader: " genericimage2 ", puppet: true, vertex: { constantBuffers: ["g_bufLights"] }, pixel: { constantBuffers: [], sampledTextures: ["g_Texture1"] } });
  assert.equal(witness.shader, "genericimage2");
  assert.deepEqual(nativeMaterialWitnessesFromJson([witness]), [witness]);
  assert.throws(() => parseNativeMaterialShaderWitness({ materialPath: "materials/test.json", shader: "genericimage2", puppet: true, vertex: {}, pixel: {} }), /constantBuffers/);
});

test("LightingV1 packs four point lights into genericimage2's three vec4 lanes", () => {
  const packed = packLightingV1Uniforms([
    { id: "l0", kind: "point", visible: true, color: [1, 0, 0], intensity: 2, radius: 10, worldPosition: [1, 2, 3] },
    { id: "l1", kind: "point", visible: true, color: [0, 1, 0], intensity: 3, radius: 2, worldPosition: [4, 5, 6] },
    { id: "l2", kind: "point", visible: true, color: [0, 0, 1], intensity: 4, radius: 3, worldPosition: [7, 8, 9] },
    { id: "l3", kind: "point", visible: true, color: [0.5, 0.25, 0.125], intensity: 2, radius: 4, worldPosition: [10, 11, 12] },
    { id: "sun", kind: "directional", visible: true, color: [1, 1, 1], intensity: 100, worldPosition: [0, 0, 0] },
  ], [0.1, 0.2, 0.3]);
  assert.deepEqual(packed.lightIds, ["l0", "l1", "l2", "l3"]);
  assert.deepEqual(packed.positions, [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12]]);
  assert.deepEqual(packed.colorsPremultiplied, [
    [200, 0, 0, 16],
    [0, 12, 0, 8],
    [0, 0, 36, 4],
  ]);
  assert.deepEqual(packed.droppedDirectionalLightIds, ["sun"]);
  assert.equal(packed.radiancePolicy, "range-squared-candidate");
});

test("LightingV1 ignores hidden, zero-intensity and directional lights instead of approximating them", () => {
  const packed = packLightingV1Uniforms([
    { id: "hidden", kind: "point", visible: false, color: [1, 1, 1], intensity: 1, worldPosition: [0, 0, 0] },
    { id: "zero", kind: "point", visible: true, color: [1, 1, 1], intensity: 0, worldPosition: [0, 0, 0] },
    { id: "directional", kind: "directional", visible: true, color: [1, 1, 1], intensity: 1, worldPosition: [0, 0, 0] },
  ], [0, 0, 0]);
  assert.deepEqual(packed.lightIds, []);
  assert.deepEqual(packed.colorsPremultiplied, [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]]);
  assert.deepEqual(packed.droppedDirectionalLightIds, ["directional"]);
});

test("LightingV1 surface audit uses the same inverse-square candidate as the packed uniforms", () => {
  const lights = [
    { id: "near", kind: "point" as const, visible: true, color: [1, 0.5, 0.25] as [number, number, number], intensity: 2, radius: 10, worldPosition: [3, 4, 0] as [number, number, number] },
  ];
  const contributions = lightingV1ContributionsAtSurface(lights, [0, 0, 0]);
  assert.deepEqual(contributions, [{
    id: "near", distance: 5, radius: 10, intensity: 2,
    sourceRadiance: [200, 100, 50], radianceAtSurface: [8, 4, 2],
  }]);
  const packed = packLightingV1Uniforms(lights, [0, 0, 0], { surfaceWorldPosition: [0, 0, 0] });
  assert.deepEqual(packed.contributionsAtSurface, contributions);
});

test("LightingV1 matrix witness stays aligned with the established WPE upload convention", () => {
  const value = wpeMulVectorMat3([1, 2, 3], [[1, 4, 7], [2, 5, 8], [3, 6, 9]]);
  assert.deepEqual(value, [14, 32, 50]);
});
