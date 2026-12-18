import { layers } from "./hostLayerEvidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { evaluateFollowup } =
  await import("../../scripts/extensions/theme-followup-evaluate.mjs");
const policy = JSON.parse(
  readFileSync("scripts/extensions/acceptance-policy.v1.json", "utf8"),
);
const plan = JSON.parse(
  readFileSync("scripts/extensions/acceptance-followup.v1.json", "utf8"),
);
function evidence() {
  return {
    plan,
    viewport: { width: policy.viewport.width, height: policy.viewport.height },
    clockPositiveStepsMs: [1, 1, 1],
    earth: Array.from({ length: 3 }, (_, batch) =>
      plan.earth.comparisons.flatMap((comparison: string) =>
        Array.from({ length: 3 }, (_, round) =>
          [0, 1].map((side) => ({
            batch,
            comparison,
            round,
            side,
            mode: comparison.split("-")[side],
            randomCalls: 2555,
            randomFinalState: 100,
            samples: Array.from({ length: 150 }, () => ({
              durationMs: 1,
              gapMs: 16,
            })),
          })),
        ).flat(),
      ),
    ).flat(),
  };
}
test("same-route variability is reported without excusing a failed A/B gate", () => {
  const data = evidence();
  for (const t of data.earth)
    if (
      t.batch === 1 &&
      t.side === 1 &&
      (t.comparison === "legacy-host" || t.comparison === "host-host")
    )
      for (const s of t.samples) s.durationMs = 2;
  const result = evaluateFollowup(data, policy);
  assert.equal(result.earth.failedAbBatches, 1);
  assert.equal(result.earth.failedAaBatches, 1);
  assert.equal(result.earth.status, "pending");
  assert.match(result.earth.classification, /regression remains unresolved/);
  assert.equal(result.thresholdsChanged, false);
  assert.equal(result.releaseAcceptance, "pending");
});
test("missing rounds, real-duration and attributable memory never pass by default", () => {
  const data = evidence();
  data.earth = data.earth.slice(1);
  const result = evaluateFollowup(data, policy);
  assert.equal(result.earth.failedAbBatches, 1);
  assert.equal(result.longRun.status, "failed");
  assert.equal(result.longRun.hostRssTrend.status, "pending");
});
test("controlled A/B passes preserve route inputs, quantization and all raw trial summaries", () => {
  const data = evidence();
  const result = evaluateFollowup(data, policy);
  assert.equal(result.earth.failedAbBatches, 0);
  assert.equal(result.earth.failedAaBatches, 0);
  assert.equal(result.earth.clock.minimumPositiveMs, 1);
  assert.equal(result.earth.comparisons.length, 9);
  assert.equal(
    result.earth.comparisons.reduce(
      (n: number, c: any) => n + c.trials.length,
      0,
    ),
    54,
  );
  data.earth[1].randomCalls++;
  assert.equal(
    evaluateFollowup(data, policy).earth.comparisons[0].paired[0]
      .equalRandomDraws,
    false,
  );
});

test("process diagnostics require current OS coalition attribution and a stable PID", async () => {
  const { evaluateProcessObservations } =
    await import("../../scripts/extensions/theme-followup-evaluate.mjs");
  const data = { plan, longRun: { startedAt: 1000 } };
  const samples = plan.longRun.hostRssTailAtMs.map((t: number) => ({
    at: t + 1000,
    processes: ["host", "renderer", "gpu"].map((kind, i) => ({
      kind,
      pid: 10 + i,
      coalitionId: 5,
      verifiedAt: t + 1000,
      rssKiB: 100 * 1024,
      cpuTime: "0:02.00",
    })),
  }));
  const monitor = {
    scope: "test coalition",
    hostPid: 10,
    samples,
    verifications: samples.map((s) => ({
      at: s.at,
      host: { pid: 10, coalitionId: 5 },
    })),
  };
  let result = evaluateProcessObservations(data, monitor);
  assert.equal(result.thresholdsAdded, false);
  assert.equal(result.roles.renderer.growthMiB, 0);
  assert.match(result.gpuMemoryMeaning, /not total VRAM/);
  samples[2].processes[1].coalitionId = 6;
  assert.equal(
    evaluateProcessObservations(data, monitor).roles.renderer.status,
    "pending",
  );
  samples[2].processes[1].coalitionId = 5;
  samples[3].processes[1].pid = 99;
  assert.equal(
    evaluateProcessObservations(data, monitor).roles.renderer.status,
    "pending",
  );
  samples[3].processes[1].pid = 11;
  samples[3].processes.push({ ...samples[3].processes[1], pid: 98 });
  assert.equal(
    evaluateProcessObservations(data, monitor).roles.renderer.status,
    "pending",
  );
});

