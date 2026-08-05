import assert from "node:assert/strict";
import test from "node:test";

import {
  captureWallClockDate,
  captureWallClockMilliseconds,
  DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS,
} from "../src/lib/scene/sceneCaptureClock.ts";

test("acceptance wall clock is stable at t=0 and advances only with requested scene time", () => {
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, 0), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, 5), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS + 5_000);
  assert.equal(captureWallClockDate(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, 5).toISOString(), "2024-01-02T04:00:05.000Z");
});

test("acceptance wall clock clamps invalid scene times without consulting Date.now", () => {
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, -1), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
  assert.equal(captureWallClockMilliseconds(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS, Number.NaN), DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
});
