// Recompute diagnostics from preserved raw native summaries. No new memory gates.
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  analyzeMemoryObservations,
  parseHeapSummary,
  parseWebKitAllocatorSummary,
} from "./theme-memory-analysis.mjs";
const arg = (key) =>
  process.argv.includes(key)
    ? process.argv[process.argv.indexOf(key) + 1]
    : undefined;
const input = arg("--input"),
  output = arg("--output");
if (!path.isAbsolute(input ?? "") || !path.isAbsolute(output ?? ""))
  throw Error("Absolute --input and --output required");
await mkdir(output, { recursive: true });
const read = (relative) => readFile(path.join(input, relative), "utf8"),
  json = async (relative) => JSON.parse(await read(relative));
const f = await json("theme-p4/followup.json"),
  n = await json("theme-p4/native-acceptance.json"),
  build = await json("production-build.json"),
  runtime = await json("theme-p4/production-runtime.json"),
  gate = await json("native-evaluation.json"),
  followGate = await json("followup-evaluation.json"),
  processes = await json("process-evaluation.json"),
  o = await json("memory-observations/observations.json"),
  pm = await json("production-memory/observations.json"),
  gc = await json("memory-details/details.json"),
  leaks = await json("native-leaks/result.json").catch((error) => ({
    status: "pending",
    reason: String(error),
  }));
const policy = await json("policy-before-run.json");
const canonical = await readFile(
  "scripts/extensions/acceptance-policy.v1.json",
);
assert.equal(
  createHash("sha256").update(canonical).digest("hex"),
  "d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832",
);
assert.deepEqual(policy, JSON.parse(canonical));
assert.equal(build.mode, "production");
assert.ok(
  build.reactModules.some((m) => m.endsWith("react-dom-client.production.js")),
);
assert.ok(!build.reactModules.some((m) => /development|refresh/.test(m)));
assert.equal(runtime.production, true);
assert.equal(runtime.development, false);
assert.equal(runtime.initialMeasureCount, 0);
assert.equal(
  (await json("native-profile-observation.json")).optimizedBinaryPathConfirmed,
  true,
);
assert.equal(f.complete, true);
assert.equal(followGate.longRun.status, "passed");
assert.equal(n.complete, true);
assert.deepEqual(n.pageErrors, []);
for (const key of ["functional", "managedResources", "renderComparison"])
  assert.equal(gate[key], "passed");
assert.equal(gate.hostRssTrend.status, "passed");
assert.ok(f.longRun.samples.every((s) => s.performanceMeasureCount === 0));
assert.equal(f.productionRecovery.samples.length, 2);
assert.ok(
  f.productionRecovery.samples.every((s) => s.performanceMeasureCount === 0),
);
assert.equal(pm.samples.length, 6);
assert.deepEqual(pm.errors, []);
const monitor = await json("coalition-process-samples.json");
const allocations = [];
for (const sample of pm.samples) {
  const raw = await read("production-memory/" + sample.heapSource),
    vm = await read("production-memory/" + sample.vmmapSource);
  const heap = parseHeapSummary(raw),
    zone = parseWebKitAllocatorSummary(vm);
  assert.ok(zone);
  assert.equal(heap.performanceMeasureObjects, 0);
  const inspectionWindow = monitor.samples
    .filter((s) => Math.abs(s.at - sample.at) < 12000)
    .map((s) => ({
      deltaMs: s.at - sample.at,
      rssKiB: s.processes.find((p) => p.kind === "renderer")?.rssKiB,
    }));
  allocations.push({ ...sample, ...heap, allocator: zone, inspectionWindow });
}
assert.equal(new Set(allocations.map((s) => s.pid)).size, 1);
assert.ok(
  allocations.every((s) => !s.phaseAfterInspection.startsWith("performance-")),
);
const active = {
    ...o,
    samples: o.samples.filter((s) => s.elapsedMs <= f.longRun.elapsedMs),
  },
  warm = { ...o, samples: active.samples.filter((s) => s.elapsedMs >= 120000) };
const leakRaw = await read("native-leaks/native-leaks.txt").catch(() => ""),
  leakMatch = leakRaw
    .replace(/(\d),(?=\d)/g, "$1")
    .match(/(\d+) leaks? for (\d+) total leaked bytes/i);
const analysis = {
  runtime,
  scope: build.transport,
  thresholdsAdded: false,
  active: analyzeMemoryObservations(active),
  afterFirstTwoMinutes: analyzeMemoryObservations(warm),
  postActiveBoundary: o.samples.filter(
    (s) => s.elapsedMs > f.longRun.elapsedMs,
  ),
  allocations,
  passiveGc: {
    events: gc.events.length,
    errors: gc.errors,
    stderr: gc.stderr,
    meaning:
      "Zero emitted events does not mean zero GC. Drops are not attributed to GC without direct evidence.",
  },
  nativeLeaks: {
    ...leaks,
    detectedBlocks: leakMatch ? +leakMatch[1] : null,
    detectedBytes: leakMatch ? +leakMatch[2] : null,
    interpretation: leakMatch
      ? +leakMatch[1] === 0
        ? "No native malloc leaks reported within tool scope; does not exclude reachable retention or JS-cell leaks"
        : "Native unreachable allocations reported; attribution and baseline comparison required"
      : "pending: native scan output not interpreted",
    scope:
      "Native malloc reachability, not complete JS live heap or product leak guarantee",
  },
  interpretationLimits: [
    "RSS, footprint, allocated bytes and zone residency are separate views; do not subtract them into one cache size",
    "Cache class body sizes exclude associated decoded/media/script payloads",
    "Final recovery snapshot follows the read-only leaks scan and can be affected by its page touching",
    "Runtime is production renderer/optimized native fixture, not complete embedded/signed product acceptance",
  ],
  releaseAcceptance: "pending",
};
await writeFile(
  path.join(output, "memory-analysis.json"),
  JSON.stringify(analysis, null, 2),
);
await writeFile(
  path.join(output, "summary.json"),
  JSON.stringify(
    {
      protocol: "production-renderer-30min-v1",
      thresholdsChanged: false,
      runtime,
      buildProof: "native-30min/production-build.json",
      longRun: followGate.longRun,
      recovery: f.productionRecovery,
      afterSoakAcceptance: gate,
      attributedProcesses: processes.roles,
      callbackSamples: n.performance.reduce(
        (count, t) => count + t.samples.length,
        0,
      ),
      pageErrors: n.pageErrors,
      memoryAnalysis: "memory-analysis.json",
      nativeLeaks: analysis.nativeLeaks,
      releaseAcceptance: "pending",
      windows: { status: "pending", executed: false },
      p5Started: false,
      onlineStore: false,
      automaticUpdates: false,
    },
    null,
    2,
  ),
);
console.log(
  "Production fixture gates verified; memory diagnostics recomputed without adding thresholds",
);
