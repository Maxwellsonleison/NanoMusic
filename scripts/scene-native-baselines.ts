import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const NATIVE_BASELINE_FORMAT_VERSION = 1;
export const DEFAULT_NATIVE_PROFILE = {
  id: "desktop-1280x720-high",
  resolution: [1280, 720] as [number, number],
  dpi: 1,
  quality: "high",
  colorFormat: "bgra8-srgb",
  warmupFrames: 120,
  timepoints: [0, 1, 5, 10],
  continuousCapture: { startSeconds: 0, durationSeconds: 10, fps: 60 },
  stochasticRuns: 3,
  recorder: {
    captureMode: "specified-window",
    realTimeZoom: "disabled",
    cursorRecording: "disabled",
  },
} as const;

export type SceneSample = {
  sceneId: string;
  title: string;
  directory: string;
  projectFile: string;
  userProperties: Record<string, unknown>;
};

export type NativeCorpusScene = {
  sceneId: string;
  title: string;
  sourceDirectory: string;
  sceneResourceHash: string;
  preparedResourceHash: string;
  hasNativeBaseline: boolean;
  baselineMetadata: string;
  defaultUserProperties: Record<string, unknown>;
};

export type NativeCorpus = {
  formatVersion: number;
  truthSource: "wallpaper-engine-native";
  generatedBy: string;
  profiles: Array<typeof DEFAULT_NATIVE_PROFILE>;
  scenes: NativeCorpusScene[];
};

export type NativeBaseline = {
  formatVersion: number;
  truthSource: "wallpaper-engine-native";
  sceneId: string;
  sceneResourceHash: string;
  captureState: "pending-native-capture" | "captured";
  wallpaperEngine: { version: string | null; executable: string | null };
  capture: {
    profile: string;
    resolution: [number, number];
    dpi: number;
    quality: string;
    colorFormat: string;
    warmupFrames: number;
    timepoints: number[];
    continuousCapture: { startSeconds: number; durationSeconds: number; fps: number };
    stochasticRuns: number;
    recorder: {
      captureMode: "specified-window";
      realTimeZoom: "disabled";
      cursorRecording: "disabled";
    };
  };
  environment: { gpu: string | null; driver: string | null };
  inputs: {
    userProperties: Record<string, unknown>;
    wallClock: string;
    mouseEvents: Array<{ timeSeconds: number; x: number; y: number }>;
    audioFixture: { id: string; sha256: string | null };
  };
  animationVariability: {
    random: "unknown" | "absent" | "present";
    eventDriven: "unknown" | "absent" | "present";
    evidence: string;
  };
  nativeRuns: Array<{
    runId: string;
    profile: string;
    capturedAt: string;
    trace: string;
    recorder: {
      application: string;
      version: string;
      captureMode: "specified-window";
      realTimeZoom: "disabled";
      cursorRecording: "disabled";
      sourceClientResolution: [number, number];
      outputResolution: [number, number];
    };
    frames: Array<{
      file: string;
      frameNumber: number;
      presentationTimestampSeconds: number;
      sceneTimeSeconds: number;
      sha256: string;
    }>;
  }>;
  renderDocEvidence: Array<{ frame: string; capture: string; notes: string }>;
};

export type NativeFrameTimingManifest = {
  formatVersion: 1;
  frames: Array<{ file: string; presentationTimestampSeconds: number }>;
};

export type NativeFrameTiming = {
  file: string;
  frameNumber: number;
  presentationTimestampSeconds: number;
  /** Capture-relative scene playback time. The first captured presentation
   * timestamp is t=0; this is not an invented frameNumber / nominalFps time. */
  sceneTimeSeconds: number;
};

const roundSeconds = (value: number) => Number(value.toFixed(6));

