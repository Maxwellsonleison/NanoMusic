import { isDeepStrictEqual } from "node:util";
import soakPlan from "./acceptance-soak.v1.json" with { type: "json" };
import recoveryPlan from "./acceptance-production.v1.json" with { type: "json" };
import { coreReleased } from "./host-layer-evidence.mjs";

// Extra evidence required by both production frontend runners. Keep legacy
// video/TTL verdicts and the short timing-control protocol independent.
export function productionHostEvidence(report, runtime, soak) {
  const checks = {
    production: runtime?.production === true && runtime.development === false &&
      runtime.initialMeasureCount === 0,
    playback: report.complete === true && report.audio?.sameSource === true &&
      report.audio.paused === false && report.checks?.length >= 10 &&
      report.checks.every(check => check.passed === true),
    teardown: ["timers", "raf", "objectUrls", "canvases", "iframes", "videosWithSource",
      "detachedPlayingVideos", "playingVideos"].every(key => report.final?.[key] === 0),
  };
  if (soak) {
    const data = report.followup;
    const long = data?.longRun;
    const recovery = data?.productionRecovery;
    const { sampleEveryMs, durationMs } = soakPlan.longRun;
    const checkpoints = recoveryPlan.afterCoreCheckpointsMs;
    const visible = s => s?.documentHidden === false &&
      s.performanceMeasureCount === recoveryPlan.requireMeasuresAtCheckpoints;
    checks.protocol = isDeepStrictEqual(data?.plan, soakPlan) &&
      isDeepStrictEqual(recovery?.plan, recoveryPlan) && data?.complete === true &&
      long?.workload === "host-effect";
    // Reject duplicated or backfilled minutes, including an audio element
    // whose paused flag is false but whose playhead never advances.
    checks.continuity = Number.isFinite(long?.startedAt) &&
      long.samples?.length === Math.ceil(durationMs / sampleEveryMs) + 1 &&
      long.samples.every((s, index, all) => {
        const previous = all[index - 1];
        const target = index * sampleEveryMs;
        return visible(s) && Number.isFinite(s.at) && Number.isFinite(s.position) &&
          s.at >= long.startedAt && s.at < long.startedAt + target + sampleEveryMs &&
          (!previous || (s.at > previous.at && s.position !== previous.position &&
            s.elapsedMs >= target && s.elapsedMs < target + sampleEveryMs));
      });
    checks.recovery = visible(long?.afterCore) && coreReleased(long.afterCore) &&
      Number.isFinite(recovery?.startedAt) && recovery.startedAt >= long.afterCore.at &&
      recovery.samples?.length === checkpoints.length &&
      checkpoints.every((target, index) => {
        const s = recovery.samples[index];
        return visible(s) && coreReleased(s) && s.label === `production-core-${target / 1000}s` &&
          Number.isFinite(s.at) && s.at >= recovery.startedAt + target &&
          (index === 0 || s.at > recovery.samples[index - 1].at);
      });
  }
  return { status: Object.values(checks).every(Boolean) ? "passed" : "failed", checks };
}
