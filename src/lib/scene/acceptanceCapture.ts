import type { RenderGraphIR } from "./sceneRenderGraph.ts";
import { getMacVisualPolicy, setMacVisualPolicy } from "../macVisualPolicy.ts";
import { invoke } from "@tauri-apps/api/core";
import { runtimePlatform } from "../platform.ts";

import { listExternalVisualResources, prepareSceneWallpaper, sceneCacheFileUrl, visualFileUrl } from "../visualLibrary.ts";
import type { PreparedSceneWallpaper } from "../visualLibrary.ts";
import { parseSceneIr, summarizeParticleCapabilities } from "./sceneIr.ts";
import { compileRenderGraph } from "./sceneRenderGraph.ts";
import { genericImageLightingProfile } from "./sceneGraphBackend.ts";
import { captureWallClockDate, captureWallClockEpochForScene, DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS } from "./sceneCaptureClock.ts";
import { SceneRuntime } from "./sceneRuntime.ts";
import { sceneArtifactPathKeys } from "./sceneRuntime.ts";
import type { PuppetPlaybackMode, TextureArtifact } from "./sceneRuntime.ts";
import { readNativeMaterialShaderWitnesses } from "./sceneNativeMaterialWitness.ts";
import { findSceneLightingCandidates } from "./sceneLightingCandidate.ts";
import { isScenePackageFontPath } from "./sceneScriptCompatibility.ts";
import { constantSceneAudioFrame, musicSceneAudioFrame } from "./sceneAudioBridge.ts";
import { probeSceneMusicPlayback } from "./sceneLivePlaybackProbe.ts";

/**
 * B3a acceptance capture (see doc/WallpaperEngine_Scene_B3a_Acceptance.md).
 * Renders every requested scene with both backends on an offscreen canvas and
 * writes PNG + JSON artifacts to `tests/.scene-acceptance/<scene-id>/` via the
 * `write_acceptance_artifact` Tauri command, so the review agent only has to
 * read a local directory. Trigger from the dev console with
 * `__nanomusicRunAcceptance()`.
 */

export type AcceptanceCaptureResult = {
  sceneId: string;
  directory: string;
  title?: string;
  status: "captured" | "failed";
  backendAccepted?: boolean;
  visualAccepted?: boolean;
  compatibilityStatus?: SceneCompatibilityStatus;
  compatibilityReasons?: string[];
  files?: string[];
  report?: Record<string, unknown>;
  error?: string;
};

export type SceneCompatibilityStatus = "pass" | "bounded-degradation" | "unsupported" | "capture-failed";

export function classifySceneCompatibility(input: {
  backendAccepted: boolean;
  primaryLayerUnavailable?: boolean;
  visual: { pass: boolean; classifications: SceneVisualHealth["classification"][] };
  effectFailureCount?: number;
  resourceFailureCount?: number;
  unsupportedPassCount?: number;
  unimplementedKindCount?: number;
  unresolvedDiagnosticCount?: number;
  criticalCoverage?: number;
}): { status: Exclude<SceneCompatibilityStatus, "capture-failed">; reasons: string[] } {
  const reasons: string[] = [];
  if (!input.backendAccepted) reasons.push("backend-rejected");
  if (input.primaryLayerUnavailable) reasons.push("primary-layer-unavailable");
  if (!input.visual.pass) reasons.push(...input.visual.classifications.map((classification) => `visual-health:${classification}`));
  if ((input.effectFailureCount ?? 0) > 0) reasons.push(`effect-failures:${input.effectFailureCount}`);
  if ((input.resourceFailureCount ?? 0) > 0) reasons.push(`resource-failures:${input.resourceFailureCount}`);
  if ((input.unsupportedPassCount ?? 0) > 0) reasons.push(`unsupported-passes:${input.unsupportedPassCount}`);
  if ((input.unimplementedKindCount ?? 0) > 0) reasons.push(`unimplemented-kinds:${input.unimplementedKindCount}`);
  if ((input.unresolvedDiagnosticCount ?? 0) > 0) reasons.push(`unresolved-diagnostics:${input.unresolvedDiagnosticCount}`);
  if (typeof input.criticalCoverage === "number" && input.criticalCoverage < 1) reasons.push(`critical-coverage:${input.criticalCoverage}`);
  if (!input.backendAccepted || !input.visual.pass || input.primaryLayerUnavailable) return { status: "unsupported", reasons };
  return { status: reasons.length > 0 ? "bounded-degradation" : "pass", reasons };
}

type CompatibilityDiagnostic = { code?: string; severity?: string; nodeId?: string; message?: string };

/**
 * Runtime health only proves that a frame was produced.  A warning which says
 * an authored path was isolated, approximated by a fallback, or hit a safety
 * limit remains a compatibility debt until a controlled Native comparison
 * proves that the whole Scene still clears the visual threshold.
 */
export function unresolvedCompatibilityDiagnostics(diagnostics: readonly CompatibilityDiagnostic[]) {
  return diagnostics.filter((diagnostic) => {
    const code = diagnostic.code ?? "";
    if (!code || diagnostic.severity === "info") return false;
    // This decoder path preserves the source R-channel contract and is
    // validated by alpha-grid evidence; its historical name contains
    // "Fallback" even though no authored capability is discarded.
    if (code === "ParticleTextureChannelFallback") return false;
    return /(?:Failed|Unsupported|Limit|Fallback|Isolated|Degraded|Missing|Approximated|Deferred|Rejected)$/.test(code);
  });
}

const CAPTURE_WIDTH = 1280;
const CAPTURE_HEIGHT = 720;
const LEGACY_SETTLE_MS = 600;
const GRAPH_SETTLE_MS = 300;

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * Captures console.error/warn output during a capture run into the artifact
 * directory (THREE.WebGLProgram shader logs included), so desktop review no
 * longer depends on hand-copied console text.
 */
type ConsoleCapture = { lines: string[]; restore(): void };

function installConsoleCapture(onLine?: () => void): ConsoleCapture {
  const lines: string[] = [];
  const format = (args: unknown[]) => args.map((arg) => {
    if (arg instanceof Error) return `${arg.message}\n${arg.stack ?? ""}`;
    if (typeof arg === "object" && arg !== null) {
      try { return JSON.stringify(arg); } catch { return String(arg); }
    }
    return String(arg);
  }).join(" ");
  const originalError = console.error;
  const originalWarn = console.warn;
  const push = (line: string) => {
    if (lines.length < 4000) lines.push(line);
    onLine?.();
  };
  console.error = (...args: unknown[]) => {
    push(`[error] ${format(args)}`);
    originalError.apply(console, args);
  };
  console.warn = (...args: unknown[]) => {
    push(`[warn] ${format(args)}`);
    originalWarn.apply(console, args);
  };
  return {
    lines,
    restore() {
      console.error = originalError;
      console.warn = originalWarn;
    },
  };
}

