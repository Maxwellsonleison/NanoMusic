// Separate measurements from conclusions: neither RSS nor VM footprint is a live JS heap.
export function sanitizeVmmapSummary(text) {
  const lines = text.split("\n"),
    start = lines.findIndex((line) => /^REGION TYPE\s/.test(line));
  if (start < 0) throw Error("vmmap region summary missing");
  return (
    lines
      .filter((line) => /^Physical footprint/.test(line))
      .concat(lines.slice(start))
      .map((line) => line.replace(/0x[0-9a-f]+/gi, "[address]"))
      .join("\n") + "\n"
  );
}
export function analyzeMemoryObservations(data) {
  const samples = data?.samples ?? [];
  if (
    samples.length < 3 ||
    samples.some(
      (s) =>
        !s.attributionVerified ||
        !Number.isFinite(s.at) ||
        !Number.isFinite(s.elapsedMs) ||
        !Number.isInteger(s.pid) ||
        s.pid <= 0 ||
        !Number.isInteger(s.coalitionId) ||
        s.coalitionId <= 0 ||
        !Number.isFinite(s.footprintBytes) ||
        s.footprintBytes < 0 ||
        !Number.isFinite(s.rssKiB) ||
        s.rssKiB < 0,
    ) ||
    new Set(samples.map((s) => s.pid)).size !== 1 ||
    new Set(samples.map((s) => s.coalitionId)).size !== 1
  )
    return {
      status: "pending",
      reason: "Need at least 3 valid observations of one attributed process",
    };
  if (samples.some((s, i) => i && s.at <= samples[i - 1].at))
    return { status: "pending", reason: "Non-monotonic observation times" };
  const series = (key) => samples.map((s) => s[key]),
    rss = series("rssKiB").map((v) => v / 1024),
    footprint = series("footprintBytes").map((v) => v / 1048576);
  const describe = (values) => ({
    firstMiB: values[0],
    lastMiB: values.at(-1),
    netGrowthMiB: values.at(-1) - values[0],
    sampledMinimumMiB: Math.min(...values),
    sampledPeakMiB: Math.max(...values),
    decreaseIntervals: values.slice(1).flatMap((v, i) =>
      v < values[i]
        ? [
            {
              fromElapsedMs: samples[i].elapsedMs,
              toElapsedMs: samples[i + 1].elapsedMs,
              dropMiB: values[i] - v,
            },
          ]
        : [],
    ),
  });
  return {
    status: "measured, diagnostic only",
    observations: samples.length,
    firstElapsedMs: samples[0].elapsedMs,
    lastElapsedMs: samples.at(-1).elapsedMs,
    pid: samples[0].pid,
    rss: describe(rss),
    footprint: describe(footprint),
    thresholdsAdded: false,
    cacheConclusion:
      "RSS/reclaimable/VM-region differences can support a cache or residency hypothesis; they do not identify a cache owner.",
    gcConclusion:
      "A downward step alone is not proof of GC. Require an actual GC event or equivalent live-heap evidence.",
    leakConclusion:
      "No retained-object or allocation-stack evidence is supplied by these metrics alone; cannot prove or exclude a leak.",
    errors: data.errors ?? [],
  };
}

// vmmap's printed sizes are rounded. Keep missing/unknown layouts unavailable.
export function parseHeapSummary(text) {
  const total = text.match(/All zones:\s*(\d+) nodes \((\d+) bytes\)/);
  const rows = [
    ...text.matchAll(
      /^\s*(\d+)\s+(\d+)\s+[\d.]+\s+(\S+)\s+(?:C\+\+|ObjC|CFType|non-object)(?=\s|$)/gm,
    ),
  ];
  if (!total || !rows.length)
    throw Error("Native heap summary format unavailable");
  const measure = rows.find((row) => row[3] === "WebCore::PerformanceMeasure");
  const selectedNames = [
    "WebCore::PerformanceMeasure",
    "WebCore::PerformanceResourceTiming",
    "WebCore::MessageEvent",
    "WebCore::HTMLDocument",
    "WebCore::CachedImage",
    "WebCore::CachedScript",
    "WebCore::CachedRawResource",
    "WebCore::CachedCSSStyleSheet",
    "WebKit::RemoteImageBufferSetProxy",
    "WebKit::MediaPlayerPrivateRemote",
    "JSC::BaselineJITCode",
    "JSC::DFG::JITCode",
    "JSC::FTL::JITCode",
  ];
  return {
    mallocNodes: Number(total[1]),
    mallocBytes: Number(total[2]),
    performanceMeasureObjects: measure ? Number(measure[1]) : 0,
    performanceMeasureObjectBytes: measure ? Number(measure[2]) : 0,
    selectedClasses: Object.fromEntries(
      selectedNames.map((name) => {
        const row = rows.find((row) => row[3] === name);
        return [
          name,
          { count: row ? Number(row[1]) : 0, bytes: row ? Number(row[2]) : 0 },
        ];
      }),
    ),
    topClasses: rows.slice(0, 20).map((row) => ({
      name: row[3],
      count: Number(row[1]),
      bytes: Number(row[2]),
    })),
    measureAbsenceMeaning:
      "Zero only when a complete malloc summary with parsed type rows omits the PerformanceMeasure class; not a JS live-heap measurement",
  };
}
export function parseWebKitAllocatorSummary(text) {
  return parseAllocatorSummary(text, "WebKit Malloc_[address]");
}
export function parsePurgeableAllocatorSummary(text) {
  return parseAllocatorSummary(text, "DefaultPurgeableMallocZone_[address]");
}
function parseAllocatorSummary(text, name) {
  const line = text.split("\n").find((line) => line.startsWith(name + " "));
  if (!line) return null;
  const values = line.slice(name.length).trim().split(/\s+/);
  const bytes = (token) => {
    const m = token?.match(/^(\d+(?:\.\d+)?)([KMGTB]?)$/);
    return m
      ? Number(m[1]) *
          { "": 1, B: 1, K: 1024, M: 1048576, G: 1073741824, T: 1099511627776 }[
            m[2]
          ]
      : null;
  };
  if (
    values.length !== 9 ||
    ![values[0], values[1], values[2], values[3], values[5], values[6]].every(
      (v) => bytes(v) !== null,
    ) ||
    !/^\d+$/.test(values[4])
  )
    return null;
  return {
    residentBytes: bytes(values[1]),
    dirtyBytes: bytes(values[2]),
    allocationCount: Number(values[4]),
    allocatedBytes: bytes(values[5]),
    fragmentBytes: bytes(values[6]),
    precision: "rounded vmmap display, diagnostic only",
  };
}
