import assert from "node:assert/strict";
import test from "node:test";

import { createSceneScriptMediaSnapshot, validateSceneScriptMutations } from "../src/lib/scene/sceneScriptCompatibility.ts";
import { scanSceneScriptInventory } from "../src/lib/scene/sceneScriptInventory.ts";

test("accepts only bounded writes to the property owned by a script binding", () => {
  const inventory = scanSceneScriptInventory({ objects: [{
    id: 9,
    origin: { value: "0 0 0", script: "export function update() { return thisLayer.origin; }" },
    visible: { value: true, script: "export function update() { return true; }" },
  }] });
  const origin = inventory.bindings.find((binding) => binding.targetProperty === "origin");
  const visible = inventory.bindings.find((binding) => binding.targetProperty === "visible");
  assert.ok(origin && visible);

  const batch = validateSceneScriptMutations(inventory, [
    { bindingId: origin.id, value: [100, 200, 0] },
    { bindingId: visible.id, value: false },
    { bindingId: origin.id, value: [Number.NaN, 0] },
    { bindingId: "another-scene:0:deadbeef", value: [0, 0, 0] },
    { bindingId: visible.id, value: "false" },
  ]);
  assert.equal(batch.accepted.length, 2);
  assert.deepEqual(batch.accepted.map((mutation) => mutation.targetProperty), ["origin", "visible"]);
  assert.equal(batch.rejected.length, 3);
  assert.equal(batch.truncated, false);
});

test("rejects mutations emitted by a rejected script binding", () => {
  const inventory = scanSceneScriptInventory({ objects: [{ id: 1, text: { script: "export function update() { return fetch('/secret'); }" } }] });
  assert.equal(inventory.bindings[0].compatibility, "rejected");
  const batch = validateSceneScriptMutations(inventory, [{ bindingId: inventory.bindings[0].id, value: "unsafe" }]);
  assert.equal(batch.accepted.length, 0);
  assert.match(batch.rejected[0].reason, /rejected bindings/);
});

test("builds a bounded NanoMusic media snapshot for the future SceneScript host adapter", () => {
  const snapshot = createSceneScriptMediaSnapshot({
    title: "Track",
    artist: "Artist",
    album: "Album",
    playing: true,
    positionSeconds: 12.5,
    durationSeconds: 180,
    currentLyric: "Current line",
    lyrics: [
      { timeSeconds: 1, text: "First" },
      { timeSeconds: Number.NaN, text: "Rejected" },
      { timeSeconds: 3, text: "Third" },
    ],
  });
  assert.deepEqual(snapshot, {
    title: "Track",
    artist: "Artist",
    album: "Album",
    playing: true,
    positionSeconds: 12.5,
    durationSeconds: 180,
    currentLyric: "Current line",
    lyrics: [{ timeSeconds: 1, text: "First" }, { timeSeconds: 3, text: "Third" }],
  });
});
