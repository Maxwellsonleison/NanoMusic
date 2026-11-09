import test from "node:test";
import assert from "node:assert/strict";
const { analyzeMemoryObservations, sanitizeVmmapSummary } =
  await import("../../scripts/extensions/theme-memory-analysis.mjs");
const samples = () =>
  [0, 1, 2].map((i) => ({
    at: 1000 + i * 1000,
    elapsedMs: i * 1000,
    pid: 12,
    coalitionId: 7,
    attributionVerified: true,
    rssKiB: (200 + i * 25) * 1024,
    footprintBytes: 100 * 1048576,
  }));
test("native malloc parser counts C++ timing objects, distinguishes omitted classes from invalid output", async () => {
  const { parseHeapSummary } =
    await import("../../scripts/extensions/theme-memory-analysis.mjs");
  const valid =
    "All zones: 20000 nodes (5000000 bytes)\n 11557 554736 48.0 WebCore::PerformanceMeasure C++ WebCore\n 3 144 48.0 NSObject ObjC Foundation\n";
  assert.equal(parseHeapSummary(valid).performanceMeasureObjects, 11557);
  assert.equal(parseHeapSummary(valid).mallocBytes, 5000000);
  assert.equal(
    parseHeapSummary(valid).selectedClasses["WebCore::PerformanceMeasure"]
      .count,
    11557,
  );
  assert.equal(
    parseHeapSummary(valid).selectedClasses["WebCore::CachedImage"].count,
    0,
  );
  assert.equal(
    parseHeapSummary(valid.replace(/^.*PerformanceMeasure.*\n/m, ""))
      .performanceMeasureObjects,
    0,
  );
  assert.throws(() =>
    parseHeapSummary("All zones: 20000 nodes (5000000 bytes)"),
  );
  assert.throws(() => parseHeapSummary("unavailable"));
});
test("RSS growth without footprint growth remains diagnostic, never proof of a leak or GC", () => {
  const result = analyzeMemoryObservations({ samples: samples() });
  assert.equal(result.rss.netGrowthMiB, 50);
  assert.equal(result.footprint.netGrowthMiB, 0);
  assert.match(result.status, /diagnostic/);
  assert.match(result.leakConclusion, /cannot prove or exclude/);
  assert.match(result.gcConclusion, /not proof/);
  assert.equal(result.thresholdsAdded, false);
});
test("a private-footprint drop is measured without relabeling it as confirmed GC", () => {
  const data = samples();
  data[2].footprintBytes = 90 * 1048576;
  const result = analyzeMemoryObservations({ samples: data });
  assert.equal(result.footprint.decreaseIntervals.length, 1);
  assert.equal(result.footprint.decreaseIntervals[0].dropMiB, 10);
  assert.match(result.gcConclusion, /actual GC event/);
});
test("missing observations, stale times or process changes cannot produce a joined memory conclusion", () => {
  let data = samples();
  data[2].pid = 13;
  assert.equal(analyzeMemoryObservations({ samples: data }).status, "pending");
  data = samples();
  data[1].at = 999;
  assert.equal(analyzeMemoryObservations({ samples: data }).status, "pending");
  data = samples();
  data[0].attributionVerified = false;
  assert.equal(analyzeMemoryObservations({ samples: data }).status, "pending");
  data = samples();
  data[0].at = NaN;
  assert.equal(analyzeMemoryObservations({ samples: data }).status, "pending");
  data = samples();
  data.forEach((s) => (s.coalitionId = 0));
  assert.equal(analyzeMemoryObservations({ samples: data }).status, "pending");
  assert.equal(analyzeMemoryObservations({ samples: [] }).status, "pending");
});
test("VM summary preserves JS and WebKit allocation rows while removing environment headers and addresses", () => {
  const text =
    "Process path: /private/environment\nUUID: private-id\nPhysical footprint: 100M\nREGION TYPE SIZE\nJS VM Reservations 20M\nWebKit Malloc 40M\nMALLOC ZONE\nWebKit Malloc_0x123abc 50M\n";
  const result = sanitizeVmmapSummary(text);
  assert.match(result, /JS VM Reservations/);
  assert.match(result, /WebKit Malloc/);
  assert.doesNotMatch(result, /private-id|private\/environment|0x123abc/);
  assert.throws(() => sanitizeVmmapSummary("unexpected output"));
});

test("WebKit allocator rows separate resident capacity from allocated bytes and reject unknown formats", async () => {
  const { parseWebKitAllocatorSummary } =
    await import("../../scripts/extensions/theme-memory-analysis.mjs");
  const result = parseWebKitAllocatorSummary(
    "WebKit Malloc_[address] 1.3G 135.2M 80.2M 0K 195347 65.0M 15.3M 20% 14\n",
  );
  assert.equal(result.allocatedBytes, 65 * 1048576);
  assert.equal(result.allocationCount, 195347);
  assert.ok(result.residentBytes > result.allocatedBytes);
  assert.equal(parseWebKitAllocatorSummary("unexpected vmmap output"), null);
  assert.equal(
    parseWebKitAllocatorSummary("WebKit Malloc_[address] ???"),
    null,
  );
});

test("purgeable allocation size cannot be substituted for residency or JS live bytes", async () => {
  const { parsePurgeableAllocatorSummary } =
    await import("../../scripts/extensions/theme-memory-analysis.mjs");
  const row =
    "DefaultPurgeableMallocZone_[address] 499.5M 496K 496K 0K 32 497.2M 0K 0% 41\n";
  const result = parsePurgeableAllocatorSummary(row);
  assert.equal(result.allocatedBytes, 497.2 * 1048576);
  assert.equal(result.residentBytes, 496 * 1024);
  assert.equal(result.allocationCount, 32);
  assert.equal(
    parsePurgeableAllocatorSummary("DefaultPurgeableMallocZone_[address] ???"),
    null,
  );
  assert.equal(
    parsePurgeableAllocatorSummary("WebKit Malloc_[address] 1G 100M"),
    null,
  );
});
