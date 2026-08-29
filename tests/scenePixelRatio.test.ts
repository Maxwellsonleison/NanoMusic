import assert from "node:assert/strict";
import test from "node:test";

import { normalizeScenePixelRatio } from "../src/lib/scene/sceneRuntime.ts";

test("normalizes explicit acceptance DPI independently from the desktop scale", () => {
  assert.equal(normalizeScenePixelRatio(1, 1.25), 1);
  assert.equal(normalizeScenePixelRatio(undefined, 1.25), 1.25);
  assert.equal(normalizeScenePixelRatio(4, 1), 2);
  assert.equal(normalizeScenePixelRatio(0, 1.25), 1.25);
  assert.equal(normalizeScenePixelRatio(Number.NaN, 1.25), 1.25);
});
