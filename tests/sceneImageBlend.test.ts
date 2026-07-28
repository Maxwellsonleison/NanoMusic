import assert from "node:assert/strict";
import test from "node:test";

import { evaluateSceneImageBlend, sceneImageBlendKind } from "../src/lib/scene/sceneImageBlend.ts";

test("maps only verified common_blending modes", () => {
  assert.equal(sceneImageBlendKind(2), "multiply");
  assert.equal(sceneImageBlendKind(6), undefined);
  assert.equal(sceneImageBlendKind(31), "linear-dodge");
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
