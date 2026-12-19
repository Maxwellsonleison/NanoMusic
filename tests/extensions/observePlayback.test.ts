import assert from "node:assert/strict";
import test from "node:test";
import { observePlayback } from "../../src/dev/playback/observePlayback.ts";
import { ThemeManager } from "../../src/extensions/manager/themeManager.ts";
import { testSnapshot } from "./managerSnapshot.ts";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(rejectFailure = false) {
  const calls: unknown[] = [];
  let readyCount = 0;
  const manager = new ThemeManager(async request => {
    calls.push(request);
    if (rejectFailure && request.outcome === "failed") throw Error("storage unavailable");
    return testSnapshot();
  });
  function start() {
    const pending = Promise.withResolvers<{ instance: string }>();
    let fail: () => void = () => assert.fail("instance not ready");
    const stop = observePlayback(manager, () => pending.promise, failed => {
      readyCount++;
      fail = failed;
    });
    return {
      stop, fail: () => fail(),
      acknowledge: (instance: string) => pending.resolve({ instance }),
    };
  }
  return { calls, ready: () => readyCount, manager, start };
}

test("timeout releases management at five seconds and late success closes only its own token", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { calls, ready, manager, start } = fixture();
  const expired = start();
  let edited = false;
  void manager.run(async () => { edited = true; });
  await flush();
  t.mock.timers.tick(4999);
  await flush();
  assert.equal(edited, false);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(edited, true);
  const current = start();
  current.acknowledge("new");
  await flush();
  expired.acknowledge("late");
  await flush();
  expired.stop();
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(ready(), 1);
  assert.deepEqual(calls, [{ op: "playbackResult", instance: "late", outcome: "closed", observedMs: 0 }]);
  current.stop();
  await flush();
  assert.deepEqual(calls.at(-1), { op: "playbackResult", instance: "new", outcome: "closed", observedMs: 30_000 });
});

test("revocation while opening unblocks edits immediately and never arms a stale timer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { calls, ready, manager, start } = fixture();
  const opening = start();
  await flush();
  opening.stop();
  let edited = false;
  void manager.run(async () => { edited = true; });
  await flush();
  assert.ok(edited);
  opening.acknowledge("revoked");
  await flush();
  t.mock.timers.tick(35000);
  await flush();
  assert.equal(ready(), 0);
  assert.deepEqual(calls, [{ op: "playbackResult", instance: "revoked", outcome: "closed", observedMs: 0 }]);
});

test("a live slot has no periodic health IPC and sends just one terminal result", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { calls, start } = fixture();
  const recovering = start();
  recovering.acknowledge("stable");
  await flush();
  t.mock.timers.tick(60000);
  await flush();
  assert.deepEqual(calls, []);
  recovering.stop();
  recovering.stop();
  await flush();
  assert.deepEqual(calls, [
    { op: "playbackResult", instance: "stable", outcome: "closed", observedMs: 60_000 },
  ]);
});

test("a rejected fault transaction falls back to cleanup without claiming recovery", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  for (const reject of [false, true]) {
    const { calls, start } = fixture(reject);
    const live = start();
    live.acknowledge("effect");
    await flush();
    t.mock.timers.tick(1234);
    live.fail();
    live.stop();
    t.mock.timers.tick(30000);
    await flush();
    assert.deepEqual(calls, [
      { op: "playbackResult", instance: "effect", outcome: "failed", observedMs: 1234 },
      ...(reject ? [{ op: "playbackResult", instance: "effect", outcome: "closed", observedMs: 0 }] : []),
    ]);
  }
});
