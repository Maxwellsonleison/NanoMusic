import assert from "node:assert/strict";
import test from "node:test";

import { evaluateSceneImageBlend, evaluateSceneImageBlendInLinearScene, sceneImageBlendKind } from "../src/lib/scene/sceneImageBlend.ts";

test("maps the complete official common_blending imageblending ABI", () => {
  assert.equal(sceneImageBlendKind(1), "darken");
  assert.equal(sceneImageBlendKind(2), "multiply");
  assert.equal(sceneImageBlendKind(3), "color-burn");
  assert.equal(sceneImageBlendKind(6), "lighten");
  assert.equal(sceneImageBlendKind(7), "screen");
  assert.equal(sceneImageBlendKind(8), "color-dodge");
  assert.equal(sceneImageBlendKind(30), "tint");
  assert.equal(sceneImageBlendKind(31), "linear-dodge");
  assert.equal(sceneImageBlendKind(32), "additive-modulation");
  assert.equal(sceneImageBlendKind(33), undefined);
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
    [0.9, 1.05, 1.25],
  );
});

test("mode 32 additive modulation matches the official glitter/effectpassthrough branch", () => {
  assert.deepEqual(
    evaluateSceneImageBlend("additive-modulation", [0.5, 0.25, 1], [0.4, 0.8, 0.25], .5),
    [0.6, 0.35, 1.125],
  );
});

test("multiply CPU reference matches the SceneColor shader equation", () => {
  assert.deepEqual(
    evaluateSceneImageBlend("multiply", [0.5, 0.25, 1], [0.4, 0.8, 0.25]),
    [0.2, 0.2, 0.25],
  );
});

test("image-level Color Burn is evaluated in display-encoded SceneColor space", () => {
  const linearBackdrop = 0.8;
  const linearSource = 0.031896;
  const rawLinear = evaluateSceneImageBlend("color-burn", [linearBackdrop, linearBackdrop, linearBackdrop], [linearSource, linearSource, linearSource]);
  const displayReferred = evaluateSceneImageBlendInLinearScene("color-burn", [linearBackdrop, linearBackdrop, linearBackdrop], [linearSource, linearSource, linearSource]);
  assert.deepEqual(rawLinear, [0, 0, 0]);
  assert.ok(displayReferred.every((channel) => channel > 0.2 && channel < 0.3));
});
