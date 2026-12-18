import { matchesLayers } from "./host-layer-evidence.mjs";
// Independent diagnostic validity, not a new memory/performance acceptance gate.
export function evaluateBackgroundControl(data, samples, plan) {
  const expected = [
    ["control-baseline", plan.baselineMs],
    ...Array.from({ length: plan.cycles }, (_, i) => [["control-active-" + (i + 1), plan.activeMs], ["control-recovery-" + (i + 1), plan.recoveryMs]]).flat(),
    ["control-final-recovery", plan.finalRecoveryMs],
  ];
  const issues = [], points = [];
  if (!plan.arms.includes(data.arm) || !data.runtime?.production || data.runtime?.development || data.errors?.length || !data.status?.startsWith("completed diagnostic")) issues.push("runtime or page failure");
  for (const [name, duration] of expected) {
    const phase = data.phases?.find((p) => p.name === name);
    if (!phase || !(phase.elapsedMs >= duration) || !(phase.endedAt - phase.at >= duration)) { issues.push("missing/early phase " + name); continue; }
    const own = data.samples.filter((s) => s.phase === name);
    if (own.length !== duration / plan.sampleEveryMs + 1 || own.some((s, i) => s.plannedOffsetMs !== i * plan.sampleEveryMs || s.elapsedMs < s.plannedOffsetMs || s.phaseAt !== phase.at || s.at < phase.at + s.plannedOffsetMs)) issues.push("invalid checkpoints " + name);
    const eligible = samples.filter((s) => s.phase === name && s.phaseStable === true && s.phaseAt === phase.at && s.phaseAfterAt === phase.at && s.at >= phase.at && s.at < phase.endedAt && Number.isFinite(s.rssKiB) && s.rssKiB > 0 && Number.isSafeInteger(s.pid) && s.pid > 0);
    if (eligible.length < 3) issues.push("missing attributable stable RSS " + name);
    points.push(...eligible);
  }
  if (new Set(points.map((s) => s.pid)).size !== 1) issues.push("mixed/missing host PID");
  if (!data.samples?.length || data.samples.some((s) => s.pluginPackages !== 0 || !matchesLayers(s.layers, false, false) || s.measureEntries !== 0 || !s.media?.playing || !Number.isFinite(s.media.time) || s.media.time <= 0 || s.media.id !== data.samples[0].media.id || s.media.volume !== data.samples[0].media.volume)) issues.push("plugin/media/production invariant");
  if (data.samples?.some((s, i) => i && s.media.time < data.samples[i - 1].media.time)) issues.push("media time reset");
  return { status: issues.length ? "incomplete diagnostic control" : "valid bounded diagnostic control", issues, arm: data.arm, phases: expected.length, stableHostSamples: points.length, thresholdsChanged: false, memoryAcceptance: "pending; diagnostics are not a new RSS/WebGL pass gate", releaseAcceptance: "pending", windows: "pending", p5Started: false };
}
