import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
// This JS evaluator is also used by the native runner. Keep missing evidence distinct from zero.
const { evaluateAcceptance, evaluateComponentTiming, percentile } =
  await import("../../scripts/extensions/theme-acceptance-evaluate.mjs");
const policy = JSON.parse(
  readFileSync("scripts/extensions/acceptance-policy.v1.json", "utf8"),
);
test("frozen format/API 1 fixtures retain all original bytes", () => {
  const inventory = JSON.parse(
    readFileSync("tests/extensions/fixtures/frozen-v1/inventory.json", "utf8"),
  );
  assert.equal(inventory.hostApi.major, 1);
  for (const [file, hash] of Object.entries(inventory.sha256))
    assert.equal(
      createHash("sha256")
        .update(readFileSync("tests/extensions/fixtures/frozen-v1/" + file))
        .digest("hex"),
      hash,
    );
});
function nativeEvidence() {
  const core = {
    timers: 0,
    raf: 0,
    subscriptions: 0,
    nativeInstances: 0,
    themeSessions: 0,
    themeObjectUrls: 0,
    themePendingReads: 0,
    themeAssetBytes: 0,
    videosWithSource: 0,
    detachedPlayingVideos: 0,
  };
  return {
    complete: true,
    viewport: { width: policy.viewport.width, height: policy.viewport.height },
    resources: [
      { ...core, label: "warm-core", at: 1000 },
      ...Array.from({ length: policy.resources.rounds }, (_, i) => ({
        ...core,
        label: `round-${i}`,
        at: 10000 + i * 10000,
      })),
    ],
    performance: policy.performance.themes.flatMap((theme: string) =>
      ["legacy", "host"].flatMap((mode) =>
        Array.from({ length: policy.performance.rounds }, (_, round) => ({
          theme,
          mode,
          round,
          viewport: {
            width: policy.viewport.width,
            height: policy.viewport.height,
          },
          samples: Array.from({ length: 50 }, () => ({
            durationMs: 1,
            gapMs: 16.67,
          })),
        })),
      ),
    ),
  };
}
test("missing platform/renderer/process/GPU measurements cannot become an acceptance pass", () => {
  const result = evaluateAcceptance(nativeEvidence(), policy);
  assert.equal(result.renderComparison, "passed");
  assert.equal(result.hostRssTrend.status, "pending");
  assert.equal(result.releaseAcceptance, "pending");
  assert.ok(result.pending.some((v: string) => v.includes("Windows")));
});
test("resource leaks and sustained callback regression fail their respective gates", () => {
  const data = nativeEvidence();
  data.resources[2].themeObjectUrls = 1;
  data.performance
    .filter((r: any) => r.mode === "host")
    .forEach((r: any) => r.samples.forEach((s: any) => (s.durationMs = 20)));
  const result = evaluateAcceptance(data, policy);
  assert.equal(result.managedResources, "failed");
  assert.equal(result.renderComparison, "failed");
});
test("empty or missing rounds never produce a zero-time performance pass", () => {
  const result = evaluateAcceptance(
    { complete: true, resources: [], performance: [] },
    policy,
  );
  assert.equal(result.renderComparison, "failed");
  assert.equal(result.managedResources, "failed");
  assert.equal(percentile([], 0.95), null);
});
test("transaction crash observer is opt-in tools code, never registered in product startup", () => {
  const source = readFileSync("src-tauri/src/extensions/mod.rs", "utf8");
  assert.match(
    source,
    /#\[cfg\(feature = "theme-tools"\)\]\s*pub mod test_hooks/,
  );
  assert.doesNotMatch(
    readFileSync("src-tauri/src/lib.rs", "utf8"),
    /test_hooks|NANOMUSIC_THEME_TEST_CRASH/,
  );
  assert.match(
    readFileSync("src-tauri/src/bin/theme_tool.rs", "utf8"),
    /test_hooks::register/,
  );
});
test("host RSS thresholds require one attributable process and reject sustained tail growth", () => {
  const data = nativeEvidence();
  const raw = data.resources.map((s: any, i: number) => ({
    at: s.at,
    host: { pid: 123, rssKiB: 100 * 1024 + i * 64 * 1024, cpuTime: "0:01" },
  }));
  assert.equal(
    evaluateAcceptance(data, policy, raw).hostRssTrend.status,
    "failed",
  );
  raw.forEach((s: any) => (s.host.rssKiB = 100 * 1024));
  assert.equal(
    evaluateAcceptance(data, policy, raw).hostRssTrend.status,
    "passed",
  );
  raw[2].host.pid = 456;
  assert.equal(
    evaluateAcceptance(data, policy, raw).hostRssTrend.status,
    "pending",
  );
});

