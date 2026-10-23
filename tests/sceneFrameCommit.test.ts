import assert from "node:assert/strict";
import test from "node:test";
import { SceneFrameCommitClock, SceneHistoryCommitTracker } from "../src/lib/scene/sceneFrameCommit.ts";
import { SceneRuntime } from "../src/lib/scene/sceneRuntime.ts";

test("evaluation revisions and temporal steps are independent of repeated presentation", () => {
  const clock = new SceneFrameCommitClock();
  const first = clock.commit(0);
  assert.equal(clock.snapshot, first);
  const input = clock.commit(0);
  assert.equal(input.step, first.step);
  assert.equal(input.revision, first.revision + 1);
  const tick = clock.commit(0, true);
  assert.equal(tick.step, first.step + 1, "an explicit simulation commit need not change clock time");
  const next = clock.commit(1);
  assert.equal(next.step, tick.step + 1);
  assert.equal(first.revision, 1, "old commit identities remain unchanged");
  assert.ok(Object.isFrozen(first));
});

test("rewind and explicit reset start a fresh history epoch, including an identical absolute time", () => {
  const clock = new SceneFrameCommitClock();
  const first = clock.commit(5);
  const rewind = clock.commit(1);
  assert.equal(rewind.epoch, first.epoch + 1);
  clock.reset();
  const replay = clock.commit(1);
  assert.equal(replay.epoch, rewind.epoch + 1);
  assert.equal(replay.step, 1);
});

test("history accepts successful revisions once and distinguishes redraw, advance and reset", () => {
  const clock = new SceneFrameCommitClock(), history = new SceneHistoryCommitTracker();
  const first = clock.commit(0);
  assert.equal(history.begin(first), "initial");
  assert.equal(history.needsStage, true);
  assert.equal(history.begin(first), "redraw");
  assert.equal(history.needsStage, true, "a failed attempt remains retryable");
  history.staged();
  assert.equal(history.begin(first), "redraw");
  assert.equal(history.needsStage, false);
  assert.equal(history.begin(clock.commit(0)), "redraw");
  assert.equal(history.needsStage, true, "new input can replace the accepted revision without swapping history");
  history.staged();
  assert.equal(history.begin(clock.commit(0, true)), "advance");
  clock.reset();
  assert.equal(history.begin(clock.commit(0)), "reset");
});

test("first presentation submits the committed composite twice without evaluating scripts again", async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame");
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: (callback: () => void) => { callback(); return 1; } });
  const calls: string[] = [];
  const runtime = {
    disposed: false, loadGeneration: 2, hasUsableContext: () => true,
    applyFrame: () => { throw new Error("presentation must not evaluate state"); },
    render: () => calls.push("render"), renderer: { getContext: () => ({ flush: () => calls.push("flush") }) },
  };
  try {
    const present = (SceneRuntime.prototype as unknown as { presentInitialComposite(generation: number): Promise<void> }).presentInitialComposite;
    await present.call(runtime, 2);
    assert.deepEqual(calls, ["render", "render", "flush"]);
    calls.length = 0;
    await present.call(runtime, 1);
    assert.deepEqual(calls, [], "a superseded load cannot submit its composite");
  } finally {
    if (previous) Object.defineProperty(globalThis, "requestAnimationFrame", previous);
    else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
  }
});
