import assert from "node:assert/strict";
import test from "node:test";

import { SceneAudioBridge } from "../src/lib/scene/sceneAudioBridge.ts";
import type { AnalysisFrame } from "../src/types.ts";

function analysis(fill: (frequency: Uint8Array) => void): AnalysisFrame {
  const frequency = new Uint8Array(1024);
  fill(frequency);
  return { source: "nanomusic-current-media", sourceActive: true, frequency, timeDomain: new Uint8Array(1024), energy: 0, bass: 0, mid: 0, treble: 0, beat: 0 };
}

test("emits mirrored 64-bin channels with bounded metrics", () => {
  const bridge = new SceneAudioBridge();
  const source = analysis((frequency) => {
    for (let index = 0; index < frequency.length; index += 1) frequency[index] = Math.round(255 * (1 - index / frequency.length));
  });
  let frame = bridge.update(source, 1 / 60, true);
  for (let index = 0; index < 30; index += 1) frame = bridge.update(source, 1 / 60, true);
  assert.equal(frame.left.length, 64);
  assert.deepEqual(frame.left, frame.right);
  for (const value of [frame.bass, frame.lowMid, frame.mid, frame.highMid, frame.treble, frame.energy, frame.beat]) {
    assert.ok(Number.isFinite(value) && value >= 0 && value <= 1);
  }
  assert.ok(frame.bass > frame.treble);
});

test("applies a noise gate and releases smoothly to silence", () => {
  const bridge = new SceneAudioBridge();
  const quiet = analysis((frequency) => frequency.fill(3));
  const quietFrame = bridge.update(quiet, 1 / 60, true);
  assert.equal(quietFrame.energy, 0);

  const loud = analysis((frequency) => frequency.fill(220));
  for (let index = 0; index < 20; index += 1) bridge.update(loud, 1 / 60, true);
  const beforeRelease = bridge.update(loud, 1 / 60, true).energy;
  const firstSilent = bridge.update(undefined, 1 / 60, false).energy;
  assert.ok(firstSilent > 0 && firstSilent < beforeRelease);
  let released = firstSilent;
  for (let index = 0; index < 180; index += 1) released = bridge.update(undefined, 1 / 60, false).energy;
  assert.ok(released < 0.001);
});

test("detects bass transients with a cooldown", () => {
  const bridge = new SceneAudioBridge();
  const silence = analysis(() => undefined);
  const bassHit = analysis((frequency) => frequency.fill(255, 0, 48));
  for (let index = 0; index < 10; index += 1) bridge.update(silence, 1 / 60, true);
  const first = bridge.update(bassHit, 1 / 60, true).beat;
  const immediate = bridge.update(bassHit, 1 / 60, true).beat;
  assert.ok(first > 0);
  assert.ok(immediate <= first);
});

test("rejects untrusted or inactive audio sources", () => {
  const bridge = new SceneAudioBridge();
  const source = analysis((frequency) => frequency.fill(255));
  source.source = "none";
  assert.equal(bridge.update(source, 1 / 60, true).energy, 0);
  source.source = "nanomusic-current-media";
  source.sourceActive = false;
  assert.equal(bridge.update(source, 1 / 60, true).energy, 0);
});
