import assert from "node:assert/strict";
import test from "node:test";

import { particleRandomTrace, particleRefractionUvScale, particleSeedForId } from "../src/lib/scene/sceneRuntime.ts";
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

test("verified generic-particle passes are graph-owned composition passes", () => {
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("particle-sprite"), true);
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("particle-refract"), true);
});
