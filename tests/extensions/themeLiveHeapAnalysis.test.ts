import test from "node:test";
import assert from "node:assert/strict";
const { analyzeInspectorSnapshot, analyzeInspectorTimeline } =
  await import("../../scripts/extensions/theme-live-heap-analysis.mjs");

const snapshot = () => ({
  version: 3,
  type: "Inspector",
  nodes: [0, 0, 0, 0, 1, 48, 1, 2, 2, 24, 2, 2, 3, 1024, 3, 2],
  nodeClassNames: ["<root>", "Session", "Object", "WebGL2RenderingContext"],
  edges: [0, 2, 0, 0, 2, 1, 1, 0, 1, 3, 1, 1, 3, 1, 0, 0],
  edgeTypes: ["Internal", "Property"],
  edgeNames: ["session", "context"],
});
test("live node accounting includes reported context backing without labelling it pure JS or retained size", () => {
  const result = analyzeInspectorSnapshot(snapshot(), "Session");
  assert.equal(result.snapshotAccountedBytes, 1096);
  assert.deepEqual(result.selectedClasses.WebGL2RenderingContext, {
    count: 1,
    selfBytes: 1024,
  });
  assert.deepEqual(result.selectedClasses.Blob, { count: 0, selfBytes: 0 });
  assert.match(result.scope, /not pure JS bytes/);
  assert.equal(result.retainingPaths[0].foundReportedRoot, true);
  assert.deepEqual(
    result.retainingPaths[0].steps.map((s) => s.fromClass),
    ["<root>", "Object"],
  );
  assert.equal(result.retainingPaths[0].steps[1].edgeName, "session");
  assert.match(result.pathScope, /does not establish sole ownership/);
});
test("unknown formats, missing graphs, dangling edges and duplicate node IDs are unavailable, not zero heap", () => {
  assert.throws(() =>
    analyzeInspectorSnapshot({ ...snapshot(), type: "GCDebugging" }),
  );
  assert.throws(() => analyzeInspectorSnapshot({ ...snapshot(), version: 4 }));
  assert.throws(() =>
    analyzeInspectorSnapshot({ ...snapshot(), nodes: [0, 0, 0] }),
  );
  assert.throws(() =>
    analyzeInspectorSnapshot({
      ...snapshot(),
      nodes: [...snapshot().nodes, 1, 1, 1, 0],
    }),
  );
  assert.throws(() =>
    analyzeInspectorSnapshot({ ...snapshot(), edges: [0, 99, 0, 0] }),
  );
  assert.throws(() =>
    analyzeInspectorSnapshot({ ...snapshot(), edges: [0, 1, 1, 8] }),
  );
  assert.throws(() =>
    analyzeInspectorSnapshot({
      ...snapshot(),
      nodes: [0, 0, 0, 0, 1, -1, 1, 2],
    }),
  );
});
test("a class with no reported root path is not silently called collected", () => {
  const data = snapshot();
  data.edges = [1, 3, 1, 1, 3, 1, 0, 0];
  const result = analyzeInspectorSnapshot(data, "Session");
  assert.equal(result.selectedClasses.Session.count, 1);
  assert.equal(result.retainingPaths[0].foundReportedRoot, false);
});
const timeline = () => ({
  version: 1,
  recording: {
    instrumentTypes: [
      "timeline-record-type-memory",
      "timeline-record-type-heap-allocations",
    ],
    memoryPressureEvents: [],
    records: [
      {
        type: "timeline-record-type-heap-allocations",
        title: "Snapshot 1",
        target: { identifier: "page-1", type: "page" },
        timestamp: 2,
        snapshotStringData: JSON.stringify(snapshot()),
      },
      {
        type: "timeline-record-type-memory",
        timestamp: 2,
        categories: [{ type: "images", size: 1024 }],
      },
      {
        type: "timeline-record-type-memory",
        timestamp: 3,
        categories: [{ type: "images", size: 0 }],
      },
      {
        type: "timeline-record-type-script",
        eventType: "garbage-collected",
        startTime: 2,
        endTime: 2.02,
        details: { type: "full" },
      },
    ],
  },
});
test("timeline reports actual GC events and sampled category drops without assigning cache eviction or a pass gate", () => {
  const result = analyzeInspectorTimeline(timeline(), "Session");
  assert.equal(result.gc.observedEvents, 1);
  assert.equal(result.gc.full, 1);
  assert.ok(Math.abs(result.gc.maximumDurationMs - 20) < 1e-6);
  assert.equal(result.memory.categories.images.lastBytes, 0);
  assert.equal(result.thresholdsAdded, false);
  assert.match(result.limitations.join(" "), /not all cache payload/);
});
test("snapshots from different targets or corrupt memory categories cannot be joined", () => {
  const data = timeline();
  data.recording.records.push({
    ...data.recording.records[0],
    target: { identifier: "inspector-frontend", type: "page" },
  });
  assert.throws(() => analyzeInspectorTimeline(data));
  const bad = timeline();
  bad.recording.records[1].categories[0].size = -1;
  assert.throws(() => analyzeInspectorTimeline(bad));
});
