import fs from "node:fs";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { analyzeInspectorSnapshot } from "./theme-live-heap-analysis.mjs";
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
export function analyze(s) {
  const basic = analyzeInspectorSnapshot(s),
    n = s.nodes.length / 4;
  const ids = new Map(),
    nodes = [],
    out = Array.from({ length: n }, () => []),
    inc = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    const [id, bytes, c, flags] = s.nodes.slice(i * 4, i * 4 + 4);
    ids.set(id, i);
    nodes.push({ id, bytes, name: s.nodeClassNames[c], flags });
  }
  for (let i = 0; i < s.edges.length; i += 4) {
    const [f, t, k, d] = s.edges.slice(i, i + 4),
      a = ids.get(f),
      b = ids.get(t);
    const type = s.edgeTypes[k],
      name = ["Property", "Variable"].includes(type)
        ? s.edgeNames[d]
        : String(d);
    out[a].push({ to: b, type, name });
    inc[b].push({ from: a, type, name });
  }
  // Iterative DFS postorder. Never assume edge/node array order is topological.
  const visited = new Set([0]),
    stack = [[0, 0]],
    post = [];
  while (stack.length) {
    const f = stack.at(-1);
    if (f[1] >= out[f[0]].length) {
      post.push(f[0]);
      stack.pop();
      continue;
    }
    const t = out[f[0]][f[1]++].to;
    if (!visited.has(t)) {
      visited.add(t);
      stack.push([t, 0]);
    }
  }
  const rpo = post.reverse(),
    order = new Int32Array(n).fill(-1);
  rpo.forEach((v, i) => (order[v] = i));
  const dom = new Int32Array(n).fill(-1);
  dom[0] = 0;
  function intersect(a, b) {
    while (a !== b) {
      while (order[a] > order[b]) a = dom[a];
      while (order[b] > order[a]) b = dom[b];
    }
    return a;
  }
  let changed = true,
    passes = 0;
  while (changed) {
    changed = false;
    passes++;
    if (passes > n) throw Error("Dominator convergence");
    for (const v of rpo.slice(1)) {
      const p = inc[v].map((e) => e.from).filter((p) => dom[p] !== -1);
      if (!p.length) continue;
      let d = p[0];
      for (const a of p.slice(1)) d = intersect(d, a);
      if (dom[v] !== d) {
        dom[v] = d;
        changed = true;
      }
    }
  }
  const children = Array.from({ length: n }, () => []),
    retained = nodes.map((x) => x.bytes),
    subcount = nodes.map(() => 1);
  for (const v of rpo.slice(1)) children[dom[v]].push(v);
  for (const v of [...rpo].reverse()) {
    if (v !== 0) {
      retained[dom[v]] += retained[v];
      subcount[dom[v]] += subcount[v];
    }
  }
  const props = (v) =>
    out[v].filter((e) => e.type === "Property").map((e) => e.name);
  const has = (v, keys) => keys.every((k) => props(v).includes(k));
  function path(v) {
    const queue = [v],
      seen = new Set(queue),
      next = new Map();
    for (let i = 0; i < queue.length && !seen.has(0); i++)
      for (const e of inc[queue[i]])
        if (!seen.has(e.from)) {
          seen.add(e.from);
          next.set(e.from, { ...e, to: queue[i] });
          queue.push(e.from);
        }
    const steps = [];
    if (seen.has(0)) {
      let a = 0;
      while (a !== v) {
        const e = next.get(a);
        steps.push({
          fromId: nodes[a].id,
          fromClass: nodes[a].name,
          edgeType: e.type,
          edgeName: e.name,
          toId: nodes[e.to].id,
          toClass: nodes[e.to].name,
        });
        a = e.to;
      }
    }
    return { foundRoot: seen.has(0), steps };
  }
  function summary(v) {
    return {
      snapshotNodeId: nodes[v].id,
      class: nodes[v].name,
      selfBytes: nodes[v].bytes,
      reportedDominatedBytes: retained[v],
      reportedDominatedNodes: subcount[v],
      properties: props(v),
      incoming: inc[v]
        .map((e) => ({
          fromId: nodes[e.from].id,
          fromClass: nodes[e.from].name,
          type: e.type,
          name: e.name,
        }))
        .slice(0, 30),
      path: path(v),
    };
  }
  const report = nodes.flatMap((x, i) =>
    has(i, ["samples", "phases", "errors", "arm", "plan"]) ? [i] : [],
  );
  const qa = report.map((v) => ({
    reportedNamedData: namedData(v),
    report: summary(v),
    fields: out[v]
      .filter((e) =>
        ["samples", "phases", "errors", "seed", "plan", "checkpoints"].includes(
          e.name,
        ),
      )
      .map((e) => ({ field: e.name, ...summary(e.to) })),
    dominatedClasses: classesUnder(v),
  }));
  function namedData(v) {
    const seen = new Set([v]),
      q = [v],
      allowed = new Set([
        "Object",
        "Array",
        "string",
        "String",
        "Number",
        "Boolean",
        "ArrayBuffer",
        "Uint8Array",
      ]);
    while (q.length) {
      const a = q.pop();
      for (const e of out[a])
        if (
          ["Property", "Index"].includes(e.type) &&
          !["constructor", "__proto__"].includes(e.name) &&
          allowed.has(nodes[e.to].name) &&
          !seen.has(e.to)
        ) {
          seen.add(e.to);
          q.push(e.to);
        }
    }
    return {
      nodes: seen.size,
      bytes: [...seen].reduce((a, i) => a + nodes[i].bytes, 0),
      scope:
        "Reported data through named Property/Index edges, including shared values; excludes prototype, executable/internal/weak/native backing semantics. Not an upper bound or additive with dominator bytes.",
    };
  }
  function classesUnder(v) {
    const counts = new Map(),
      q = [v];
    while (q.length) {
      const a = q.pop(),
        x = nodes[a],
        c = counts.get(x.name) || { count: 0, selfBytes: 0 };
      c.count++;
      c.selfBytes += x.bytes;
      counts.set(x.name, c);
      q.push(...children[a]);
    }
    return [...counts]
      .map(([name, val]) => ({ name, ...val }))
      .sort((a, b) => b.selfBytes - a.selfBytes);
  }
  const managers = nodes.flatMap((x, i) =>
    has(i, ["snapshot", "transport", "subscribe", "notify"]) ? [i] : [],
  );
  const sessionPrototypes = nodes.flatMap((x, i) =>
    has(i, ["restoreSettings", "asset", "dispose"]) ? [i] : [],
  );
  const sessions = nodes.flatMap((x, i) =>
    props(i).includes("package") &&
    props(i).filter((k) => k.startsWith("#")).length >= 5
      ? [i]
      : [],
  );
  const suspectClasses = [
    "FunctionCodeBlock",
    "FunctionExecutable",
    "UnlinkedFunctionCodeBlock",
    "Structure",
    "StructureRareData",
    "JSLexicalEnvironment",
    "JSModuleEnvironment",
    "string",
    "String",
    "Array",
    "ArrayBuffer",
    "Uint8Array",
    "CachedImage",
    "RawResource",
    "Blob",
    "CanvasRenderingContext2D",
    "WebGLRenderingContext",
    "WebGL2RenderingContext",
  ];
  const classes = [...new Set(nodes.map((x) => x.name))]
    .map((name) => {
      const idx = nodes.flatMap((x, i) => (x.name === name ? [i] : []));
      return {
        name,
        count: idx.length,
        selfBytes: idx.reduce((a, i) => a + nodes[i].bytes, 0),
      };
    })
    .sort((a, b) => b.selfBytes - a.selfBytes);
  return {
    basic,
    rootReachableNodes: visited.size,
    unreachableReportedNodes: n - visited.size,
    unreachableReportedBytes: nodes.reduce(
      (a, x, i) => a + (visited.has(i) ? 0 : x.bytes),
      0,
    ),
    dominatorPasses: passes,
    qa,
    managers: managers.map((v) => ({
      ...summary(v),
      fields: out[v]
        .filter((e) => e.type === "Property")
        .map((e) => ({
          field: e.name,
          ...summary(e.to),
          children: out[e.to].slice(0, 40).map((k) => ({
            type: k.type,
            name: k.name,
            targetClass: nodes[k.to].name,
            targetId: nodes[k.to].id,
            selfBytes: nodes[k.to].bytes,
            reportedDominatedBytes: retained[k.to],
          })),
        })),
      dominatedClasses: classesUnder(v),
    })),
    sessionPrototypes: sessionPrototypes.map(summary),
    sessionInstanceDetector:
      "Heuristic: own package and at least five private reference fields, matched against frozen ThemeSession; corroborate with numeric weak QA, not a universal class detector",
    sessionInstances: sessions.map(summary),
    allClasses: classes,
    selectedClassPaths: Object.fromEntries(
      suspectClasses.map((name) => [
        name,
        nodes
          .flatMap((x, i) => (x.name === name ? [i] : []))
          .sort((a, b) =>
            ["Array", "ArrayBuffer", "Uint8Array"].includes(name)
              ? retained[b] - retained[a]
              : nodes[b].bytes - nodes[a].bytes,
          )
          .slice(0, 3)
          .map(summary),
      ]),
    ),
    mapRoots: nodes
      .flatMap((x, i) => (x.name === "Map" ? [i] : []))
      .sort((a, b) => retained[b] - retained[a])
      .slice(0, 20)
      .map((v) => ({
        ...summary(v),
        children: out[v].slice(0, 40).map((e) => ({
          type: e.type,
          name: e.name,
          targetId: nodes[e.to].id,
          targetClass: nodes[e.to].name,
          selfBytes: nodes[e.to].bytes,
          reportedDominatedBytes: retained[e.to],
        })),
      })),
    largestReportedBackingNodes: nodes
      .flatMap((x, i) =>
        ["Cell Butterfly", "ArrayBuffer", "Uint8Array"].includes(x.name)
          ? [i]
          : [],
      )
      .sort((a, b) => nodes[b].bytes - nodes[a].bytes)
      .slice(0, 12)
      .map(summary),
    largestExclusiveRoots: children[0]
      .sort((a, b) => retained[b] - retained[a])
      .slice(0, 25)
      .map(summary),
    containerEdgeAudit: {
      mapNodes: nodes.filter((x) => x.name === "Map").length,
      mapBackingExamples: nodes
        .flatMap((x, i) => (x.name === "Map" ? [i] : []))
        .slice(0, 5)
        .map((v) => ({
          map: summary(v),
          backing: out[v]
            .filter((e) => nodes[e.to].name === "Cell Butterfly")
            .map((e) => ({
              nodeId: nodes[e.to].id,
              bytes: nodes[e.to].bytes,
              outgoing: out[e.to].map((k) => ({
                type: k.type,
                name: k.name,
                targetClass: nodes[k.to].name,
                targetId: nodes[k.to].id,
              })),
            })),
        })),
      scope:
        "Exported Map backing edges may omit entries: neither shallow/dominated Map bytes nor shortest paths bound cache payload. Unconnected exported nodes are not declared dead.",
    },
    limits: [
      "Reported graph dominators assume all exported edges participate. Missing/native/weak semantics not encoded are not inferred.",
      "Path is shortest reported root path, not sole owner. Root0 often points directly at engine/internal objects.",
      "Snapshot collection and Inspector may GC/allocate; not natural retained bytes, RSS or VRAM.",
      "QA field footprints overlap their report footprint; selected class/path lists overlap totals.",
      "Map/Set entry or weak/native relationships may be absent from export. Dominators are relative to this graph only, never total business-cache ownership.",
      "Node IDs are local to one snapshot; compare signatures/classes, never IDs across processes.",
    ],
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href
) {
  const file = fs.readFileSync(process.argv[2]),
    raw = process.argv[2].endsWith(".gz") ? gunzipSync(file) : file,
    data = JSON.parse(raw);
  let snapshot = data,
    container = null,
    snapshotRaw = raw;
  if (data.version === 1 && data.recording) {
    const records = data.recording.records.filter(
      (r) => r.type === "timeline-record-type-heap-allocations",
    );
    if (records.length !== 1)
      throw Error("Expected exactly one manual snapshot");
    snapshotRaw = Buffer.from(records[0].snapshotStringData);
    snapshot = JSON.parse(snapshotRaw);
    container = {
      instrumentTypes: data.recording.instrumentTypes,
      recordTypes: data.recording.records.reduce(
        (a, r) => ((a[r.type] = (a[r.type] || 0) + 1), a),
        {},
      ),
      target: records[0].target,
      timestamp: records[0].timestamp,
    };
  }
  const result = {
    inputSha256: sha(raw),
    snapshotSha256: sha(snapshotRaw),
    container,
    ...analyze(snapshot),
  };
  fs.writeFileSync(process.argv[3], JSON.stringify(result, null, 2) + "\n");
}
