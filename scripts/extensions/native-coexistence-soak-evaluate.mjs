import { matchesLayers } from "./host-layer-evidence.mjs";
// Functional verdict only; RSS/footprint changes are diagnostic, no new gate.
import {
  NATIVE_LIFECYCLE_CHECKS,
  NATIVE_RELEASE_CHECKS,
} from "./native-coexistence-evaluate.mjs";
const passed = (value, keys) => !!value && keys.every((k) => value[k] === true);
export function evaluateNativeSoak(data, plan, workload = data?.workload) {
  const issues = [],
    samples = data?.samples ?? [],
    rotations = data?.rotations ?? [],
    recovery = data?.recovery ?? [];
  if (workload && workload !== data?.workload) issues.push("workload");
  if (!(
    data?.elapsedMs >= plan.durationMs && data?.wallElapsedMs >= plan.durationMs
  ))
    issues.push("duration");
  if (samples.length !== plan.durationMs / plan.sampleEveryMs + 1)
    issues.push("sample-count");
  if (
    rotations.length !== plan.rotations.length ||
    !plan.rotations.every(
      (r, i) =>
        rotations[i]?.background === r.background &&
        rotations[i].elapsedMs >= r.atMs &&
        passed(rotations[i]?.released?.checks, NATIVE_RELEASE_CHECKS),
    )
  )
    issues.push("rotations");
  if (
    !samples.every(
      (sample, i) =>
        Number.isFinite(sample.elapsedMs) &&
        sample.elapsedMs >= i * plan.sampleEveryMs &&
        sample.at >= data.startedAt + i * plan.sampleEveryMs,
    )
  )
    issues.push("checkpoint-timing");
  if (!samples.every((s, i) => {
    // The final checkpoint holds the previous role. Only Wave presents the
    // independent lyric layer in this plan.
    const at = Math.min(i * plan.sampleEveryMs, plan.durationMs - 1);
    const roles = plan.roles[Math.floor(at / plan.roleEveryMs) % plan.roles.length];
    const background = plan.rotations.filter(r => r.atMs <= i * plan.sampleEveryMs).at(-1)?.background ?? "wave";
    const previous = samples[i - 1];
    const retained = previous?.background === background && previous?.resources?.effectCanvas && roles.includes("effect");
    return (!retained || previous.resources.effectCanvasId === s.resources?.effectCanvasId) &&
      (!workload || s.skin === roles.includes("skin")) &&
      s.background === background &&
      matchesLayers(s.resources, roles.includes("effect"), background === "wave" && roles.includes("lyrics"));
  })) issues.push("host-layers");
  const first = samples[0]?.media;
  if (
    !first ||
    !samples.every(
      (s) =>
        s.media?.id === first.id &&
        s.media?.source === first.source &&
        s.media?.volume === first.volume &&
        s.media?.muted === first.muted &&
        !s.media?.paused &&
        JSON.stringify(s.media?.events) === JSON.stringify(first.events),
    )
  )
    issues.push("media-lifecycle");
  if (
    !samples.every(
      (s, i) => i === 0 || s.media.time >= samples[i - 1].media.time,
    )
  )
    issues.push("media-time");
  if (
    !samples.every(
      (s) =>
        passed(s.checks, NATIVE_LIFECYCLE_CHECKS) &&
        s.measureEntries === 0 &&
        s.resources?.pending === 0 &&
        s.resources?.detachedPlayingVideos === 0 &&
        s.resources?.nonzeroRetiredEffectCanvases === 0,
    )
  )
    issues.push("sample-checks");
  const released = data?.afterRelease;
  if (!passed(released?.checks, NATIVE_RELEASE_CHECKS))
    issues.push("final-release");
  // The preserved original web background owns one legacy bridge. Plugin
  // cleanup must neither close that bridge nor leave any additional ports.
  const mainWeb = plan.rotations.at(-1)?.background === "external-web";
  const expectedPorts = mainWeb ? 1 : 0;
  if (mainWeb && (samples.at(-1)?.background !== "external-web" ||
      samples.at(-1)?.resources?.activeLegacyPorts !== 1 ||
      released?.resources?.activeLegacyPorts !== 1))
    issues.push("main-background-port-baseline");
  if (
    recovery.length !== plan.recoveryMs / 60000 + 1 ||
    !recovery.every(
      (r, i) =>
        (!workload || (r.skin === false && Number.isFinite(r.elapsedMs) && r.elapsedMs >= i * 60000)) &&
        passed(r.checks, NATIVE_LIFECYCLE_CHECKS) &&
        r.measureEntries === 0 &&
        matchesLayers(r.resources, false, false) &&
        [
          "playbackLayers",
          "pending",
          "objectUrls",
          "detachedPlayingVideos",
          "nonzeroRetiredEffectCanvases",
        ].every((k) => r.resources?.[k] === 0) &&
        r.resources?.activeLegacyPorts === expectedPorts,
    )
  )
    issues.push("recovery");
  if (!Array.isArray(data?.errors) || data.errors.length) issues.push("errors");
  return {
    workload,
    status: issues.length
      ? "incomplete or failed"
      : "passed within packaged native coexistence soak",
    issues,
    durationMs: data?.elapsedMs,
    wallDurationMs: data?.wallElapsedMs,
    samples: samples.length,
    rotations: rotations.length,
    recovery: recovery.length,
    thresholdsChanged: false,
    scope:
      "functional/resource/production-measure gates only; VM diagnostics do not prove GC/cache/leak attribution",
    webContentRss: "diagnostic; no new threshold",
    jsLiveHeap: "separate post-natural Inspector investigation",
    performance: "not run; instrumented functional soak",
    windows: "pending",
    releaseAcceptance: "pending",
    p5Started: false,
  };
}
