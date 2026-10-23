import assert from "node:assert/strict";
import test from "node:test";
import { SceneProjectPreferences, scenePropertyLabel, type ScenePropertyValues } from "../src/lib/scene/sceneProjectPreferences.ts";

test("authored property labels display as plain text without executing HTML", () => {
  assert.equal(scenePropertyLabel('<h3>Light<br/>灯光 &amp; 字体</h3>'), "Light\n灯光 & 字体");
  assert.equal(scenePropertyLabel('<img src=x onerror=alert(1)>Name'), "Name");
});

test("Scene properties survive unmount/restart and remain isolated by scene", async () => {
  const saved = new Map<string, unknown>();
  const read = async (key: string) => saved.get(key);
  const write = async (key: string, value: ScenePropertyValues) => { saved.set(key, structuredClone(value)); };
  const preferences = new SceneProjectPreferences(read, write);
  let updates = 0;
  const stop = preferences.subscribe("a", () => updates++);
  preferences.update("a", "clock", false);
  preferences.update("a", "layout", 2);
  await preferences.settled("a");
  stop();
  const restarted = new SceneProjectPreferences(read, write);
  await Promise.all([restarted.load("a"), restarted.load("b")]);
  assert.deepEqual(restarted.snapshot("a").values, { clock: false, layout: 2 });
  assert.deepEqual(restarted.snapshot("b").values, {});
  assert.ok(updates >= 2);
  restarted.reset("a"); await restarted.settled("a");
  const again = new SceneProjectPreferences(read, write);
  await again.load("a"); assert.deepEqual(again.snapshot("a").values, {});
});

test("edits and reset during preference loading cannot be overwritten by an older saved value", async () => {
  let finish!: (value: unknown) => void;
  const read = () => new Promise(resolve => { finish = resolve; });
  const writes: ScenePropertyValues[] = [];
  const preferences = new SceneProjectPreferences(read, async (_, value) => { writes.push(value); });
  preferences.update("a", "clock", false);
  finish({ clock: true, color: "blue", invalid: { nested: true } });
  await preferences.settled("a");
  assert.deepEqual(preferences.snapshot("a").values, { clock: false, color: "blue" });
  assert.deepEqual(writes.at(-1), { clock: false, color: "blue" });
  const resetting = new SceneProjectPreferences(read, async (_, value) => { writes.push(value); });
  resetting.reset("b"); finish({ clock: true });
  await resetting.settled("b"); assert.deepEqual(writes.at(-1), {});
});

test("rapid changes commit in order and storage errors are visible", async () => {
  let finish!: () => void;
  const writes: ScenePropertyValues[] = [];
  const preferences = new SceneProjectPreferences(async () => ({}), async (_, value) => {
    writes.push(value);
    if (writes.length === 1) await new Promise<void>(resolve => { finish = resolve; });
  });
  await preferences.load("a");
  preferences.update("a", "clock", false);
  await Promise.resolve();
  preferences.update("a", "clock", true);
  finish(); await preferences.settled("a");
  assert.deepEqual(writes, [{ clock: false }, { clock: true }]);
  const failing = new SceneProjectPreferences(async () => ({}), async () => { throw Error("disk unavailable"); });
  failing.update("a", "clock", false); await failing.settled("a");
  assert.match(failing.snapshot("a").error!, /disk unavailable/);
});