export function buildNativeFrameTimings(
  frameNames: readonly string[],
  manifest: NativeFrameTimingManifest,
): NativeFrameTiming[] {
  if (manifest.formatVersion !== 1 || !Array.isArray(manifest.frames)) throw new Error("timestamp manifest formatVersion must be 1");
  const byFile = new Map<string, number>();
  for (const entry of manifest.frames) {
    if (!entry || typeof entry.file !== "string" || !Number.isFinite(entry.presentationTimestampSeconds)
      || entry.presentationTimestampSeconds < 0 || byFile.has(entry.file)) {
      throw new Error("timestamp manifest must contain exactly one finite, non-negative entry for every frame");
    }
    byFile.set(entry.file, entry.presentationTimestampSeconds);
  }
  if (byFile.size !== frameNames.length || frameNames.some((name) => !byFile.has(name))) {
    throw new Error("timestamp manifest must contain exactly one entry for every frame and no extras");
  }
  const firstTimestamp = byFile.get(frameNames[0]);
  if (firstTimestamp === undefined) throw new Error("timestamp manifest must contain at least one frame");
  let previous = Number.NEGATIVE_INFINITY;
  return frameNames.map((file) => {
    const presentationTimestampSeconds = byFile.get(file)!;
    if (presentationTimestampSeconds < previous) throw new Error("presentation timestamps must be monotonic in frame order");
    previous = presentationTimestampSeconds;
    const match = file.match(/\d+/);
    if (!match) throw new Error(`frame filename has no frame number: ${file}`);
    return {
      file,
      frameNumber: Number(match[0]),
      presentationTimestampSeconds,
      sceneTimeSeconds: roundSeconds(presentationTimestampSeconds - firstTimestamp),
    };
  });
}

export function nativeVariabilityEvidence(capturedRuns: number, requestedRuns: number) {
  const captured = Math.max(0, Math.floor(capturedRuns));
  const requested = Math.max(1, Math.floor(requestedRuns));
  if (captured >= requested) return `classified from ${captured} controlled Native run${captured === 1 ? "" : "s"}`;
  const pending = requested - captured;
  return `classified from ${captured} controlled Native run${captured === 1 ? "" : "s"}; ${pending} additional stochastic run${pending === 1 ? "" : "s"} pending`;
}

export type CorpusIssue = {
  code: "CorpusSceneMissing" | "CorpusSceneUnexpected" | "CorpusResourceHashMismatch" | "PreparedResourceHashMismatch" | "NativeBaselineMetadataMissing" | "NativeBaselineMetadataInvalid" | "NativeBaselineHashMismatch" | "NativeBaselineRunMissing" | "NativeBaselineFrameMissing" | "NativeBaselineRecorderTransformInvalid";
  sceneId: string;
  message: string;
};

const toPosix = (value: string) => value.replaceAll("\\", "/");

async function readJson(file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

async function pathExists(file: string) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

export async function discoverSceneSamples(docRoot: string): Promise<SceneSample[]> {
  const entries = await readdir(docRoot, { withFileTypes: true });
  const samples: SceneSample[] = [];
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name, "en"))) {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) continue;
    const directory = path.join(docRoot, entry.name);
    const projectFile = path.join(directory, "project.json");
    if (!(await pathExists(projectFile))) continue;
    let project: Record<string, unknown>;
    try {
      project = await readJson(projectFile);
    } catch {
      continue;
    }
    if (String(project.type ?? "").toLowerCase() !== "scene") continue;
    const declaredFile = typeof project.file === "string" ? path.join(directory, project.file) : undefined;
    if (!(await pathExists(path.join(directory, "scene.pkg"))) && (!declaredFile || !(await pathExists(declaredFile)))) continue;
    const definitions = ((project.general as Record<string, unknown> | undefined)?.properties ?? {}) as Record<string, unknown>;
    const userProperties = Object.fromEntries(Object.entries(definitions)
      .sort(([left], [right]) => left.localeCompare(right, "en"))
      .flatMap(([name, definition]) => definition && typeof definition === "object" && "value" in definition
        ? [[name, (definition as Record<string, unknown>).value]]
        : []));
    samples.push({
      sceneId: entry.name,
      title: typeof project.title === "string" ? project.title : entry.name,
      directory,
      projectFile,
      userProperties,
    });
  }
  return samples;
}

