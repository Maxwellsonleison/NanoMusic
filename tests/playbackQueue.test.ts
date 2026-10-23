import test from "node:test";
import assert from "node:assert/strict";
import { resolvePlaybackStep } from "../src/lib/playbackQueue.ts";

const base = { currentIndex: 1, queueLength: 3, direction: 1 as const, naturalEnd: false, positionSeconds: 0, loopMode: "order" as const };
test("previous restarts after three seconds; natural single repeat and manual next remain distinct", () => {
  assert.deepEqual(resolvePlaybackStep({ ...base, direction: -1, positionSeconds: 4 }), { kind: "restart" });
  assert.deepEqual(resolvePlaybackStep({ ...base, loopMode: "single", naturalEnd: true }), { kind: "play", index: 1 });
  assert.deepEqual(resolvePlaybackStep({ ...base, loopMode: "single" }), { kind: "play", index: 2 });
});
test("ordered queues stop at either boundary; all mode wraps and empty/stale queues are ignored", () => {
  assert.deepEqual(resolvePlaybackStep({ ...base, currentIndex: 2, naturalEnd: true }), { kind: "boundary" });
  assert.deepEqual(resolvePlaybackStep({ ...base, currentIndex: 0, direction: -1 }), { kind: "boundary" });
  assert.deepEqual(resolvePlaybackStep({ ...base, currentIndex: 2, loopMode: "all" }), { kind: "play", index: 0 });
  assert.deepEqual(resolvePlaybackStep({ ...base, currentIndex: 0, direction: -1, loopMode: "all" }), { kind: "play", index: 2 });
  assert.deepEqual(resolvePlaybackStep({ ...base, queueLength: 0 }), { kind: "ignore" });
  assert.deepEqual(resolvePlaybackStep({ ...base, currentIndex: -1 }), { kind: "ignore" });
});
test("shuffle always terminates in one draw and never repeats the current track in a multi-track queue", () => {
  for (let currentIndex = 0; currentIndex < 4; currentIndex++) {
    const seen = new Set<number>();
    for (const sample of [0, 0.4, 0.9, 1, NaN]) {
      let calls = 0;
      const step = resolvePlaybackStep({ ...base, currentIndex, queueLength: 4, loopMode: "shuffle" }, () => { calls++; return sample; });
      assert.equal(calls, 1);
      assert.equal(step.kind, "play");
      if (step.kind === "play") { assert.notEqual(step.index, currentIndex); seen.add(step.index); }
    }
    assert.equal(seen.size, 3);
  }
  assert.deepEqual(resolvePlaybackStep({ ...base, currentIndex: 0, queueLength: 1, loopMode: "shuffle" }), { kind: "play", index: 0 });
});
