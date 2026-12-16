import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  ThemeManager, emptySnapshot, pluginCapabilities, playbackSessionKey, pluginSourceScope, updateScope, sourceCatalog,
} from "../../src/extensions/manager/themeManager.ts";

const approval = { id: "pkg.a", revision: 0, digest: "a2", reviewId: "review-a", domains: [], mediaDelivery: [], settingsOverrides: {} };

test("an update does not hold cancellation, disable or safe mode behind its worker", async () => {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const manager = new ThemeManager(async ({ op }) => {
    calls.push(String(op));
    if (op === "pluginUpdate") await gate.promise;
    return emptySnapshot();
  });
  const update = manager.applyPluginUpdate(approval);
  await setImmediate();
  const controls = Promise.all([
    manager.plugins.request("sourceCancel", { query: "b" }),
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
  await assert.rejects(manager.plugins.request("sourceFetch", { query: "b", candidate: "c" }), /refresh failed/);
  await assert.rejects(manager.plugins.request("sourceSearch", { query: "b", package: "pkg.b", source: "s", path: "", artist: "", title: "", album: "" }), /source failed/);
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
      if (request.op === op) return op === "sourceFetch" ? { content: "result" } : [];
      return emptySnapshot();
    });
    const update = manager.applyPluginUpdate(approval);
    await setImmediate();
    let delivered = false;
    const query = manager.plugins.request(op, { package: "pkg.b", query: "b", candidate: "c", source: "s", path: "", artist: "", title: "", album: "" }).then(result => {
      delivered = Array.isArray(result) || result.content === "result";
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
  const search = manager.plugins.request("sourceSearch", { query: "b", package: "pkg.b", source: "s", path: "", artist: "", title: "", album: "" });
  await setImmediate();
  const revoked = structuredClone(before);
  revoked.state.revision++;
  revoked.state.packages[0].enabled = false;
  manager.accept(revoked);
  gate.resolve();
  await search;
  assert.equal(pluginSourceScope(manager.snapshot, "pkg.b"), undefined);
});

test("late command results cannot restore a same-revision stopping event", async () => {
  const snapshot = (sequence: number, stopping: string[]) => ({
    ...emptySnapshot(), runtime: { instances: 0, staging: 0, sessionId: "desktop", sequence, stopping },
  });
  const manager = new ThemeManager(async () => snapshot(1, ["pkg.a"]));
  manager.accept(snapshot(1, ["pkg.a"]));
  manager.accept(snapshot(2, []));
  await manager.refreshSources();
  manager.accept(snapshot(1, ["pkg.a"]));
  assert.deepEqual(manager.snapshot.runtime?.stopping, []);
  manager.accept({ ...snapshot(1, []), runtime: { ...snapshot(1, ["pkg.b"]).runtime, sessionId: "reopened" } });
  assert.deepEqual(manager.snapshot.runtime?.stopping, ["pkg.b"]);
});

test("approval scope ignores unrelated runtime and repository changes but includes authority and configuration", () => {
  const snapshot = emptySnapshot();
  const version = { digest: "a", version: "1.0.0", grants: ["old.example"], settings: { compact: false }, settingsVersion: 1, prepared: true };
  const entry = { id: "pkg.a", current: "a", candidate: "a2", versions: [version], sourceEpoch: 2, enabled: true,
    previous: null, failures: 0, quarantined: false, lastError: null, api2: true };
  snapshot.state.packages.push(entry);
  const scope = updateScope(snapshot, entry);
  snapshot.state.revision++;
  snapshot.runtime = { instances: 3, staging: 1, stopping: ["pkg.b"] };
  assert.equal(updateScope(snapshot, entry), scope);
  for (const change of [
    { sourceEpoch: 3 }, { candidate: "a3" }, { enabled: false }, { current: "a0" }, { sourceRetry: true },
    { versions: [{ ...version, settings: { compact: true } }] },
    { versions: [{ ...version, grants: [] }] },
    { versions: [{ ...version, mediaGrants: [{ domain: "example.org", refererOrigin: "https://example.org" }] }] },
  ]) assert.notEqual(updateScope(snapshot, { ...entry, ...change }), scope);
});

test("mixed packages lose source access independently of their static theme", () => {
  const manager = new ThemeManager();
  manager.ready = true;
  const snapshot = emptySnapshot();
  const entry = { id: "mixed", current: "a", candidate: null, versions: [], enabled: true, api2: true,
    previous: null, failures: 0, quarantined: false, lastError: null, sourceRetry: false };
  snapshot.state.packages.push(entry);
  snapshot.reports.a = { plugin: { contributions: [
    { type: "source.lyrics", id: "l", name: { en: "Lyrics" } },
    { type: "source.download", id: "d", name: { en: "Audio" } },
    { type: "ui.theme", id: "skin" },
  ] } } as unknown as typeof snapshot.reports.a;
  snapshot.runtime = { instances: 0, staging: 0, pluginMediaAndUpdates: true };
  manager.accept(snapshot);
  const sources = () => sourceCatalog(snapshot, "source.lyrics", "en");
  assert.equal(sources().length, 1);
  snapshot.runtime.pluginMediaAndUpdates = false;
  assert.equal(sources().length, 0);
  snapshot.runtime.pluginMediaAndUpdates = true;
  entry.sourceRetry = true;
  assert.equal(sources().length, 0);
  assert.equal(sourceCatalog(snapshot, "source.download", "en").length, 0);
  assert.equal(manager.availableInterfaceTheme({ kind: "skin", id: "skin", packageId: "mixed" })?.digest, "a");
});
