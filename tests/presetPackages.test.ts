import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compatible, defaults, flat, packChoices, validPack, validSettings, type PresetPack } from "../src/lib/playback/equalizer.ts";
import { EqualizerStore } from "../src/lib/playback/equalizerStore.ts";

const example: PresetPack = JSON.parse(readFileSync(new URL("../examples/audio-presets/studio.nmeq", import.meta.url), "utf8"));
test("A6 data only, rejects malformed manifests, out of bounds and duplicate identities", () => {
  assert.ok(validPack(example));
  for (const patch of [{ schema: 3 }, { revision: 0 }, { author: 4 }, { id: "not/namespaced" }, { entry: "index.js" },
    { permissions: [] }, { presets: [] }, { presets: [flat, flat] }, { presets: [{ ...flat, preamp: 2 }] },
    { presets: [{ ...flat, script: "forbidden" }] }, { presets: [{ ...flat, bands: [{ ...flat.bands[0], q: 13 }, ...flat.bands.slice(1)] }] }]) {
    assert.equal(validPack({ ...example, ...patch }), false);
  }
  assert.equal(compatible(example.presets[0], 32000), false);
  assert.equal(compatible(example.presets[0], 44100), true);
  assert.ok(validSettings(defaults));
});

test("A6 install and enable are silent, explicit selection is versioned, another pack can use the same names", async () => {
  let saved = defaults;
  let renders = 0;
  const store = new EqualizerStore(() => { renders++; return "active"; });
  store.connect(async () => undefined, async value => { saved = value; });
  await Promise.resolve();
  const other = { ...example, id: "org.another.studio" };
  for (const p of [example, other]) {
    assert.equal(await store.manage("install", p.id, p), "ok");
    assert.equal(await store.manage("enable", p.id), "ok");
  }
  assert.equal(renders, 0);
  const choices = packChoices(saved.packages);
  assert.equal(choices.length, 4);
  assert.notEqual(choices[1].id, choices[3].id);
  assert.equal(choices[1].name, choices[3].name);
  assert.ok(store.change({ preset: choices[1], enabled: true }));
  const current = store.getSnapshot().settings;
  assert.ok(validSettings(structuredClone(current)));
  assert.equal(validSettings({ ...current, preset: { ...choices[1], preamp: -3 } }), false);
  assert.equal(await store.manage("install", example.id, { ...example, revision: 2 }), "active");
  assert.ok(store.change({ saved: [{ ...choices[1], id: "user-copy" }] }));
  assert.equal(await store.manage("disable", example.id), "ok");
  assert.equal(saved.preset, flat);
  assert.equal(store.getSnapshot().canUndo, false);
  assert.equal(await store.manage("install", example.id, example), "revision");
  assert.equal(await store.manage("install", example.id, { ...example, revision: 2 }), "ok");
  assert.equal(packChoices(saved.packages).length, 2);
  await store.manage("enable", example.id);
  assert.ok(store.change({ preset: packChoices(saved.packages)[3] }));
  assert.equal(await store.manage("remove", example.id), "ok");
  assert.equal(saved.preset, flat);
  assert.deepEqual(saved.saved[0].bands, choices[1].bands);
  assert.ok(validSettings(saved));
});

test("A6 failed commit keeps the old manifest and settings", async () => {
  const existing = { ...defaults, packages: [{ manifest: example, enabled: true }] };
  const store = new EqualizerStore(() => "bypass");
  store.connect(async () => existing, async () => { throw Error("quota"); });
  await Promise.resolve();
  assert.equal(await store.manage("install", example.id, { ...example, revision: 2 }), "storage");
  assert.deepEqual(store.getSnapshot().settings, existing);
});
