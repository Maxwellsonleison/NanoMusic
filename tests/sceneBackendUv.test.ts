import assert from "node:assert/strict";
import test from "node:test";

import { composeSceneTextureUv, preferredSceneRenderBackend, sceneTextureUvForBackend } from "../src/lib/scene/sceneRuntime.ts";
import type { BuiltinEffectIR } from "../src/lib/scene/sceneIr.ts";

const scroll: Extract<BuiltinEffectIR, { kind: "scroll" }> = {
  kind: "scroll",
  repeat: [1, 1],
  speedX: { kind: "constant", value: 0.2 },
  speedY: { kind: "constant", value: 0.1 },
};

test("Graph restores base UV before its own Scroll pass after a Legacy seek", () => {
  const base = { repeat: [0.5, 0.25] as [number, number], offset: [0.25, 0.5] as [number, number] };

  const legacy = sceneTextureUvForBackend(base, scroll, "legacy-node-pipeline", 10);
  assert.deepEqual(legacy.repeat, [0.5, 0.25]);
  assert.ok(Math.abs(legacy.offset[0] - 0.45) < 1e-12);
  assert.ok(Math.abs(legacy.offset[1] - 0.525) < 1e-12);
  assert.deepEqual(sceneTextureUvForBackend(base, scroll, "resource-graph", 0), base);
});

test("rebuilds the model autosize window inside the selected sprite cell", () => {
  assert.deepEqual(
    composeSceneTextureUv(
      { repeat: [0.5, 0.25], offset: [0.5, 0.5] },
      { repeat: [3840 / 4096, 2160 / 4096], offset: [0, 1 - 2160 / 4096] },
    ),
    {
      repeat: [0.5 * 3840 / 4096, 0.25 * 2160 / 4096],
      offset: [0.5, 0.5 + 0.25 * (1 - 2160 / 4096)],
    },
  );
});

test("interactive scenes default to Resource Graph and require an explicit legacy override", () => {
  assert.equal(preferredSceneRenderBackend(undefined), "resource-graph");
  assert.equal(preferredSceneRenderBackend(null), "resource-graph");
  assert.equal(preferredSceneRenderBackend("resource-graph"), "resource-graph");
  assert.equal(preferredSceneRenderBackend("stale-value"), "resource-graph");
  assert.equal(preferredSceneRenderBackend("legacy-node-pipeline"), "legacy-node-pipeline");
});