async function saveArtifact(sceneId: string, fileName: string, bytes: Uint8Array): Promise<string> {
  return invoke<string>("write_acceptance_artifact", { sceneId, fileName, contents: Array.from(bytes) });
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** RGBA render-target pixels (bottom-up) -> PNG bytes via a scratch 2D canvas. */
function pixelsToPng(pixels: Uint8Array, width: number, height: number): Uint8Array {
  // Large targets (scene:color at design size) are downscaled so a full-scene
  // dump stays fast and small enough to complete in one capture run.
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d")!;
  const source = document.createElement("canvas");
  source.width = width;
  source.height = height;
  const sourceContext = source.getContext("2d")!;
  const image = sourceContext.createImageData(width, height);
  const rowBytes = width * 4;
  for (let row = 0; row < height; row += 1) {
    image.data.set(pixels.subarray((height - 1 - row) * rowBytes, (height - row) * rowBytes), row * rowBytes);
  }
  sourceContext.putImageData(image, 0, 0);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return dataUrlToBytes(canvas.toDataURL("image/png"));
}

/** Canvas ImageData is already top-down, unlike WebGL render-target readback. */
function canvasPixelsToPng(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  const image = context.createImageData(width, height);
  image.data.set(pixels);
  context.putImageData(image, 0, 0);
  return dataUrlToBytes(canvas.toDataURL("image/png"));
}

function buildArtifacts(prepared: PreparedSceneWallpaper, includeModelJson = false): Map<string, TextureArtifact> {
  const artifacts = new Map<string, TextureArtifact>();
  const register = (path: string, artifact: TextureArtifact) => {
    for (const key of sceneArtifactPathKeys(path)) artifacts.set(key, artifact);
  };
  for (const asset of prepared.manifest.assets) {
    if (!asset.texture) {
      // Fonts are ordinary package assets, not texture descriptors.  Keep
      // them in the same artifact table as media/model files so Canvas
      // FontFace can load the exact archived file during acceptance.
      const supportedMedia = /\.(?:mp3|ogg|wav|m4a|aac|flac|mdl)$/i.test(asset.path);
      const loadablePackageFont = isScenePackageFontPath(asset.path) && asset.fontWebCompatible !== false;
      if (supportedMedia || loadablePackageFont || (includeModelJson && asset.kind === "json")) {
        const url = sceneCacheFileUrl(prepared.rootDir, asset.resolvedPath ?? asset.path);
        if (url) register(asset.path, { id: asset.path, url, colorSpace: "linear" });
      }
      continue;
    }
    const rawR = asset.debugPreviews.find((candidate) => /(?:^|[\\/])r\.png$/i.test(candidate));
    const rawG = asset.debugPreviews.find((candidate) => /(?:^|[\\/])g\.png$/i.test(candidate));
    const display = asset.debugPreviews.find((candidate) => /(?:display\.png|embedded\.(?:png|jpe?g|gif))$/i.test(candidate));
    // Particle sprites are often authored as an R-only alpha atlas.  The
    // decoder may still emit display.png for inspection, but that does not
    // turn an R-only texture into an RGBA colour sprite: sampling the preview
    // as opaque RGB produces a matrix of square particles.  Keep the source
    // channel contract and use R as the particle alpha mask whenever the
    // manifest declares it.  This is intentionally driven by texture
    // metadata, never by an individual preset or scene name.
    const channelFallback = asset.texture.channelLayout === "r" || (!display && rawR !== undefined);
    const video = asset.texture.embeddedMime === "video/mp4"
      ? asset.debugPreviews.find((path) => /(?:embedded\.mp4|(?:wk-hevc-v1|avc-size-v1)-[a-f0-9]+\.(?:mov|mp4))$/i.test(path)) : undefined;
    const preview = video ?? (channelFallback ? (rawR ?? display) : (display ?? rawR));
    if (!preview) continue;
    const url = sceneCacheFileUrl(prepared.rootDir, preview);
    const channelUrl = rawR ? sceneCacheFileUrl(prepared.rootDir, rawR) : undefined;
    const channelGUrl = rawG ? sceneCacheFileUrl(prepared.rootDir, rawG) : undefined;
    if (url) register(asset.path, {
      id: asset.path,
      url,
      channelUrl,
      channelGUrl,
      channelLayout: asset.texture.channelLayout,
      textureFormat: typeof asset.texture.format === "string" ? asset.texture.format : undefined,
      mediaKind: video ? "video" : undefined,
      channelFallback,
      colorSpace: asset.texture.colorSpace,
    });
  }
  for (const material of prepared.manifest.dependencies.materials) {
    for (const shader of material.shaders) {
      if (shader.source !== "package" && !(shader.source === "external" && shader.resolvedPath)) continue;
      const url = sceneCacheFileUrl(prepared.rootDir, shader.resolvedPath ?? shader.path);
      if (url) {
        const artifact = { id: shader.path, url, colorSpace: "linear" };
        register(shader.path, artifact);
        if (shader.resolvedPath) register(shader.resolvedPath, artifact);
      }
    }
  }
  return artifacts;
}

function summarizeGraph(graph: ReturnType<typeof compileRenderGraph>) {
  const kindCounts: Record<string, number> = {};
  for (const pass of graph.passes) kindCounts[pass.kind] = (kindCounts[pass.kind] ?? 0) + 1;
  return {
    passes: graph.passes.length,
    resources: graph.resources.length,
    kindCounts,
    colorConversions: graph.passes.filter((pass) => pass.kind === "color-convert").map((pass) => ({
      id: pass.id,
      input: pass.inputs[0],
      output: pass.output,
      from: (pass.constants.from as unknown) ?? undefined,
      to: (pass.constants.to as unknown) ?? undefined,
    })),
    unsupportedPasses: graph.passes.filter((pass) => !pass.supported).map((pass) => ({ id: pass.id, kind: pass.kind, source: pass.sourceEffectPath ?? pass.sourceMaterialPath })),
    diagnostics: graph.diagnostics.map((diagnostic) => `${diagnostic.severity}:${diagnostic.code}:${diagnostic.nodeId ?? ""}`),
  };
}

function summarizeEvents(events: { passId: string; executed: boolean; reason?: string }[] | undefined) {
  if (!events) return undefined;
  const summary: Record<string, number> = { executed: 0 };
  for (const event of events) {
    if (event.executed) summary.executed += 1;
    else summary[event.reason ?? "skipped"] = (summary[event.reason ?? "skipped"] ?? 0) + 1;
  }
  return summary;
}

/**
 * Keep resource-resolution failures individually inspectable. A count alone
 * cannot distinguish a broken producer link from a missing external texture,
 * and previously forced a second capture just to discover the affected pass.
 */
function resourceAvailabilityFailures(events: {
  passId: string;
  nodeId?: string;
  executed: boolean;
  reason?: string;
  inputResourceIds?: string[];
  outputResourceId?: string;
}[] | undefined) {
  return (events ?? [])
    .filter((event) => event.reason === "input-unavailable" || event.reason === "output-unavailable")
    .map((event) => ({
      passId: event.passId,
      nodeId: event.nodeId,
      reason: event.reason,
      inputs: event.inputResourceIds ?? [],
      output: event.outputResourceId,
    }));
}

export type AcceptanceVariant = {
  suffix: string;
  properties: Record<string, unknown>;
  /** Acceptance-only isolation of Puppet MDLA pose vs TEXS atlas playback. */
  puppetPlaybackMode?: PuppetPlaybackMode;
};
export type AcceptanceOptions = {
  /** Explicit player-owned artwork fixture; never a package script URL. */
  mediaArtworkPath?: string;
  mediaFixture?: { title?: string; artist?: string; playing?: boolean };
  statePrerollFrames?: number;
  /** Exercise playback and ResizeObserver-like updates while assets prepare. */
  liveStartup?: boolean;
  /** Acceptance-only real decoder playback; no fixed-time seeks/readbacks. */
  liveVideoSeconds?: number;
  /** Opt-in real music/FFT comparison, scoped to this diagnostic runtime. */
  liveMusicPath?: string;
  profileLive?: boolean;
  checkAliasEquivalence?: boolean;
  diagnoseAliases?: boolean;
  /** Diagnose whether GPU readbacks conceal an interactive draw-state bug. */
  checkProbeIndependence?: boolean;
  dumpPasses?: boolean;
  dumpNodeIds?: string[];
  /**
   * Optional graph resource prefixes for focused target exports. This is
   * useful for inspecting every SceneColor boundary without also exporting
   * every intermediate texture belonging to every node.
   */
  dumpResourcePrefixes?: string[];
  /**
   * Fixed scene times whose intermediate targets should be exported when
   * `dumpPasses` is enabled. Defaults to t=0 to retain the compact diagnostic
   * behaviour used by existing acceptance commands.
   */
  dumpPassTimes?: number[];
  variants?: AcceptanceVariant[];
  /** Optional deterministic scene times. t=0 is always retained for reset verification. */
  timePoints?: number[];
  /**
   * Normal captures leave this unset (`full`).  Targeted diagnostics can hold
   * either the MDLA pose or TEXS atlas at its reference frame without adding
   * a renderer fallback or mutating the authored scene.
   */
  puppetPlaybackMode?: PuppetPlaybackMode;
  /**
   * Optional deterministic spectrum for exercising audio-reactive layers.
   * Omit it for the normal silent/static acceptance baseline.
   */
  audioFixture?: { level?: number; profile?: "flat" | "music" | "wav"; spectrum?: number[]; source?: string };
  /** Deterministic normalized cursor position copied from a Native witness.
   * Omit it to retain the normal no-pointer acceptance baseline. */
  pointerFixture?: readonly [number, number];
  /** Host-provided Wallpaper Engine property values used to replay a Native
   * capture. This is intentionally global to one capture invocation: callers
   * must start a separate run when Native inputs differ between scenes. */
  userPropertyOverrides?: Record<string, unknown>;
  /** Civil-clock epochs copied from the selected Native run. Civil time at
   * the first retained frame remains t=0 even when simulation was warmed. */
  wallClockBySceneId?: Record<string, string | number>;
  /** Native playback frames discarded before the first retained frame. */
  warmupFrames?: number;
  /** Per-scene simulation pre-roll; stochastic/event-driven corpus entries
   * may set zero because recorder warmup does not define their phase. */
  warmupFramesBySceneId?: Record<string, number>;
  /** Capture cadence used to convert warmupFrames into simulation time. */
  captureFps?: number;
};

export function acceptanceWarmupSeconds(options?: Pick<AcceptanceOptions, "warmupFrames" | "captureFps">) {
  const frames = Number.isFinite(options?.warmupFrames) ? Math.max(0, Number(options?.warmupFrames)) : 0;
  const fps = Number.isFinite(options?.captureFps) ? Math.max(0, Number(options?.captureFps)) : 0;
  return fps > 0 ? frames / fps : 0;
}

export function acceptanceWarmupSecondsForScene(
  sceneId: string,
  options?: Pick<AcceptanceOptions, "warmupFrames" | "warmupFramesBySceneId" | "captureFps">,
) {
  const sceneFrames = options?.warmupFramesBySceneId?.[sceneId];
  return acceptanceWarmupSeconds({
    warmupFrames: Number.isFinite(sceneFrames) ? sceneFrames : options?.warmupFrames,
    captureFps: options?.captureFps,
  });
}

/**
 * Returns the deterministic frame times needed to rebuild a short temporal
 * effect history without moving the requested capture time. Wallpaper Engine
 * runs `unique` framebuffer effects continuously; rendering only the final
 * absolute time leaves those resources in their bootstrap state and is not a
 * representative Native comparison.
 */
export function deterministicHistoryFrameTimes(
  targetSeconds: number,
  historyFrames: number,
  framesPerSecond = 60,
): number[] {
  const target = Number.isFinite(targetSeconds) ? Math.max(0, targetSeconds) : 0;
  const frameCount = Number.isFinite(historyFrames) ? Math.max(0, Math.floor(historyFrames)) : 0;
  const fps = Number.isFinite(framesPerSecond) ? Math.max(0, framesPerSecond) : 0;
  if (target === 0 || frameCount === 0 || fps === 0) return [target];
  const start = Math.max(0, target - frameCount / fps);
  const count = Math.min(frameCount, Math.max(1, Math.ceil((target - start) * fps)));
  return Array.from({ length: count }, (_, index) => start + ((target - start) * (index + 1)) / count);
}

async function renderAtTimeWithHistory(runtime: SceneRuntime, targetSeconds: number, historyFrames: number) {
  for (const time of deterministicHistoryFrameTimes(targetSeconds, historyFrames)) await runtime.renderAtTimeAsync(time);
}

/** Exercise actual GPU feedback with a reproducible moving-pointer input. */
async function captureFeedbackProbe(runtime: SceneRuntime, canvas: HTMLCanvasElement, graph: RenderGraphIR, sceneId: string, files: string[]) {
  const resources = graph.resources.filter((resource) => resource.persistenceKey && resource.historyInitial === "transparent");
  if (!resources.length) return undefined;
  const prefixes = [...new Set(resources.map((resource) => resource.id.replace(/:v\d+$/, ":v")))];
  runtime.setPlaying(false);
  runtime.setRenderBackend("resource-graph");
  runtime.resetSimulationState();
  runtime.setPointerMotionForTest(0.35, 0.5);
  runtime.setGraphPassDumpRecording(true, prefixes);
  await runtime.renderAtTimeAsync(0);
  const readState = () => runtime.dumpGraphPassTargets().filter((dump) => prefixes.some((prefix) => dump.resourceId.startsWith(prefix)))
    .map((dump) => ({ resourceId: dump.resourceId, width: dump.width, height: dump.height,
      nonzeroBytes: dump.pixels.reduce((count, value) => count + Number(value !== 0), 0),
      sum: dump.pixels.reduce((sum, value) => sum + value, 0) }));
  const neutral = readState();
  for (let frame = 1; frame <= 24; frame++) {
    runtime.setPointerMotionForTest(0.35 + frame / 80, 0.5 + 0.05 * Math.sin(frame / 6));
    await runtime.renderAtTimeAsync(frame / 60);
  }
  const forced = readState();
  const first = runtime.dumpFinalCompositeTarget();
  const image = dataUrlToBytes(canvas.toDataURL("image/png"));
  files.push(await saveArtifact(sceneId, "feedback_pointer-movement_graph.png", image));
  await runtime.renderAtTimeAsync(24 / 60);
  const repeated = await compareRepeatability(image, dataUrlToBytes(canvas.toDataURL("image/png")), first, runtime.dumpFinalCompositeTarget());
  runtime.resize(CAPTURE_WIDTH + 32, CAPTURE_HEIGHT + 18);
  await runtime.renderAtTimeAsync(24 / 60);
  const resized = readState();
  const resizePreservedHistory = JSON.stringify(forced) === JSON.stringify(resized);
  runtime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT);
  for (let frame = 25; frame <= 120; frame++) await runtime.renderAtTimeAsync(frame / 60);
  const settled = readState();
  const result = {
    input: { fps: 60, movingFrames: 24, restingFrames: 96 },
    targets: resources.map(({ id, width, height, persistenceKey }) => ({ id, width, height, persistenceKey })),
    neutral, forced, settled, repeated, resizePreservedHistory,
    pass: neutral.length > 0 && neutral.every(({ nonzeroBytes }) => nonzeroBytes === 0)
      && forced.some(({ nonzeroBytes }) => nonzeroBytes > 0) && repeated.pass === true && resizePreservedHistory,
  };
  files.push(await saveArtifact(sceneId, "feedback_probe.json", new TextEncoder().encode(JSON.stringify(result, null, 2))));
  runtime.setGraphPassDumpRecording(false);
  runtime.setPointerForTest();
  runtime.resetSimulationState();
  return result;
}

