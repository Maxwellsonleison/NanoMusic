import assert from "node:assert/strict";
import test from "node:test";

import { evaluateSceneImageBlend, sceneImageBlendKind } from "../src/lib/scene/sceneImageBlend.ts";

test("maps only verified common_blending modes", () => {
  assert.equal(sceneImageBlendKind(1), "darken");
  assert.equal(sceneImageBlendKind(2), "multiply");
  assert.equal(sceneImageBlendKind(3), "color-burn");
  assert.equal(sceneImageBlendKind(6), "screen");
  assert.equal(sceneImageBlendKind(7), "color-dodge");
  assert.equal(sceneImageBlendKind(31), "linear-dodge");
  assert.equal(sceneImageBlendKind(30), undefined);
});

test("verified common_blending CPU references preserve backdrop/source order", () => {
  assert.deepEqual(evaluateSceneImageBlend("darken", [.25, .8, .4], [.5, .2, .6]), [.25, .2, .4]);
  assert.deepEqual(evaluateSceneImageBlend("screen", [.25, .8, .4], [.5, .2, .6]), [.625, .8400000000000001, .76]);
  assert.deepEqual(evaluateSceneImageBlend("color-burn", [.25, .8, .4], [.5, .2, .6]), [0, 0, 0]);
  assert.deepEqual(evaluateSceneImageBlend("color-dodge", [.25, .8, .4], [.5, .2, .6]), [.5, 1, 1]);
});

test("linear-dodge CPU reference matches the SceneColor shader equation", () => {
  assert.deepEqual(
    evaluateSceneImageBlend("linear-dodge", [0.5, 0.25, 1], [0.4, 0.8, 0.25]),
    [0.9, 1, 1],
  );
});

test("multiply CPU reference matches the SceneColor shader equation", () => {
  assert.deepEqual(
    evaluateSceneImageBlend("multiply", [0.5, 0.25, 1], [0.4, 0.8, 0.25]),
    [0.2, 0.2, 0.25],
  );
});
