import assert from "node:assert/strict";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { scanSceneScriptInventory } from "../src/lib/scene/sceneScriptInventory.ts";

test("recursively inventories core SceneScript bindings without retaining or executing source", () => {
  const source = {
    objects: [{
      id: 7,
      name: "Mover",
      origin: {
        value: "100 200 0",
        scriptproperties: { speed: 2 },
        script: `
          throw new Error('inventory must never execute source');
          export function init() { shared.phase = 0; }
          export function update() { thisLayer.origin = thisLayer.origin; return thisLayer.origin; }
        `,
      },
    }],
  };

  const inventory = scanSceneScriptInventory(source);
  assert.equal(inventory.summary.total, 1);
  assert.equal(inventory.bindings[0].nodeId, "7");
  assert.equal(inventory.bindings[0].nodeName, "Mover");
  assert.equal(inventory.bindings[0].bindingPath, "origin");
  assert.equal(inventory.bindings[0].targetProperty, "origin");
  assert.deepEqual(inventory.bindings[0].scriptPropertyNames, ["speed"]);
  assert.deepEqual(inventory.bindings[0].exports, ["init", "update"]);
  assert.ok(inventory.bindings[0].hostReferences.includes("thisLayer.origin"));
  assert.ok(inventory.bindings[0].propertyWrites.includes("thisLayer.origin"));
  assert.equal(inventory.bindings[0].compatibility, "core-candidate");
  assert.equal("source" in inventory.bindings[0], false);
});

test("marks known date scripts as translated and exposes the inventory through Scene IR", () => {
  const scene = {
    objects: [{
      id: 12,
      text: {
        value: "12:00",
        script: `export function update() { const now = new Date(); return now.getHours() + ':' + now.getMinutes(); }`,
      },
    }],
  };
  const ir = parseSceneIr(scene);
  assert.equal(ir.scriptInventory.summary.total, 1);
  assert.equal(ir.scriptInventory.summary.translated, 1);
  assert.equal(ir.scriptInventory.bindings[0].compatibility, "translated");
  assert.ok(ir.diagnostics.some((item) => item.code === "SceneScriptInventory"));
});

test("keeps date-driven angle scripts out of the dynamic-text translator", () => {
  const inventory = scanSceneScriptInventory({
    objects: [{
      id: 13,
      angles: {
        value: "0 0 0",
        script: `export function update(value) {
          const now = new Date;
          return new Vec3(0, 0, now.getHours() * 15 + now.getMinutes() * 0.25 - 180);
        }`,
      },
    }],
  });
  assert.equal(inventory.bindings[0].compatibility, "core-candidate");
  assert.equal(inventory.summary.translated, 0);
});

test("defers audio, cursor, media, and module-dependent scripts by capability", () => {
  const inventory = scanSceneScriptInventory({
    objects: [{
      id: 3,
      visible: {
        value: true,
        script: `
          import { helper } from 'scene://helpers/media';
          export function init() { engine.registerAudioBuffers(64); }
          export function cursorClick() { return input.cursorScreenPosition; }
          export function update() { return engine.mediaPlaybackState.track; }
        `,
      },
    }],
  });
  const binding = inventory.bindings[0];
  assert.equal(binding.compatibility, "deferred");
  assert.deepEqual(binding.imports, ["scene://helpers/media"]);
  assert.ok(binding.capabilities.includes("script-audio"));
  assert.ok(binding.capabilities.includes("script-input"));
  assert.ok(binding.capabilities.includes("script-media"));
});

test("rejects forbidden executable surfaces but ignores their names in literals and comments", () => {
  const rejected = scanSceneScriptInventory({ objects: [{ id: 1, alpha: { script: "export function update() { return fetch('https://example.com'); }" } }] });
  assert.equal(rejected.bindings[0].compatibility, "rejected");
  assert.deepEqual(rejected.bindings[0].forbiddenIdentifiers, ["fetch"]);

  const clean = scanSceneScriptInventory({ objects: [{ id: 2, alpha: { script: `
    // fetch and window are documentation words only.
    export function update() { const label = "document Worker eval"; return 0.5; }
  ` } }] });
  assert.equal(clean.bindings[0].compatibility, "core-candidate");
  assert.deepEqual(clean.bindings[0].forbiddenIdentifiers, []);

  const templateExpression = scanSceneScriptInventory({ objects: [{ id: 3, text: {
    script: "export function update() { return `${fetch('/hidden')}`; }",
  } }] });
  assert.equal(templateExpression.bindings[0].compatibility, "rejected");
  assert.deepEqual(templateExpression.bindings[0].forbiddenIdentifiers, ["fetch"]);
});
