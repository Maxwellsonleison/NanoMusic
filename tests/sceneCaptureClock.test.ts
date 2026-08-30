import assert from "node:assert/strict";
import test from "node:test";

import {
  captureWallClockDate,
  captureWallClockEpochForScene,
  captureWallClockMilliseconds,
  DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS,
} from "../src/lib/scene/sceneCaptureClock.ts";
import {
  acceptanceWarmupSeconds,
  acceptanceWarmupSecondsForScene,
  deterministicHistoryFrameTimes,
} from "../src/lib/scene/acceptanceCapture.ts";

test("acceptance wall clock is stable at t=0 and advances only with requested scene time", () => {
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, 0), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, 5), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS + 5_000);
  assert.equal(captureWallClockDate(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, 5).toISOString(), "2024-01-02T04:00:05.000Z");
});

test("Native comparison can replay each scene's recorded civil-clock epoch", () => {
  const epochs = {
    "2910422008": "2026-08-29T02:18:27.776Z",
    "3403771915": 1_788_000_000_000,
    invalid: "not-a-date",
  };
  assert.equal(captureWallClockEpochForScene("2910422008", epochs), Date.parse(epochs["2910422008"]));
  assert.equal(captureWallClockEpochForScene("3403771915", epochs), epochs["3403771915"]);
  assert.equal(captureWallClockEpochForScene("invalid", epochs), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
  assert.equal(captureWallClockEpochForScene("missing", epochs), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
});

test("acceptance wall clock clamps invalid scene times without consulting Date.now", () => {
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, -1), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, Number.NaN), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
});

test("Native warmup metadata converts discarded frames into simulation time", () => {
  assert.equal(acceptanceWarmupSeconds({ warmupFrames: 120, captureFps: 60 }), 2);
  assert.equal(acceptanceWarmupSeconds({ warmupFrames: 120, captureFps: 0 }), 0);
  assert.equal(acceptanceWarmupSeconds({ warmupFrames: -1, captureFps: 60 }), 0);
});

test("corpus capture can suppress unreplayable stochastic pre-roll per scene", () => {
  const options = { warmupFrames: 120, warmupFramesBySceneId: { stochastic: 0, deterministic: 180 }, captureFps: 60 };
  assert.equal(acceptanceWarmupSecondsForScene("stochastic", options), 0);
  assert.equal(acceptanceWarmupSecondsForScene("deterministic", options), 3);
  assert.equal(acceptanceWarmupSecondsForScene("unlisted", options), 2);
});

test("temporal-history replay preserves the requested capture time", () => {
  const times = deterministicHistoryFrameTimes(5, 30, 60);
  assert.equal(times.length, 30);
  assert.equal(times[0], 4.5 + 1 / 60);
  assert.equal(times.at(-1), 5);
  assert.deepEqual(deterministicHistoryFrameTimes(0, 30, 60), [0]);
  assert.deepEqual(deterministicHistoryFrameTimes(5, 0, 60), [5]);
});