function applyAcceptanceAudioFixture(runtime: SceneRuntime, fixture: AcceptanceOptions["audioFixture"]) {
  if (!fixture) return undefined;
  const level = Math.min(1, Math.max(0, Number.isFinite(fixture.level) ? Number(fixture.level) : 0.5));
  if (fixture.profile === "wav" && Array.isArray(fixture.spectrum) && fixture.spectrum.length > 0) {
    const left = Float32Array.from(fixture.spectrum, (value) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0)));
    const average = (start: number, end: number) => {
      let total = 0;
      const boundedEnd = Math.min(end, left.length);
      for (let index = start; index < boundedEnd; index += 1) total += left[index] ?? 0;
      return total / Math.max(1, boundedEnd - start);
    };
    const bass = average(0, 9);
    const lowMid = average(9, 20);
    const mid = average(20, 36);
    const highMid = average(36, 52);
    const treble = average(52, 64);
    const frame = { left, right: left.slice(), bass, lowMid, mid, highMid, treble, energy: Math.min(1, bass * 0.34 + lowMid * 0.24 + mid * 0.2 + highMid * 0.13 + treble * 0.09), beat: 0 };
    runtime.setAudioProvider(() => frame);
    return { kind: "wav-spectrum", level, source: fixture.source, bands: left.length };
  }
  const profile = fixture.profile === "music" ? "music" : "flat";
  const frame = profile === "music" ? musicSceneAudioFrame(level) : constantSceneAudioFrame(level);
  runtime.setAudioProvider(() => frame);
  return { kind: profile === "music" ? "music-spectrum" : "constant-spectrum", level };
}

/**
 * LightingV1 is deliberately captured outside the normal B3 acceptance set.
 * It creates a second, offscreen runtime with the genericimage2 PBR candidate
 * requested. A native shader-reflection witness is still required before that
 * candidate may execute, so `batch1_*` remains the safe compatibility record.
 */
export async function runLightingV1Probe(
  directory: string,
  onProgress: (message: string) => void = (message) => console.info(`[lighting-v1] ${message}`),
): Promise<AcceptanceCaptureResult> {
  const sceneId = directory.replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? directory;
  const files: string[] = [];
  const prepared = await prepareSceneWallpaper(directory);
  const ir = parseSceneIr(prepared.scene, prepared.manifest, prepared.particlePresets, prepared.projectProperties);
  const graph = compileRenderGraph(ir, prepared.manifest);
  // Only this explicitly opt-in probe reads the recorded native ABI witnesses.
  // Regular acceptance and interactive playback remain unlit by default.
  const nativeMaterialShaderWitnesses = readNativeMaterialShaderWitnesses();
  const canvas = document.createElement("canvas");
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;
  const runtime = new SceneRuntime(canvas, {
    enableParticles: true,
    renderBackend: "legacy-node-pipeline",
    pixelRatio: 1,
    experimentalGenericImageLightingPbr: true,
    nativeMaterialShaderWitnesses,
    experimentalGenericImageLightingPbrMode: "full",
  });
  const diagnosticVariants: Array<Record<string, unknown>> = [];
  const captureDiagnosticAxis = async (mode: "flat-normal" | "ambient-only", fileName: string) => {
    const diagnosticCanvas = document.createElement("canvas");
    diagnosticCanvas.width = CAPTURE_WIDTH;
    diagnosticCanvas.height = CAPTURE_HEIGHT;
    const diagnosticRuntime = new SceneRuntime(diagnosticCanvas, {
      enableParticles: true,
      renderBackend: "resource-graph",
      pixelRatio: 1,
      experimentalGenericImageLightingPbr: true,
      nativeMaterialShaderWitnesses,
      experimentalGenericImageLightingPbrMode: mode,
    });
    try {
      diagnosticRuntime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT);
      diagnosticRuntime.setCaptureWallClockEpoch(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
      const diagnosticLoad = await diagnosticRuntime.load(ir, buildArtifacts(prepared), graph, prepared.gpuMemory);
      diagnosticRuntime.setPlaying(false);
      diagnosticRuntime.resetSimulationState();
      const accepted = diagnosticRuntime.setRenderBackend("resource-graph");
      diagnosticRuntime.setGraphPassProbeRecording(true);
      diagnosticRuntime.renderAtTime(0);
      files.push(await saveArtifact(sceneId, fileName, dataUrlToBytes(diagnosticCanvas.toDataURL("image/png"))));
      const diagnosticStatus = diagnosticRuntime.graphBackendStatus();
      diagnosticVariants.push({
        mode,
        fileName,
        backendAccepted: accepted,
        eventSummary: summarizeEvents(diagnosticStatus?.events),
        pbrPasses: (diagnosticStatus?.passStates ?? [])
          .filter((state) => (state.lighting as { model?: unknown } | undefined)?.model === "genericimage2-v2-pbr-experimental")
          .map((state) => ({ passId: state.passId, lighting: state.lighting })),
        loadDiagnostics: diagnosticLoad.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
      });
    } finally {
      diagnosticRuntime.setCaptureWallClockEpoch(undefined);
      diagnosticRuntime.dispose();
      diagnosticCanvas.remove();
    }
  };
  try {
    runtime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT);
    runtime.setCaptureWallClockEpoch(DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS);
    const load = await runtime.load(ir, buildArtifacts(prepared), graph, prepared.gpuMemory);
    runtime.setPlaying(false);
    runtime.resetSimulationState();
    runtime.renderAtTime(0);
    files.push(await saveArtifact(sceneId, "lighting-v1_t0_legacy.png", dataUrlToBytes(canvas.toDataURL("image/png"))));
    const backendAccepted = runtime.setRenderBackend("resource-graph");
    runtime.setGraphPassProbeRecording(true);
    runtime.resetSimulationState();
    runtime.renderAtTime(0);
    files.push(await saveArtifact(sceneId, "lighting-v1_t0_graph.png", dataUrlToBytes(canvas.toDataURL("image/png"))));
    // These two controls retain exactly the same scene, sampler assets,
    // geometry, authored time and candidate light packing. They alter one
    // causal axis each, so a repeated white band can be classified without a
    // scene-specific colour tweak.
    await captureDiagnosticAxis("flat-normal", "lighting-v1_t0_flat-normal_graph.png");
    await captureDiagnosticAxis("ambient-only", "lighting-v1_t0_ambient-only_graph.png");
    const status = runtime.graphBackendStatus();
    const report: Record<string, unknown> = {
      batch: "P2-B-LightingV1-probe",
      sceneId,
      directory,
      capturedAt: new Date().toISOString(),
      captureSize: [CAPTURE_WIDTH, CAPTURE_HEIGHT],
      experimentalGenericImageLightingPbr: true,
      nativeMaterialShaderWitnesses,
      nativeMaterialShaderWitnessCount: nativeMaterialShaderWitnesses.length,
      candidateScreening: findSceneLightingCandidates(ir, prepared.manifest),
      nativeWitnessCandidates: graph.passes
        .filter((pass) => pass.kind === "base-texture" && pass.sourceShader?.toLocaleLowerCase() === "genericimage2" && genericImageLightingProfile(pass).lighting)
        .map((pass) => ({ nodeId: pass.nodeId, passId: pass.id, materialPath: pass.sourceMaterialPath, samplers: pass.samplers.map((sampler) => sampler.name) })),
      diagnosticVariants,
      backend: {
        accepted: backendAccepted,
        eventSummary: summarizeEvents(status?.events),
        resourceAvailabilityFailures: resourceAvailabilityFailures(status?.events),
        unimplementedKinds: status?.unimplementedKinds ?? [],
        passStates: status?.passStates ?? [],
        effectFailure: status?.effectFailure,
      },
      lightInputs: runtime.lightInputSnapshot,
      load: { diagnostics: load.diagnostics, renderedNodes: load.renderedNodes },
      graph: summarizeGraph(graph),
      expected: {
        material: "genericimage2 VERSION=2 LIGHTING=1 candidate",
        pbrDefault: "disabled without a native shader-reflection witness",
        requiredPassStateModel: "genericimage2-v2-pbr-experimental only after a native witness",
        diagnosticInterpretation: {
          flatNormal: "条带消失 => normal RG 采样或 tangent-space 变换为首要嫌疑；仍存在 => 灯光 ABI/强度标定或材质合成。",
          ambientOnly: "应等价于无直接灯的 albedo 基线；若仍有条带，问题不在 PBR 直接光。",
        },
      },
    };
    files.push(await saveArtifact(sceneId, "lighting-v1_report.json", new TextEncoder().encode(JSON.stringify(report, null, 2))));
    onProgress(`${sceneId}: LightingV1 PBR probe 已捕获`);
    return { sceneId, directory, status: "captured", backendAccepted, files, report };
  } finally {
    runtime.setCaptureWallClockEpoch(undefined);
    runtime.dispose();
    canvas.remove();
  }
}