test("rotation timing uses pre-mount origin rather than asynchronous first-open completion", () => {
  const data: any = evidence();
  data.longRun = {
    startedAt: 1000,
    elapsedMs: 660000,
    wallElapsedMs: 660000,
    expiry: {
      elapsedMs: 610000,
      nativeCode: "PERMISSION_DENIED",
      sessionCode: "CANCELLED",
    },
    events: [
      { action: "open", at: 1020 },
      { action: "open", at: 541010 },
    ],
    rotation: { originalDisposed: true, replacementCount: 1 },
  };
  const result = evaluateFollowup(data, policy);
  assert.equal(result.longRun.rotationDelayMs, 539990);
  assert.equal(result.longRun.rotationFromStartMs, 540010);
  assert.equal(result.longRun.rotation, true);
  assert.notEqual(result.longRun.status, "passed"); // Remaining media/release evidence is still required.
});

test("30-minute rotation acceptance requires all three renewals, not only the first", () => {
  const soak = JSON.parse(
    readFileSync("scripts/extensions/acceptance-soak.v1.json", "utf8"),
  );
  const data: any = evidence();
  data.plan = soak;
  data.longRun = {
    startedAt: 1000,
    elapsedMs: 1800000,
    wallElapsedMs: 1800000,
    events: [
      { action: "open", at: 1020 },
      ...Array.from({ length: 3 }, (_, i) => ({
        action: "open",
        at: 1000 + (i + 1) * 540000 + 10 * (i + 1),
      })),
    ],
    rotation: { originalDisposed: true, replacementCount: 3 },
  };
  let result = evaluateFollowup(data, policy);
  assert.equal(result.longRun.expectedRotations, 3);
  assert.equal(result.longRun.rotation, true);
  data.longRun.events.pop();
  result = evaluateFollowup(data, policy);
  assert.equal(result.longRun.rotation, false);
});

test("host effect evidence requires continuous playback and complete layer teardown", () => {
  const active = {
    ...layers(true), playing: true, videosWithSource: 0, detachedPlayingVideos: 0, documentHidden: false,
    subscriptions: 1, canvases: 1, iframes: 0, objectUrls: 1, timers: 0, raf: 1,
  };
  const { durationMs, sampleEveryMs } = plan.longRun;
  const longRun = {
    workload: "host-effect", elapsedMs: durationMs, wallElapsedMs: durationMs,
    samples: [active, ...Array.from({ length: durationMs / sampleEveryMs },
      (_, i) => ({ ...active, elapsedMs: (i + 1) * sampleEveryMs }))],
    afterCore: {
      ...layers(), videosWithSource: 0, canvases: 0, iframes: 0, objectUrls: 1,
      detachedPlayingVideos: 0, timers: 0, raf: 0, subscriptions: 0,
    },
  };
  const data = { ...evidence(), complete: true, longRun };
  const status = () => evaluateFollowup(data, policy).longRun.status;
  assert.equal(status(), "passed");
  for (const change of [{ playing: false }, { effectCanvasId: 8 }, { effectCanvas: false },
    { subscriptions: 0 }, { subscriptions: 2 }, { effectCanvases: 2 }, { raf: 2 }, { objectUrls: 2 }]) {
    const sample = longRun.samples[2];
    Object.assign(sample, change);
    assert.equal(status(), "failed");
    Object.assign(sample, active);
  }
  const incomplete = structuredClone(data);
  incomplete.longRun.samples.splice(1, 1);
  assert.equal(evaluateFollowup(incomplete, policy).longRun.status, "failed");
  longRun.afterCore.effectCanvas = true;
  assert.equal(status(), "failed");
});
