import { coreReleased, effectPlaying } from "./host-layer-evidence.mjs";
// Diagnostics never replace the frozen p95 gates or relabel a failed run as passed.
import {
  evaluateAcceptance,
  percentile,
} from "./theme-acceptance-evaluate.mjs";
const average = (values) =>
  values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
function trialSummary(trial) {
  const values = trial.samples.map((s) => s.durationMs);
  const histogram = {};
  for (const value of values) histogram[value] = (histogram[value] ?? 0) + 1;
  return {
    round: trial.round,
    side: trial.side,
    mode: trial.mode,
    frames: values.length,
    meanMs: average(values),
    p95Ms: percentile(values, 0.95),
    gapP95Ms: percentile(
      trial.samples.map((s) => s.gapMs).filter((v) => v !== null),
      0.95,
    ),
    histogram,
    randomCalls: trial.randomCalls,
    randomFinalState: trial.randomFinalState,
  };
}
export function evaluateFollowup(data, policy, processSamples = []) {
  const plan = data?.plan;
  if (!plan || !Array.isArray(data.earth))
    return { status: "pending", reason: "Missing follow-up plan or samples" };
  const comparisons = [];
  const earthSkipped = data.earthSkipped === true;
  const protocolConformance =
    data.viewport?.width === policy.viewport.width &&
    data.viewport?.height === policy.viewport.height
      ? "passed"
      : "failed";
  for (
    let batch = 0;
    batch < (earthSkipped ? 0 : plan.earth.batches);
    batch++
  ) {
    for (const comparison of plan.earth.comparisons) {
      const trials = data.earth.filter(
        (t) => t.batch === batch && t.comparison === comparison,
      );
      // Label by SIDE for A/A controls: they exercise the exact same gate as A/B.
      const synthetic = {
        viewport: data.viewport,
        performance: trials.map((t) => ({
          ...t,
          theme: "earth",
          viewport: data.viewport,
          mode: t.side === 0 ? "legacy" : "host",
        })),
      };
      const gate = evaluateAcceptance(synthetic, {
        ...policy,
        performance: { ...policy.performance, themes: ["earth"] },
      }).comparisons[0];
      const paired = Array.from(
        { length: plan.earth.roundsPerBatch },
        (_, round) => {
          const a = trials.find((t) => t.round === round && t.side === 0),
            b = trials.find((t) => t.round === round && t.side === 1);
          if (!a || !b) return { round, complete: false };
          return {
            round,
            complete: true,
            meanDeltaMs:
              average(b.samples.map((s) => s.durationMs)) -
              average(a.samples.map((s) => s.durationMs)),
            equalRandomDraws:
              a.randomCalls === b.randomCalls &&
              a.randomFinalState === b.randomFinalState,
          };
        },
      );
      comparisons.push({
        batch,
        comparison,
        gate,
        paired,
        trials: trials.map(trialSummary),
      });
    }
  }
  const ab = comparisons.filter((c) => c.comparison === "legacy-host"),
    aa = comparisons.filter((c) => c.comparison !== "legacy-host");
  const failedAb = ab.filter((c) => c.gate.status !== "passed").length,
    failedAa = aa.filter((c) => c.gate.status !== "passed").length;
  const ticks = data.clockPositiveStepsMs ?? [];
  const long = data.longRun ?? {};
  const expected = plan.longRun.hostRssTailAtMs;
  const tails = expected.map((target, i) => {
    const s = (long.samples ?? [])
      .filter((s) => Math.abs(s.elapsedMs - target) < 2000)
      .sort(
        (a, b) =>
          Math.abs(a.elapsedMs - target) - Math.abs(b.elapsedMs - target),
      )[0];
    return s
      ? { ...s, label: i === 0 ? "warm-core" : `round-${i - 1}` }
      : { label: i === 0 ? "warm-core" : `round-${i - 1}`, at: NaN };
  });
  const rss = evaluateAcceptance(
    { resources: tails },
    policy,
    processSamples,
  ).hostRssTrend;
  rss.scope =
    "Rust/UI host during sustained playback; pre-recorded 5 checkpoints, 4 intervals, excludes renderer/GPU";
  // Historical video reports retain their original TTL and rotation gates.
  const hostEffect = long.workload === "host-effect";
  const cleanup = long.afterCore;
  const cleaned = hostEffect ? coreReleased(cleanup) : !!cleanup &&
    ["nativeInstances", "themeSessions", "themeObjectUrls", "themePendingReads",
      "themeAssetBytes", "videosWithSource", "detachedPlayingVideos", "subscriptions", "timers", "raf"]
      .every(k => cleanup[k] === 0);
  const realDuration =
    long.elapsedMs >= plan.longRun.durationMs &&
    long.wallElapsedMs >= plan.longRun.durationMs;
  const expiry =
    long.expiry?.elapsedMs >= 600000 &&
    long.expiry?.nativeCode === "PERMISSION_DENIED" &&
    long.expiry?.sessionCode === "CANCELLED";
  const events = long.events ?? [];
  const opens = events.filter((e) => e.action === "open");
  const expectedRotations = Math.floor(plan.longRun.durationMs / 540000);
  const rotationDelaysMs = opens
    .slice(1)
    .map((event, i) => event.at - opens[i].at);
  const rotationFromStartsMs = opens
    .slice(1)
    .map((event) => event.at - long.startedAt);
  const rotation =
    long.rotation?.originalDisposed &&
    long.rotation?.replacementCount === expectedRotations &&
    opens.length === expectedRotations + 1 &&
    rotationFromStartsMs.every(
      (elapsed, i) =>
        elapsed >= (i + 1) * 540000 && elapsed < (i + 1) * 540000 + 60000,
    );
  const activeSamples = (long.samples ?? []).filter((s) =>
    Number.isFinite(s.elapsedMs),
  );
  const initial = long.samples?.[0];
  const sustainedEffect = hostEffect && !!initial &&
    activeSamples.length === Math.ceil(plan.longRun.durationMs / plan.longRun.sampleEveryMs) &&
    long.samples.length === activeSamples.length + 1 &&
    activeSamples.every((s, i) => s.elapsedMs >= Math.min(plan.longRun.durationMs, (i + 1) * plan.longRun.sampleEveryMs)) &&
    long.samples.every(s => s.playing === true && s.documentHidden === false && effectPlaying(s, initial));
  const activeVideoVerified =
    activeSamples.length >=
      Math.floor(plan.longRun.durationMs / plan.longRun.sampleEveryMs) &&
    activeSamples.every(
      (s) =>
        s.connectedVideosWithSource === 1 &&
        s.playingVideos === 1 &&
        s.videosWithSource === 1 &&
        s.documentHidden === false,
    );
  return {
    protocol: plan.protocol,
    thresholdsChanged: false,
    protocolConformance,
    earth: {
      status: earthSkipped
        ? "not run (long-only)"
        : failedAb || protocolConformance !== "passed"
          ? "pending"
          : "passed within measured dispatch scope",
      failedAbBatches: failedAb,
      failedAaBatches: failedAa,
      classification: failedAb
        ? failedAa
          ? "A/B and same-route A/A gates fluctuate; measurement instability observed, regression remains unresolved"
          : "A/B failure without observed A/A failure; investigate regression candidate"
        : failedAa
          ? "No A/B gate failure; same-route A/A instability observed"
          : "No repeatable dispatch regression observed in these controlled batches",
      clock: {
        positiveSteps: ticks.length,
        minimumPositiveMs: ticks.length ? Math.min(...ticks) : null,
        uniquePositiveMs: [...new Set(ticks)].sort((a, b) => a - b),
      },
      comparisons,
    },
    longRun: {
      status:
        data.complete &&
        protocolConformance === "passed" &&
        realDuration &&
        (hostEffect ? sustainedEffect : expiry && rotation) &&
        cleaned
          ? hostEffect || activeVideoVerified
            ? "passed"
            : "partial - missing media positive control"
          : "failed",
      ...(hostEffect ? { sustainedEffect } : { activeVideoVerified }),
      elapsedMs: long.elapsedMs,
      wallElapsedMs: long.wallElapsedMs,
      realDuration,
      ...(!hostEffect && {
      rotationDelayMs: rotationDelaysMs[0] ?? null,
      rotationFromStartMs: rotationFromStartsMs[0] ?? null,
      rotationDelaysMs,
      rotationFromStartsMs,
      expectedRotations,
      expiry,
      rotation: !!rotation,
      }),
      cleaned: !!cleaned,
      hostRssTrend: rss,
    },
    releaseAcceptance: "pending",
    pending: [
      "Windows native matrix",
      "attributed renderer/GPU memory",
      "full product P0 baseline and worst permitted package load",
      "full product UI/Scene corpus",
    ],
  };
}

