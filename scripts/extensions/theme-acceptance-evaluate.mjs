export function percentile(values, p) {
  const list = values.filter(Number.isFinite).sort((a, b) => a - b);
  return list.length
    ? list[Math.min(list.length - 1, Math.ceil(p * list.length) - 1)]
    : null;
}
// This is deliberately not full package/resource acceptance. Reuse the exact
// frozen timing gates while keeping unmeasured gates visibly pending.
export function evaluateComponentTiming(native, policy) {
  const timing = evaluateAcceptance(native, policy);
  const scopeMatches = native.scope === "builtin-component-timing-v1" && native.timingSampleVersion === 2;
  const audio = native.audio;
  const playbackContinuous = audio?.sameSource === true && audio.paused === false &&
    Number.isFinite(audio.positionBefore) && Number.isFinite(audio.currentTime) && audio.currentTime > audio.positionBefore;
  const cleanup = native.final;
  const componentCleanup = !!cleanup && ["raf", "objectUrls", "videosWithSource", "detachedPlayingVideos", "canvases", "iframes", "subscriptions"]
    .every(key => cleanup[key] === 0);
  return {
    scope: "Builtin component timing only; not full App/package acceptance",
    functional: scopeMatches && native.complete === true && Array.isArray(native.pageErrors) && native.pageErrors.length === 0 && playbackContinuous && componentCleanup && timing.functional === "passed" ? "passed" : "failed",
    playbackContinuous, componentCleanup,
    managedResources: "not run",
    protocolConformance: timing.protocolConformance,
    renderComparison: scopeMatches ? timing.renderComparison : "failed",
    comparisons: timing.comparisons,
    hostRssTrend: { status: "not run" },
    releaseAcceptance: "pending",
    pending: [...timing.pending, "Current-format package release/cache gates in separate full-App matrix"],
  };
}
export function evaluateAcceptance(native, policy, processSamples = []) {
  const frameCount = samples => native.timingSampleVersion === 2
    ? samples.every(s => Number.isFinite(s.frameTimeMs) && Number.isFinite(s.durationMs) && s.durationMs >= 0 && (s.gapMs === null || Number.isFinite(s.gapMs) && s.gapMs >= 0))
      ? new Set(samples.map(s => s.frameTimeMs)).size : 0
    : samples.length; // Historical version 1 reports retain their recorded scope.
  const viewportMatches = (value) =>
    value?.width === policy.viewport.width &&
    value?.height === policy.viewport.height;
  const protocolConformance = {
    status: !native.viewport
      ? "pending"
      : viewportMatches(native.viewport) &&
          (native.performance ?? []).every((r) => viewportMatches(r.viewport))
        ? "passed"
        : "failed",
    requiredViewport: policy.viewport,
    actualViewport: native.viewport ?? null,
  };
  const comparisons = [];
  for (const theme of policy.performance.themes) {
    const summary = {};
    for (const mode of ["legacy", "host"]) {
      const rounds = (native.performance ?? []).filter(
        (r) => r.theme === theme && r.mode === mode,
      );
      summary[mode] = {
        rounds: rounds.length,
        ...(native.timingSampleVersion === 2 ? { distinctRounds: new Set(rounds.filter(r => Number.isInteger(r.round) && r.round >= 0 && r.round < policy.performance.rounds).map(r => r.round)).size } : {}),
        minimumFrames: Math.min(...rounds.map((r) => frameCount(r.samples))),
        callbackP95Ms: percentile(
          rounds.map((r) =>
            percentile(
              r.samples.map((s) => s.durationMs),
              0.95,
            ),
          ),
          0.5,
        ),
        frameGapP95Ms: percentile(
          rounds.map((r) =>
            percentile(
              r.samples.map((s) => s.gapMs).filter((v) => v !== null),
              0.95,
            ),
          ),
          0.5,
        ),
      };
    }
    const b = summary.legacy,
      a = summary.host,
      complete =
        b.rounds === policy.performance.rounds &&
        a.rounds === policy.performance.rounds &&
        (native.timingSampleVersion !== 2 || b.distinctRounds === policy.performance.rounds && a.distinctRounds === policy.performance.rounds) &&
        b.minimumFrames >= policy.performance.minimumFrames &&
        a.minimumFrames >= policy.performance.minimumFrames;
    const callbackLimit =
        b.callbackP95Ms === null
          ? null
          : Math.max(
              b.callbackP95Ms * policy.performance.callbackP95Ratio,
              b.callbackP95Ms + policy.performance.callbackP95SlackMs,
            ),
      gapLimit =
        b.frameGapP95Ms === null
          ? null
          : Math.max(
              b.frameGapP95Ms * policy.performance.frameGapP95Ratio,
              b.frameGapP95Ms + policy.performance.frameGapP95SlackMs,
            );
    const passed =
      complete &&
      a.callbackP95Ms !== null &&
      a.frameGapP95Ms !== null &&
      a.callbackP95Ms <= callbackLimit &&
      a.frameGapP95Ms <= gapLimit;
    comparisons.push({
      theme,
      ...summary,
      callbackLimitMs: callbackLimit,
      frameGapLimitMs: gapLimit,
      status: passed ? "passed" : "failed",
    });
  }
  const resources = native.resources ?? [],
    warm = resources.find((s) => s.label === "warm-core"),
    rounds = resources.filter((s) => s.label.startsWith("round-"));
  const resourcePass =
    !!warm &&
    rounds.length === policy.resources.rounds &&
    rounds.every(
      (s) =>
        [
          "nativeInstances",
          "themeSessions",
          "themeObjectUrls",
          "themePendingReads",
          "themeAssetBytes",
          "videosWithSource",
          "detachedPlayingVideos",
        ].every((k) => s[k] === 0) &&
        s.timers <= warm.timers + policy.resources.timerGrowthAfterWarmup &&
        s.raf <= warm.raf + policy.resources.rafGrowthAfterWarmup &&
        s.subscriptions <= warm.subscriptions,
    );
  const tail = [warm, ...rounds].filter(Boolean).map((s) => {
    const candidates = processSamples
      .filter((p) => p.host && Math.abs(p.at - s.at) < 2000)
      .sort((a, b) => Math.abs(a.at - s.at) - Math.abs(b.at - s.at));
    return {
      label: s.label,
      ...(candidates[0]?.host ?? {}),
      distanceMs: candidates[0] ? Math.abs(candidates[0].at - s.at) : null,
    };
  });
  let hostRssTrend = {
    status: "pending",
    reason: "Missing attributable host-process samples",
    samples: tail,
  };
  if (
    tail.length === policy.resources.rounds + 1 &&
    tail.every((s) => Number.isFinite(s.rssKiB)) &&
    new Set(tail.map((s) => s.pid)).size === 1
  ) {
    const x = tail.map((_, i) => i),
      y = tail.map((s) => s.rssKiB / 1024),
      xm = percentile(x, 0.5),
      ym = y.reduce((a, b) => a + b, 0) / y.length,
      slope =
        x.reduce((n, v, i) => n + (v - xm) * (y[i] - ym), 0) /
        x.reduce((n, v) => n + (v - xm) ** 2, 0),
      growth = Math.max(...y.slice(1)) - y[0];
    hostRssTrend = {
      status:
        growth <= policy.resources.hostRssTailGrowthMiB &&
        slope <= policy.resources.hostRssTailSlopeMiBPerRound
          ? "passed"
          : "failed",
      scope: "Rust host process only; not renderer or GPU",
      growthMiB: growth,
      slopeMiBPerRound: slope,
      samples: tail,
    };
  }
  return {
    functional:
      native.complete &&
      !native.failure &&
      !native.cleanupFailure &&
      !native.pageErrors?.length
        ? "passed"
        : "failed",
    managedResources: resourcePass ? "passed" : "failed",
    protocolConformance,
    renderComparison:
      protocolConformance.status === "passed" &&
      comparisons.every((c) => c.status === "passed")
        ? "passed"
        : "failed",
    comparisons,
    hostRssTrend,
    releaseAcceptance: "pending",
    pending: [
      "Windows WebView2 native matrix",
      "attributed renderer/GPU memory and long-duration trends",
      "full P0 product CPU/RSS/GPU baseline comparison",
      "full product UI/Scene corpus matrix",
    ],
  };
}
