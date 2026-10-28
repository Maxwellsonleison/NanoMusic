import test from "node:test";
import assert from "node:assert/strict";
import { nativePlaybackPollDelay } from "../src/lib/platformPlayback.ts";

test("native polling includes transport time without overlapping requests or busy loops", () => {
  let time = 0;
  const starts: number[] = [];
  for (const cost of [20, 60, 350, 10]) {
    starts.push(time);
    time += cost + nativePlaybackPollDelay(true, true, true, cost);
  }
  assert.deepEqual(starts, [0, 100, 200, 566]);
  assert.equal(nativePlaybackPollDelay(true, true, true, 1000), 16);
});

test("paused, inactive analysis and empty queues retain bounded idle budgets", () => {
  assert.equal(nativePlaybackPollDelay(true, false, true, 20), 230);
  assert.equal(nativePlaybackPollDelay(false, true, true, 20), 230);
  assert.equal(nativePlaybackPollDelay(false, false, false, 20), 980);
  assert.equal(nativePlaybackPollDelay(true, true, true, NaN), 100);
});
