import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-ignore Offline QA evaluator has no product runtime dependency.
import { evaluateNativeBoundary } from "../../scripts/extensions/native-boundary-evaluate.mjs";
// @ts-ignore Native assertion keys are the existing frozen fixture contract.
import { NATIVE_LIFECYCLE_CHECKS, NATIVE_RELEASE_CHECKS } from "../../scripts/extensions/native-coexistence-evaluate.mjs";
const plan = JSON.parse(readFileSync("scripts/extensions/native-boundary-plan.v1.json", "utf8"));
const truth = (keys: string[]) => Object.fromEntries(keys.map(k => [k, true]));
function fixture() {
  const rotations = plan.rotations.map((r: any) => ({ at: r.atMs, scheduledAtMs: r.atMs, background: r.background, released: { checks: truth(NATIVE_RELEASE_CHECKS) } }));
  return { soak: { elapsedMs: plan.durationMs, wallElapsedMs: plan.durationMs, endedAt: plan.durationMs, errors: [], inspectorConnectedDuringNaturalRun: false,
      samples: Array.from({ length: 31 }, () => ({ checks: truth(NATIVE_LIFECYCLE_CHECKS), measureEntries: 0, boundary: { contributions: 64, effectLayers: 32, particles: 2048 } })), rotations,
      afterRelease: { checks: truth(NATIVE_RELEASE_CHECKS) }, recovery: Array.from({ length: 4 }, (_, i) => ({ elapsedMs: i * 60000, checks: truth(NATIVE_LIFECYCLE_CHECKS), measureEntries: 0 })) },
    inventory: { assets: Array.from({ length: 128 }, (_, i) => ({ sha256: i.toString(16).padStart(64, "0"), width: 1024, height: 1024, bytes: 1000 })), webLoad: { uniqueImages: 128, repeatImages: 32, nominalUniqueRgbaBytes: 536870912 } },
    receipts: { hostPreflight: { decoded: 128, decodeFailures: 0 }, effectDraws: [{ completeFrames2048: 2, maximumArcs: 2048, maximumWidth: 1280, maximumHeight: 820 }], history: [0, 2].flatMap((n, id) => ["first-complete", "repeat-complete", "natural-retirement-3"].map((phase, i) => ({ at: rotations[n].at + 1000 + i, frameId: id + 1, phase, loaded: i ? 160 : 128, failed: 0, unique: 128, nominalUniqueRgbaBytes: 536870912, attachedImages: 1 }))) } };
}
test("boundary review requires native lifecycle and actual per-frame receipts while cache residency stays pending", () => {
  const good = fixture(), result = evaluateNativeBoundary(good.soak, good.receipts, good.inventory, plan);
  assert.equal(result.status, "passed within explicit owned boundary fixture"); assert.equal(result.releaseAcceptance, "pending");
  for (const mutate of [
    (f: any) => f.receipts.history.pop(),
    (f: any) => f.receipts.history.forEach((r: any) => r.frameId = 1),
    (f: any) => f.receipts.history.forEach((r: any) => r.unique = 1),
    (f: any) => f.receipts.history.forEach((r: any) => r.at = 0),
    (f: any) => f.receipts.hostPreflight.decodeFailures++,
    (f: any) => f.inventory.assets[1].sha256 = f.inventory.assets[0].sha256,
    (f: any) => f.soak.afterRelease.checks.urls = false,
    (f: any) => f.soak.recovery.pop(),
    (f: any) => f.soak.inspectorConnectedDuringNaturalRun = true,
    (f: any) => f.soak.samples.forEach((s: any) => s.boundary.particles = 1),
    (f: any) => f.receipts.effectDraws[0].completeFrames2048 = 0,
  ]) {
    const bad = fixture(); mutate(bad); assert.equal(evaluateNativeBoundary(bad.soak, bad.receipts, bad.inventory, plan).status, "failed or missing boundary evidence");
  }
});
