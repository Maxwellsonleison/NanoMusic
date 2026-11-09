// WebKit Inspector v3 exports, not V8 heaps or malloc summaries.
// Format reference: WebKit HeapSnapshotBuilder.cpp / HeapSnapshot.js.
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import path from "node:path";

export function analyzeInspectorSnapshot(snapshot, sessionClass) {
  const { version, type, nodes, nodeClassNames, edges, edgeTypes, edgeNames } =
    snapshot ?? {};
  if (
    version !== 3 ||
    type !== "Inspector" ||
    !Array.isArray(nodes) ||
    nodes.length < 4 ||
    nodes.length % 4 ||
    !Array.isArray(nodeClassNames) ||
    !nodeClassNames.every((x) => typeof x === "string") ||
    !Array.isArray(edges) ||
    edges.length % 4 ||
    !Array.isArray(edgeTypes) ||
    !Array.isArray(edgeNames)
  )
    throw Error("Unsupported or incomplete WebKit Inspector v3 snapshot");
  const byId = new Map(),
    classes = new Map(),
    incoming = new Map();
  let totalBytes = 0;
  for (let i = 0; i < nodes.length; i += 4) {
    const [id, size, classIndex, flags] = nodes.slice(i, i + 4);
    if (
      ![id, size, classIndex, flags].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      classIndex >= nodeClassNames.length ||
      flags > 7 ||
      byId.has(id)
    )
      throw Error("Invalid snapshot node");
    const name = nodeClassNames[classIndex];
    byId.set(id, { id, name, bytes: size });
    totalBytes += size;
    if (!Number.isSafeInteger(totalBytes))
      throw Error("Snapshot size overflow");
    if (id !== 0) {
      const value = classes.get(name) ?? { count: 0, selfBytes: 0 };
      value.count++;
      value.selfBytes += size;
      classes.set(name, value);
    }
  }
  if (nodes[0] !== 0 || nodes[1] !== 0) throw Error("Missing snapshot root");
  for (let i = 0; i < edges.length; i += 4) {
    const [from, to, typeIndex, data] = edges.slice(i, i + 4);
    const edgeType = edgeTypes[typeIndex];
    if (
      ![from, to, typeIndex, data].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      ) ||
      !byId.has(from) ||
      !byId.has(to) ||
      !["Internal", "Property", "Index", "Variable"].includes(edgeType) ||
      (["Property", "Variable"].includes(edgeType) &&
        typeof edgeNames[data] !== "string")
    )
      throw Error("Invalid snapshot edge");
    const parents = incoming.get(to) ?? [];
    parents.push({
      from,
      edgeType,
      edgeName: ["Property", "Variable"].includes(edgeType)
        ? edgeNames[data]
        : String(data),
    });
    incoming.set(to, parents);
  }
  const sessions = sessionClass
    ? [...byId.values()].filter((n) => n.name === sessionClass)
    : [];
  const retainingPaths = sessions.slice(0, 8).map((node) => {
    const queue = [node.id],
      seen = new Set(queue),
      towardTarget = new Map();
    for (let offset = 0; offset < queue.length && !seen.has(0); offset++) {
      const id = queue[offset];
      for (const edge of incoming.get(id) ?? []) {
        if (seen.has(edge.from)) continue;
        seen.add(edge.from);
        towardTarget.set(edge.from, { ...edge, to: id });
        queue.push(edge.from);
      }
    }
    const steps = [];
    if (seen.has(0)) {
      let id = 0;
      while (id !== node.id) {
        const edge = towardTarget.get(id);
        steps.push({
          fromClass: byId.get(id).name,
          edgeType: edge.edgeType,
          edgeName: edge.edgeName,
          toClass: byId.get(edge.to).name,
        });
        id = edge.to;
      }
    }
    return { snapshotNodeId: node.id, foundReportedRoot: seen.has(0), steps };
  });
  const selected = [
    "HTMLImageElement",
    "HTMLMediaElement",
    "WebGL2RenderingContext",
    "CanvasRenderingContext2D",
    "Uint8Array",
    "ArrayBuffer",
    "Blob",
    ...(sessionClass ? [sessionClass] : []),
  ];
  return {
    nodes: nodes.length / 4,
    edges: edges.length / 4,
    snapshotAccountedBytes: totalBytes,
    selectedClasses: Object.fromEntries(
      selected.map((name) => [
        name,
        classes.get(name) ?? { count: 0, selfBytes: 0 },
      ]),
    ),
    largestClasses: [...classes]
      .map(([name, value]) => ({ name, ...value }))
      .sort((a, b) => b.selfBytes - a.selfBytes)
      .slice(0, 15),
    sessionClass: sessionClass ?? null,
    retainingPaths,
    scope:
      "Post-snapshot live nodes, including reported native/external backing; not pure JS bytes, RSS, GPU VRAM, or a leak pass gate",
    pathScope:
      "Shortest reported path including internal/Inspector roots; does not establish sole ownership",
  };
}

