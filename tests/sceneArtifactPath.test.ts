import assert from "node:assert/strict";
import test from "node:test";

import { sceneArtifactPathKeys } from "../src/lib/scene/sceneRuntime.ts";

test("artifact lookup accepts lexical package-path aliases without widening to disk lookup", () => {
  const keys = sceneArtifactPathKeys("./materials\\masks/../masks/clip.tex");
  assert.ok(keys.includes("materials/masks/clip.tex"));
  assert.ok(keys.includes("./materials/masks/../masks/clip.tex"), "the raw authored spelling remains traceable");
});
