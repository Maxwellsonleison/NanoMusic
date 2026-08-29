import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildNativeFrameTimings,
  buildNativeBaselineSkeleton,
  buildSceneNativeCorpus,
  discoverSceneSamples,
  hashPreparedSceneResources,
  hashSceneResources,
  nativeRunHasControlledRecorderGeometry,
  nativeVariabilityEvidence,
  validateSceneNativeCorpus,
} from "../scripts/scene-native-baselines.ts";

test("Native variability evidence never calls a single capture a multi-run baseline", () => {
  assert.equal(nativeVariabilityEvidence(1, 3), "classified from 1 controlled Native run; 2 additional stochastic runs pending");
  assert.equal(nativeVariabilityEvidence(3, 3), "classified from 3 controlled Native runs");
});

test("Native truth rejects recorder zoom, cursor burn-in, and unknown source geometry", () => {
  const run = {
    runId: "run-01",
    profile: "desktop-1280x720-high",
    capturedAt: "2026-08-29T00:00:00.000Z",
    trace: "trace.json",
    recorder: {
      application: "Mirillis Action!",
      version: "4.48.1.0",
      captureMode: "specified-window" as const,
      realTimeZoom: "disabled" as const,
      cursorRecording: "disabled" as const,
      sourceClientResolution: [1024, 576] as [number, number],
      outputResolution: [1280, 720] as [number, number],
    },
    frames: [],
  };
  assert.equal(nativeRunHasControlledRecorderGeometry(run), true);
  assert.equal(nativeRunHasControlledRecorderGeometry({
    ...run,
    recorder: { ...run.recorder, realTimeZoom: undefined },
  } as unknown as typeof run), false);
  assert.equal(nativeRunHasControlledRecorderGeometry({
    ...run,
    recorder: { ...run.recorder, cursorRecording: undefined },
  } as unknown as typeof run), false);
  assert.equal(nativeRunHasControlledRecorderGeometry({
    ...run,
    recorder: { ...run.recorder, sourceClientResolution: [0, 576] },
  }), false);
});

test("Native frame timing preserves VFR presentation timestamps instead of inventing CFR time", () => {
  const timings = buildNativeFrameTimings(
    ["frame_000000.png", "frame_000001.png", "frame_000002.png"],
    {
      formatVersion: 1,
      frames: [
        { file: "frame_000000.png", presentationTimestampSeconds: 0.083333 },
        { file: "frame_000001.png", presentationTimestampSeconds: 0.1 },
        { file: "frame_000002.png", presentationTimestampSeconds: 0.133333 },
      ],
    },
  );

  assert.deepEqual(timings, [
    { file: "frame_000000.png", frameNumber: 0, presentationTimestampSeconds: 0.083333, sceneTimeSeconds: 0 },
    { file: "frame_000001.png", frameNumber: 1, presentationTimestampSeconds: 0.1, sceneTimeSeconds: 0.016667 },
    { file: "frame_000002.png", frameNumber: 2, presentationTimestampSeconds: 0.133333, sceneTimeSeconds: 0.05 },
  ]);
  assert.notEqual(timings[2].sceneTimeSeconds, timings[2].frameNumber / 60);
});

test("Native frame timing rejects incomplete or non-monotonic timestamp evidence", () => {
  assert.throws(() => buildNativeFrameTimings(
    ["frame_000000.png", "frame_000001.png"],
    { formatVersion: 1, frames: [{ file: "frame_000000.png", presentationTimestampSeconds: 0 }] },
  ), /exactly one entry/);
  assert.throws(() => buildNativeFrameTimings(
    ["frame_000000.png", "frame_000001.png"],
    {
      formatVersion: 1,
      frames: [
        { file: "frame_000000.png", presentationTimestampSeconds: 0.1 },
        { file: "frame_000001.png", presentationTimestampSeconds: 0.05 },
      ],
    },
  ), /monotonic/);
});

async function tempDirectory(t: test.TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "nanomusic-native-baseline-"));
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeScene(root: string, id: string, title = id, type = "scene") {
  const directory = path.join(root, id);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "project.json"), JSON.stringify({
    type, title, file: "scene.json", workshopid: id,
    general: { properties: { particles: { type: "bool", value: true }, intensity: { type: "slider", value: 0.75 } } },
  }));
  await writeFile(path.join(directory, "scene.pkg"), `scene payload for ${id}`);
  return directory;
}

test("discovers every numeric Wallpaper Engine Scene directory without an ID allowlist", async (t) => {
  const root = await tempDirectory(t);
  await writeScene(root, "3014351069", "A");
  await writeScene(root, "3761159935", "B", "Scene");
  await writeScene(root, "123", "Not a scene", "video");
  await writeScene(root, "named-scene", "Not numeric");
  await mkdir(path.join(root, "999"), { recursive: true });

  const samples = await discoverSceneSamples(root);
  assert.deepEqual(samples.map((sample) => sample.sceneId), ["3014351069", "3761159935"]);
  assert.deepEqual(samples.map((sample) => sample.title), ["A", "B"]);
});

