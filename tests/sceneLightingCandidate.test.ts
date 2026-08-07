import assert from "node:assert/strict";
import test from "node:test";

import { findSceneLightingCandidates } from "../src/lib/scene/sceneLightingCandidate.ts";

test("screens declared light/material candidates without treating metadata as a native witness", () => {
  const candidates = findSceneLightingCandidates({
    lights: [{ kind: "point", id: "lamp" }],
  } as never, {
    dependencies: {
      materials: [{
        path: "materials/subject.json",
        referencedByNodes: ["42"],
        passes: [{ index: 0, blendMode: "normal", textures: [], combos: { LIGHTING: 1 }, shader: "genericimage2" }],
      }],
    },
  } as never);
  assert.deepEqual(candidates, [{
    materialPath: "materials/subject.json",
    nodeIds: ["42"],
    shaderPaths: ["genericimage2"],
    pointLightCount: 1,
    directionalLightCount: 0,
    nativeCaptureRequired: true,
  }]);
});

test("does not nominate a LIGHTING permutation when the scene retains no lights", () => {
  assert.deepEqual(findSceneLightingCandidates({ lights: [] } as never, {
    dependencies: { materials: [{ path: "m", referencedByNodes: ["1"], passes: [{ index: 0, blendMode: "normal", textures: [], combos: { LIGHTING: 1 } }] }], },
  } as never), []);
});