function graphDumpPrefixes(nodeIds?: readonly string[], resourcePrefixes?: readonly string[]) {
  const prefixes = [
    ...(nodeIds?.map((id) => `node:${id}:`) ?? []),
    ...(resourcePrefixes ?? []),
  ];
  return prefixes.length ? [...new Set(prefixes)] : undefined;
}

function withPropertyOverrides(prepared: PreparedSceneWallpaper, overrides: Record<string, unknown>) {
  const properties = Object.fromEntries(Object.entries(prepared.projectProperties ?? {}).map(([name, definition]) => [
    name,
    Object.prototype.hasOwnProperty.call(overrides, name) ? { ...definition, value: overrides[name] } : definition,
  ]));
  return properties;
}

const ACCEPTANCE_TIMES = [0, 1, 5, 10] as const;

function acceptanceTimes(timePoints?: readonly number[]) {
  const requested = timePoints?.length ? timePoints : ACCEPTANCE_TIMES;
  return [...new Set([0, ...requested]
    .filter((time) => Number.isFinite(time) && time >= 0)
    .map((time) => Math.round(time * 1_000_000) / 1_000_000))]
    .sort((left, right) => left - right);
}

function puppetConformanceTrace(runtime: SceneRuntime) {
  const trace = runtime.getTraceSnapshot() as {
    cameraShake?: {
      enabled?: boolean;
      amplitude?: number;
      roughness?: number;
      speed?: number;
      offset?: number[];
      projectionApplied?: boolean;
    };
    nodes?: Array<{
      id?: string;
      name?: string;
      parentId?: string;
      puppetAttachment?: string;
      authoredLocalMatrix?: unknown;
      transform?: unknown;
      texture?: { puppetAtlas?: unknown };
      puppet?: {
        layers?: unknown;
        attachments?: Array<{
          name?: string;
          boneIndex?: number;
          localMatrix?: unknown;
          boneWorldPose?: unknown;
          boneSkinPose?: unknown;
          boneGlobalBind?: unknown;
          anchor?: unknown;
          candidateAnchors?: Record<string, unknown>;
          children?: Array<{
            id?: string;
            kind?: string;
            authoredLocal?: unknown;
            attachmentLocal?: unknown;
            resolvedLocal?: unknown;
            resolvedWorld?: unknown;
            expectedResolvedLocal?: unknown;
          }>;
        }>;
      };
    }>;
    groups?: Array<{
      id?: string;
      name?: string;
      parentId?: string;
      puppetAttachment?: string;
      authoredLocalMatrix?: unknown;
      transform?: unknown;
    }>;
  };
  const timelines = (trace.nodes ?? []).flatMap((node) => node.puppet ? [{
    nodeId: node.id,
    name: node.name,
    atlas: node.texture?.puppetAtlas,
    layers: node.puppet.layers,
  }] : []);
  // Preserve only transform-bearing parts of the generic Scene trace.  This
  // is deliberately independent of layer names: it is useful for any MDAT
  // parented prop, face detail or nested group without turning acceptance
  // reports into full geometry dumps.
  const attachments = (trace.nodes ?? []).flatMap((node) => (node.puppet?.attachments ?? [])
    .filter((attachment) => (attachment.children?.length ?? 0) > 0)
    .map((attachment) => ({
      puppetNodeId: node.id,
      puppetName: node.name,
      name: attachment.name,
      boneIndex: attachment.boneIndex,
      localMatrix: attachment.localMatrix,
      boneWorldPose: attachment.boneWorldPose,
      boneSkinPose: attachment.boneSkinPose,
      boneGlobalBind: attachment.boneGlobalBind,
      anchor: attachment.anchor,
      candidateAnchors: attachment.candidateAnchors,
      children: attachment.children,
    })));
  const attachedGroups = (trace.groups ?? [])
    .filter((group) => group.puppetAttachment)
    .map((group) => ({
      id: group.id,
      name: group.name,
      parentId: group.parentId,
      puppetAttachment: group.puppetAttachment,
      authoredLocalMatrix: group.authoredLocalMatrix,
      transform: group.transform,
    }));
  const nestedImages = (trace.nodes ?? [])
    .filter((node) => node.parentId || node.puppetAttachment)
    .map((node) => ({
      id: node.id,
      name: node.name,
      parentId: node.parentId,
      puppetAttachment: node.puppetAttachment,
      authoredLocalMatrix: node.authoredLocalMatrix,
      transform: node.transform,
    }));
  return { timelines, attachments, attachedGroups, nestedImages, cameraShake: trace.cameraShake };
}

/**
 * Fixed-time deterministic captures (B4): pauses the runtime and renders both
 * backends at t = 0/1/5/10 so animation state, gates and fallbacks can be
 * diffed across the timeline instead of at an arbitrary wall-clock frame.
 */
const CRITICAL_PROBE_KINDS = new Set(["effect-compose", "refraction", "water-flow", "perspective", "shake", "wpe-shader", "lut-color-grade", "final-composite", "scene-capture"]);
type CompositePixels = { width: number; height: number; pixels: Uint8Array };

export type SceneVisualHealth = {
  pass: boolean;
  classification: "healthy" | "empty-transparent" | "empty-black" | "near-empty" | "flat-color";
  pixelCount: number;
  visibleCoverage: number;
  activeColorCoverage: number;
  nearBlackCoverage: number;
  meanLuminance: number;
  luminanceDeviation: number;
  luminanceRange: [number, number];
  luminanceCoreRange: [number, number];
};

/**
 * Detects catastrophic output, not artistic darkness. A frame only fails when
 * it is effectively transparent/black, fewer than 0.5% of pixels carry any
 * visible colour, or a nearly uniform colour covers the framebuffer. Such a frame is review-required rather than proof that the
 * underlying feature is unsupported; the surrounding load diagnostics make
 * that distinction explicit.
 */
export function analyzeSceneVisualHealth(frame: CompositePixels | undefined): SceneVisualHealth {
  const pixels = frame?.pixels;
  const pixelCount = frame ? frame.width * frame.height : 0;
  if (!pixels || pixelCount <= 0 || pixels.length < pixelCount * 4) {
    return {
      pass: false,
      classification: "empty-transparent",
      pixelCount: 0,
      visibleCoverage: 0,
      activeColorCoverage: 0,
      nearBlackCoverage: 1,
      meanLuminance: 0,
      luminanceDeviation: 0,
      luminanceRange: [0, 0],
      luminanceCoreRange: [0, 0],
    };
  }
  let visible = 0;
  let active = 0;
  let nearBlack = 0;
  let luminanceSum = 0;
  let luminanceSquaredSum = 0;
  const luminanceHistogram = new Uint32Array(256);
  let minimum = 255;
  let maximum = 0;
  for (let offset = 0; offset < pixelCount * 4; offset += 4) {
    const alpha = pixels[offset + 3]!;
    const luminance = 0.2126 * pixels[offset]! + 0.7152 * pixels[offset + 1]! + 0.0722 * pixels[offset + 2]!;
    if (alpha > 3) visible += 1;
    if (alpha > 3 && luminance > 12) active += 1;
    if (alpha <= 3 || luminance <= 6) nearBlack += 1;
    luminanceSum += luminance;
    luminanceSquaredSum += luminance * luminance;
    luminanceHistogram[Math.max(0, Math.min(255, Math.round(luminance)))]! += 1;
    minimum = Math.min(minimum, luminance);
    maximum = Math.max(maximum, luminance);
  }
  const visibleCoverage = visible / pixelCount;
  const activeColorCoverage = active / pixelCount;
  const nearBlackCoverage = nearBlack / pixelCount;
  const meanLuminance = luminanceSum / pixelCount;
  const luminanceDeviation = Math.sqrt(Math.max(0, luminanceSquaredSum / pixelCount - meanLuminance * meanLuminance));
  const percentile = (fraction: number) => {
    const target = Math.max(1, Math.ceil(pixelCount * fraction));
    let count = 0;
    for (let value = 0; value < luminanceHistogram.length; value += 1) {
      count += luminanceHistogram[value]!;
      if (count >= target) return value;
    }
    return 255;
  };
  const luminanceCoreRange: [number, number] = [percentile(0.01), percentile(0.99)];
  const classification = visibleCoverage < 0.0005
    ? "empty-transparent"
    : nearBlackCoverage >= 0.9995
      ? "empty-black"
      : activeColorCoverage < 0.005
        ? "near-empty"
        : activeColorCoverage > 0.995 && luminanceCoreRange[1] - luminanceCoreRange[0] <= 4
          ? "flat-color"
          : "healthy";
  return {
    pass: classification === "healthy",
    classification,
    pixelCount,
    visibleCoverage,
    activeColorCoverage,
    nearBlackCoverage,
    meanLuminance,
    luminanceDeviation,
    luminanceRange: [minimum, maximum],
    luminanceCoreRange,
  };
}

function summarizeVisualGate(series: Record<string, unknown>[]) {
  const frames = series.flatMap((sample) => {
    if (typeof sample.t !== "number") return [];
    const health = sample.graphVisualHealth as SceneVisualHealth | undefined;
    return health ? [{ t: sample.t, ...health }] : [];
  });
  const healthyFrames = frames.filter((frame) => frame.pass).length;
  return {
    pass: healthyFrames > 0,
    healthyFrames,
    sampledFrames: frames.length,
    classifications: [...new Set(frames.map((frame) => frame.classification))],
    frames,
  };
}

