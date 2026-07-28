import assert from "node:assert/strict";
import test from "node:test";

import { particleRefractionUvScale } from "../src/lib/scene/sceneRuntime.ts";

test("particle refraction converts the local point footprint to screen UV", () => {
  assert.deepEqual(particleRefractionUvScale(0.05, 100, [1600, 1000]), [0.0078125, 0.0125]);
});

test("particle refraction scale is bounded and safe for invalid viewport values", () => {
  assert.deepEqual(particleRefractionUvScale(8, 2, [0, 0]), [18, 18]);
  assert.deepEqual(particleRefractionUvScale(2, 100, [1600, 1000]), [0.01125, 0.018]);
  assert.deepEqual(particleRefractionUvScale(Number.NaN, 100, [1600, 1000]), [0, 0]);
});
