import { test } from "node:test";
import assert from "node:assert/strict";
import { builtins, compatible, defaults, flat, measureCurve, validPreset, validSettings } from "../src/lib/playback/equalizer.ts";
import { EqualizerStore } from "../src/lib/playback/equalizerStore.ts";

test("preset v1 rejects unknown, non-finite and out-of-range parameters without clipping", () => {
  for (const p of builtins) assert.ok(validSettings({ ...defaults, preset: p }));
  for (const patch of [{ version: 2 }, { extra: true }, { preamp: NaN }, { preamp: .01 }, { preamp: -25 },
    { bands: flat.bands.slice(1) }, { bands: [...flat.bands, flat.bands[0]] }, { bands: new Array(10) }]) {
    assert.equal(validPreset({ ...flat, ...patch }), false);
  }
  for (const patch of [{ frequency: Infinity }, { frequency: 19 }, { frequency: 20001 }, { gain: -13 }, { gain: 13 },
    { type: "allpass" }, { q: 0 }, { q: 12.1 }, { path: "external" }, { enabled: 0 }]) {
    assert.equal(validPreset({ ...flat, bands: [{ ...flat.bands[0], ...patch }, ...flat.bands.slice(1)] }), false);
  }
  assert.equal(validSettings({ ...defaults, analysis: "raw" }), false);
  assert.equal(validSettings({ ...defaults, saved: [flat] }), false);
  assert.equal(compatible(flat, 32000), false);
  assert.equal(compatible(flat, 32001), true);
  assert.equal(compatible({ ...flat, bands: flat.bands.map(b => ({ ...b, enabled: b.frequency !== 16000 })) }, 32000), true);
  assert.equal(flat.bands[9].frequency, 16000);
});

test("headroom uses the combined curve and accounts for coincident narrow peaks and cancellation", () => {
  const bands = flat.bands.map((b, i) => ({ ...b, frequency: 1723, type: "peaking" as const, q: 12, gain: i < 2 ? 12 : 0 }));
  const measure = () => measureCurve({ ...flat, bands }, 44100);
  assert.ok(Math.abs(measure().peak - 24) < .001);
  assert.equal(measure().recommended, -25);
  bands[0].gain = -12;
  assert.ok(measure().peak < .001);
  bands[0].enabled = false;
  assert.equal(measure().recommended, -13);
  assert.equal(measureCurve(flat, 48000).recommended, 0);
});

test("one gesture is one undo, bypass preserves draft and undo restores saved copies", async () => {
  const store = new EqualizerStore(s => s.enabled ? "active" : "bypass");
  const writes: unknown[] = [];
  const disconnect = store.connect(async () => undefined, async s => { writes.push(s); });
  await Promise.resolve();
  const group = {};
  for (const preset of builtins) store.change({ preset }, group);
  store.undo();
  assert.deepEqual(store.getSnapshot().settings, defaults);
  assert.equal(store.getSnapshot().canUndo, false);
  const copy = { ...builtins[1], id: "user-1" };
  assert.ok(store.change({ preset: copy, saved: [copy], enabled: true }));
  assert.equal(store.change({ preset: { ...copy, preamp: 2 } }), false);
  assert.equal(store.change({ saved: [copy, copy] }), false);
  store.change({ enabled: false });
  assert.equal(store.getSnapshot().settings.preset, copy);
  store.change({ ...defaults });
  store.undo();
  assert.equal(store.getSnapshot().settings.saved[0], copy);
  disconnect();
  assert.deepEqual(writes, [store.getSnapshot().settings]);
});

test("invalid data and stale asynchronous hydration cannot change playback or overwrite storage", async () => {
  const store = new EqualizerStore(() => assert.fail("invalid graph"));
  const write = async () => assert.fail("unexpected write");
  const stale = store.connect(async () => ({ ...defaults, enabled: true }), write);
  stale();
  store.connect(async () => ({ ...defaults, analysis: "broken" }), write);
  assert.equal(store.change({ enabled: true }), false);
  await Promise.resolve();
  assert.equal(store.getSnapshot().storageError, true);
  assert.equal(store.getSnapshot().settings.enabled, false);
});
