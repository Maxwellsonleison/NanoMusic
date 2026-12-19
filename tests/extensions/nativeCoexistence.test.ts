import { BUILT_IN_THEMES } from "../../src/extensions/registry/builtInThemes.ts";
import { layers } from "./hostLayerEvidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-ignore standalone validation tooling has no product runtime dependency.
import {
  NATIVE_BACKGROUNDS,
  HOST_OPERATIONS,
  evaluateNativeCoexistence,
} from "../../scripts/extensions/native-coexistence-evaluate.mjs";
const policy = JSON.parse(
  readFileSync("scripts/extensions/acceptance-policy.v1.json", "utf8"),
);
const lifecycle =
  "sameRoot sameWebFrameLifecycle webDeliveryContinuous sameBackgroundContexts originalNodesConnected sameNodes sameMedia sameVolume playing forward sameMediaLifecycle sameQueue sameControls sameVisualPreference sameNativeBackgroundCalls externalVideoContinuous visible".split(
    " ",
  );
const release =
  "hostLayersReleased legacyPorts staging playbackLayers pending urls timers intervals raf scheduler detachedPlayingVideos retiredEffectsCleared videoSources".split(
    " ",
  );
const truth = (keys: string[]) =>
  Object.fromEntries(keys.map((k) => [k, true]));
function fixture() {
  return {
    status: "passed within packaged native full-App fixture matrix",
    runtime: { production: true, development: false },
    windows: "pending",
    thresholdsChanged: false,
    errors: [],
    injectedEffectContextFailures: NATIVE_BACKGROUNDS.length,
    faultCanvasCleanup: NATIVE_BACKGROUNDS.map((name: string) => ({
      case: name,
      mode: name === "song-video" ? "throw" : "null",
      width: 0,
      height: 0,
    })),
    casesBeforeExternal: [
      {
        kind: "web",
        frames: [{ loads: 1, ready: 1 }],
        receipts: [
          {
            audio: 1,
            media: 1,
            validAudio: true,
            playing: true,
            properties: true,
            position: 1,
          },
        ],
        ports: [{ audio: 1, media: 1, closed: false }],
      },
    ],
    finalLegacyPorts: [{ closed: true }],
    cases: NATIVE_BACKGROUNDS.map((name: string) => ({ name })),
    workload: "host-layers", schemaVersion: 2,
    hostRepository: { packages: 0, playbackCalls: 0, selected: 0 },
    results: NATIVE_BACKGROUNDS.flatMap((background: string) => {
      const allowed = ["wave", "ocean", "particles", "tunnel"].includes(background);
      return HOST_OPERATIONS.map((name: string) => {
        const released = name === "release-to-background-baseline";
        const roles = name.startsWith("select-") ? name.slice(7).split("+") : released ? [] : ["skin", "effect", "lyrics"];
        return {
          case: background, name, checks: truth(released ? release : lifecycle),
          skin: roles.includes("skin") && name !== "disable-skin",
          layers: layers(roles.includes("effect") && !["single-effect-context-fault", "disable-effect"].includes(name),
            allowed && roles.includes("lyrics") && name !== "disable-lyrics"),
        };
      });
    }),
    resourceRounds: Array.from({ length: 4 }, (_, i) => ({
      round: i + 1,
      checks: truth(release),
    })),
    resourceSelections: Array.from({ length: 100 }, (_, i) => ({
      round: Math.floor(i / 25) + 1,
      index: (i % 25) + 1,
      layers: [layers(true, true), layers(true), layers(false, true), layers()][i % 25 === 24 ? 3 : i % 25 % 4],
      checks: truth(lifecycle),
    })),
    finalNative: { staging: 0 },
    finalResources: layers(),
  };
}
const samples = (growth: number) =>
  [
    "resource-warmup",
    "resource-round-1",
    "resource-round-2",
    "resource-round-3",
    "resource-round-4",
  ].map((phase, i) => ({
    pid: 1,
    phase,
    rssKiB: (100 + i * growth) * 1024,
    at: 1000 + i,
    phaseAt: 1000 + i,
    phaseAfterAt: 1000 + i,
    phaseStable: true,
  }));
