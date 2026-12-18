import { layers } from "./hostLayerEvidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-ignore standalone diagnostic evaluator
import { evaluateBackgroundControl } from "../../scripts/extensions/native-background-control-evaluate.mjs";
const plan = JSON.parse(readFileSync("scripts/extensions/native-background-control-plan.v1.json", "utf8"));
function fixture() {
  const phases: any[] = [], samples: any[] = [], host: any[] = [];
  let at = 1000000;
  for (const [name, duration] of [["control-baseline", plan.baselineMs], ...Array.from({ length: 3 }, (_, i) => [["control-active-" + (i + 1), plan.activeMs], ["control-recovery-" + (i + 1), plan.recoveryMs]]).flat(), ["control-final-recovery", plan.finalRecoveryMs]] as [string, number][]) {
    phases.push({ name, at, endedAt: at + duration + 1, elapsedMs: duration });
    for (let offset = 0; offset <= duration; offset += plan.sampleEveryMs) samples.push({ phase: name, phaseAt: at, at: at + offset, elapsedMs: offset, plannedOffsetMs: offset, pluginPackages: 0, layers: layers(), measureEntries: 0, media: { playing: true, time: samples.length + 1, id: 1, volume: 0.08 } });
    for (let i = 1; i <= 3; i++) host.push({ phase: name, phaseAt: at, phaseAfterAt: at, at: at + i * 100, pid: 1, phaseStable: true, rssKiB: 200000 });
    at += duration + 1000;
  }
  return { data: { arm: "earth", phases, samples, runtime: { production: true, development: false }, status: "completed diagnostic controls", errors: [] }, host };
}
test("controls require complete real-duration phases, plugin absence and continuous media", () => {
  const x = fixture(); assert.equal(evaluateBackgroundControl(x.data, x.host, plan).issues.length, 0);
  for (const change of [
    (x: any) => x.phases.pop(),
    (x: any) => x.phases[1].elapsedMs--,
    (x: any) => x.samples[1].elapsedMs--,
    (x: any) => x.samples[1].layers.playbackLayers++,
    (x: any) => delete x.samples[1].layers,
    (x: any) => x.samples[1].pluginPackages++,
    (x: any) => x.samples[1].media.time = 0,
    (x: any) => x.samples[1].measureEntries++,
  ]) { const x = fixture(); change(x.data); assert.notEqual(evaluateBackgroundControl(x.data, x.host, plan).issues.length, 0); }
});
test("stale tags outside a phase or mixed PIDs cannot provide control RSS evidence", () => {
  const x = fixture(); x.host[0].at = x.data.phases[0].endedAt;
  assert.notEqual(evaluateBackgroundControl(x.data, x.host, plan).issues.length, 0);
  const y = fixture(); y.host[0].pid = 2;
  assert.notEqual(evaluateBackgroundControl(y.data, y.host, plan).issues.length, 0);
  const z = fixture(); z.host[0].phaseStable = false;
  assert.notEqual(evaluateBackgroundControl(z.data, z.host, plan).issues.length, 0);
  const good = fixture(), verdict = evaluateBackgroundControl(good.data, good.host, plan);
  assert.equal(verdict.thresholdsChanged, false); assert.equal(verdict.windows, "pending"); assert.equal(verdict.releaseAcceptance, "pending");
});