async function captureTimeSeries(
  runtime: SceneRuntime,
  canvas: HTMLCanvasElement,
  sceneId: string,
  prefix: string,
  files: string[],
  dumpPasses = false,
  dumpNodeIds?: readonly string[],
  dumpResourcePrefixes?: readonly string[],
  timePoints?: readonly number[],
  dumpPassTimes?: readonly number[],
  wallClockEpochMs = DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS,
  warmupSeconds = 0,
  historyFrames = 0,
): Promise<Record<string, unknown>[]> {
  runtime.setPlaying(false);
  runtime.setCaptureWallClockEpoch(wallClockEpochMs, warmupSeconds);
  // Deterministic baseline: rewound clock, cleared history and particle pools
  // make a repeated t=0 reproducible within tolerance.
  const series: Record<string, unknown>[] = [];
  let t0GraphBytes: Uint8Array | undefined;
  let t0GraphComposite: CompositePixels | undefined;
  try {
    const times = acceptanceTimes(timePoints);
    // Do not make routine capture generate a time-series of target images.
    // A caller debugging an animated chain can opt into the exact frame(s)
    // needed, while the long-standing dumpPasses behaviour remains t=0.
    const dumpTimes = new Set(acceptanceTimes(dumpPassTimes?.length ? dumpPassTimes : [0]));
    for (const t of times) {
    // Legacy and graph must seek from the same pristine script/animation
    // state.  Rendering the legacy side first can legitimately mutate a
    // stateful SceneScript/puppet, so carrying it into graph would make this
    // a backend-order test rather than a backend-equivalence test.
      runtime.setRenderBackend("legacy-node-pipeline");
      runtime.resetSimulationState();
      await renderAtTimeWithHistory(runtime, warmupSeconds + t, historyFrames);
      const legacyVisualHealth = analyzeSceneVisualHealth(runtime.dumpPresentedCanvasPixels());
      files.push(await saveArtifact(sceneId, `${prefix}_t${t}_legacy.png`, dataUrlToBytes(canvas.toDataURL("image/png"))));
      if (dumpPasses && dumpTimes.has(t)) {
        const finalTarget = runtime.dumpFinalCompositeTarget();
        if (finalTarget) {
          files.push(await saveArtifact(
            sceneId,
            `${prefix}_t${t}_legacy_final-composite.png`,
            pixelsToPng(finalTarget.pixels, finalTarget.width, finalTarget.height),
          ));
        }
        for (const dump of runtime.dumpLegacyCompositionTargets()) {
          const safeName = dump.resourceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-96);
          files.push(await saveArtifact(sceneId, `${prefix}_t${t}_${safeName}.png`, pixelsToPng(dump.pixels, dump.width, dump.height)));
        }
        for (const dump of runtime.dumpLegacyColorPassTargets(dumpNodeIds)) {
          const safeName = dump.resourceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-96);
          files.push(await saveArtifact(sceneId, `${prefix}_t${t}_${safeName}.png`, pixelsToPng(dump.pixels, dump.width, dump.height)));
        }
      }
      runtime.setRenderBackend("resource-graph");
      // Backend switches may present one immediate frame. Reset after the
      // switch so persistent effect FBOs cannot inherit that hidden frame.
      runtime.resetSimulationState();
      await renderAtTimeWithHistory(runtime, warmupSeconds + t, historyFrames);
      const graphVisualHealth = analyzeSceneVisualHealth(runtime.dumpPresentedCanvasPixels());
      const graphBytes = dataUrlToBytes(canvas.toDataURL("image/png"));
      const graphComposite = runtime.dumpFinalCompositeTarget();
      if (t === 0) {
        t0GraphBytes = graphBytes;
        t0GraphComposite = graphComposite;
      }
      files.push(await saveArtifact(sceneId, `${prefix}_t${t}_graph.png`, graphBytes));
      if (dumpPasses && dumpTimes.has(t) && graphComposite) {
        files.push(await saveArtifact(
          sceneId,
          `${prefix}_t${t}_graph_final-composite.png`,
          pixelsToPng(graphComposite.pixels, graphComposite.width, graphComposite.height),
        ));
      }
      if (dumpPasses && dumpTimes.has(t)) {
        // Graph targets are read back by the backend immediately after their
        // producing pass, so exporting here preserves this frame's state even
        // when its physical FBO slot is reused later in the series.
        for (const dump of runtime.dumpGraphPassTargets()) {
          const safeName = dump.resourceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-96);
          files.push(await saveArtifact(sceneId, `${prefix}_t${t}_pass_${safeName}.png`, pixelsToPng(dump.pixels, dump.width, dump.height)));
        }
        // Text buffers are external Canvas textures rather than graph FBOs.
        // Export selected sources beside their consuming passes so the two
        // stages can be compared without guessing about glyph availability.
        for (const dump of runtime.dumpRasterTextSources(dumpNodeIds)) {
          const safeName = dump.resourceId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(-96);
          files.push(await saveArtifact(sceneId, `${prefix}_t${t}_source_${safeName}.png`, canvasPixelsToPng(dump.pixels, dump.width, dump.height)));
        }
      }
      const status = runtime.graphBackendStatus();
      const puppetTrace = puppetConformanceTrace(runtime);
      const probe = status?.passStates?.find((state) => state.passId === "<present-probe>");
      series.push({
        t,
        videos: runtime.getVideoSurfaceEvidence(),
        particles: runtime.particleSimulationStatus(),
        wallClock: captureWallClockDate(wallClockEpochMs, t).toISOString(),
        legacyVisualHealth,
        graphVisualHealth,
        graphCenterPixel: probe?.centerPixel,
        criticalProbes: (status?.passStates ?? [])
          .filter((state) => CRITICAL_PROBE_KINDS.has(String(state.kind)) && state.probe !== undefined)
          .map((state) => {
            const bindings = state.wpeBindings as { uniforms?: { g_Time?: unknown }; samplers?: Record<string, { declaredContract?: { textureMode?: unknown; uvBasis?: unknown } }> } | undefined;
            const flowSamplers = Object.fromEntries(Object.entries(bindings?.samplers ?? {})
              .filter(([, sampler]) => sampler.declaredContract?.textureMode === "flowmask")
              .map(([name, sampler]) => [name, {
                textureMode: sampler.declaredContract?.textureMode,
                uvBasis: sampler.declaredContract?.uvBasis,
              }]));
            return {
              passId: state.passId,
              kind: state.kind,
              probe: state.probe,
              probeSpatial: state.probeSpatial,
              gTime: bindings?.uniforms?.g_Time,
              flowSamplers: Object.keys(flowSamplers).length > 0 ? flowSamplers : undefined,
            };
          }),
        puppetTimelines: puppetTrace.timelines,
        // Attachment matrices are emitted at the exact sampled scene time.
        // They let native/graph comparisons identify whether a mismatch comes
        // from source-space geometry, an MDAT anchor, or a nested child.
        puppetAttachments: puppetTrace.attachments,
        attachedGroups: puppetTrace.attachedGroups,
        nestedImageTransforms: puppetTrace.nestedImages,
        cameraShake: puppetTrace.cameraShake,
        gTime: true,
      });
    }
    // Repeatability baseline: rewind to t=0 and capture again — the repeat
    // compares the actual final composite pixels, not merely encoder bytes.
    runtime.resetSimulationState();
    await renderAtTimeWithHistory(runtime, warmupSeconds, historyFrames);
    const repeatBytes = dataUrlToBytes(canvas.toDataURL("image/png"));
    const repeatComposite = runtime.dumpFinalCompositeTarget();
    files.push(await saveArtifact(sceneId, `${prefix}_t0-repeat_graph.png`, repeatBytes));
    series.push({ "t0-repeat": await compareRepeatability(t0GraphBytes, repeatBytes, t0GraphComposite, repeatComposite) });
    return series;
  } finally {
    runtime.setCaptureWallClockEpoch(undefined);
  }
}

async function hashCompare(first: Uint8Array | undefined, repeat: Uint8Array): Promise<Record<string, unknown>> {
  if (!first) return { repeatability: "no-t0-baseline", pass: false };
  const digest = async (bytes: Uint8Array) => {
    const hash = await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer);
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  const [hashA, hashB] = await Promise.all([digest(first), digest(repeat)]);
  return { repeatability: hashA === hashB ? "exact-match" : `hash-mismatch ${hashA.slice(0, 12)} vs ${hashB.slice(0, 12)}`, pass: hashA === hashB };
}