export function analyzeInspectorTimeline(data, sessionClass) {
  if (data?.version !== 1 || !Array.isArray(data.recording?.records))
    throw Error("Unsupported timeline export");
  const records = data.recording.records;
  const snapshots = records.filter(
    (r) => r.type === "timeline-record-type-heap-allocations",
  );
  if (
    !snapshots.length ||
    new Set(snapshots.map((r) => r.target?.identifier)).size !== 1 ||
    snapshots.some(
      (r) => !r.target?.identifier || !Number.isFinite(r.timestamp),
    )
  )
    throw Error("Need snapshots from one identified target");
  const memory = records.filter(
    (r) => r.type === "timeline-record-type-memory",
  );
  if (
    memory.some(
      (r) =>
        !Number.isFinite(r.timestamp) ||
        !Array.isArray(r.categories) ||
        r.categories.some((c) => !Number.isSafeInteger(c.size) || c.size < 0),
    )
  )
    throw Error("Invalid memory category sample");
  const gc = records.filter((r) => r.eventType === "garbage-collected");
  if (
    gc.some(
      (r) =>
        !Number.isFinite(r.startTime) ||
        !Number.isFinite(r.endTime) ||
        r.endTime < r.startTime,
    )
  )
    throw Error("Invalid GC event");
  const categories = {};
  for (const r of memory)
    for (const c of r.categories) {
      const value = categories[c.type] ?? {
        firstBytes: c.size,
        lastBytes: c.size,
        sampledPeakBytes: c.size,
        sampledMinimumBytes: c.size,
      };
      value.lastBytes = c.size;
      value.sampledPeakBytes = Math.max(value.sampledPeakBytes, c.size);
      value.sampledMinimumBytes = Math.min(value.sampledMinimumBytes, c.size);
      categories[c.type] = value;
    }
  return {
    target: snapshots[0].target,
    actualInstrumentTypes: data.recording.instrumentTypes,
    snapshots: snapshots.map((r) => ({
      title: r.title,
      timestamp: r.timestamp,
      ...analyzeInspectorSnapshot(
        JSON.parse(r.snapshotStringData),
        sessionClass,
      ),
    })),
    memory: {
      samples: memory.length,
      firstTimestamp: memory[0]?.timestamp,
      lastTimestamp: memory.at(-1)?.timestamp,
      categories,
    },
    gc: {
      observedEvents: gc.length,
      full: gc.filter((r) => r.details?.type === "full").length,
      partial: gc.filter((r) => r.details?.type === "partial").length,
      maximumDurationMs: gc.length
        ? Math.max(...gc.map((r) => (r.endTime - r.startTime) * 1000))
        : null,
    },
    memoryPressureEvents: data.recording.memoryPressureEvents ?? [],
    thresholdsAdded: false,
    limitations: [
      "Inspector tracking and snapshots perturb GC and allocation; not normal-runtime performance",
      "Memory Images is an OS VM-tag category, not all cache payload or GPU surfaces",
      "Stable class counts do not exclude all retention; missing or malformed input is an error",
    ],
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const arg = (name) =>
    process.argv.includes(name)
      ? process.argv[process.argv.indexOf(name) + 1]
      : undefined;
  const input = arg("--input"),
    output = arg("--output");
  if (!path.isAbsolute(input ?? "") || !path.isAbsolute(output ?? ""))
    throw Error(
      "Absolute --input timeline-or-heap.json[.gz] --output NEW_REPORT.json required",
    );
  const raw = await readFile(input);
  const data = JSON.parse(
    (input.endsWith(".gz") ? gunzipSync(raw) : raw).toString("utf8"),
  );
  await writeFile(
    output,
    JSON.stringify(
      data?.type === "Inspector"
        ? analyzeInspectorSnapshot(data, arg("--session-class"))
        : analyzeInspectorTimeline(data, arg("--session-class")),
      null,
      2,
    ) + "\n",
    { flag: "wx" },
  );
}
