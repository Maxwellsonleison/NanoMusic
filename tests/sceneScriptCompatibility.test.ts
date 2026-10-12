import assert from "node:assert/strict";
import test from "node:test";

import { createSceneFrameSnapshot, createSceneScriptMediaSnapshot, isScenePackageFontPath, sceneTextCssFamily, validateSceneScriptMutations } from "../src/lib/scene/sceneScriptCompatibility.ts";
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

test("permits only finite scalar updates for authored effect-pass constants", () => {
  const inventory = scanSceneScriptInventory({ objects: [{
    id: 393,
    effects: [{ passes: [{ constantshadervalues: {
      distance: { value: -12, script: "export function update() { return -1.9; }" },
    } }] }],
    arbitrary: { value: 1, script: "export function update() { return 2; }" },
  }] });
  const distance = inventory.bindings.find((binding) => binding.bindingPath === "effects[0].passes[0].constantshadervalues.distance");
  const arbitrary = inventory.bindings.find((binding) => binding.targetProperty === "arbitrary");
  assert.ok(distance && arbitrary);
  const batch = validateSceneScriptMutations(inventory, [
    { bindingId: distance.id, value: -1.93601 },
    { bindingId: distance.id, value: Number.NaN },
    { bindingId: arbitrary.id, value: 2 },
  ]);
  assert.deepEqual(batch.accepted.map((mutation) => mutation.value), [-1.93601]);
  assert.equal(batch.rejected.length, 2);
  assert.match(batch.rejected[0].reason, /effect constant/);
  assert.match(batch.rejected[1].reason, /not writable/);
});

test("permits bounded particle instance rate writes without opening arbitrary rate fields", () => {
  const inventory = scanSceneScriptInventory({ objects: [{
    id: "stars",
    instanceoverride: {
      rate: { value: 1, script: "export function update() { return 2; }" },
    },
    rate: { value: 1, script: "export function update() { return 3; }" },
  }] });
  const particleRate = inventory.bindings.find((binding) => binding.bindingPath === "instanceoverride.rate");
  const arbitraryRate = inventory.bindings.find((binding) => binding.bindingPath === "rate");
  assert.ok(particleRate && arbitraryRate);

  const batch = validateSceneScriptMutations(inventory, [
    { bindingId: particleRate.id, value: 2 },
    { bindingId: particleRate.id, value: Number.POSITIVE_INFINITY },
    { bindingId: arbitraryRate.id, value: 3 },
  ]);
  assert.deepEqual(batch.accepted.map((mutation) => mutation.value), [2]);
  assert.equal(batch.rejected.length, 2);
  assert.match(batch.rejected[0].reason, /bounded finite number/);
  assert.match(batch.rejected[1].reason, /not writable/);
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

test("owns a consistent bounded frame snapshot instead of retaining mutable host inputs", () => {
  const audio = {
    left: new Float32Array([0.25, 0.5]), right: new Float32Array([0.75, 1]),
    bass: 0.4, lowMid: 0.3, mid: 0.2, highMid: 0.1, treble: 0, energy: 0.5, beat: 0.6,
  };
  const userProperties = { tint: [1, 0, 0], nested: { enabled: true } };
  const snapshot = createSceneFrameSnapshot({
    runtimeSeconds: 12, deltaSeconds: 1 / 60, audioIntensity: 1,
    canvasSize: [1920, 1080], cursorScreenPosition: [16, 24], cursorWorldPosition: [1, 2, 3],
    audio, media: { title: "Track", lyrics: [{ timeSeconds: 1, text: "line" }] }, userProperties,
  });
  audio.left[0] = 1;
  userProperties.tint[0] = 0;
  userProperties.nested.enabled = false;
  assert.equal(snapshot.audio.left[0], 0.25);
  assert.deepEqual(snapshot.userProperties.tint, [1, 0, 0]);
  assert.deepEqual(snapshot.userProperties.nested, { enabled: true });
  assert.equal(snapshot.media.title, "Track");
  assert.equal(Object.isFrozen(snapshot), true);
});

test("separates packaged Scene fonts from engine system-font aliases", () => {
  assert.equal(isScenePackageFontPath("fonts/Atami-Regular.otf"), true);
  assert.equal(isScenePackageFontPath("fonts/Title.ttf"), true);
  assert.equal(isScenePackageFontPath("systemfont_arial"), false);
  assert.equal(sceneTextCssFamily("systemfont_arial", "node:1"), "Arial");
  assert.equal(sceneTextCssFamily("fonts/Atami-Regular.otf", "node:1"), "NanoSceneTextnode1");
});

test("Mac declared effect vectors and particle colours remain path and dimension bounded", () => {
  const inventory=scanSceneScriptInventory({objects:[{id:"colours",effects:[{passes:[{constantshadervalues:{"Color 2":{value:"1 1 1",script:"export function update(value){return value;}"}}}]}],instanceoverride:{colorn:{value:"1 1 1",script:"export function update(value){return value;}"}}}]});
  const effect=inventory.bindings.find(b=>b.bindingPath.startsWith("effects"))!;
  const particle=inventory.bindings.find(b=>b.bindingPath==="instanceoverride.colorn")!;
  assert.equal(validateSceneScriptMutations(inventory,[{bindingId:effect.id,value:[.2,.4,.8]}]).rejected.length,1);
  const batch=validateSceneScriptMutations(inventory,[{bindingId:effect.id,value:[.2,.4,.8]},{bindingId:effect.id,value:[1,2]},{bindingId:effect.id,value:[NaN,1,1]},{bindingId:particle.id,value:[.2,.4,.8]},{bindingId:particle.id,value:[9,1,1]}],{effectVectorLength:3,particleColors:true});
  assert.equal(batch.accepted.length,2);assert.equal(batch.rejected.length,3);
});