test("native coexistence verdict requires all backgrounds and lifecycle operations", () => {
  const data = fixture();
  assert.equal(
    evaluateNativeCoexistence(data, samples(0), policy).functional,
    "passed within owned native fixture matrix",
  );
  for (const mutate of [
    (x: any) => x.cases.pop(),
    (x: any) => x.results.pop(),
    (x: any) => x.results.push(x.results[0]),
    (x: any) => (x.results[0].checks.sameNativeBackgroundCalls = false),
    (x: any) => (x.results[0].checks = {}),
    (x: any) => (x.runtime.development = true),
    (x: any) => (x.injectedEffectContextFailures = 0),
    (x: any) => x.errors.push("fault"),
    (x: any) => x.faultCanvasCleanup.pop(),
    (x: any) => (x.faultCanvasCleanup[0].width = 300),
    (x: any) => (x.casesBeforeExternal[0].frames[0].ready = 0),
    (x: any) => (x.casesBeforeExternal[0].ports[0].audio = 0),
    (x: any) => (x.finalLegacyPorts[0].closed = false),
    (x: any) => (x.casesBeforeExternal[0].receipts = []),
    (x: any) => (x.casesBeforeExternal[0].receipts[0].validAudio = false),
    (x: any) => (x.casesBeforeExternal[0].receipts[0].playing = false),
    (x: any) => (x.results[0].checks.webDeliveryContinuous = false),
    (x: any) => (x.windows = "passed"),
  ]) {
    const bad = fixture();
    mutate(bad);
    assert.notEqual(
      evaluateNativeCoexistence(bad, samples(0), policy).functional,
      "passed within owned native fixture matrix",
    );
  }
});
test("resource acceptance rejects missing selections, retained resources and mixed host PIDs", () => {
  const data = fixture();
  assert.equal(
    evaluateNativeCoexistence(data, samples(0), policy).resourceCycles,
    "passed",
  );
  for (const mutate of [
    (x: any) => x.resourceSelections.pop(),
    (x: any) => (x.finalResources.effectCanvases = 1),
    (x: any) => (x.resourceSelections[0].layers = layers()),
    (x: any) => (x.resourceSelections[3].layers = layers(true)),
    (x: any) => (x.resourceSelections[2].index = 2),
    (x: any) => (x.resourceRounds[0].checks.retiredEffectsCleared = false),
    (x: any) => (x.resourceRounds[0].checks.timers = false),
  ]) {
    const bad = fixture();
    mutate(bad);
    assert.notEqual(
      evaluateNativeCoexistence(bad, samples(0), policy).resourceCycles,
      "passed",
    );
  }
  for (const change of [
    (x: any) => (x.phaseStable = false),
    (x: any) => x.phaseAfterAt++,
    (x: any) => (x.rssKiB = 0),
    (x: any) => (x.at = 0),
  ]) {
    const invalid = samples(0);
    change(invalid[2]);
    assert.equal(
      evaluateNativeCoexistence(data, invalid, policy).hostRss.status,
      "pending",
    );
  }
  const mixed = samples(0);
  mixed[2].pid = 2;
  assert.equal(
    evaluateNativeCoexistence(data, mixed, policy).hostRss.status,
    "pending",
  );
});
test("frozen RSS gates still reject growth and do not imply WebContent or release acceptance", () => {
  const result = evaluateNativeCoexistence(fixture(), samples(10), policy);
  assert.equal(result.hostRss.status, "failed");
  assert.equal(result.scope, "native-coexistence");
  assert.ok(!("releaseAcceptance" in result));
  assert.equal(result.performance, "not run; instrumented functional run");
  assert.equal(result.windows, "pending");
  assert.equal(
    evaluateNativeCoexistence(fixture(), [], policy).hostRss.status,
    "pending",
  );
});
test("a stale quiet-round label after soak activation cannot supply RSS evidence", () => {
  const data = { ...fixture(), soak: { startedAt: 1005 } };
  // A genuinely over-budget quiet sample must not be replaced by a later,
  // lower sample carrying the same label while roles are being enabled.
  const quiet = samples(10);
  const stale = { ...quiet[4], at: 1005, rssKiB: 1024 };
  const result = evaluateNativeCoexistence(data, [...quiet, stale], policy);
  assert.equal(result.hostRss.status, "failed");
  assert.equal(result.hostRss.samples[4].at, 1004);
  assert.equal(
    evaluateNativeCoexistence(data, [...quiet.slice(0, 4), stale], policy)
      .hostRss.status,
    "pending",
  );
  assert.equal(
    evaluateNativeCoexistence(
      { ...data, soak: { startedAt: NaN } },
      quiet,
      policy,
    ).hostRss.status,
    "pending",
  );
});

test("host matrix proves slot ownership independently of historical management", () => {
  const data = fixture();
  const evaluate = (value: unknown) => evaluateNativeCoexistence(value, samples(0), policy);
  const passed = "passed within owned native fixture matrix";
  assert.equal(evaluate(data).functional, passed);
  const windows = { ...data, windows: "WebView2" };
  const evaluateWindows = (value: unknown) =>
    evaluateNativeCoexistence(value, samples(0), policy, "win32");
  assert.deepEqual(NATIVE_BACKGROUNDS.slice(0, -4), BUILT_IN_THEMES.map(theme => theme.id));
  assert.equal(evaluateWindows(windows).functional, passed);
  const withoutPrism = windows.results.filter((r: { case: string }) => r.case !== "prism");
  assert.notEqual(evaluateWindows({ ...windows, results: withoutPrism }).functional, passed);
  assert.notEqual(evaluateWindows(data).functional, passed);
  assert.notEqual(evaluate(windows).functional, passed);
  assert.notEqual(evaluateWindows({ ...windows, results: windows.results.slice(1) }).functional, passed);
  for (const workload of ["format2", undefined])
    assert.notEqual(evaluate({ ...data, workload }).functional, passed);
  for (const key of ["packages", "playbackCalls", "selected"]) {
    const bad = { ...data, hostRepository: { ...data.hostRepository, [key]: 1 } };
    assert.notEqual(evaluate(bad).functional, passed);
    assert.notEqual(evaluate(bad).resourceCycles, "passed");
  }
  for (const [background, name] of [["wave", "single-effect-context-fault"], ["earth", "select-lyrics"], ["song-video", "manual-retry"]]) {
    const bad = structuredClone(data);
    const row = bad.results.find((r: { case: string; name: string }) => r.case === background && r.name === name);
    row.layers.lyricLayers = 1 - row.layers.lyricLayers;
    assert.notEqual(evaluate(bad).functional, passed);
  }
});
