import assert from "node:assert/strict";
import test from "node:test";
import { observePlayback } from "../../src/dev/playback/observePlayback.ts";
import { ThemeManager } from "../../src/extensions/manager/themeManager.ts";
import { testSnapshot } from "./managerSnapshot.ts";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(rejectFailure = false) {
  const calls: unknown[] = [];
  const active: string[] = [];
  const manager = new ThemeManager(async request => {
    calls.push(request);
    if (rejectFailure && request.outcome === "failed") throw Error("storage unavailable");
    return testSnapshot();
  });
  function start() {
    const pending = Promise.withResolvers<{ instance: string; needsHealth: boolean }>();
    let fail: () => void = () => assert.fail("instance not ready");
    const stop = observePlayback(manager, () => pending.promise, (instance, failed) => {
      active.push(instance);
      fail = failed;
    });
    return {
      stop, fail: () => fail(),
      acknowledge: (instance: string, needsHealth = true) => pending.resolve({ instance, needsHealth }),
    };
  }
  return { calls, active, manager, start };
}

test("timeout releases management at five seconds and late success closes only its own token", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, active, manager, start } = fixture();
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
  current.acknowledge("new", false);
  await flush();
  expired.acknowledge("late");
  await flush();
  expired.stop();
  t.mock.timers.tick(30000);
  await flush();
  assert.deepEqual(active, ["new"]);
  assert.deepEqual(calls, [{ op: "playbackResult", instance: "late", outcome: "closed" }]);
  current.stop();
  await flush();
  assert.deepEqual(calls.at(-1), { op: "playbackResult", instance: "new", outcome: "closed" });
});

test("revocation while opening unblocks edits immediately and never arms a stale timer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, active, manager, start } = fixture();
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
  assert.deepEqual(active, []);
  assert.deepEqual(calls, [{ op: "playbackResult", instance: "revoked", outcome: "closed" }]);
});

test("a recovering instance reports health once after 30 seconds, then releases once", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { calls, start } = fixture();
  const recovering = start();
  recovering.acknowledge("stable");
  await flush();
  t.mock.timers.tick(29999);
  await flush();
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  await flush();
  t.mock.timers.tick(30000);
  recovering.stop();
  recovering.stop();
  await flush();
  assert.deepEqual(calls, [
    { op: "playbackResult", instance: "stable", outcome: "healthy" },
    { op: "playbackResult", instance: "stable", outcome: "closed" },
  ]);
});

test("a fault cancels health and retries cleanup only after a rejected fault transaction", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const reject of [false, true]) {
    const { calls, start } = fixture(reject);
    const live = start();
    live.acknowledge("effect");
    await flush();
    live.fail();
    live.stop();
    t.mock.timers.tick(30000);
    await flush();
    assert.deepEqual(calls, [
      { op: "playbackResult", instance: "effect", outcome: "failed" },
      ...(reject ? [{ op: "playbackResult", instance: "effect", outcome: "closed" }] : []),
    ]);
  }
});