async function listResourceFiles(root: string, current = root): Promise<string[]> {
  const entries = await readdir(current, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const absolute = path.join(current, entry.name);
    if (entry.isDirectory()) files.push(...await listResourceFiles(root, absolute));
    else if (entry.isFile()) files.push(absolute);
  }
  return files.sort((left, right) => toPosix(path.relative(root, left)).localeCompare(toPosix(path.relative(root, right)), "en"));
}

async function hashResourceFiles(sceneDirectory: string, files: readonly string[]): Promise<string> {
  const hash = createHash("sha256");
  for (const file of files) {
    const relative = toPosix(path.relative(sceneDirectory, file));
    const fileStat = await stat(file);
    hash.update("path\0");
    hash.update(relative, "utf8");
    hash.update("\0size\0");
    hash.update(String(fileStat.size), "utf8");
    hash.update("\0content\0");
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    hash.update("\0end\0");
  }
  return `sha256:${hash.digest("hex")}`;
}

/** Hashes the exact source payload Wallpaper Engine opens. Package-backed
 * samples deliberately exclude NanoMusic's extracted shader witnesses. */
export async function hashSceneResources(sceneDirectory: string): Promise<string> {
  const projectFile = path.join(sceneDirectory, "project.json");
  const packageFile = path.join(sceneDirectory, "scene.pkg");
  if (await pathExists(packageFile)) return hashResourceFiles(sceneDirectory, [projectFile, packageFile]);
  const project = await readJson(projectFile);
  const preview = typeof project.preview === "string" ? toPosix(project.preview).toLowerCase() : undefined;
  const files = (await listResourceFiles(sceneDirectory)).filter((file) => toPosix(path.relative(sceneDirectory, file)).toLowerCase() !== preview);
  return hashResourceFiles(sceneDirectory, files);
}

/** Hashes every local input/derived witness consumed by NanoMusic tooling. */
export async function hashPreparedSceneResources(sceneDirectory: string): Promise<string> {
  return hashResourceFiles(sceneDirectory, await listResourceFiles(sceneDirectory));
}

async function baselineHasFrameEvidence(baselineRoot: string, sceneId: string, baseline: NativeBaseline) {
  if (baseline.captureState !== "captured" || baseline.nativeRuns.length === 0) return false;
  for (const run of baseline.nativeRuns) {
    if (run.frames.length === 0) return false;
    const runDirectory = path.join(baselineRoot, sceneId, "native", run.profile, run.runId);
    if (!(await pathExists(path.join(runDirectory, run.trace)))) return false;
    for (const frame of run.frames) if (!(await pathExists(path.join(runDirectory, frame.file)))) return false;
  }
  return true;
}

export function nativeRunHasControlledRecorderGeometry(run: NativeBaseline["nativeRuns"][number]) {
  const recorder = run?.recorder;
  return recorder?.captureMode === "specified-window"
    && recorder.realTimeZoom === "disabled"
    && recorder.cursorRecording === "disabled"
    && Array.isArray(recorder.sourceClientResolution)
    && recorder.sourceClientResolution.length === 2
    && recorder.sourceClientResolution.every((value) => Number.isInteger(value) && value > 0)
    && Array.isArray(recorder.outputResolution)
    && recorder.outputResolution.length === 2
    && recorder.outputResolution.every((value) => Number.isInteger(value) && value > 0);
}

function baselineHasControlledRecorderGeometry(baseline: NativeBaseline) {
  return baseline.nativeRuns.length > 0 && baseline.nativeRuns.every(nativeRunHasControlledRecorderGeometry);
}

