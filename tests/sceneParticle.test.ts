import assert from "node:assert/strict";
import test from "node:test";

import { integrateParticleAngularVelocity, particleAlphaChangeMultiplier, particleRandomTrace, particleRefractionUvScale, particleSeedForId, particleTurbulenceVelocityDelta, sampleSphereRandomOffset } from "../src/lib/scene/sceneRuntime.ts";
import { GRAPH_BACKEND_PASS_KINDS } from "../src/lib/scene/sceneGraphBackend.ts";

test("particle refraction converts the local point footprint to screen UV", () => {
  assert.deepEqual(particleRefractionUvScale(0.05, 100, [1600, 1000]), [0.0078125, 0.0125]);
});

test("particle refraction scale is bounded and safe for invalid viewport values", () => {
  assert.deepEqual(particleRefractionUvScale(8, 2, [0, 0]), [18, 18]);
  assert.deepEqual(particleRefractionUvScale(2, 100, [1600, 1000]), [0.01125, 0.018]);
  assert.deepEqual(particleRefractionUvScale(Number.NaN, 100, [1600, 1000]), [0, 0]);
});

test("particle systems use a stable per-node random trace after reset", () => {
  assert.equal(particleSeedForId("rain-42"), particleSeedForId("rain-42"));
  assert.notEqual(particleSeedForId("rain-42"), particleSeedForId("rain-43"));
  assert.deepEqual(particleRandomTrace("rain-42", 6), particleRandomTrace("rain-42", 6));
  assert.notDeepEqual(particleRandomTrace("rain-42", 6), particleRandomTrace("rain-43", 6));
});

test("sphere random emits a bounded three-dimensional ellipsoid instead of an XY ring", () => {
  const randomValues = [0.5, 0.75, 0.25];
  let index = 0;
  const offset = sampleSphereRandomOffset([0, 100], [2, 0.5, 3], () => randomValues[index++]!);
  assert.ok(Math.abs(offset[0]) <= 200);
  assert.ok(Math.abs(offset[1]) <= 50);
  assert.ok(Math.abs(offset[2]) <= 300);
  assert.notEqual(offset[2], 0);
  assert.deepEqual(sampleSphereRandomOffset([0, 100], [2, 0.5, 3], (() => {
    let replayIndex = 0;
    return () => randomValues[replayIndex++]!;
  })()), offset);
});

test("particle angular movement is opt-in and remains damped", () => {
  assert.equal(integrateParticleAngularVelocity(3, 0, 0, 0), 3);
  assert.ok(integrateParticleAngularVelocity(3, 0, 2, 1) < 2);
  assert.equal(particleAlphaChangeMultiplier(-1, 2), 0);
  assert.equal(particleAlphaChangeMultiplier(0.5, 2), 2);
});

test("operator turbulence is deterministic, masked, and bounded", () => {
  const first = particleTurbulenceVelocityDelta(1, 50, 0.2, 0.005, 5, [1, 0, 0], 0, 1 / 60);
  assert.equal(first, particleTurbulenceVelocityDelta(1, 50, 0.2, 0.005, 5, [1, 0, 0], 0, 1 / 60));
  assert.equal(particleTurbulenceVelocityDelta(1, 50, 0.2, 0.005, 5, [1, 0, 0], 1, 1 / 60), 0);
  assert.ok(Math.abs(first) < 4);
});

test("verified generic-particle passes are graph-owned composition passes", () => {
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("particle-sprite"), true);
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("particle-refract"), true);
});
