import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
// @ts-ignore standalone QA validation script.
import { evaluateNativeSoak } from "../../scripts/extensions/native-coexistence-soak-evaluate.mjs";
const plan = JSON.parse(
  fs.readFileSync(
    "scripts/extensions/native-coexistence-soak-plan.v1.json",
    "utf8",
  ),
);
// @ts-ignore standalone QA validation script.
import {
  NATIVE_LIFECYCLE_CHECKS,
  NATIVE_RELEASE_CHECKS,
} from "../../scripts/extensions/native-coexistence-evaluate.mjs";
const truth = Object.fromEntries(
  [...NATIVE_LIFECYCLE_CHECKS, ...NATIVE_RELEASE_CHECKS].map((k: string) => [
    k,
    true,
  ]),
);
function fixture() {
  return {
    startedAt: 1000000,
    elapsedMs: 1800000,
    wallElapsedMs: 1800000,
    errors: [],
    samples: Array.from({ length: 31 }, (_, i) => ({
      elapsedMs: i * 60000,
      at: 1000000 + i * 60000,
      media: {
        id: 1,
        source: 1,
        volume: 0.08,
        muted: false,
        paused: false,
        time: i * 60,
        events: { play: 1 },
      },
      checks: { ...truth },
      measureEntries: 0,
      resources: {
        pending: 0,
        detachedPlayingVideos: 0,
        nonzeroRetiredEffectCanvases: 0,
      },
    })),
    rotations: plan.rotations.map((r: any) => ({
      ...r,
      elapsedMs: r.atMs,
      released: { checks: { ...truth } },
    })),
    afterRelease: { checks: { ...truth } },
    recovery: Array.from({ length: 4 }, () => ({
      checks: { ...truth },
      measureEntries: 0,
      resources: Object.fromEntries(
        [
          "activeSessions",
          "pending",
          "assetBytes",
          "sessionObjectUrls",
          "objectUrls",
          "activeLegacyPorts",
          "detachedPlayingVideos",
          "nonzeroRetiredEffectCanvases",
        ].map((k) => [k, 0]),
      ),
    })),
  };
}
test("native soak rejects shortened durations, missed rotations or interrupted media", () => {
  assert.equal(
    evaluateNativeSoak(fixture(), plan).status,
    "passed within packaged native coexistence soak",
  );
  for (const mutate of [
    (x: any) => x.elapsedMs--,
    (x: any) => x.wallElapsedMs--,
    (x: any) => x.samples.pop(),
    (x: any) => (x.samples[5].elapsedMs = 0),
    (x: any) => (x.samples[5].checks = { madeUp: true }),
    (x: any) => x.rotations.pop(),
    (x: any) => (x.rotations[0].released.checks = { madeUp: true }),
    (x: any) => x.rotations[0].elapsedMs--,
    (x: any) => x.samples[3].media.source++,
    (x: any) => x.samples[3].media.events.play++,
    (x: any) => (x.samples[3].media.time = 0),
    (x: any) => (x.samples[3].media.paused = true),
  ]) {
    const x = fixture();
    mutate(x);
    assert.notEqual(
      evaluateNativeSoak(x, plan).status,
      "passed within packaged native coexistence soak",
    );
  }
});
test("soak resource and production failures cannot be hidden by RSS drops", () => {
  for (const mutate of [
    (x: any) => x.samples[2].measureEntries++,
    (x: any) => x.samples[2].resources.pending++,
    (x: any) => (x.samples[2].checks.sameMedia = false),
    (x: any) => (x.afterRelease.checks.sessions = false),
    (x: any) => x.recovery.pop(),
    (x: any) => x.recovery[2].resources.activeSessions++,
    (x: any) => x.errors.push("runtime fault"),
  ]) {
    const x = fixture();
    mutate(x);
    assert.notEqual(
      evaluateNativeSoak(x, plan).status,
      "passed within packaged native coexistence soak",
    );
  }
  const good = evaluateNativeSoak(fixture(), plan);
  assert.equal(good.releaseAcceptance, "pending");
  assert.equal(good.windows, "pending");
  assert.equal(good.thresholdsChanged, false);
  assert.equal(good.p5Started, false);
});

test("web recovery retains only its original main-background port", () => {
  const webPlan = structuredClone(plan);
  webPlan.rotations.at(-1).background = "external-web";
  const data: any = fixture();
  data.rotations.at(-1).background = "external-web";
  data.samples.at(-1).background = "external-web";
  data.samples.at(-1).resources.activeLegacyPorts = 1;
  data.afterRelease.resources = { activeLegacyPorts: 1 };
  data.recovery.forEach((r: any) => r.resources.activeLegacyPorts = 1);
  assert.equal(evaluateNativeSoak(data, webPlan).status,"passed within packaged native coexistence soak");
  for (const mutate of [
    (x: any) => x.recovery[2].resources.activeLegacyPorts++,
    (x: any) => x.recovery[2].resources.activeLegacyPorts--,
    (x: any) => x.afterRelease.resources.activeLegacyPorts++,
    (x: any) => x.samples.at(-1).resources.activeLegacyPorts++,
    (x: any) => x.samples.at(-1).background = "wave",
    (x: any) => x.recovery[2].resources.activeSessions++,
  ]) {
    const copy = structuredClone(data); mutate(copy);
    assert.notEqual(evaluateNativeSoak(copy, webPlan).status,"passed within packaged native coexistence soak");
  }
  assert.notEqual(evaluateNativeSoak(data, plan).status,"passed within packaged native coexistence soak");
});