export async function buildSceneNativeCorpus(samples: readonly SceneSample[], baselineRoot: string): Promise<NativeCorpus> {
  const scenes: NativeCorpusScene[] = [];
  for (const sample of samples) {
    const sceneResourceHash = await hashSceneResources(sample.directory);
    const preparedResourceHash = await hashPreparedSceneResources(sample.directory);
    const metadataFile = path.join(baselineRoot, sample.sceneId, "baseline.json");
    let hasNativeBaseline = false;
    if (await pathExists(metadataFile)) {
      try {
        const baseline = await readJson(metadataFile) as NativeBaseline;
        hasNativeBaseline = baseline.sceneResourceHash === sceneResourceHash
          && baselineHasControlledRecorderGeometry(baseline)
          && await baselineHasFrameEvidence(baselineRoot, sample.sceneId, baseline);
      } catch {
        hasNativeBaseline = false;
      }
    }
    scenes.push({
      sceneId: sample.sceneId,
      title: sample.title,
      sourceDirectory: `doc/${sample.sceneId}`,
      sceneResourceHash,
      preparedResourceHash,
      hasNativeBaseline,
      baselineMetadata: `${sample.sceneId}/baseline.json`,
      defaultUserProperties: structuredClone(sample.userProperties),
    });
  }
  return {
    formatVersion: NATIVE_BASELINE_FORMAT_VERSION,
    truthSource: "wallpaper-engine-native",
    generatedBy: "npm run scene:native:sync",
    profiles: [{ ...DEFAULT_NATIVE_PROFILE, resolution: [...DEFAULT_NATIVE_PROFILE.resolution] }],
    scenes,
  };
}

export function buildNativeBaselineSkeleton(scene: NativeCorpusScene, profile = DEFAULT_NATIVE_PROFILE): NativeBaseline {
  return {
    formatVersion: NATIVE_BASELINE_FORMAT_VERSION,
    truthSource: "wallpaper-engine-native",
    sceneId: scene.sceneId,
    sceneResourceHash: scene.sceneResourceHash,
    captureState: "pending-native-capture",
    wallpaperEngine: { version: null, executable: null },
    capture: {
      profile: profile.id,
      resolution: [...profile.resolution],
      dpi: profile.dpi,
      quality: profile.quality,
      colorFormat: profile.colorFormat,
      warmupFrames: profile.warmupFrames,
      timepoints: [...profile.timepoints],
      continuousCapture: { ...profile.continuousCapture },
      stochasticRuns: profile.stochasticRuns,
      recorder: { ...profile.recorder },
    },
    environment: { gpu: null, driver: null },
    inputs: {
      userProperties: structuredClone(scene.defaultUserProperties),
      wallClock: "2024-01-01T12:00:00.000Z",
      mouseEvents: [{ timeSeconds: 0, x: 0.5, y: 0.5 }],
      audioFixture: {
        id: "silence-v1",
        sha256: `sha256:${createHash("sha256").update("nanomusic-scene-audio-fixture:silence-v1:64xfloat32-zero").digest("hex")}`,
      },
    },
    animationVariability: { random: "unknown", eventDriven: "unknown", evidence: "pending Native multi-run classification" },
    nativeRuns: [],
    renderDocEvidence: [],
  };
}

