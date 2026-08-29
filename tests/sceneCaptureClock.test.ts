import assert from "node:assert/strict";
import test from "node:test";

import {
  captureWallClockDate,
  captureWallClockEpochForScene,
  captureWallClockMilliseconds,
  DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS,
} from "../src/lib/scene/sceneCaptureClock.ts";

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