// App-level process observations are diagnostics. No retroactive GPU/RSS threshold
// is invented, and GPU-service CPU/RSS must never be called GPU utilization/VRAM.
export function evaluateProcessObservations(data, monitor, expectedHost = { pid: monitor?.hostPid }) {
  if (monitor?.errors?.length || !expectedHost?.pid || monitor?.hostPid !== expectedHost.pid)
    return { status: "pending", reason: "Process monitor failed or belongs to another desktop host" };
  if (!data?.longRun?.startedAt || !monitor?.samples?.length)
    return {
      status: "pending",
      reason: "Missing real-duration or coalition evidence",
    };
  const targets = data.plan.longRun.hostRssTailAtMs.map(
    (t) => data.longRun.startedAt + t,
  );
  const recovery = data.productionRecovery?.samples ?? [];
  const roles = {};
  for (const kind of ["host", "renderer", "gpu"]) {
    const points = [...targets, ...recovery.map(s => s.at)].map((at) => {
      const candidates = monitor.samples
        .flatMap((s) =>
          s.processes
            .filter((p) => p.kind === kind)
            .map((p) => ({
              ...p,
              at: s.at,
              ambiguous:
                s.processes.filter((v) => v.kind === kind).length !== 1,
              distanceMs: Math.abs(s.at - at),
            })),
        )
        .filter(
          (p) =>
            p.distanceMs < 2000 &&
            p.at >= p.verifiedAt &&
            p.at - p.verifiedAt <= 35000,
        )
        .sort((a, b) => a.distanceMs - b.distanceMs);
      const nearest = candidates[0];
      if (!nearest) return { at, status: "missing" };
      const verification = monitor.verifications.find(
        (v) => v.at === nearest.verifiedAt,
      );
      const sameCoalition =
        verification?.host.pid === monitor.hostPid &&
        verification.host.coalitionId > 0 &&
        verification.host.coalitionId === nearest.coalitionId &&
        (kind !== "host" || nearest.pid === monitor.hostPid &&
          (!expectedHost.birth || nearest.birth === expectedHost.birth)) &&
        verification.members?.some(member => member.pid === nearest.pid &&
          member.kind === kind && member.birth === nearest.birth &&
          member.coalitionId === nearest.coalitionId);
      return {
        ...nearest,
        attributionVerified: !!sameCoalition && !nearest.ambiguous,
      };
    });
    const tails = points.slice(0, targets.length);
    const afterCore = points.slice(targets.length);
    const complete = tails.length === 5 &&
      points.every(p => p.attributionVerified && p.birth && Number.isFinite(p.rssKiB) && p.rssKiB > 0) &&
      points.every(p => p.pid === points[0].pid && p.birth === points[0].birth &&
        p.coalitionId === points[0].coalitionId);
    if (!complete) {
      roles[kind] = {
        status: "pending",
        reason: "Missing, changed, ambiguous or unverified PID/checkpoint",
        tails, afterCore,
      };
      continue;
    }
    const y = tails.map((p) => p.rssKiB / 1024),
      ym = y.reduce((a, b) => a + b, 0) / y.length,
      xm = (y.length - 1) / 2;
    const slope =
      y.reduce((sum, v, i) => sum + (i - xm) * (v - ym), 0) /
      y.reduce((sum, _, i) => sum + (i - xm) ** 2, 0);
    const seconds = (value) =>
      value.split(":").reduce((sum, v) => sum * 60 + Number(v), 0);
    const averageCpuPercent =
      ((seconds(tails.at(-1).cpuTime) - seconds(tails[0].cpuTime)) /
        ((tails.at(-1).at - tails[0].at) / 1000)) *
      100;
    roles[kind] = {
      status: "measured, diagnostic only",
      pid: tails[0].pid,
      coalitionId: tails[0].coalitionId,
      growthMiB: Math.max(...y.slice(1)) - y[0],
      slopeMiBPerCheckpoint: slope,
      averageCpuPercent,
      tails, afterCore,
    };
  }
  return {
    status: Object.values(roles).every(
      (r) => r.status === "measured, diagnostic only",
    )
      ? "measured, release gates pending"
      : "pending",
    scope: monitor.scope,
    roles,
    thresholdsAdded: false,
    gpuMemoryMeaning: "GPU service process RSS only; not total VRAM",
    cpuMeaning: "CPU time per process; GPU service CPU is not GPU utilization",
  };
}