test("Native package and NanoMusic prepared-resource hashes have distinct stable ownership", async (t) => {
  const firstRoot = await tempDirectory(t);
  const secondRoot = await tempDirectory(t);
  const first = await writeScene(firstRoot, "3014351069");
  const second = await writeScene(secondRoot, "3014351069");
  await mkdir(path.join(first, "materials"));
  await mkdir(path.join(second, "materials"));
  await writeFile(path.join(first, "materials", "base.bin"), new Uint8Array([0, 1, 2, 3]));
  await writeFile(path.join(second, "materials", "base.bin"), new Uint8Array([0, 1, 2, 3]));

  const firstHash = await hashSceneResources(first);
  const firstPreparedHash = await hashPreparedSceneResources(first);
  assert.equal(firstHash, await hashSceneResources(second));
  assert.equal(firstPreparedHash, await hashPreparedSceneResources(second));

  await writeFile(path.join(second, "materials", "base.bin"), new Uint8Array([0, 1, 2, 4]));
  assert.equal(firstHash, await hashSceneResources(second), "derived/extracted resources do not change the Native package identity");
  assert.notEqual(firstPreparedHash, await hashPreparedSceneResources(second));
  await writeFile(path.join(second, "scene.pkg"), "changed native package");
  assert.notEqual(firstHash, await hashSceneResources(second));
  assert.match(firstHash, /^sha256:[a-f0-9]{64}$/);
});

test("corpus completeness rejects new samples, stale hashes, and missing Native frame evidence", async (t) => {
  const docRoot = await tempDirectory(t);
  const baselineRoot = await tempDirectory(t);
  const sceneDirectory = await writeScene(docRoot, "3014351069", "A");
  const samples = await discoverSceneSamples(docRoot);
  const corpus = await buildSceneNativeCorpus(samples, baselineRoot);

  let result = await validateSceneNativeCorpus(samples, corpus, baselineRoot);
  assert.deepEqual(result.errors.map((issue) => issue.code), ["NativeBaselineMetadataMissing"]);

  const stale = buildNativeBaselineSkeleton(corpus.scenes[0], corpus.profiles[0]);
  stale.sceneResourceHash = "sha256:" + "0".repeat(64);
  await mkdir(path.join(baselineRoot, "3014351069"), { recursive: true });
  await writeFile(path.join(baselineRoot, "3014351069", "baseline.json"), JSON.stringify(stale));
  result = await validateSceneNativeCorpus(samples, corpus, baselineRoot);
  assert.ok(result.errors.some((issue) => issue.code === "NativeBaselineHashMismatch"));

  const currentHash = await hashSceneResources(sceneDirectory);
  stale.sceneResourceHash = currentHash;
  await writeFile(path.join(baselineRoot, "3014351069", "baseline.json"), JSON.stringify(stale));
  result = await validateSceneNativeCorpus(samples, corpus, baselineRoot);
  assert.ok(result.errors.some((issue) => issue.code === "NativeBaselineRunMissing"));

  await writeScene(docRoot, "3566880847", "New sample");
  const expandedSamples = await discoverSceneSamples(docRoot);
  result = await validateSceneNativeCorpus(expandedSamples, corpus, baselineRoot);
  assert.ok(result.errors.some((issue) => issue.code === "CorpusSceneMissing" && issue.sceneId === "3566880847"));
});

test("baseline skeleton records the reproducibility contract and stays pending until explicit Native import", async (t) => {
  const docRoot = await tempDirectory(t);
  const baselineRoot = await tempDirectory(t);
  await writeScene(docRoot, "3014351069", "A");
  const corpus = await buildSceneNativeCorpus(await discoverSceneSamples(docRoot), baselineRoot);
  const baseline = buildNativeBaselineSkeleton(corpus.scenes[0], corpus.profiles[0]);

  assert.equal(baseline.captureState, "pending-native-capture");
  assert.equal(baseline.wallpaperEngine.version, null);
  assert.deepEqual(baseline.capture.resolution, [1280, 720]);
  assert.equal(baseline.capture.dpi, 1);
  assert.deepEqual(baseline.capture.recorder, {
    captureMode: "specified-window",
    realTimeZoom: "disabled",
    cursorRecording: "disabled",
  });
  assert.ok(baseline.capture.timepoints.length >= 4);
  assert.ok(baseline.capture.warmupFrames > 0);
  assert.deepEqual(baseline.inputs.userProperties, { intensity: 0.75, particles: true });
  assert.ok("wallClock" in baseline.inputs);
  assert.ok("mouseEvents" in baseline.inputs);
  assert.ok("audioFixture" in baseline.inputs);
  assert.match(baseline.inputs.audioFixture.sha256 ?? "", /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(baseline.nativeRuns, []);

  const serialized = JSON.parse(await readFile(path.join(docRoot, "3014351069", "project.json"), "utf8"));
  assert.equal(serialized.title, "A");
});
