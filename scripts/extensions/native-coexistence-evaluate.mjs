import { matchesLayers } from "./host-layer-evidence.mjs";
// Scoped verdicts: native lifecycle evidence cannot stand in for performance,
// Windows, or the complete Scene content corpus. Numeric policy is external.
export const NATIVE_BACKGROUNDS = [
  "spatial",
  "ocean",
  "wave",
  "particles",
  "spectrum",
  "tunnel",
  "earth",
  "rain",
  "external-video",
  "external-web",
  "external-scene",
  "song-video",
];
const switches = [
  "select-skin",
  "select-effect",
  "select-lyrics",
  "select-skin+effect+lyrics",
  "disable-skin",
  "enable-skin",
  "disable-effect",
  "enable-effect",
  "disable-lyrics",
  "enable-lyrics",
];
export const HOST_OPERATIONS = [
  ...switches,
  "single-effect-context-fault",
  "manual-retry",
  "release-to-background-baseline",
];
export const NATIVE_OPERATIONS = [
  ...switches,
  "disable-package",
  "enable-package",
  "revoke-lyrics",
  "restore-grants",
  "enter-safe",
  "leave-safe",
  "upgrade",
  "rollback",
  "single-effect-context-fault",
  "manual-retry",
  "uninstall-retain-settings",
  "release-to-background-baseline",
];
export const NATIVE_LIFECYCLE_CHECKS = [
  "sameRoot",
  "sameWebFrameLifecycle",
  "webDeliveryContinuous",
  "sameBackgroundContexts",
  "originalNodesConnected",
  "sameNodes",
  "sameMedia",
  "sameVolume",
  "playing",
  "forward",
  "sameMediaLifecycle",
  "sameQueue",
  "sameControls",
  "sameVisualPreference",
  "sameNativeBackgroundCalls",
  "externalVideoContinuous",
  "visible",
];
export const NATIVE_RELEASE_CHECKS = [
  "hostLayersReleased",
  "legacyPorts",
  "staging",
  "playbackLayers",
  "pending",
  "urls",
  "timers",
  "intervals",
  "raf",
  "scheduler",
  "detachedPlayingVideos",
  "retiredEffectsCleared",
  "videoSources",
];
const lifecycle = NATIVE_LIFECYCLE_CHECKS,
  release = NATIVE_RELEASE_CHECKS;
const check = (value, keys) => !!value && keys.every((k) => value[k] === true);
function hostRow(row, background, op) {
  const released = op === "release-to-background-baseline";
  const only = op.startsWith("select-") && !op.includes("+");
  const active = role => !released && (only ? op === "select-" + role : op !== "disable-" + role);
  const lyricsAllowed = ["ocean", "wave", "particles", "tunnel"].includes(background);
  return row.skin === active("skin") && matchesLayers(row.layers,
    active("effect") && op !== "single-effect-context-fault", active("lyrics") && lyricsAllowed);
}

