import assert from "node:assert/strict";
import test from "node:test";

import { constantSceneAudioFrame, evaluateWpeAudioConstant, musicSceneAudioFrame, SceneAudioBridge, silentSceneAudioFrame, wpeAudioConstantKind, wpeAudioSpectrum } from "../src/lib/scene/sceneAudioBridge.ts";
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
test("a running visual clock cannot consume stale audio while music is paused", () => {
  const bridge = new SceneAudioBridge();
  const stale = analysis(frequency => frequency.fill(255));
  assert.ok(bridge.update(stale, 1 / 60, true).energy > 0);
  bridge.reset();
  for (let index = 0; index < 30; index++) {
    assert.equal(bridge.update(stale, 1 / 15, false).energy, 0);
  }
  assert.ok(bridge.update(stale, 1 / 60, true).energy > 0);
});

test("adapts player bands to the WPE 16/32/64 spectrum ABI", () => {
  const frame = silentSceneAudioFrame();
  for (let index = 0; index < frame.left.length; index += 1) frame.left[index] = frame.right[index] = index / 63;
  const spectrum16 = wpeAudioSpectrum(frame, "left", 16);
  const spectrum32 = wpeAudioSpectrum(frame, "right", 32);
  assert.equal(spectrum16.length, 16);
  assert.equal(spectrum32.length, 32);
  assert.ok(spectrum16[0]! < spectrum16[15]!);
  assert.ok(spectrum32[0]! < spectrum32[31]!);
});

test("shader spectrum applies the scene intensity once after downsampling and leaves input intact", () => {
  const frame = constantSceneAudioFrame(0.5);
  frame.left[0] = 1;
  assert.equal(wpeAudioSpectrum(frame, "left", 32, 0.5)[0], 0.375);
  assert.equal(wpeAudioSpectrum(frame, "left", 64, 1.6)[0], 1);
  assert.equal(wpeAudioSpectrum(frame, "right", 16, 0)[0], 0);
  assert.equal(frame.left[0], 1);
  assert.equal(frame.right[0], 0.5);
});

test("creates a stable non-silent frame for deterministic audio-gated acceptance", () => {
  const frame = constantSceneAudioFrame(0.42);
  assert.equal(frame.left.length, 64);
  assert.equal(frame.right.length, 64);
  assert.ok(frame.left.every((value) => value === Math.fround(0.42)));
  assert.equal(frame.energy, 0.42);
  assert.equal(frame.beat, 0);
});

test("creates deterministic music-shaped acceptance input with stereo frequency detail", () => {
  const first = musicSceneAudioFrame(0.85);
  const second = musicSceneAudioFrame(0.85);
  assert.deepEqual(first.left, second.left);
  assert.deepEqual(first.right, second.right);
  assert.ok(first.left.some((value, index) => index > 0 && Math.abs(value - first.left[index - 1]!) > 0.02));
  assert.ok(first.left.some((value, index) => Math.abs(value - first.right[index]!) > 0.01));
  for (const value of [...first.left, ...first.right, first.energy, first.beat]) {
    assert.ok(Number.isFinite(value) && value >= 0 && value <= 1);
  }
});

test("interprets only audited audio gate and response scripts", () => {
  const gate = {
    value: 0.4,
    script: "let audioBuffer = engine.registerAudioBuffers(16); let oldState; let maxOpacity; let fadeInDur; function init(){ return oldState ? maxOpacity : 0; }",
    scriptproperties: { maxOpacity: 0.7, fadeInDur: 0.5, fadeOutDur: 0.5, timer: 0 },
  };
  const response = {
    value: 2,
    script: "let audioBuffer = engine.registerAudioBuffers(16); let smoothValue = 0; const audioDelta = audioBuffer.average[scriptProperties.frequency] - smoothValue; const minvalue = 1; const maxvalue = 2;",
    scriptproperties: { frequency: 0, smoothing: 60, minvalue: 1, maxvalue: 2 },
  };
  assert.equal(wpeAudioConstantKind(gate), "gate");
  assert.equal(wpeAudioConstantKind(response), "response");
  assert.equal(wpeAudioConstantKind({ script: "engine.registerAudioBuffers(16); return arbitraryPackageCode();" }), undefined);
  const silent = silentSceneAudioFrame();
  assert.equal(evaluateWpeAudioConstant(gate, 0.4, silent, {}, 0, {}), 0);
  silent.left.fill(1, 0, 4);
  silent.right.fill(1, 0, 4);
  assert.ok((evaluateWpeAudioConstant(response, 2, silent, {}, 0, {}) ?? 0) > 2.5);
});

test("evaluates local-constant audio responses used by Workshop effect controls", () => {
  const response = {
    value: 1,
    script: `
      let frequencyResolution = 64;
      let sourceFrequency = 1;
      let smoothingRate = 16;
      let minimumValue = 0;
      let maximumValue = 2;
      let audioBuffer = engine.registerAudioBuffers(frequencyResolution);
      var smoothValue = 0;
      const valueDelta = maximumValue - minimumValue;
      export function update() { let audioDelta = audioBuffer.average[sourceFrequency] - smoothValue; return initialValue * (smoothValue * valueDelta + minimumValue); }
    `,
  };
  assert.equal(wpeAudioConstantKind(response), "response");
  assert.equal(evaluateWpeAudioConstant(response, 1, silentSceneAudioFrame(), {}, 0, {}), 0);
  const audio = silentSceneAudioFrame();
  audio.left[1] = audio.right[1] = 0.75;
  const value = evaluateWpeAudioConstant(response, 1, audio, {}, 0, {});
  assert.ok(value !== undefined && value > 0 && value < 2);
});
