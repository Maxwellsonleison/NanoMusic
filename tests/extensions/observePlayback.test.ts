import assert from "node:assert/strict";
import test from "node:test";
import { observePlayback } from "../../src/dev/playback/observePlayback.ts";
import { ThemeManager } from "../../src/extensions/manager/themeManager.ts";
import { testSnapshot } from "./managerSnapshot.ts";

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function fixture(rejectFailure = false) {
  const calls: unknown[] = [];
  let readyCount = 0;
  let opening: Promise<{ instance: string; revision: number; stabilityMs?: number }>;
  const manager = new ThemeManager(async request => {
    if (request.op === "openPlayback") return opening;
    calls.push(request);
    if (rejectFailure && request.outcome === "failed") throw Error("storage unavailable");
    return testSnapshot();
  });
  function start() {
    const pending = Promise.withResolvers<Awaited<typeof opening>>();
    let fail: () => void = () => assert.fail("instance not ready");
    const stop = observePlayback(manager, () => {
      opening = pending.promise;
      return manager.playback.openPlayback("pkg", "digest", "effect");
    }, failed => {
      readyCount++;
      fail = failed;
    });
    return {
      stop, fail: () => fail(),
      acknowledge: (instance: string, stabilityMs?: number) =>
        pending.resolve({ instance, revision: 1, stabilityMs }),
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
  expired.acknowledge("late", 30_000);
  await flush();
  expired.stop();
  t.mock.timers.tick(30000);
  await flush();
  assert.equal(ready(), 1);
  assert.deepEqual(calls, [{ op: "playbackResult", instance: "late", outcome: "closed" }]);
  current.stop();
  await flush();
  assert.deepEqual(calls.at(-1), { op: "playbackResult", instance: "new", outcome: "closed" });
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
  assert.deepEqual(calls, [{ op: "playbackResult", instance: "revoked", outcome: "closed" }]);
});

test("a live slot has no periodic health IPC and sends just one terminal result", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { calls, start } = fixture();
  const recovering = start();
  recovering.acknowledge("stable", 30_000);
  await flush();
  t.mock.timers.tick(60000);
  await flush();
  assert.deepEqual(calls, []);
  recovering.stop();
  recovering.stop();
  await flush();
  assert.deepEqual(calls, [
    { op: "playbackResult", instance: "stable", outcome: "closed", stable: true },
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
      { op: "playbackResult", instance: "effect", outcome: "failed" },
      ...(reject ? [{ op: "playbackResult", instance: "effect", outcome: "closed" }] : []),
    ]);
  }
});

test("only observed retries can claim stability, before waiting on management edits", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  for (const ms of [29_999, 30_000]) {
    const { calls, start, manager } = fixture();
    const mounting = start();
    mounting.acknowledge("retry", 30_000);
    await flush();
    const blocked = Promise.withResolvers<void>();
    void manager.run(() => blocked.promise);
    t.mock.timers.tick(ms);
    mounting.fail();
    t.mock.timers.tick(30_000);
    blocked.resolve();
    await flush();
    assert.deepEqual(calls, [
      { op: "playbackResult", instance: "retry", outcome: "failed", ...(ms === 30_000 && { stable: true }) },
    ]);
  }
});

test("ordinary mounts expose only a one-shot completion and never consult the clock", async t => {
  const calls: unknown[] = [];
  const manager = new ThemeManager(async request => {
    if (request.op === "openPlayback") return { instance: "ordinary", revision: 9 };
    calls.push(request);
    return testSnapshot();
  });
  t.mock.method(performance, "now", () => assert.fail("ordinary playback read the clock"));
  const finish = await manager.playback.openPlayback("pkg", "digest", "lyrics");
  assert.equal(typeof finish, "function");
  await finish("closed");
  await finish("failed");
  assert.deepEqual(calls, [{ op: "playbackResult", instance: "ordinary", outcome: "closed" }]);
});

test("failed recovery fallback cannot clear a fault streak", async t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { calls, start } = fixture(true);
  const mounting = start();
  mounting.acknowledge("retry", 30_000);
  await flush();
  t.mock.timers.tick(31_000);
  mounting.fail();
  mounting.stop();
  await flush();
  assert.deepEqual(calls, [
    { op: "playbackResult", instance: "retry", outcome: "failed", stable: true },
    { op: "playbackResult", instance: "retry", outcome: "closed" },
  ]);
});
