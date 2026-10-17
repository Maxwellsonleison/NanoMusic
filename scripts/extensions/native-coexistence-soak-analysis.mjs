// Reproducible interpretation of the fixed soak and read-only native samples.
// No statistical/performance gate is added for renderer RSS or footprint.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { evaluateNativeSoak } from "./native-coexistence-soak-evaluate.mjs";
import {
  parseWebKitAllocatorSummary,
  parsePurgeableAllocatorSummary,
} from "./theme-memory-analysis.mjs";
const arg = (n) => process.argv[process.argv.indexOf(n) + 1],
  input = arg("--input"),
  observations = arg("--observations"),
  output = arg("--output");
if (![input, observations, output].every((x) => path.isAbsolute(x ?? "")))
  throw Error("absolute --input --observations --output required");
const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const soak = await json(path.join(input, "native-coexistence/soak.json")),
  plan = await json(path.join(input, "soak-plan-before-run.json")),
  monitor = await json(path.join(input, "coalition-process-samples.json")),
  native = await json(path.join(observations, "observations.json"));
const natural = monitor.samples.filter(
  (s) => s.at >= soak.startedAt && s.at <= soak.endedAt,
);
// A LaunchServices coalition can contain other WebKit processes. Never merge
// different PIDs into one page/service curve just because their kind matches.
const bindingsFile = process.argv.includes("--bindings") ? arg("--bindings") : undefined;
const bindings = bindingsFile ? await json(bindingsFile) : Object.fromEntries(
  ["host", "renderer", "gpu"].map((kind) => {
    const ids = [...new Set(natural.flatMap((s) => s.processes.filter((p) => p.kind === kind).map((p) => p.pid)))];
    if (ids.length !== 1) throw Error("Ambiguous " + kind + " PIDs; provide explicit --bindings with ownership limits, not a coalition aggregate");
    return [kind, ids[0]];
  }),
);
if (bindings.host !== monitor.hostPid || bindings.renderer !== native.rendererPid ||
    ["host", "renderer", "gpu"].some((kind) => !Number.isSafeInteger(bindings[kind]) || bindings[kind] < 1))
  throw Error("Bindings must match observed host/page and name a positive GPU PID");
for (const s of natural) for (const kind of ["host", "renderer", "gpu"])
  if (s.processes.filter((p) => p.kind === kind && p.pid === bindings[kind]).length !== 1)
    throw Error("Bound " + kind + " missing or duplicated in natural sample");
const additionalPids = [...new Set(natural.flatMap((s) => s.processes.filter((p) => p.pid !== bindings[p.kind]).map((p) => p.pid)))];
const series = (kind) =>
  natural.flatMap((s) =>
    s.processes
      .filter((p) => p.kind === kind && p.pid === bindings[kind])
      .map((p) => ({
        at: s.at,
        elapsedMs: s.at - soak.startedAt,
        pid: p.pid,
        rssMiB: p.rssKiB / 1024,
      })),
  );
const groups = {};
for (const kind of ["host", "renderer", "gpu"]) {
  const points = series(kind);
  groups[kind] = {
    points,
    first: points[0],
    last: points.at(-1),
    minimumMiB: points.length ? Math.min(...points.map((p) => p.rssMiB)) : null,
    maximumMiB: points.length ? Math.max(...points.map((p) => p.rssMiB)) : null,
  };
}
const zone = [];
for (const sample of native.samples.filter((s) => s.full)) {
  let vm;
  try {
    vm = await readFile(
      path.join(observations, sample.label + "-vmmap.txt"),
      "utf8",
    );
  } catch {}
  zone.push({
    label: sample.label,
    at: sample.at,
    elapsedMs: sample.elapsedMs,
    footprintMiB: sample.footprintBytes / 1048576,
    mallocMiB: sample.mallocBytes / 1048576,
    selectedClasses: sample.selectedClasses,
    webkitAllocator: vm ? parseWebKitAllocatorSummary(vm) : null,
    purgeableAllocator: vm ? parsePurgeableAllocatorSummary(vm) : null,
    graphicsRow:
      vm?.split("\n").find((l) => /^owned unmapped \(graphics\)/.test(l)) ??
      null,
    sharedGraphicsRow: vm?.split("\n").find(l => /^shared memory \(graphics\)/.test(l)) ?? null,
    imageIoRow: vm?.split("\n").find(l => /^Image IO\s/.test(l)) ?? null,
    errors: sample.errors,
  });
}
const result = {
  functional: evaluateNativeSoak(soak, plan),
  processAttribution: {
    bindings,
    additionalPids,
    scope: "Named PID series only. Additional same-coalition PIDs remain unassigned, not proven unrelated. GPU binding needs separate launch/ownership evidence; RSS is not VRAM or total application GPU memory.",
  },
  groups,
  nativeCheckpoints: zone,
  passiveGcEvents: native.gcEvents.length,
  observerErrors: native.errors,
  scope: {
    natural:
      "start/end aligned with declared natural window only; no Inspector or forcedGC in this window",
    plannedDurationMs: plan.durationMs,
    rss: "process residency; GPU RSS not VRAM",
    malloc: "native malloc summary, not JS live heap",
    vm: "rounded displays, sequential scans not atomic; differences do not timestamp GC",
    cache:
      "object counts do not measure total decoded payload or establish eviction ceiling",
    leaks:
      "native unreachable malloc requires separate scans; reachable leaks and JS retention may remain",
  },
  limitations: [
    plan.durationMs === 1800000
      ? "fixedminimal format2 package, not worstlegal workload"
      : "separate declared boundary workload, not all simultaneous CPU/video/lyric-byte maxima",
    "background/role phases differ; first-to-last totals are not same-state leak slopes",
    "Inspector snapshots after natural recovery perturb GC and allocation",
    "release, Windows and full performance remain pending",
  ],
  thresholdsChanged: false,
};
await writeFile(output, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
console.log(
  JSON.stringify({
    functional: result.functional,
    processes: Object.fromEntries(
      Object.entries(groups).map(([k, v]) => [
        k,
        { first: v.first, last: v.last, maximumMiB: v.maximumMiB },
      ]),
    ),
  }),
);