export async function validateSceneNativeCorpus(samples: readonly SceneSample[], corpus: NativeCorpus, baselineRoot: string) {
  const errors: CorpusIssue[] = [];
  const sampleById = new Map(samples.map((sample) => [sample.sceneId, sample]));
  const corpusById = new Map(corpus.scenes.map((scene) => [scene.sceneId, scene]));
  for (const sample of samples) {
    const entry = corpusById.get(sample.sceneId);
    if (!entry) {
      errors.push({ code: "CorpusSceneMissing", sceneId: sample.sceneId, message: "discovered Scene is absent from corpus.json" });
      continue;
    }
    const currentHash = await hashSceneResources(sample.directory);
    if (entry.sceneResourceHash !== currentHash) errors.push({ code: "CorpusResourceHashMismatch", sceneId: sample.sceneId, message: "corpus hash is stale" });
    const currentPreparedHash = await hashPreparedSceneResources(sample.directory);
    if (entry.preparedResourceHash !== currentPreparedHash) errors.push({ code: "PreparedResourceHashMismatch", sceneId: sample.sceneId, message: "NanoMusic prepared-resource hash is stale" });
    const metadataFile = path.join(baselineRoot, sample.sceneId, "baseline.json");
    if (!(await pathExists(metadataFile))) {
      errors.push({ code: "NativeBaselineMetadataMissing", sceneId: sample.sceneId, message: "baseline.json is missing" });
      continue;
    }
    let baseline: NativeBaseline;
    try {
      baseline = await readJson(metadataFile) as NativeBaseline;
      if (baseline.truthSource !== "wallpaper-engine-native" || !Array.isArray(baseline.nativeRuns)) throw new Error("invalid baseline contract");
    } catch (error) {
      errors.push({ code: "NativeBaselineMetadataInvalid", sceneId: sample.sceneId, message: error instanceof Error ? error.message : String(error) });
      continue;
    }
    if (baseline.sceneResourceHash !== currentHash) errors.push({ code: "NativeBaselineHashMismatch", sceneId: sample.sceneId, message: "Native evidence belongs to different scene content" });
    if (baseline.captureState !== "captured" || baseline.nativeRuns.length === 0) {
      errors.push({ code: "NativeBaselineRunMissing", sceneId: sample.sceneId, message: "explicit Wallpaper Engine Native capture has not been imported" });
      continue;
    }
    if (!baselineHasControlledRecorderGeometry(baseline)) {
      errors.push({
        code: "NativeBaselineRecorderTransformInvalid",
        sceneId: sample.sceneId,
        message: "Native evidence lacks proof that recorder real-time zoom and cursor burn-in were disabled, or lacks exact source/output dimensions",
      });
    }
    if (!(await baselineHasFrameEvidence(baselineRoot, sample.sceneId, baseline))) errors.push({ code: "NativeBaselineFrameMissing", sceneId: sample.sceneId, message: "a declared Native trace or frame file is missing" });
  }
  for (const scene of corpus.scenes) if (!sampleById.has(scene.sceneId)) errors.push({ code: "CorpusSceneUnexpected", sceneId: scene.sceneId, message: "corpus entry no longer has a local Scene sample" });
  return { ok: errors.length === 0, errors };
}

async function writeJson(file: string, value: unknown) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + "\n");
}

function argumentValue(args: string[], name: string) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function parseResolution(value: string | undefined): [number, number] | undefined {
  const match = value?.match(/^(\d+)x(\d+)$/i);
  if (!match) return undefined;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) return undefined;
  return [width, height];
}

async function syncCorpus(projectRoot: string) {
  const docRoot = path.join(projectRoot, "doc");
  const baselineRoot = path.join(projectRoot, "tests", "scene-native-baselines");
  const samples = await discoverSceneSamples(docRoot);
  const corpus = await buildSceneNativeCorpus(samples, baselineRoot);
  await writeJson(path.join(baselineRoot, "corpus.json"), corpus);
  for (const scene of corpus.scenes) {
    const directory = path.join(baselineRoot, scene.sceneId);
    const metadataFile = path.join(directory, "baseline.json");
    if (!(await pathExists(metadataFile))) {
      await writeJson(metadataFile, buildNativeBaselineSkeleton(scene, corpus.profiles[0]));
    } else {
      const existing = JSON.parse(await readFile(metadataFile, "utf8")) as NativeBaseline;
      if (existing.captureState === "pending-native-capture" && existing.nativeRuns.length === 0) {
        await writeJson(metadataFile, buildNativeBaselineSkeleton(scene, corpus.profiles[0]));
      }
    }
    const regionsFile = path.join(directory, "regions.json");
    if (!(await pathExists(regionsFile))) await writeJson(regionsFile, { formatVersion: 1, sceneId: scene.sceneId, regions: [] });
  }
  process.stdout.write(`Synced ${corpus.scenes.length} Scene samples to ${toPosix(path.relative(projectRoot, baselineRoot))}/corpus.json\n`);
}

async function checkCorpus(projectRoot: string) {
  const baselineRoot = path.join(projectRoot, "tests", "scene-native-baselines");
  const samples = await discoverSceneSamples(path.join(projectRoot, "doc"));
  const corpus = JSON.parse(await readFile(path.join(baselineRoot, "corpus.json"), "utf8")) as NativeCorpus;
  const result = await validateSceneNativeCorpus(samples, corpus, baselineRoot);
  for (const issue of result.errors) process.stderr.write(`${issue.code} ${issue.sceneId}: ${issue.message}\n`);
  process.stdout.write(`${samples.length} discovered, ${corpus.scenes.filter((scene) => scene.hasNativeBaseline).length} with current Native evidence\n`);
  if (!result.ok) process.exitCode = 1;
}

