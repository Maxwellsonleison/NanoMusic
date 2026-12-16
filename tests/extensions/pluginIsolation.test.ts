import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  ThemeManager, emptySnapshot, pluginCapabilities, playbackSessionKey, pluginSourceScope,
} from "../../src/extensions/manager/themeManager.ts";

test("an update does not hold cancellation, disable or safe mode behind its worker", async () => {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const manager = new ThemeManager(async ({ op }) => {
    calls.push(String(op));
    if (op === "pluginUpdate") await gate.promise;
    return emptySnapshot();
  });
  const update = manager.mutateAtRevision("pluginUpdate", 0, { id: "pkg.a" });
  await setImmediate();
  const controls = Promise.all([
    manager.sourceRequest("sourceCancel", { query: "b" }),
    manager.mutate("toggle", { id: "pkg.b", enabled: false }),
    manager.mutate("safe", { enabled: true }),
  ]);
  try {
    await setImmediate();
    assert.deepEqual(calls, ["pluginUpdate", "sourceCancel", "toggle", "safe"]);
  } finally {
    gate.resolve();
    await Promise.all([controls, update]);
  }
});

test("a failed authority refresh does not release a successful preview or hide a source error", async () => {
  const manager = new ThemeManager(async ({ op }) => {
    if (op === "sourceSearch") throw Error("source failed");
    if (op === "sourceFetch") return { content: "obsolete" };
    throw Error("refresh failed");
  });
  await assert.rejects(manager.sourceRequest("sourceFetch", {}), /refresh failed/);
  await assert.rejects(manager.sourceRequest("sourceSearch", {}), /source failed/);
});

test("older runtime snapshots and independent capabilities select exactly one download path", () => {
  const snapshot = emptySnapshot();
  assert.equal(pluginCapabilities(snapshot).downloadMode, "unavailable");
  for (const audio of [false, true]) {
    snapshot.runtime = { instances: 0, staging: 0, pluginMediaAndUpdates: audio };
    const downloadMode = audio ? "plugin" : "legacy";
    assert.deepEqual(pluginCapabilities(snapshot), { updates: audio, audioSources: audio, downloadMode });
    snapshot.runtime.pluginCapabilities = { updates: !audio, audioSources: audio, downloadMode };
    assert.equal(pluginCapabilities(snapshot).updates, !audio);
    assert.equal(pluginCapabilities(snapshot).downloadMode, downloadMode);
  }
});

test("session keys use slot epochs on new hosts and generation on old hosts", () => {
  const snapshot = emptySnapshot();
  const ref = { packageId: "pkg.b", kind: "effect", id: "glow" } as const;
  const version = { digest: "b", version: "1.0.0", settingsVersion: 1, prepared: true, grants: [], settings: {} };
  const key = () => playbackSessionKey(snapshot, ref, version);
  const initial = key();
  snapshot.state.generation++;
  assert.notEqual(key(), initial);
  snapshot.runtime = { instances: 2, staging: 0, playbackEpochs: { effect: 17, lyrics: 18 } };
  const effect = key();
  snapshot.state.generation++;
  snapshot.runtime.playbackEpochs!.lyrics++;
  assert.equal(key(), effect);
  snapshot.runtime.playbackEpochs!.effect++;
  assert.notEqual(key(), effect);
});

for (const op of ["sourceSearch", "sourceFetch"] as const) {
  test(`${op} delivers B before A finishes maintenance, without starting recovery`, async () => {
    const gate = Promise.withResolvers<void>();
    const calls: string[] = [];
    const manager = new ThemeManager(async request => {
      calls.push(String(request.op));
      if (request.op === "pluginUpdate") await gate.promise;
      if (request.op === op) return "result";
      return emptySnapshot();
    });
    const update = manager.mutate("pluginUpdate", { id: "pkg.a" });
    await setImmediate();
    let delivered = false;
    const query = manager.sourceRequest(op, { package: "pkg.b", query: "b" }).then(result => {
      delivered = result === "result";
    });
    try {
      await setImmediate();
      assert.equal(delivered, true);
      assert.deepEqual(calls, ["pluginUpdate", op, "sourceSnapshot"]);
    } finally {
      gate.resolve();
      await Promise.all([query, update]);
    }
  });
}

test("a late refresh cannot restore a revoked source", async () => {
  const before = emptySnapshot();
  before.state.packages.push({
    id: "pkg.b", enabled: true, api2: true, current: "b", sourceEpoch: 3,
    previous: null, candidate: null, versions: [], failures: 0, quarantined: false, lastError: null,
  });
  const gate = Promise.withResolvers<void>();
  const manager = new ThemeManager(async request => {
    if (request.op === "sourceSearch") return [];
    await gate.promise;
    return before;
  });
  manager.accept(before);
  const search = manager.sourceRequest("sourceSearch", {});
  await setImmediate();
  const revoked = structuredClone(before);
  revoked.state.revision++;
  revoked.state.packages[0].enabled = false;
  manager.accept(revoked);
  gate.resolve();
  await search;
  assert.equal(pluginSourceScope(manager.snapshot, "pkg.b"), undefined);
});
