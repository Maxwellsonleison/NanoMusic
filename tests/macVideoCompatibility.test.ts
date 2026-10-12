import assert from "node:assert/strict";
import test from "node:test";
import { checkingMacVideos, runMacVideoQueue, selectableMacVisuals, summarizeMacVideos, type MacVideoApi, type MacVideoRecords } from "../src/lib/macVideoCompatibility.ts";
import type { ExternalVisualResource } from "../src/lib/visualLibrary.ts";
const resource = (id: string, kind: "video" | "scene" | "web" = "video"): ExternalVisualResource => ({ id, kind, libraryRoot: "/library", projectDirectory: `/library/${id}`, title: id, entryPath: `/library/${id}/source.mp4`, supportsAudio: false });
const resources = [resource("direct"), resource("risk"), resource("scene", "scene"), resource("web", "web")];

test("Mac unknown, disabled, pending, failed and stale videos never become selectable; Windows keeps its original array", () => {
  const records: MacVideoRecords = { direct: { sourcePath: resources[0].entryPath, status: "direct" }, risk: { sourcePath: resources[1].entryPath, status: "ready", path: "/cache/fixed.mov" } };
  assert.equal(selectableMacVisuals(resources, false, false, {}), resources);
  assert.deepEqual(selectableMacVisuals(resources, true, false, records).map(r => r.id), ["direct", "scene", "web"]);
  assert.deepEqual(selectableMacVisuals(resources, true, true, checkingMacVideos(resources)).map(r => r.id), ["scene", "web"]);
  for (const status of ["pending", "preparing", "failed"] as const) {
    assert.ok(!selectableMacVisuals(resources, true, true, { ...records, risk: { ...records.risk, status } }).some(r => r.id === "risk"));
  }
  assert.ok(!selectableMacVisuals(resources, true, true, { ...records, risk: { ...records.risk, sourcePath: "/different.mp4" } }).some(r => r.id === "risk"));
  const ready = selectableMacVisuals(resources, true, true, records).find(r => r.id === "risk")!;
  assert.equal(ready.entryPath, resources[1].entryPath); assert.equal(ready.macCompatibleVideoPath, "/cache/fixed.mov");
});

test("disabled switch inspects headers but never requests conversion, including cached-risk resources", async () => {
  let prepared = 0; let last: MacVideoRecords = {};
  const api: MacVideoApi = { configure: async enabled => { assert.equal(enabled, false); return 1; }, cancel: async () => {},
    inspect: async () => [{ id: "direct", status: "direct" }, { id: "risk", status: "compatibility" }], prepare: async () => { prepared++; return "/cache/fixed.mov"; } };
  await runMacVideoQueue(resources, false, api, state => last = state, () => false);
  assert.equal(prepared, 0); assert.equal(last.risk.status, "blocked"); assert.equal(last.direct.status, "direct");
});

test("background queue is serial, publishes only successful copies and continues after a failed resource", async () => {
  const videos = [resource("a"), resource("b"), resource("c")]; let active = 0, peak = 0; const order: string[] = []; const snapshots: MacVideoRecords[] = [];
  const api: MacVideoApi = { configure: async () => 7, cancel: async () => {}, inspect: async () => videos.map(r => ({ id: r.id, status: "compatibility" })),
    prepare: async (id, generation) => {
      assert.equal(generation, 7); active++; peak = Math.max(peak, active); order.push(id);
      await new Promise(resolve => setTimeout(resolve, 5)); active--;
      if (id === "b") throw new Error("decode failed"); return `/cache/${id}.mov`;
    } };
  await runMacVideoQueue(videos, true, api, state => snapshots.push(state), () => false);
  assert.equal(peak, 1); assert.deepEqual(order, ["a", "b", "c"]);
  const first = snapshots[1]; assert.equal(first.a.status, "preparing");
  assert.deepEqual(selectableMacVisuals(videos, true, true, first), []);
  const last = snapshots.at(-1)!; assert.equal(last.b.status, "failed"); assert.match(last.b.error!, /decode failed/);
  assert.deepEqual(selectableMacVisuals(videos, true, true, last).map(r => r.id), ["a", "c"]);
  assert.deepEqual(summarizeMacVideos(last), { checking: 0, blocked: 0, pending: 0, preparing: 0, ready: 2, failed: 1 });
});

test("turning off during preparation cancels native work and discards the result without starting another video", async () => {
  const videos = [resource("a"), resource("b")]; let stopped = false; const prepared: string[] = [], cancelled: number[] = []; const snapshots: MacVideoRecords[] = [];
  const api: MacVideoApi = { configure: async () => 9, cancel: async g => { cancelled.push(g); }, inspect: async () => videos.map(r => ({ id: r.id, status: "compatibility" })),
    prepare: async id => { prepared.push(id); stopped = true; return "/cache/completed.mov"; } };
  await runMacVideoQueue(videos, true, api, state => snapshots.push(state), () => stopped);
  assert.deepEqual(prepared, ["a"]); assert.deepEqual(cancelled, [9]);
  assert.ok(!snapshots.some(s => s.a.status === "ready"));
});

test("missing inspection results fail closed and do not trigger original-video playback", async () => {
  let last: MacVideoRecords = {}; let prepared = false;
  const api: MacVideoApi = { configure: async () => 1, cancel: async () => {}, inspect: async () => [], prepare: async () => { prepared = true; return "/bad"; } };
  await runMacVideoQueue([resource("missing")], true, api, s => last = s, () => false);
  assert.equal(last.missing.status, "failed"); assert.equal(prepared, false); assert.deepEqual(selectableMacVisuals([resource("missing")], true, true, last), []);
});