async function recordNative(projectRoot: string, args: string[]) {
  const sceneId = argumentValue(args, "--scene-id");
  const framesDirectory = argumentValue(args, "--frames-dir");
  const timestampsFile = argumentValue(args, "--timestamps-file");
  const wallpaperVersion = argumentValue(args, "--wallpaper-version");
  const gpu = argumentValue(args, "--gpu");
  const driver = argumentValue(args, "--driver");
  const random = argumentValue(args, "--random");
  const eventDriven = argumentValue(args, "--event-driven");
  const recorderApplication = argumentValue(args, "--recorder-application");
  const recorderVersion = argumentValue(args, "--recorder-version");
  const recorderZoom = argumentValue(args, "--recorder-zoom");
  const recorderCursor = argumentValue(args, "--recorder-cursor");
  const sourceClientResolution = parseResolution(argumentValue(args, "--source-client-resolution"));
  const replaceExistingRuns = args.includes("--replace-existing-runs");
  if (!sceneId || !/^\d+$/.test(sceneId) || !framesDirectory || !timestampsFile || !wallpaperVersion || !gpu || !driver
    || !["present", "absent"].includes(random ?? "") || !["present", "absent"].includes(eventDriven ?? "")
    || !recorderApplication || !recorderVersion || recorderZoom !== "disabled" || recorderCursor !== "disabled" || !sourceClientResolution) {
    throw new Error("record-native requires scene/frame/environment arguments plus --recorder-application, --recorder-version, --recorder-zoom disabled, --recorder-cursor disabled, and --source-client-resolution WIDTHxHEIGHT");
  }
  const baselineRoot = path.join(projectRoot, "tests", "scene-native-baselines");
  const corpus = JSON.parse(await readFile(path.join(baselineRoot, "corpus.json"), "utf8")) as NativeCorpus;
  const scene = corpus.scenes.find((entry) => entry.sceneId === sceneId);
  if (!scene) throw new Error(`scene ${sceneId} is not in corpus.json; run sync first`);
  const metadataFile = path.join(baselineRoot, sceneId, "baseline.json");
  const baseline = JSON.parse(await readFile(metadataFile, "utf8")) as NativeBaseline;
  if (baseline.sceneResourceHash !== scene.sceneResourceHash) throw new Error("baseline metadata hash is stale; resolve the scene change before importing Native evidence");
  const frameNames = (await readdir(path.resolve(framesDirectory)))
    .filter((file) => /^frame_\d+\.png$/i.test(file))
    .sort((left, right) => Number(left.match(/\d+/)?.[0]) - Number(right.match(/\d+/)?.[0]));
  if (frameNames.length === 0) throw new Error("frames directory contains no frame_*.png files");
  const timingManifest = JSON.parse(await readFile(path.resolve(timestampsFile), "utf8")) as NativeFrameTimingManifest;
  const frameTimings = buildNativeFrameTimings(frameNames, timingManifest);
  const runId = argumentValue(args, "--run-id") ?? new Date().toISOString().replace(/[:.]/g, "-");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(runId)) throw new Error("run-id must contain only letters, digits, dot, underscore, or dash");
  const profile = baseline.capture.profile;
  if (baseline.nativeRuns.some((run) => run.profile === profile && run.runId === runId)) {
    throw new Error(`Native run already exists: ${sceneId}/${profile}/${runId}`);
  }
  const destination = path.join(baselineRoot, sceneId, "native", profile, runId);
  await mkdir(destination, { recursive: true });
  const frames: NativeBaseline["nativeRuns"][number]["frames"] = [];
  let earliestFrameMilliseconds = Number.POSITIVE_INFINITY;
  for (const timing of frameTimings) {
    const name = timing.file;
    const source = path.join(path.resolve(framesDirectory), name);
    earliestFrameMilliseconds = Math.min(earliestFrameMilliseconds, (await stat(source)).mtimeMs);
    const target = path.join(destination, name);
    await copyFile(source, target);
    const digest = createHash("sha256").update(await readFile(target)).digest("hex");
    frames.push({ ...timing, sha256: `sha256:${digest}` });
  }
  await copyFile(path.resolve(timestampsFile), path.join(destination, "timestamps.json"));
  const capturedAt = argumentValue(args, "--captured-at") ?? new Date(earliestFrameMilliseconds).toISOString();
  baseline.inputs.wallClock = argumentValue(args, "--wall-clock") ?? capturedAt;
  const recorder: NativeBaseline["nativeRuns"][number]["recorder"] = {
    application: recorderApplication,
    version: recorderVersion,
    captureMode: "specified-window",
    realTimeZoom: "disabled",
    cursorRecording: "disabled",
    sourceClientResolution,
    outputResolution: [...baseline.capture.resolution],
  };
  const trace = {
    formatVersion: 1,
    truthSource: "wallpaper-engine-native",
    sceneId,
    sceneResourceHash: baseline.sceneResourceHash,
    runId,
    profile,
    capturedAt,
    capture: baseline.capture,
    inputs: baseline.inputs,
    environment: { wallpaperEngineVersion: wallpaperVersion, gpu, driver },
    recorder,
    sourceTiming: {
      mode: "presentation-timestamps",
      manifest: "timestamps.json",
      origin: "first-captured-frame",
      nominalFps: baseline.capture.continuousCapture.fps,
    },
    frames,
  };
  await writeJson(path.join(destination, "trace.json"), trace);
  baseline.captureState = "captured";
  baseline.wallpaperEngine = { version: wallpaperVersion, executable: argumentValue(args, "--wallpaper-executable") ?? null };
  baseline.environment = { gpu, driver };
  baseline.animationVariability = {
    random: random as "present" | "absent",
    eventDriven: eventDriven as "present" | "absent",
    evidence: nativeVariabilityEvidence(
      baseline.nativeRuns.filter((run) => run.profile === profile).length + 1,
      baseline.capture.stochasticRuns,
    ),
  };
  const importedRun = { runId, profile, capturedAt, trace: "trace.json", recorder, frames };
  const replacedRuns = replaceExistingRuns ? [...baseline.nativeRuns] : [];
  if (replaceExistingRuns) baseline.nativeRuns = [importedRun];
  else baseline.nativeRuns.push(importedRun);
  await writeJson(metadataFile, baseline);
  const rebuilt = await buildSceneNativeCorpus(await discoverSceneSamples(path.join(projectRoot, "doc")), baselineRoot);
  await writeJson(path.join(baselineRoot, "corpus.json"), rebuilt);
  for (const replacedRun of replacedRuns) {
    if (replacedRun.profile === profile && replacedRun.runId === runId) continue;
    const replacedDirectory = path.join(baselineRoot, sceneId, "native", replacedRun.profile, replacedRun.runId);
    await rm(replacedDirectory, { recursive: true, force: true });
  }
  process.stdout.write(`Imported ${frames.length} Native frames for ${sceneId}/${profile}/${runId}\n`);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0] ?? "check";
  const projectRoot = path.resolve(argumentValue(args, "--project-root") ?? process.cwd());
  if (command === "sync") await syncCorpus(projectRoot);
  else if (command === "check") await checkCorpus(projectRoot);
  else if (command === "record-native") await recordNative(projectRoot, args);
  else if (command === "graph-plan") {
    const corpusFile = path.join(projectRoot, "tests", "scene-native-baselines", "corpus.json");
    const corpus = JSON.parse(await readFile(corpusFile, "utf8")) as NativeCorpus;
    const directories = corpus.scenes.map((scene) => path.resolve(projectRoot, scene.sourceDirectory).replaceAll("\\", "/"));
    process.stdout.write(`__nanomusicRunAcceptance(${JSON.stringify(directories)}, { timePoints: ${JSON.stringify(corpus.profiles[0].timepoints)} })\n`);
  } else throw new Error(`unknown command: ${command}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