test("numeric p95 passes cannot conceal missing or incorrect viewport protocol", () => {
  const data = nativeEvidence();
  data.viewport.width = 960;
  let result = evaluateAcceptance(data, policy);
  assert.equal(
    result.comparisons.every((c: any) => c.status === "passed"),
    true,
  );
  assert.equal(result.protocolConformance.status, "failed");
  assert.equal(result.renderComparison, "failed");
  data.viewport.width = policy.viewport.width;
  data.performance[0].viewport.height = 640;
  assert.equal(evaluateAcceptance(data, policy).renderComparison, "failed");
  const missing = { ...nativeEvidence(), viewport: undefined };
  result = evaluateAcceptance(missing, policy);
  assert.equal(result.protocolConformance.status, "pending");
  assert.equal(result.renderComparison, "failed");
});

test("the acceptance policy still equals all three historical pre-run freezes", () => {
  for (const directory of ["initial-unseeded", "repeat-unseeded", "controlled"])
    assert.deepEqual(
      policy,
      JSON.parse(
        readFileSync(
          `docs/plugin-p04-evidence/${directory}/policy-before-run.json`,
          "utf8",
        ),
      ),
    );
});

test("version 2 timing requires distinct display frames rather than duplicate RAF callbacks", () => {
  const data = { ...nativeEvidence(), timingSampleVersion: 2 };
  for (const round of data.performance) round.samples.forEach((sample: any, i: number) => { sample.frameTimeMs = i * 16.67; });
  assert.equal(evaluateAcceptance(data, policy).renderComparison, "passed");
  for (const round of data.performance) round.samples.forEach((sample: any, i: number) => { sample.frameTimeMs = Math.floor(i / 2) * 16.67; });
  const result = evaluateAcceptance(data, policy);
  assert.equal(result.renderComparison, "failed");
  assert(result.comparisons.every((c: any) => c.host.minimumFrames === 25));
  for (const round of data.performance) round.samples.forEach((sample: any, i: number) => { sample.frameTimeMs = i * 16.67; });
  (data.performance[0]!.samples[0] as any).frameTimeMs = NaN;
  assert.equal(evaluateAcceptance(data, policy).renderComparison, "failed");
});

test("component timing keeps package/process gates unmeasured and rejects missing controls or cleanup", () => {
  const data: any = {
    ...nativeEvidence(), scope: "builtin-component-timing-v1", timingSampleVersion: 2,
    resources: [], pageErrors: [], audio: { sameSource: true, paused: false, positionBefore: 0, currentTime: 80 },
    final: { raf: 0, objectUrls: 0, videosWithSource: 0, detachedPlayingVideos: 0, canvases: 0, iframes: 0, subscriptions: 0 },
  };
  for (const round of data.performance) round.samples.forEach((sample: any, i: number) => { sample.frameTimeMs = i * 16.67; });
  let result = evaluateComponentTiming(data, policy);
  assert.equal(result.functional, "passed");
  assert.equal(result.renderComparison, "passed");
  assert.equal(result.managedResources, "not run");
  assert.equal(result.hostRssTrend.status, "not run");
  assert.equal(result.releaseAcceptance, "pending");
  for (const mutate of [
    (d: any) => { delete d.scope; },
    (d: any) => { delete d.timingSampleVersion; },
    (d: any) => { d.audio.sameSource = false; },
    (d: any) => { d.audio.paused = true; },
    (d: any) => { d.audio.currentTime = 0; },
    (d: any) => { d.final.raf = 1; },
    (d: any) => { delete d.final; },
    (d: any) => { d.cleanupFailure = "release failed"; },
    (d: any) => { delete d.pageErrors; },
  ]) {
    const invalid = structuredClone(data);
    mutate(invalid);
    assert.equal(evaluateComponentTiming(invalid, policy).functional, "failed");
  }
  data.performance[0].samples = [];
  result = evaluateComponentTiming(data, policy);
  assert.equal(result.renderComparison, "failed");
});

test("version 2 timing rejects repeated round evidence", () => {
  const data = { ...nativeEvidence(), timingSampleVersion: 2 };
  for (const round of data.performance) {
    round.samples.forEach((sample: any, i: number) => { sample.frameTimeMs = i * 16.67; });
    round.round = 0;
  }
  assert.equal(evaluateAcceptance(data, policy).renderComparison, "failed");
});
