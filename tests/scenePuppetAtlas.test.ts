import assert from "node:assert/strict";
import test from "node:test";

import { puppetAtlasFrameUv, samplePuppetAtlasFrame } from "../src/lib/scene/scenePuppetAtlas.ts";

const atlas = {
  columns: 4,
  rows: 1,
  frameCount: 4,
  fps: 2,
  loop: true,
  totalDuration: 2,
  frames: [
    { imageIndex: 0, duration: .5, x: 0, y: 0, width: 1, height: 1 },
    { imageIndex: 0, duration: .5, x: 1, y: 0, width: 1, height: 1 },
    { imageIndex: 0, duration: .5, x: 2, y: 0, width: 1, height: 1 },
    { imageIndex: 0, duration: .5, x: 3, y: 0, width: 1, height: 1 },
  ],
} as const;

test("maps a looping TEXS atlas to a one-shot MDLA phase without freezing it", () => {
  const controller = {
    animationId: 110,
    animation: { mode: "single" as const, fps: 60, frameCount: 180 },
    clock: { playback: "running" as const, elapsedSeconds: 0 },
  };
  assert.equal(samplePuppetAtlasFrame(atlas, 2.4, { ...controller, clock: { playback: "running", elapsedSeconds: 2.39 } }).index, 3);
  assert.equal(samplePuppetAtlasFrame(atlas, 2.4, { ...controller, clock: { playback: "running", elapsedSeconds: 2.4 } }).index, 3);
  assert.equal(samplePuppetAtlasFrame(atlas, 2.4, { ...controller, clock: { playback: "running", elapsedSeconds: 2.99 } }).index, 3);
  const seam = samplePuppetAtlasFrame(atlas, 3, { ...controller, clock: { playback: "running", elapsedSeconds: 3 } });
  assert.equal(seam.index, 0);
  const continued = samplePuppetAtlasFrame(atlas, 3.1, { ...controller, clock: { playback: "running", elapsedSeconds: 3.1 } });
  assert.equal(continued.index, 0);
  assert.equal(continued.loop, true);
  assert.ok(Math.abs(continued.timeSeconds - (0.1 / 3) * 2) < 1e-8);
});

test("uses the Puppet layer clock instead of the unrelated Scene clock", () => {
  const controller = {
    animationId: 7,
    animation: { mode: "single" as const, fps: 10, frameCount: 10 },
    clock: { playback: "paused" as const, elapsedSeconds: .25 },
  };
  const sample = samplePuppetAtlasFrame(atlas, 99, controller);
  assert.equal(sample.index, 1);
  assert.equal(sample.source, "puppet-layer");
  assert.equal(sample.controllerPlayback, "paused");
});

test("uses MDLA period and mirror direction for a looping atlas phase", () => {
  const loop = { animationId: 1, animation: { mode: "loop" as const, fps: 10, frameCount: 10 }, clock: { playback: "running" as const, elapsedSeconds: 1.25 } };
  const mirrorForward = { animationId: 2, animation: { mode: "mirror" as const, fps: 10, frameCount: 10 }, clock: { playback: "running" as const, elapsedSeconds: .75 } };
  const mirrorBackward = { animationId: 2, animation: { mode: "mirror" as const, fps: 10, frameCount: 10 }, clock: { playback: "running" as const, elapsedSeconds: 1.25 } };
  assert.equal(samplePuppetAtlasFrame(atlas, 0, loop).index, 1);
  assert.equal(samplePuppetAtlasFrame(atlas, 0, mirrorForward).index, 3);
  assert.equal(samplePuppetAtlasFrame(atlas, 0, mirrorBackward).index, 3);
});

test("keeps TEXS top-origin rows in playback order for flipY=false Puppet meshes", () => {
  const firstRow = puppetAtlasFrameUv(
    { x: 0, y: 0, width: 419, height: 900 },
    [4190, 7200],
  );
  const nextRow = puppetAtlasFrameUv(
    { x: 0, y: 900, width: 419, height: 900 },
    [4190, 7200],
  );
  assert.deepEqual(firstRow, { repeat: [.1, .125], offset: [0, 0] });
  assert.deepEqual(nextRow, { repeat: [.1, .125], offset: [0, .125] });
});