async function compareRepeatability(
  firstPng: Uint8Array | undefined,
  repeatPng: Uint8Array,
  firstComposite: CompositePixels | undefined,
  repeatComposite: CompositePixels | undefined,
): Promise<Record<string, unknown>> {
  const encoded = await hashCompare(firstPng, repeatPng);
  if (!firstComposite || !repeatComposite) return { ...encoded, comparison: "png-hash-fallback" };
  if (firstComposite.width !== repeatComposite.width || firstComposite.height !== repeatComposite.height) {
    return {
      repeatability: "size-mismatch",
      pass: false,
      comparison: "final-composite-pixels",
      firstSize: [firstComposite.width, firstComposite.height],
      repeatSize: [repeatComposite.width, repeatComposite.height],
      pngHash: encoded.repeatability,
    };
  }
  let changedPixels = 0;
  let totalDelta = 0;
  let maxChannelDelta = 0;
  let minX = firstComposite.width;
  let minY = firstComposite.height;
  let maxX = -1;
  let maxY = -1;
  for (let offset = 0; offset < firstComposite.pixels.length; offset += 4) {
    const delta = Math.max(
      Math.abs(firstComposite.pixels[offset]! - repeatComposite.pixels[offset]!),
      Math.abs(firstComposite.pixels[offset + 1]! - repeatComposite.pixels[offset + 1]!),
      Math.abs(firstComposite.pixels[offset + 2]! - repeatComposite.pixels[offset + 2]!),
      Math.abs(firstComposite.pixels[offset + 3]! - repeatComposite.pixels[offset + 3]!),
    );
    if (delta === 0) continue;
    changedPixels += 1;
    totalDelta += delta;
    maxChannelDelta = Math.max(maxChannelDelta, delta);
    const pixel = offset / 4;
    const x = pixel % firstComposite.width;
    const y = Math.floor(pixel / firstComposite.width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const pass = changedPixels === 0;
  return {
    repeatability: pass ? "exact-match" : "pixel-mismatch",
    pass,
    comparison: "final-composite-pixels",
    changedPixels,
    meanChannelDelta: changedPixels === 0 ? 0 : totalDelta / changedPixels,
    maxChannelDelta,
    bounds: maxX >= 0 ? { min: [minX, minY], max: [maxX, maxY] } : undefined,
    pngHash: encoded.repeatability,
  };
}

/** Renders one property variant with both backends and captures the PNG pair. */
async function renderVariant(
  sceneId: string,
  prepared: PreparedSceneWallpaper,
  overrides: Record<string, unknown>,
  prefix: string,
  puppetPlaybackMode: PuppetPlaybackMode | undefined,
  files: string[],
  onProgress: (message: string) => void,
  dumpPasses: boolean,
  dumpNodeIds?: readonly string[],
  dumpResourcePrefixes?: readonly string[],
  timePoints?: readonly number[],
  dumpPassTimes?: readonly number[],
  audioFixture?: AcceptanceOptions["audioFixture"],
  pointerFixture?: AcceptanceOptions["pointerFixture"],
  wallClockEpochMs = DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS,
  warmupSeconds = 0,
): Promise<{ backendAccepted: boolean; status?: ReturnType<SceneRuntime["graphBackendStatus"]>; graph: ReturnType<typeof compileRenderGraph> }> {
  const projectProperties = withPropertyOverrides(prepared, overrides);
  const macMediaCompatibility = /^Mac/i.test(navigator.platform);
  const desktopMedia = macMediaCompatibility || runtimePlatform() === "windows";
  const ir = parseSceneIr(prepared.scene, prepared.manifest, prepared.particlePresets, projectProperties, { desktopParticleBindings: desktopMedia, standaloneModels: runtimePlatform() === "windows" });
  const graph = compileRenderGraph(ir, prepared.manifest, { mediaTextures: desktopMedia, hiddenCompositionProducers: desktopMedia, identityProjectCopies: macMediaCompatibility, logicalLayerAliases: macMediaCompatibility });
  const historyFrames = graph.resources.some((resource) => resource.persistenceKey) ? 30 : 0;
  const canvas = document.createElement("canvas");
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;
  const runtime = new SceneRuntime(canvas, { enableParticles: true, renderBackend: "legacy-node-pipeline", pixelRatio: 1, macMediaCompatibility, ...modelCaptureOptions(prepared, Boolean(ir.modelScene)) });
  try {
    runtime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT);
    runtime.setCaptureWallClockEpoch(wallClockEpochMs, warmupSeconds);
    await runtime.load(ir, buildArtifacts(prepared, Boolean(ir.modelScene)), graph, prepared.gpuMemory);
    const appliedAudioFixture = applyAcceptanceAudioFixture(runtime, audioFixture);
    runtime.setPuppetPlaybackMode(puppetPlaybackMode ?? "full");
    runtime.setPointerForTest(pointerFixture?.[0], pointerFixture?.[1]);
    // Probe recording is independent of PNG export: every variant gets the
    // same per-pass execution-time probes as the default run.
    runtime.setGraphPassProbeRecording(true);
    runtime.setGraphPassDumpRecording(dumpPasses, graphDumpPrefixes(dumpNodeIds, dumpResourcePrefixes), dumpNodeIds);
    runtime.setLegacyCompositionDumpRecording(dumpPasses, dumpNodeIds);
    // Asset preparation may need one turn to settle, but the captured frame
    // itself must never inherit that wall-clock time. In particular, a graph
    // capture after the legacy settle used to see a later g_Time than legacy,
    // which made a rotating authored layer look like a backend mismatch.
    await sleep(LEGACY_SETTLE_MS);
    runtime.setPlaying(false);
    runtime.setCaptureWallClockEpoch(wallClockEpochMs, warmupSeconds);
    runtime.setRenderBackend("legacy-node-pipeline");
    runtime.resetSimulationState();
    await renderAtTimeWithHistory(runtime, warmupSeconds, historyFrames);
    files.push(await saveArtifact(sceneId, `${prefix}_legacy.png`, dataUrlToBytes(canvas.toDataURL("image/png"))));
    const backendAccepted = runtime.setRenderBackend("resource-graph");
    runtime.resetSimulationState();
    await renderAtTimeWithHistory(runtime, warmupSeconds, historyFrames);
    files.push(await saveArtifact(sceneId, `${prefix}_graph.png`, dataUrlToBytes(canvas.toDataURL("image/png"))));
    const timeSeries = await captureTimeSeries(
      runtime,
      canvas,
      sceneId,
      prefix,
      files,
      dumpPasses,
      dumpNodeIds,
      dumpResourcePrefixes,
      timePoints,
      dumpPassTimes,
      wallClockEpochMs,
      warmupSeconds,
      historyFrames,
    );
    // Per-variant report: the effective property snapshot (so a gate that
    // silently failed to apply is visible), event summary and pass states.
    const status = runtime.graphBackendStatus();
    files.push(await saveArtifact(sceneId, `${prefix}_report.json`, new TextEncoder().encode(JSON.stringify({
      variant: prefix,
      propertyOverrides: overrides,
      puppetPlaybackMode: runtime.puppetPlaybackModeSnapshot,
      audioFixture: appliedAudioFixture ?? "silent",
      pointerFixture: pointerFixture ?? "inactive",
      captureWallClock: new Date(wallClockEpochMs).toISOString(),
      captureSceneTime: 0,
      simulationWarmupSeconds: warmupSeconds,
      temporalHistoryPrerollFrames: historyFrames,
      effectiveUserPropertyValues: runtime.userPropertySnapshot,
      assetResolution: prepared.manifest.assetResolutions ?? [],
      assetRoots: prepared.assetRoots ?? [],
      particleCapabilities: summarizeParticleCapabilities(ir),
      lightInputs: runtime.lightInputSnapshot,
      backend: {
        accepted: backendAccepted,
        unimplementedKinds: status?.unimplementedKinds ?? [],
        eventSummary: summarizeEvents(status?.events),
        resourceAvailabilityFailures: resourceAvailabilityFailures(status?.events),
        passStates: status?.passStates ?? [],
        effectFailure: status?.effectFailure,
        effectFailures: status?.effectFailures ?? [],
        gpuMemory: status?.gpuMemory,
        criticalOutputCoverage: status?.criticalOutputCoverage,
      },
      timeSeries,
    }, null, 2))));
    onProgress(`${sceneId}: ${prefix} 已捕获`);
    return { backendAccepted, status: runtime.graphBackendStatus(), graph };
  } finally {
    runtime.dispose();
    canvas.remove();
  }
}

function modelCaptureOptions(prepared: PreparedSceneWallpaper, enabled: boolean) {
  return enabled ? {
    enableModels3D: true,
    modelShaderUrls: (path: string) => (prepared.assetRoots ?? [])
      .filter(root => root.available)
      .map(root => sceneCacheFileUrl(root.path, path))
      .filter((url): url is string => Boolean(url)),
  } : {};
}

type AcceptanceCaptureRuntime = { canvas: HTMLCanvasElement; runtime: SceneRuntime };

async function captureScene(
  directory: string,
  onProgress: (message: string) => void,
  options?: AcceptanceOptions,
  sharedCaptureRuntime?: AcceptanceCaptureRuntime,
): Promise<AcceptanceCaptureResult> {
  // Per-pass PNG dumps are opt-in: they exist for debugging a specific broken
  // pass (pool-corrected, per-execution readback), and hundreds of files per
  // scene are noise during routine acceptance. The report's passStates probes
  // (per-pass mean RGBA, captured at execution time) always ship — enable
  // dumps only when a probe actually points at a pass to inspect visually.
  const dumpPasses = options?.dumpPasses === true;
  const sceneId = directory.replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? directory;
  const wallClockEpochMs = captureWallClockEpochForScene(sceneId, options?.wallClockBySceneId);
  const warmupSeconds = acceptanceWarmupSecondsForScene(sceneId, options);
  const files: string[] = [];
  const prepared = await prepareSceneWallpaper(directory);
  const properties = Object.fromEntries(Object.entries(prepared.projectProperties ?? {}).map(([name, definition]) => [name, definition.value]));
  const projectProperties = withPropertyOverrides(prepared, options?.userPropertyOverrides ?? {});
  const effectivePrepared = { ...prepared, projectProperties };
  const macMediaCompatibility = /^Mac/i.test(navigator.platform);
  const desktopMedia = macMediaCompatibility || runtimePlatform() === "windows";
  const ir = parseSceneIr(prepared.scene, prepared.manifest, prepared.particlePresets, projectProperties, { desktopParticleBindings: desktopMedia, standaloneModels: runtimePlatform() === "windows" });
  const graph = compileRenderGraph(ir, prepared.manifest, { mediaTextures: desktopMedia, hiddenCompositionProducers: desktopMedia, identityProjectCopies: macMediaCompatibility, logicalLayerAliases: macMediaCompatibility });
  const historyFrames = Math.max(graph.resources.some((resource) => resource.persistenceKey) ? 30 : 0, options?.statePrerollFrames ?? 0);
  const shared = ir.modelScene ? undefined : sharedCaptureRuntime;
  const ownsCaptureRuntime = shared === undefined;
  const canvas = shared?.canvas ?? document.createElement("canvas");
  canvas.width = CAPTURE_WIDTH;
  canvas.height = CAPTURE_HEIGHT;
  const runtime = shared?.runtime
    ?? new SceneRuntime(canvas, { enableParticles: true, renderBackend: options?.liveStartup ? "resource-graph" : "legacy-node-pipeline", pixelRatio: 1, macMediaCompatibility, ...modelCaptureOptions(prepared, Boolean(ir.modelScene)) });
  try {
    runtime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT);
    if (options?.mediaFixture) runtime.setMediaSnapshot(options.mediaFixture);
    let startup: Record<string, unknown> | undefined;
    if (options?.liveStartup) {
      runtime.setRenderBackend("resource-graph");
      runtime.setPlaying(true);
    }
    // load() executes the first script tick and snapshots its results for
    // resetSimulationState(). Pin civil time before that snapshot too.
    runtime.setCaptureWallClockEpoch(wallClockEpochMs, warmupSeconds);
    const resizeDuringLoad = options?.liveStartup
      ? window.setInterval(() => runtime.resize(CAPTURE_WIDTH, CAPTURE_HEIGHT), 16)
      : undefined;
    const loadResult = await runtime.load(ir, buildArtifacts(prepared, Boolean(ir.modelScene)), graph, prepared.gpuMemory)
      .finally(() => { if (resizeDuringLoad !== undefined) window.clearInterval(resizeDuringLoad); });
    runtime.setMediaArtwork(options?.mediaArtworkPath ? visualFileUrl(options.mediaArtworkPath) : undefined);
    if (options?.mediaArtworkPath) await sleep(LEGACY_SETTLE_MS);
    let liveMusic: Record<string, unknown> | undefined;
    if (options?.liveMusicPath) {
      runtime.setRenderBackend("resource-graph");
      liveMusic = await probeSceneMusicPlayback(runtime, visualFileUrl(options.liveMusicPath)!, options.liveVideoSeconds ?? 12, options.profileLive);
    }
    let liveVideo: Record<string, unknown> | undefined;
    if (options?.liveVideoSeconds && !options.liveMusicPath) {
      runtime.setRenderBackend("resource-graph");
      runtime.setPlaying(true);
      const previousPolicy = getMacVisualPolicy();
      setMacVisualPolicy({ active: true, fps: 60, pixelRatio: 1, analysisFps: 60, reducedMotion: false });
      const started = performance.now();
      const samples = [];
      try {
        while (performance.now() - started < options.liveVideoSeconds * 1000) {
          samples.push({ milliseconds: performance.now() - started, hidden: document.hidden, videos: runtime.getVideoSurfaceEvidence() });
          await sleep(100);
        }
        const final = runtime.getVideoSurfaceEvidence();
        const sceneSeconds = runtime.getTraceSnapshot().elapsedSeconds;
        const framePacing = runtime.graphBackendStatus()?.framePacing;
        // Exercise the same visibility budget used by minimize/restore.
        // No canvas readback or exact seek is allowed during this probe.
        setMacVisualPolicy({ active: false, fps: 60, pixelRatio: 1, analysisFps: 1, reducedMotion: false });
        const suspended = runtime.getVideoSurfaceEvidence();
        await sleep(500);
        const suspendedAfter = runtime.getVideoSurfaceEvidence();
        setMacVisualPolicy({ active: true, fps: 60, pixelRatio: 1, analysisFps: 60, reducedMotion: false });
        await sleep(750);
        const restored = runtime.getVideoSurfaceEvidence();
        liveVideo = { seconds: options.liveVideoSeconds, samples, final, sceneSeconds, framePacing, visibilityBudget: { suspended, suspendedAfter, restored } };
      } finally {
        setMacVisualPolicy(previousPolicy);
      }
    }
    if (options?.liveStartup) {
      const startupStatus = runtime.graphBackendStatus();
      startup = {
        playbackEnabledBeforeLoad: true,
        activeBackend: startupStatus?.activeBackend,
        resizeIntervalMs: 16,
        effectFailures: startupStatus?.effectFailures ?? [],
        contextUsable: runtime.hasUsableContext(),
        gpuMemory: startupStatus?.gpuMemory,
      };
      files.push(await saveArtifact(sceneId, "batch1_startup_graph.png", dataUrlToBytes(canvas.toDataURL("image/png"))));
    }
    const appliedAudioFixture = applyAcceptanceAudioFixture(runtime, options?.audioFixture);
    runtime.setPuppetPlaybackMode(options?.puppetPlaybackMode ?? "full");
    runtime.setPointerForTest(options?.pointerFixture?.[0], options?.pointerFixture?.[1]);
    runtime.setLegacyCompositionDumpRecording(dumpPasses, options?.dumpNodeIds);
    // Let async asset decoding settle first, then capture both backends from
    // the same immutable t=0 simulation baseline. The former sequence
    // captured legacy before the wait and graph after it, so time-driven
    // layers (for example circular text + spin) had incomparable poses.
    await sleep(LEGACY_SETTLE_MS);
    runtime.setPlaying(false);
    runtime.setCaptureWallClockEpoch(wallClockEpochMs, warmupSeconds);
    runtime.setRenderBackend("legacy-node-pipeline");
    runtime.resetSimulationState();
    await renderAtTimeWithHistory(runtime, warmupSeconds, historyFrames);
    const legacyBytes = dataUrlToBytes(canvas.toDataURL("image/png"));
    files.push(await saveArtifact(sceneId, "batch1_legacy.png", legacyBytes));
    onProgress(`${sceneId}: legacy 已捕获`);
    // Graph-backend capture from the same reset baseline.
    const backendAccepted = runtime.setRenderBackend("resource-graph");
    runtime.resetSimulationState();
    // Routine captures keep compact execution-time probes. Full per-pass
    // readbacks are only needed when PNG dumps were explicitly requested;
    // otherwise hundreds of target readbacks make a completed run look busy.
    runtime.setGraphPassProbeRecording(true);
    runtime.setGraphPassDumpRecording(
      dumpPasses,
      graphDumpPrefixes(options?.dumpNodeIds, options?.dumpResourcePrefixes),
      options?.dumpNodeIds,
    );
    await renderAtTimeWithHistory(runtime, warmupSeconds, historyFrames);
    const graphBytes = dataUrlToBytes(canvas.toDataURL("image/png"));
    files.push(await saveArtifact(sceneId, "batch1_graph.png", graphBytes));
    const status = runtime.graphBackendStatus();
    onProgress(`${sceneId}: graph 已捕获`);
    const timeSeries = await captureTimeSeries(
      runtime,
      canvas,
      sceneId,
      "batch1",
      files,
      dumpPasses,
      options?.dumpNodeIds,
      options?.dumpResourcePrefixes,
      options?.timePoints,
      options?.dumpPassTimes,
      wallClockEpochMs,
      warmupSeconds,
      historyFrames,
    );
    let probeIndependence: unknown;
    if (options?.checkProbeIndependence) {
      runtime.setCaptureWallClockEpoch(wallClockEpochMs, warmupSeconds);
      try {
        runtime.setRenderBackend("resource-graph");
        runtime.resetSimulationState();
        const t = warmupSeconds + 5;
        await runtime.renderAtTimeAsync(t);
        const instrumented = runtime.dumpFinalCompositeTarget();
        const instrumentedPng = dataUrlToBytes(canvas.toDataURL("image/png"));
        runtime.setGraphPassProbeRecording(false);
        runtime.setGraphPassDumpRecording(false);
        for (let repeat = 0; repeat < 3; repeat++) await runtime.renderAtTimeAsync(t);
        const direct = runtime.dumpFinalCompositeTarget();
        const directPng = dataUrlToBytes(canvas.toDataURL("image/png"));
        files.push(await saveArtifact(sceneId, "batch1_uninstrumented_graph.png", directPng));
        probeIndependence = await compareRepeatability(instrumentedPng, directPng, instrumented, direct);
      } finally {
        runtime.setCaptureWallClockEpoch(undefined);
      }
    }
    let aliasEquivalence: Record<string, unknown> | undefined;
    if (options?.checkAliasEquivalence) {
      runtime.setGraphPassProbeRecording(false); runtime.setGraphPassDumpRecording(false);
      runtime.resetSimulationState();
      await runtime.renderAtTimeAsync(5);
      runtime.setGraphPhysicalAliases(false);
      runtime.render(true);
      const materialized = runtime.dumpFinalCompositeTarget();
      const materializedPng = dataUrlToBytes(canvas.toDataURL("image/png"));
      runtime.render(true);
      const repeat = runtime.dumpFinalCompositeTarget();
      const repeatPng = dataUrlToBytes(canvas.toDataURL("image/png"));
      const referenceRepeat = await compareRepeatability(materializedPng, repeatPng, materialized, repeat);
      const individualAliases = [];
      if (options.diagnoseAliases) for (const pass of graph.passes.filter(pass => pass.physicalAlias)) {
        runtime.setGraphPhysicalAliases(true, [pass.id]); runtime.render(true);
        const pixels = runtime.dumpFinalCompositeTarget();
        const png = dataUrlToBytes(canvas.toDataURL("image/png"));
        individualAliases.push({ passId: pass.id, kind: pass.kind, comparison: await compareRepeatability(materializedPng, png, materialized, pixels) });
      }
      runtime.setGraphPhysicalAliases(true);
      runtime.render(true);
      const aliased = runtime.dumpFinalCompositeTarget();
      const aliasedPng = dataUrlToBytes(canvas.toDataURL("image/png"));
      files.push(await saveArtifact(sceneId, "batch1_materialized_graph.png", materializedPng));
      files.push(await saveArtifact(sceneId, "batch1_aliased_graph.png", aliasedPng));
      aliasEquivalence = { ...await compareRepeatability(materializedPng, aliasedPng, materialized, aliased), referenceRepeat, ...(options.diagnoseAliases ? { individualAliases } : {}) };
    }
    const feedbackProbe = await captureFeedbackProbe(runtime, canvas, graph, sceneId, files);
    const visualGate = summarizeVisualGate(timeSeries);
    const availabilityFailures = resourceAvailabilityFailures(status?.events);
    const unresolvedDiagnostics = unresolvedCompatibilityDiagnostics(loadResult.diagnostics);
    const compatibility = classifySceneCompatibility({
      backendAccepted,
      primaryLayerUnavailable: !loadResult.hasPrimaryLayer && loadResult.diagnostics.some(({ code }) =>
        code === "PrimaryVisualLayerMissing" || code === "PrimaryTextureArtifactMissing" || code === "PrimaryTextureLoadFailed"),
      visual: visualGate,
      effectFailureCount: Math.max(status?.effectFailures?.length ?? 0, (startup?.effectFailures as unknown[] | undefined)?.length ?? 0),
      resourceFailureCount: availabilityFailures.length,
      unsupportedPassCount: graph.passes.filter((pass) => pass.kind === "unsupported").length,
      unimplementedKindCount: status?.unimplementedKinds?.length ?? 0,
      unresolvedDiagnosticCount: unresolvedDiagnostics.length,
      criticalCoverage: typeof status?.criticalOutputCoverage?.coverage === "number"
        ? status.criticalOutputCoverage.coverage
        : undefined,
    });
    if (feedbackProbe && !feedbackProbe.pass) {
      compatibility.status = "bounded-degradation";
      compatibility.reasons.push("feedback-probe-failed");
    }
    const variantSummaries: Record<string, unknown>[] = [];
    for (const variant of options?.variants ?? []) {
      try {
        const result = await renderVariant(
          sceneId,
          effectivePrepared,
          variant.properties,
          variant.suffix,
          variant.puppetPlaybackMode,
          files,
          onProgress,
          dumpPasses,
          options?.dumpNodeIds,
          options?.dumpResourcePrefixes,
          options?.timePoints,
          options?.dumpPassTimes,
          options?.audioFixture,
          options?.pointerFixture,
          wallClockEpochMs,
          warmupSeconds,
        );
        variantSummaries.push({
          suffix: variant.suffix,
          properties: variant.properties,
          puppetPlaybackMode: variant.puppetPlaybackMode ?? "full",
          backendAccepted: result.backendAccepted,
          eventSummary: summarizeEvents(result.status?.events),
        });
      } catch (error) {
        variantSummaries.push({ suffix: variant.suffix, properties: variant.properties, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const report: Record<string, unknown> = {
      batch: "B3a-1-static-layers",
      sceneId,
      directory,
      capturedAt: new Date().toISOString(),
      captureSize: [CAPTURE_WIDTH, CAPTURE_HEIGHT],
      modelRuntime: ir.modelScene ? runtime.getModelTraceSnapshot() : undefined,
      candidateResources: {
        cacheKey: effectivePrepared.cacheKey,
        manifestVersion: effectivePrepared.manifest.manifestVersion,
        decoderSchemaVersion: effectivePrepared.manifest.decoderSchemaVersion,
        conversionProfile: effectivePrepared.manifest.conversionProfile,
      },
      // Host facts describe this candidate capture, never the supplied Native
      // recording. Keep them separate from any verified baseline metadata.
      candidateEnvironment: (() => {
        const gl = canvas.getContext("webgl2");
        return {
          platform: navigator.platform,
          userAgent: navigator.userAgent,
          webglVersion: gl?.getParameter(gl.VERSION),
          shadingLanguageVersion: gl?.getParameter(gl.SHADING_LANGUAGE_VERSION),
          renderer: gl?.getParameter(gl.RENDERER),
          vendor: gl?.getParameter(gl.VENDOR),
        };
      })(),
      // Absolute scene time and civil time are separate inputs. The latter is
      // pinned only for t=0/1/5/10 acceptance seeks, so clock widgets cannot
      // make a repeated t=0 differ merely because the real second advanced.
      captureWallClock: new Date(wallClockEpochMs).toISOString(),
      captureSceneTime: 0,
      simulationWarmupSeconds: warmupSeconds,
      temporalHistoryPrerollFrames: historyFrames,
      liveStartup: startup,
      liveVideo,
      liveMusic,
      probeIndependence,
      aliasEquivalence,
      audioFixture: appliedAudioFixture ?? "silent",
      mediaArtworkFixture: options?.mediaArtworkPath,
      mediaFixture: options?.mediaFixture,
      pointerFixture: options?.pointerFixture ?? "inactive",
      puppetPlaybackMode: runtime.puppetPlaybackModeSnapshot,
      backend: {
        requested: "resource-graph",
        accepted: backendAccepted,
        unimplementedKinds: status?.unimplementedKinds ?? [],
        eventSummary: summarizeEvents(status?.events),
        resourceAvailabilityFailures: availabilityFailures,
        passStates: status?.passStates ?? [],
        effectFailure: status?.effectFailure,
        effectFailures: status?.effectFailures ?? [],
        gpuMemory: status?.gpuMemory,
        criticalOutputCoverage: status?.criticalOutputCoverage,
      },
      acceptance: {
        pass: compatibility.status === "pass",
        backendAccepted,
        compatibilityStatus: compatibility.status,
        compatibilityReasons: compatibility.reasons,
        unresolvedDiagnostics: unresolvedDiagnostics.map(({ code, severity, nodeId, message }) => ({ code, severity, nodeId, message })),
        visual: visualGate,
      },
      variants: variantSummaries,
      timeSeries,
      effectiveUserPropertyValues: runtime.userPropertySnapshot,
      requestedUserPropertyOverrides: options?.userPropertyOverrides ?? {},
      lightInputs: runtime.lightInputSnapshot,
      load: {
        hasPrimaryLayer: loadResult.hasPrimaryLayer,
        renderedNodes: loadResult.renderedNodes,
        renderedImageNodes: loadResult.renderedImageNodes,
        renderedParticleNodes: loadResult.renderedParticleNodes,
        executionPaths: loadResult.executionPaths,
        // Keep the diagnostic payload structured.  Stringifying it used to
        // hide the node id and exact texture path required to repair a missing
        // particle adapter, forcing a second blind capture.
        diagnostics: loadResult.diagnostics,
      },
      graph: summarizeGraph(graph),
      feedbackProbe,
      userPropertyDefaults: properties,
      assetResolution: prepared.manifest.assetResolutions ?? [],
      assetRoots: prepared.assetRoots ?? [],
      particleCapabilities: summarizeParticleCapabilities(ir),
    };
    files.push(await saveArtifact(sceneId, "batch1_report.json", new TextEncoder().encode(JSON.stringify(report, null, 2))));
    if (dumpPasses) onProgress(`${sceneId}: 已导出指定时点的 pass 目标`);
    onProgress(`${sceneId}: graph 已捕获`);
    const visualAccepted = visualGate.pass && (!aliasEquivalence || (aliasEquivalence.pass === true && (aliasEquivalence.referenceRepeat as Record<string, unknown>).pass === true));
    return {
      sceneId,
      directory,
      status: "captured",
      backendAccepted,
      visualAccepted,
      compatibilityStatus: compatibility.status,
      compatibilityReasons: compatibility.reasons,
      files,
      report,
    };
  } finally {
    runtime.setCaptureWallClockEpoch(undefined);
    if (ownsCaptureRuntime) {
      runtime.dispose();
      canvas.remove();
    }
  }
}

/**
 * Renders each scene with both backends and writes artifacts. With no
 * argument, every registered scene visual is captured.
 */
export async function runSceneAcceptanceCapture(
  sceneDirectories?: string[],
  onProgress: (message: string) => void = (message) => console.info(`[acceptance] ${message}`),
  options?: AcceptanceOptions,
): Promise<AcceptanceCaptureResult[]> {
  const directories = sceneDirectories ?? (await listExternalVisualResources())
    .filter((resource) => resource.kind === "scene")
    .map((resource) => resource.projectDirectory);
  if (directories.length === 0) throw new Error("没有可用的 scene 视觉资源；请先添加视觉库目录。");
  // The console log flushes on every captured error (debounced), not at scene
  // end: a stalled or crashed run must still leave what it produced on disk.
  let currentSceneIdForLog = "";
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let flushChain: Promise<void> = Promise.resolve();
  const writeConsoleLog = async () => {
    // Always overwrite the prior run's log. Leaving an old shader error in
    // place when this run is clean creates a false acceptance failure.
    if (!currentSceneIdForLog) return;
    try {
      await saveArtifact(currentSceneIdForLog, "batch1_console.log", new TextEncoder().encode(consoleCapture.lines.join("\n")));
    } catch { /* the run's other artifacts still stand */ }
  };
  const scheduleFlush = () => {
    if (flushTimer !== undefined) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      flushChain = flushChain.then(writeConsoleLog);
    }, 250);
  };
  const consoleCapture = installConsoleCapture(scheduleFlush);
  const results: AcceptanceCaptureResult[] = [];
  const sharedCanvas = document.createElement("canvas");
  sharedCanvas.width = CAPTURE_WIDTH;
  sharedCanvas.height = CAPTURE_HEIGHT;
  const sharedRuntime = new SceneRuntime(sharedCanvas, { enableParticles: true, renderBackend: options?.liveStartup ? "resource-graph" : "legacy-node-pipeline", pixelRatio: 1, macMediaCompatibility: /^Mac/i.test(navigator.platform) });
  try {
    for (const directory of directories) {
      onProgress(`开始捕获 ${directory}`);
      consoleCapture.lines.length = 0;
      currentSceneIdForLog = directory.replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? directory;
      try {
        results.push(await captureScene(directory, onProgress, options, { canvas: sharedCanvas, runtime: sharedRuntime }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[acceptance] ${directory} 失败:`, error);
        try {
          await saveArtifact(currentSceneIdForLog, "batch1_error.txt", new TextEncoder().encode(message));
        } catch { /* ignore secondary failure */ }
        results.push({
          sceneId: currentSceneIdForLog,
          directory,
          status: "failed",
          compatibilityStatus: "capture-failed",
          compatibilityReasons: [message],
          error: message,
        });
      } finally {
        await writeConsoleLog();
      }
    }
  } finally {
    if (flushTimer !== undefined) clearTimeout(flushTimer);
    await flushChain;
    consoleCapture.restore();
    sharedRuntime.dispose();
    sharedCanvas.remove();
  }
  onProgress(`全部完成：${results.filter((result) => result.status === "captured").length}/${results.length} 成功，产物在 tests/.scene-acceptance/`);
  // The index makes silently-missing scenes visible to the review agent.
  try {
    await saveArtifact("_index", "batch1_index.json", new TextEncoder().encode(JSON.stringify({
      capturedAt: new Date().toISOString(),
      attemptedDirectories: directories,
      results: results.map((result) => ({
        sceneId: result.sceneId,
        status: result.status,
        backendAccepted: result.backendAccepted,
        visualAccepted: result.visualAccepted,
        compatibilityStatus: result.compatibilityStatus,
        compatibilityReasons: result.compatibilityReasons,
        error: result.error,
      })),
    }, null, 2)));
  } catch { /* the per-scene artifacts still stand */ }
  return results;
}