export function evaluateNativeCoexistence(data, samples, policy, workload = "format2", platform = "darwin") {
  const missing = [];
  const cases = data?.cases ?? [],
    results = data?.results ?? [];
  const host = workload === "host-layers";
  const operations = host ? HOST_OPERATIONS : NATIVE_OPERATIONS;
  // Older format 2 receipts lack a workload. Never accept one as a host run.
  const repository = data?.hostRepository;
  const scoped = host
    ? data?.workload === workload && repository?.packages === 0 && repository.playbackCalls === 0 && repository.selected === 0
    : workload === "format2" && (data?.workload === workload || (!data?.workload && !(data?.schemaVersion >= 2)));
  if (!scoped) missing.push("workload or repository");
  if (cases.length !== NATIVE_BACKGROUNDS.length || results.length !== NATIVE_BACKGROUNDS.length * operations.length)
    missing.push("unexpected matrix size");
  for (const name of NATIVE_BACKGROUNDS) {
    if (cases.filter((c) => c.name === name).length !== 1)
      missing.push(name + ":baseline");
    for (const op of operations) {
      const rows = results.filter((r) => r.case === name && r.name === op);
      if (
        rows.length !== 1 ||
        (host && !hostRow(rows[0], name, op)) ||
        !check(
          rows[0]?.checks,
          op === "release-to-background-baseline" ? release : lifecycle,
        )
      )
        missing.push(name + ":" + op);
    }
  }
  const faults = data?.faultCanvasCleanup ?? [];
  const faultProof =
    NATIVE_BACKGROUNDS.every(
      (name) =>
        faults.filter(
          (f) =>
            f.case === name &&
            f.width === 0 &&
            f.height === 0 &&
            f.mode === (name === "song-video" ? "throw" : "null"),
        ).length === 1,
    ) && faults.length === NATIVE_BACKGROUNDS.length;
  const web = (data?.casesBeforeExternal ?? []).find((c) => c.kind === "web");
  const webProof =
    web?.frames?.some((f) => f.loads > 0 && f.ready > 0) &&
    web?.receipts?.some(
      (r) =>
        r.audio > 0 &&
        r.media > 0 &&
        r.validAudio === true &&
        r.playing === true &&
        r.properties === true &&
        r.position > 0,
    ) &&
    web?.ports?.some((p) => !p.closed && p.audio > 0 && p.media > 0) &&
    Array.isArray(data?.finalLegacyPorts) &&
    data.finalLegacyPorts.length > 0 &&
    data.finalLegacyPorts.every((p) => p.closed);
  const production =
    data?.runtime?.production === true && data?.runtime?.development === false;
  const complete =
    data?.status === "passed within packaged native full-App fixture matrix" &&
    production &&
    faultProof &&
    webProof &&
    data.injectedEffectContextFailures === 12 &&
    data.windows === (platform === "win32" ? "WebView2" : "pending") &&
    data.thresholdsChanged === false &&
    Array.isArray(data.errors) &&
    data.errors.length === 0 &&
    missing.length === 0;
  const rounds = data?.resourceRounds ?? [],
    selections = data?.resourceSelections ?? [];
  const resourcePassed = scoped &&
    rounds.length === policy.resources.rounds &&
    rounds.every((r, i) => r.round === i + 1 && check(r.checks, release)) &&
    selections.length ===
      policy.resources.rounds * policy.resources.switchesPerRound &&
    selections.every((s, i) => {
      const index = i % policy.resources.switchesPerRound;
      const cycle = index === policy.resources.switchesPerRound - 1 ? 3 : index % 4;
      return s.round === Math.floor(i / policy.resources.switchesPerRound) + 1 &&
        s.index === index + 1 && check(s.checks, lifecycle) &&
        matchesLayers(s.layers, cycle < 2, cycle === 0 || cycle === 2);
    }) &&
    matchesLayers(data.finalResources, false, false) &&
    data.finalNative?.staging === 0;
  const phases = [
    "resource-warmup",
    ...Array.from(
      { length: policy.resources.rounds },
      (_, i) => "resource-round-" + (i + 1),
    ),
  ];
  // Older long runs left the final quiet tag in place while enabling roles.
  // Use the independently recorded soak boundary as an additional upper bound;
  // an invalid claimed boundary cannot supply attributable quiet evidence.
  const resourceWindowEnd =
    data.soak == null
      ? Infinity
      : Number.isFinite(data.soak.startedAt) && data.soak.startedAt > 0
        ? data.soak.startedAt
        : NaN;
  const points = phases.map((phase) => {
    const matches = (samples ?? []).filter(
      (s) =>
        s.phase === phase &&
        Number.isFinite(s.rssKiB) &&
        s.rssKiB > 0 &&
        Number.isSafeInteger(s.pid) &&
        s.pid > 0 &&
        s.phaseStable === true &&
        Number.isFinite(s.phaseAt) &&
        s.at >= s.phaseAt &&
        s.at < resourceWindowEnd &&
        s.phaseAfterAt === s.phaseAt,
    );
    return matches.at(-1);
  });
  let rss = {
    status: "pending",
    scope: "native Rust/UI host only; not WebContent/GPU",
    reason: "Missing attributable same-process warmup/round samples",
  };
  if (points.every(Boolean) && new Set(points.map((p) => p.pid)).size === 1) {
    const values = points.map((p) => p.rssKiB / 1024),
      mean = values.reduce((a, b) => a + b, 0) / values.length,
      xm = (values.length - 1) / 2;
    const slope =
        values.reduce((sum, y, i) => sum + (i - xm) * (y - mean), 0) /
        values.reduce((sum, _, i) => sum + (i - xm) ** 2, 0),
      growth = Math.max(...values.slice(1)) - values[0];
    rss = {
      status:
        growth <= policy.resources.hostRssTailGrowthMiB &&
        slope <= policy.resources.hostRssTailSlopeMiBPerRound
          ? "passed"
          : "failed",
      scope: rss.scope,
      growthMiB: growth,
      slopeMiBPerRound: slope,
      samples: points,
      thresholds: {
        growthMiB: policy.resources.hostRssTailGrowthMiB,
        slopeMiBPerRound: policy.resources.hostRssTailSlopeMiBPerRound,
      },
    };
  }
  return {
    workload,
    functional: complete
      ? "passed within owned native fixture matrix"
      : "incomplete or failed",
    missing,
    faultCleanup: faultProof ? "passed" : "missing or failed",
    nativeWebDocumentAndBridge: webProof ? "passed" : "missing or failed",
    resourceCycles: resourcePassed ? "passed" : "incomplete or failed",
    hostRss: rss,
    production,
    windows: platform === "win32" ? "WebView2" : "pending",
    sceneCorpus: "pending beyond owned native fixture",
    longRun: "not run",
    performance: "not run; instrumented functional run",
    releaseAcceptance: "pending",
    thresholdsChanged: false,
  };
}
