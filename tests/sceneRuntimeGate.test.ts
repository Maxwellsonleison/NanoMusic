import assert from "node:assert/strict";
import test from "node:test";

import { legacySceneCompositeLutVisible, shouldApplyRootShake } from "../src/lib/scene/sceneRuntime.ts";

test("legacy LUT adapter follows the compiler-owned user visibility gate", () => {
  const pass = {
    visibility: { kind: "user-property" as const, propertyName: "enable_lut", defaultValue: true },
  };
  assert.equal(legacySceneCompositeLutVisible(pass, 0, { enable_lut: true }), true);
  assert.equal(legacySceneCompositeLutVisible(pass, 0, { enable_lut: false }), false);
  assert.equal(legacySceneCompositeLutVisible(pass, 0, {}), true);
  assert.equal(legacySceneCompositeLutVisible(undefined, 0, { enable_lut: false }), true);
});

test("mapped shake pass owns local motion without a second root-space offset", () => {
  assert.equal(shouldApplyRootShake(0), true);
  assert.equal(shouldApplyRootShake(1), false);
  assert.equal(shouldApplyRootShake(2), false);
});
