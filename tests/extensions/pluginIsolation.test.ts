import { playbackSessionKey } from "../../src/dev/playback/playbackPackages.ts";
import { testSnapshot } from "./managerSnapshot.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  ThemeManager, taskAvailability, pluginCapabilities, pluginSourceScope, updateScope, sourceCatalog,
} from "../../src/extensions/manager/themeManager.ts";

const approval = { id: "pkg.a", revision: 0, digest: "a2", reviewId: "review-a", domains: [], mediaDelivery: [], settingsOverrides: {} };

test("an update does not hold cancellation, disable or safe mode behind its worker", async () => {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  const manager = new ThemeManager(async ({ op }) => {
    calls.push(String(op));
    if (op === "pluginUpdate") await gate.promise;
    return testSnapshot();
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

test("independent capabilities select exactly one download path", () => {
  const snapshot = testSnapshot();
  assert.equal(pluginCapabilities(snapshot).downloadMode, "unavailable");
  for (const audio of [false, true]) {
    const downloadMode = audio ? "plugin" : "legacy";
    snapshot.runtime.pluginCapabilities = { updates: !audio, audioSources: audio, downloadMode };
    assert.equal(pluginCapabilities(snapshot).updates, !audio);
    assert.equal(pluginCapabilities(snapshot).downloadMode, downloadMode);
  }
});

test("session keys use slot epochs independently of the global generation", () => {
  const snapshot = testSnapshot();
  const ref = { packageId: "pkg.b", kind: "effect", id: "glow" } as const;
  const version = { digest: "b", version: "1.0.0", settingsVersion: 1, prepared: true, grants: [], settings: {} };
  const key = () => playbackSessionKey(snapshot, ref, version);
  const initial = key();
  const privateState = { ...version, settings: { accent: "#123456" }, grants: ["lyrics.current"] };
  assert.equal(playbackSessionKey(snapshot, ref, privateState), initial);
  const restarted = structuredClone(snapshot);
  restarted.runtime.sessionId = "another-session";
  assert.notEqual(playbackSessionKey(restarted, ref, version), initial);
  snapshot.state.generation++;
  assert.equal(key(), initial);
  snapshot.runtime = { ...snapshot.runtime, instances: 2, staging: 0, playbackEpochs: { effect: 17, lyrics: 18 } };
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
      return testSnapshot();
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
  const before = testSnapshot();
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
  revoked.runtime.sequence++;
  revoked.state.packages[0].enabled = false;
  manager.accept(revoked);
  gate.resolve();
  await search;
  assert.equal(pluginSourceScope(manager.snapshot, "pkg.b"), undefined);
});

test("late command results cannot restore a same-revision stopping event", async () => {
  const snapshot = (sequence: number, stopping: string[]) => ({
    ...testSnapshot(), runtime: { ...testSnapshot().runtime, instances: 0, staging: 0, sessionId: "desktop", sequence, stopping },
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
  const snapshot = testSnapshot();
  const version = { digest: "a", version: "1.0.0", grants: ["old.example"], settings: { compact: false }, settingsVersion: 1, prepared: true };
  const entry = { id: "pkg.a", current: "a", candidate: "a2", versions: [version], sourceEpoch: 2, enabled: true,
    previous: null, failures: 0, quarantined: false, lastError: null, api2: true };
  snapshot.state.packages.push(entry);
  const scope = updateScope(snapshot, entry);
  snapshot.state.revision++;
  snapshot.runtime = { ...snapshot.runtime, instances: 3, staging: 1, stopping: ["pkg.b"] };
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
  const snapshot = testSnapshot();
  const entry = { id: "mixed", current: "a", candidate: null,
    versions: [{ digest: "a", version: "1.0.0", grants: [], settings: {}, settingsVersion: 1, prepared: true }],
    enabled: true, api2: true as const,
    previous: null, failures: 0, quarantined: false, lastError: null, sourceRetry: false };
  snapshot.state.packages.push(entry);
  snapshot.reports.a = { plugin: { id: "mixed", contributions: [
    { type: "source.lyrics", id: "l", name: { en: "Lyrics" } },
    { type: "source.download", id: "d", name: { en: "Audio" } },
    { type: "ui.theme", id: "skin" },
  ] } } as unknown as typeof snapshot.reports.a;
  snapshot.runtime.pluginCapabilities = {updates: false, audioSources: true, downloadMode: "plugin"};
  manager.accept(snapshot);
  const sources = () => sourceCatalog(snapshot, "source.lyrics", "en");
  assert.equal(sources().length, 1);
  snapshot.runtime.pluginCapabilities.audioSources = false;
  assert.equal(sources().length, 0);
  snapshot.runtime.pluginCapabilities.audioSources = true;
  entry.sourceRetry = true;
  assert.equal(sources().length, 0);
  assert.equal(sourceCatalog(snapshot, "source.download", "en").length, 0);
  assert.equal(manager.availableInterfaceTheme({ kind: "skin", id: "skin", packageId: "mixed" })?.digest, "a");
});

test("source readiness and cleanup never hold unrelated revocation or safe mode", async () => {
  for (const op of ["sourceEnable", "toggle"]) {
    const gate = Promise.withResolvers<void>();
    const calls: string[] = [];
    const manager = new ThemeManager(async request => {
      calls.push(String(request.id ?? request.op));
      if (request.id === "a") await gate.promise;
      return testSnapshot();
    });
    const a = op === "toggle"
      ? manager.mutateAtRevision("toggle", 0, { id: "a", enabled: false })
      : manager.mutateAtRevision("sourceEnable", 0, { id: "a", digest: "a", domains: [], mediaDelivery: [] });
    await setImmediate();
    await manager.plugins.request("sourceSearch", {
      query: "c", package: "c", source: "s", path: "", artist: "", title: "", album: "",
    });
    const b = manager.mutateAtRevision("toggle", 0, { id: "b", enabled: false });
    const safe = manager.mutate("safe", { enabled: true });
    try {
      await setImmediate();
      assert.deepEqual(calls, ["a", "sourceSearch", "sourceSnapshot", "b", "safe"]);
    } finally {
      gate.resolve();
      await Promise.all([a, b, safe]);
    }
  }
});

test("only an unchanged target can be disabled again after a revision race", async () => {
  for (const change of ["unrelated", "version", "authority", "stale-ui", "enable"]) {
    const before = testSnapshot();
    before.state.packages.push({
      id: "b", api2: true, current: "b1", enabled: true, sourceEpoch: 2,
      previous: null, candidate: null, versions: [], failures: 0, quarantined: false, lastError: null,
    });
    before.state.revision = 3;
    const after = structuredClone(before);
    after.state.revision++;
    after.runtime.sequence++;
    if (change === "authority") after.state.packages[0].sourceEpoch++;
    if (change === "version") after.state.packages[0].current = "b2";
    const attempts: unknown[] = [];
    const manager = new ThemeManager(async request => {
      if (request.op === "sourceSnapshot") return after;
      attempts.push(request.revision);
      if (attempts.length === 1) throw {code:"REVISION_CONFLICT"};
      return after;
    });
    manager.accept(before);
    const result = change === "enable"
      ? manager.mutateAtRevision("sourceEnable", 3, {id:"b", digest:"b1", domains:[], mediaDelivery:[]})
      : manager.mutateAtRevision("toggle", change === "stale-ui" ? 2 : 3, {id:"b", enabled:false});
    if (change === "unrelated") {
      await result;
      assert.deepEqual(attempts, [3, 4]);
    } else {
      await assert.rejects(result, {code:"REVISION_CONFLICT"});
      assert.equal(attempts.length, 1);
    }
  }
});

test("safe mode enters before queued edits and exit waits for cleanup", async () => {
  const work = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  const calls: unknown[] = [];
  const manager = new ThemeManager(async request => {
    calls.push(request.enabled);
    if (request.enabled) await cleanup.promise;
    return testSnapshot();
  });
  const editing = manager.run(() => work.promise);
  const enter = manager.mutate("safe", {enabled:true});
  const leave = manager.mutate("safe", {enabled:false});
  try {
    await setImmediate();
    assert.deepEqual(calls, [true]);
    work.resolve();
    await setImmediate();
    assert.deepEqual(calls, [true]);
  } finally {
    work.resolve();
    cleanup.resolve();
    await Promise.all([editing, enter, leave]);
  }
  assert.deepEqual(calls, [true, false]);
});

test("download routing survives a slow or failed repository and initialization can retry", async () => {
  const previous = globalThis.window;
  let listeners = 0, reads = 0, capabilityReads = 0;
  const gate = Promise.withResolvers<void>();
  Object.assign(globalThis, { window: { __TAURI_INTERNALS__: {
    transformCallback: () => 1, invoke: async () => ++listeners,
  } } });
  try {
    const manager = new ThemeManager(async ({op}) => {
      if (op === "capabilities") {
        capabilityReads++;
        return { downloadMode: "legacy", audioSources: false, updates: false };
      }
      assert.equal(op, "snapshot");
      if (++reads === 1) {
        await gate.promise;
        throw Error("broken plugin store");
      }
      return testSnapshot();
    });
    const first = manager.initialize();
    await setImmediate();
    assert.equal(manager.downloadMode, "legacy");
    gate.resolve();
    await first;
    assert.match(manager.error, /broken plugin store/);
    assert.equal(manager.downloadMode, "legacy");
    await Promise.all([manager.initialize(), manager.initialize()]);
    assert.equal(reads, 2);
    assert.equal(listeners, 1);
    assert.equal(capabilityReads, 1);
    assert.equal(manager.error, "");
    assert.equal(manager.snapshot.state.safeMode, false);

    // A failure of the independent capability query must not reopen the store.
    const unknown = new ThemeManager(async ({op}) => {
      if (op === "capabilities") {
        if (++capabilityReads === 2) throw Error("native capabilities unavailable");
        return { downloadMode: "plugin", audioSources: true, updates: false };
      }
      reads++;
      return testSnapshot();
    });
    await unknown.initialize();
    assert.equal(unknown.downloadMode, "unavailable");
    await unknown.initialize();
    assert.equal(unknown.downloadMode, "plugin");
    assert.equal(reads, 3);
    assert.equal(listeners, 2);
  } finally {
    gate.resolve();
    if (previous) globalThis.window = previous;
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("tasks, batch selection and source queries share authority without blocking local file work", () => {
  const snapshot = testSnapshot();
  snapshot.runtime.pluginCapabilities = {updates: true, audioSources: true, downloadMode: "plugin"};
  const media = {domain:"cdn.example.org", refererOrigin:"https://example.org"};
  const entry = {id:"example.audio", enabled:true, current:"v1", api2:true as const,
    failures:0, sourceEpoch:4, sourceRetry:false, quarantined:false, lastError:null, candidate:null, previous:null,
    versions:[{digest:"v1",version:"1.0.0",settingsVersion:1,prepared:true,settings:{},
      grants:["example.org"],mediaGrants:[media]}]};
  snapshot.state.packages.push(entry);
  snapshot.reports.v1 = {plugin:{id:entry.id, networkDomains:["example.org"],mediaDelivery:[media],
    contributions:[{type:"source.download",id:"music",name:{en:"Audio"}}]}} as unknown as typeof snapshot.reports.v1;
  const task = {id:"task",state:"paused",packageId:entry.id,sourceId:"music",sourceDigest:"v1",
    compatibility:"continue" as const,downloaded:1,title:"Audio",quality:{id:"a",label:"A",format:"mp3"}};
  assert.deepEqual(taskAvailability(snapshot,task), {action:"continue"});
  assert.deepEqual(taskAvailability(snapshot,{...task,compatibility:"reparse"}), {action:"reparse"});
  assert.deepEqual(taskAvailability(snapshot,{...task,sourceDigest:"old"}), {blocked:"checking"});
  assert.deepEqual(taskAvailability(snapshot,{...task,sourceId:"other"}), {blocked:"removed"});
  assert.ok(pluginSourceScope(snapshot, entry.id));
  assert.equal(sourceCatalog(snapshot,"source.download","en").length,1);
  const scenarios: Record<string, (s: typeof snapshot) => void> = {
    disabled: s => { s.state.packages[0].enabled = false; },
    uninstalled: s => { s.state.packages = []; },
    quarantined: s => { s.state.packages[0].quarantined = true; },
    retry: s => { s.state.packages[0].sourceRetry = true; },
    updating: s => { s.runtime.updating = [entry.id]; },
    stopping: s => { s.runtime.stopping = [entry.id]; },
    unsupported: s => { s.runtime.pluginCapabilities.audioSources = false; },
    safe: s => { s.state.safeMode = true; },
    readOnly: s => { s.readOnly = true; },
    unavailable: s => { s.reports = {}; },
    permission: s => { s.state.packages[0].versions[0].mediaGrants = []; },
  };
  for (const [blocked, change] of Object.entries(scenarios)) {
    const changed = structuredClone(snapshot);
    change(changed);
    assert.equal(pluginSourceScope(changed, entry.id), undefined);
    assert.deepEqual(sourceCatalog(changed,"source.download","en"), []);
    assert.deepEqual(taskAvailability(changed,task), {blocked});
    assert.deepEqual(taskAvailability(changed,{...task,compatibility:"reparse"}), {blocked});
    assert.deepEqual(taskAvailability(changed,{...task,reason:"PUBLICATION_PENDING"}), {action:"save"});
    assert.deepEqual(taskAvailability(changed,{...task,state:"attention",reason:"PUBLICATION_CONFLICT"}), {action:"retrySave"});
    assert.deepEqual(taskAvailability(changed,{...task,state:"completed"}), {});
  }
});

test("release imports discard non-plugin reports from local and bundled previews", async () => {
  const calls: Record<string, unknown>[] = [];
  const manager = new ThemeManager(async request => {
    calls.push(request);
    return {ticket:"invalid",report:{digest:"old",files:[]}};
  });
  await assert.rejects(manager.inspectExtension({path:"old.nmtheme"}), /Schema 3/);
  await assert.rejects(manager.inspectExtension({digest:"old"}), /Schema 3/);
  assert.deepEqual(calls, [
    {op:"inspect",path:"old.nmtheme"}, {op:"discard",ticket:"invalid"},
    {op:"inspectBundled",digest:"old"}, {op:"discard",ticket:"invalid"},
  ]);
});
