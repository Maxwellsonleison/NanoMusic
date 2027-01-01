import { SceneModelRuntime } from "./sceneModelRuntime.ts";
import type { PreparedSceneWallpaper } from "../visualLibrary";
import { windowsTargetPoolBudget } from "./sceneTargetResidency.ts";
import { runtimePlatform } from "../platform.ts";
import { SceneMobileGpuFence } from "./sceneMobileGpuFence.ts";
import { particlePerspectiveViewProjection, type ParticlePerspectiveSettings } from "./sceneParticleProjection.ts";
import { appendParticleTrail, PARTICLE_TRAIL_SEGMENTS, writeParticleTrailRow, type ParticleTrailSample } from "./sceneParticleTrail.ts";
import { SceneVideoSurface, sceneVideoSyncRate } from "./sceneVideoSurface.ts";
import { SceneMediaTextureOwner } from "./sceneMediaTextureOwner.ts";
import * as THREE from "three";
import { SceneFontOwner } from "./sceneFontOwner.ts";
import { PuppetClipRenderer } from "./scenePuppetClipRenderer.ts";
import { ImprovedNoise } from "three/examples/jsm/math/ImprovedNoise.js";
import { getMacVisualPolicy, startVisualAnimation, visualPixelRatio, observeSceneResolution, subscribeMacVisualPolicy } from "../macVisualPolicy.ts";
import { fitSceneLegacyTargets, sceneHighResolutionPixelRatio, SCENE_LEGACY_MAX_PIXELS } from "./sceneResolution.ts";
import { SceneFrameBudget } from "./sceneFrameBudget.ts";
import type { AudioNodeIR, BuiltinEffectIR, GroupNodeIR, ImageNodeIR, LightNodeIR, ParticleNodeIR, ParticleOscillationIR, ParticlePositionOscillationIR, ParticlePresetIR, PuppetAnimationLayerIR, RuntimeProperty, SceneCameraParallaxIR, SceneCameraShakeIR, SceneCompositeNodeIR, SceneIR, SceneDiagnostic, SceneParticleEnvironmentIR, SolidLayerNodeIR } from "./sceneIr.ts";
import { MAX_TRAIL_SAMPLES, SCENE_PARTICLE_BUDGET, evaluateIrisOffset, evaluateProperty, evaluateSceneCameraShake, evaluateSceneParticleEnvironment, evaluateScrollUv, evaluateSpriteSequenceFrame, isBuiltinEffectEnabled, partitionLocalShakeEffects, segmentOrderedLayerEffects, wallpaperLayerHitOrder, wallpaperLayerPaintOrder } from "./sceneIr.ts";
import { evaluateDynamicText, recognizeDynamicTextBinding } from "./sceneDynamicText.ts";
import { captureWallClockDate, captureWallClockMilliseconds } from "./sceneCaptureClock.ts";
import type { SceneAudioFrame } from "./sceneAudioBridge.ts";
import { silentSceneAudioFrame, wpeAudioSpectrum } from "./sceneAudioBridge.ts";
import { buildSceneScriptCoverageReport, SceneScriptCoreRuntime } from "./sceneScriptCore.ts";
import type { SceneScriptCoverageReport, SceneScriptRuntimeHealthReport } from "./sceneScriptCore.ts";
import { createSceneFrameSnapshot, createSceneScriptMediaSnapshot, isScenePackageFontPath, sceneTextCssFamily } from "./sceneScriptCompatibility.ts";
import type { SceneFrameSnapshot, SceneScriptMediaSnapshot } from "./sceneScriptCompatibility.ts";
import { genericImage2PuppetSurfaceBasis, inspectPuppetTrackTimeline, PUPPET_ATLAS_FLIP_Y, parsePuppetModel, samplePuppetTrack, samplePuppetTrackFrames } from "./scenePuppet.ts";
import type { PuppetAnimation, PuppetAnimationEvent, PuppetModel } from "./scenePuppet.ts";
import { advancePuppetLayerClock, composePuppetAttachmentLocal, createPuppetBindPose, initialPuppetLayerClock, puppetEulerToQuaternion, puppetPoseWeight, resolvePuppetAttachmentLocal, setPuppetLayerClockPlayback } from "./scenePuppetPose.ts";
import type { PuppetLayerClock, PuppetLayerPlayback } from "./scenePuppetPose.ts";
import { puppetAtlasFrameUv, samplePuppetAtlasFrame } from "./scenePuppetAtlas.ts";
import { SceneRenderExecutor } from "./sceneRenderExecutor.ts";
import { particleCutoutParameters, type RenderGraphIR, type RenderPassIR } from "./sceneRenderGraph.ts";
import { configureWpeLutTexture, ResourceGraphBackend, genericImageLightingProfile, packWpeRgSamplerPixels } from "./sceneGraphBackend.ts";
import { buildSceneFrameDemand } from "./sceneFrameDemand.ts";
import type { SceneLightInput } from "./sceneGraphBackend.ts";
import { mayExecuteLightingV1Candidate, packLightingV1Uniforms } from "./sceneLightingV1.ts";
import { hasNativeGenericImageLightingWitness } from "./sceneNativeMaterialWitness.ts";
import type { NativeMaterialShaderWitness } from "./sceneNativeMaterialWitness.ts";
import { FINAL_COMPOSITE_DECODE_CACHE_KEY, injectFinalCompositeSrgbDecode, readGraphTargetRgba8, supportsGraphHalfFloat } from "./sceneColorBoundary.ts";
import type { SceneRenderBackendId } from "./sceneGraphBackend.ts";
import { wpeAutosizeUvWindow, wpePuppetAtlasUvWindow } from "./sceneTextureUv.ts";
import { sceneImageBlendKind } from "./sceneImageBlend.ts";
import { WPE_SCENE_COLOR_TRANSFER, WPE_SCENE_IMAGE_BLEND_FRAGMENT_SHADER } from "./sceneShaderProcess.ts";

export type SceneTextureUv = {
  repeat: [number, number];
  offset: [number, number];
};

/** Apply a top-left source window inside an already selected sprite cell. */
export function composeSceneTextureUv(frame: SceneTextureUv, window: SceneTextureUv): SceneTextureUv {
  return {
    repeat: [frame.repeat[0] * window.repeat[0], frame.repeat[1] * window.repeat[1]],
    offset: [
      frame.offset[0] + frame.repeat[0] * window.offset[0],
      frame.offset[1] + frame.repeat[1] * window.offset[1],
    ],
  };
}

/**
 * Resource Graph is the production renderer. The persisted value is only a
 * diagnostic escape hatch, so stale/unknown values must never silently put
 * normal playback back on the legacy renderer.
 */
export function preferredSceneRenderBackend(storedOverride?: string | null): SceneRenderBackendId {
  return storedOverride === "legacy-node-pipeline" ? "legacy-node-pipeline" : "resource-graph";
}

/** A full-project quad is in design space. Its parent controls visibility
 * without moving, rotating or scaling the captured frame a second time. */
export function updateCompositeTransform(root: THREE.Object3D, capture: SceneCompositeNodeIR["capture"]) {
  if (capture !== "project") return;
  root.matrixWorldAutoUpdate = false;
  root.updateMatrix();
  root.matrixWorld.copy(root.matrix);
}

/** Limit simulation integration work without slowing Mac's visible timeline. */
export function sceneLiveFrameStep(intervalMs: number, continuousClock = false) {
  const elapsed = Number.isFinite(intervalMs) ? Math.max(0, intervalMs) / 1000 : 0;
  const delta = Math.min(0.1, elapsed);
  return { delta, elapsed: continuousClock ? elapsed : delta };
}

/**
 * Resolves the texture transform owned by the active backend. Legacy applies
 * Scroll through Three's texture transform; Graph restores the immutable
 * source/sequence window because its authored Scroll pass owns the phase.
 * Returning a complete transform also prevents backend switches and fixed
 * seeks from retaining mutable UV state from an earlier Legacy frame.
 */
export function sceneTextureUvForBackend(
  base: SceneTextureUv,
  scrollEffect: Extract<BuiltinEffectIR, { kind: "scroll" }> | undefined,
  backend: SceneRenderBackendId,
  timeSeconds: number,
  userPropertyValues: Readonly<Record<string, unknown>> = {},
): SceneTextureUv {
  if (!scrollEffect || backend === "resource-graph") {
    return { repeat: [...base.repeat], offset: [...base.offset] };
  }
  const scroll = evaluateScrollUv(scrollEffect, timeSeconds, userPropertyValues);
  return {
    repeat: [scroll.repeat[0] * base.repeat[0], scroll.repeat[1] * base.repeat[1]],
    offset: [base.offset[0] + scroll.offset[0] * base.repeat[0], base.offset[1] + scroll.offset[1] * base.repeat[1]],
  };
}

export type TextureArtifact = {
  id: string;
  url: string;
  /** Extracted R and G channel previews for TEX RG88 data.  `channelUrl`
   * predates multi-channel support and remains the R-channel URL so alpha
   * masks and particle paths keep their exact existing contract. */
  channelUrl?: string;
  channelGUrl?: string;
  channelLayout?: string;
  textureFormat?: string;
  mediaKind?: "video";
  /** `url` is an extracted single-channel preview rather than an RGBA display
   * preview.  It is safe as a particle alpha mask, never as a generic image. */
  channelFallback?: boolean;
  colorSpace: string;
};

/**
 * A package author can spell one texture as `./materials\\foo.tex`,
 * `/materials/foo.tex`, or `materials/foo.tex`.  Asset preparation stores a
 * canonical package path, whereas Effect overrides retain their authored
 * spelling.  Resolve only lexical aliases here (never arbitrary disk paths)
 * so the graph sampler ABI reaches the converted texture consistently.
 */
export function sceneArtifactPathKeys(path: string): string[] {
  const raw = path.trim().replaceAll("\\", "/").replace(/^file:\/\/+?/i, "");
  const collapse = (value: string) => {
    const parts: string[] = [];
    for (const part of value.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (parts.length > 0) parts.pop();
        continue;
      }
      parts.push(part);
    }
    return parts.join("/").toLocaleLowerCase();
  };
  const canonical = collapse(raw);
  const decoded = (() => {
    try { return collapse(decodeURIComponent(raw)); } catch { return canonical; }
  })();
  return [...new Set([path.toLocaleLowerCase(), raw.toLocaleLowerCase(), canonical, decoded].filter(Boolean))];
}

/**
 * Acceptance-only Puppet playback isolation.  `full` is the authored runtime
 * path.  The other modes deliberately hold one of the two independent Puppet
 * animation inputs at its reference frame so a capture can tell a skeletal
 * pose fault from a TEXS atlas fault without changing scene content.
 */
export type PuppetPlaybackMode = "full" | "atlas-only" | "pose-only";

export type RuntimeLoadResult = {
  loadedModelNodes?: number;
  renderedNodes: number;
  renderedImageNodes: number;
  renderedParticleNodes: number;
  hasPrimaryLayer: boolean;
  overlayOnly: boolean;
  scriptCoverage: SceneScriptCoverageReport;
  scriptHealth: SceneScriptRuntimeHealthReport;
  diagnostics: SceneDiagnostic[];
  executionPaths: { graphExecutor: number; legacyRuntime: number; isolated: number; preview: number };
};

/**
 * Pulse is a colour/alpha material pass, never a node transform.  The generic
 * resource graph can execute a compiler-validated Pulse shader directly; only
 * report isolation when the authored node has Pulse but its validated graph
 * has no corresponding pass.
 */
export function pulseMaterialPassIsIsolated(
  effects: ReadonlyArray<BuiltinEffectIR>,
  graphPassKinds: ReadonlySet<RenderPassIR["kind"]>,
): boolean {
  return effects.some((effect) => effect.kind === "pulse") && !graphPassKinds.has("pulse");
}

/**
 * The node-local runtime material intentionally leaves Puppet effects alone:
 * deforming the sparse atlas there would apply image effects in the wrong UV
 * domain.  A complete Resource Graph chain owns those effects only when it
 * first materializes the deformed mesh and every authored graph pass for the
 * node was accepted by the compiler.
 */
export function resourceGraphOwnsPuppetEffectChain(
  puppet: boolean,
  graphPassKinds: ReadonlySet<RenderPassIR["kind"]>,
  hasUnsupportedGraphPass: boolean,
): boolean {
  return puppet && graphPassKinds.has("puppet-raster") && !hasUnsupportedGraphPass;
}

/** A manifest may conservatively label an ordinary image as base-only before
 * package shaders are compiled. A validated generic WPE pass is the later,
 * stronger capability witness, provided no pass for that node was rejected. */
export function resourceGraphOwnsAuthoredEffectChain(
  graphPassKinds: ReadonlySet<RenderPassIR["kind"]>,
  hasUnsupportedGraphPass: boolean,
): boolean {
  if (hasUnsupportedGraphPass) return false;
  const effectKinds = new Set<RenderPassIR["kind"]>([
    "opacity-effect", "lut-color-grade", "procedural-worley", "scroll", "shake", "pulse", "spin", "fisheye",
    "iris", "uv-displacement", "water-ripple", "multi-stage-wave", "water-flow", "perspective", "refraction",
    "effect-compose", "blur-precise", "swing", "god-rays", "wpe-shader",
  ]);
  return [...graphPassKinds].some((kind) => effectKinds.has(kind));
}

/**
 * Bounds the legacy compatibility surface to the size that can contribute
 * useful detail to the presentation. The Resource Graph retains the authored
 * full-resolution target; allocating another source window and ping-pong pair
 * at 4K for every layer can otherwise exhaust the scene-wide target budget
 * before a later layer is reached.
 */
export function legacyColorPassTargetSize(
  sourceWidth: number,
  sourceHeight: number,
  rendererMaximumTextureSize: number,
  viewportWidth: number,
  viewportHeight: number,
  highResolution = false,
): [number, number] {
  const safeWidth = Math.max(1, Number.isFinite(sourceWidth) ? sourceWidth : 1);
  const safeHeight = Math.max(1, Number.isFinite(sourceHeight) ? sourceHeight : 1);
  const safeRendererMaximum = Math.max(1, Number.isFinite(rendererMaximumTextureSize) ? rendererMaximumTextureSize : 1);
  const presentationDimension = Math.max(
    1,
    Number.isFinite(viewportWidth) ? viewportWidth : 1,
    Number.isFinite(viewportHeight) ? viewportHeight : 1,
  );
  // 1536 preserves supersampling for the 1280x720 acceptance viewport. At
  // larger desktop sizes the compatibility path may grow to 2K, while the
  // graph-owned authored surface remains available at native 4K resolution.
  const usefulMaximumDimension = Math.min(highResolution ? 4096 : 2048, Math.max(1536, presentationDimension));
  const maximumDimension = Math.min(usefulMaximumDimension, safeRendererMaximum);
  const scale = Math.min(1, maximumDimension / Math.max(safeWidth, safeHeight));
  return [
    Math.max(1, Math.floor(safeWidth * scale)),
    Math.max(1, Math.floor(safeHeight * scale)),
  ];
}

type IrisEffectIR = Extract<BuiltinEffectIR, { kind: "iris" }>;
type WaterWaveEffectIR = Extract<BuiltinEffectIR, { kind: "water-wave" }>;

type WaterWaveBinding = {
  effect: WaterWaveEffectIR;
  projection?: THREE.Matrix3;
  maskSlot?: number;
  timeSlot?: number;
};

export const layerWaterWaveCapacity = 12;
const waterWaveChannels = ["r", "g", "b", "a"] as const;

export function waterWaveShaderSlot(index: number): { atlas: number; channel: typeof waterWaveChannels[number] } {
  if (!Number.isInteger(index) || index < 0 || index >= layerWaterWaveCapacity) {
    throw new RangeError(`WaterWave index ${index} is outside the supported range 0..${layerWaterWaveCapacity - 1}`);
  }
  return { atlas: Math.floor(index / waterWaveChannels.length), channel: waterWaveChannels[index % waterWaveChannels.length]! };
}
type MultiStageWaveEffectIR = Extract<BuiltinEffectIR, { kind: "multi-stage-wave" }>;
type FoliageSwayEffectIR = Extract<BuiltinEffectIR, { kind: "foliage-sway" }>;
type SwingEffectIR = Extract<BuiltinEffectIR, { kind: "swing" }>;
type WaterRippleEffectIR = Extract<BuiltinEffectIR, { kind: "water-ripple" }>;
type WaterFlowEffectIR = Extract<BuiltinEffectIR, { kind: "water-flow" }>;
type ShakeLocalEffectIR = Extract<BuiltinEffectIR, { kind: "shake-local" }>;
type GlitterEffectIR = Extract<BuiltinEffectIR, { kind: "glitter" }>;
type GodRaysEffectIR = Extract<BuiltinEffectIR, { kind: "god-rays" }>;
type BlurEffectIR = Extract<BuiltinEffectIR, { kind: "blur" }>;
type BlurPreciseEffectIR = Extract<BuiltinEffectIR, { kind: "blur-precise" }>;

/**
 * Legacy has a small, verified SceneColor adapter for tiled LUTs.  Its
 * visibility must follow the compiler's pass contract; otherwise a property
 * variant can apply LUT in one backend only and invalidate the comparison.
 */
export function legacySceneCompositeLutVisible(
  pass: Pick<RenderPassIR, "visibility"> | undefined,
  timeSeconds: number,
  userPropertyValues: Readonly<Record<string, unknown>>,
) {
  return pass?.visibility === undefined
    || evaluateProperty(pass.visibility, timeSeconds, userPropertyValues) !== false;
}
type OpacityMaskEffectIR = Extract<BuiltinEffectIR, { kind: "opacity-mask" }>;
type SpinEffectIR = Extract<BuiltinEffectIR, { kind: "spin" }>;
type FisheyeEffectIR = Extract<BuiltinEffectIR, { kind: "fisheye" }>;
type ScrollEffectIR = Extract<BuiltinEffectIR, { kind: "scroll" }>;
type PerspectiveEffectIR = Extract<BuiltinEffectIR, { kind: "perspective" }>;
type RefractionEffectIR = Extract<BuiltinEffectIR, { kind: "refraction" }>;
type LayerDisplacementOrder =
  | { kind: "iris"; index: number }
  | { kind: "water-wave"; index: number }
  | { kind: "foliage-sway" }
  | { kind: "swing"; index: number }
  | { kind: "water-ripple" };
type SwingBinding = { effect: SwingEffectIR; mask?: THREE.Texture };
type MultiStageWaveTextureBinding = { effect: MultiStageWaveEffectIR; effectIndex: number; mask?: THREE.Texture };
type ShakeTextureBinding = { effect: ShakeLocalEffectIR; effectIndex: number; flowMap: THREE.Texture; opacityMask?: THREE.Texture };
type WaterFlowTextureBinding = { effect: WaterFlowEffectIR; flowMap: THREE.Texture; phase: THREE.Texture };
type RefractionTextureBinding = { effect: RefractionEffectIR; normal: THREE.Texture };
type GlitterTextureBinding = { effect: GlitterEffectIR; effectIndex: number; mask?: THREE.Texture };
type GodRaysTextureBinding = { effect: GodRaysEffectIR; effectIndex: number; mask?: THREE.Texture };
type BlurTextureBinding = { effect: BlurEffectIR; effectIndex: number; mask?: THREE.Texture };
type BlurPreciseTextureBinding = { effect: BlurPreciseEffectIR; effectIndex: number; mask?: THREE.Texture };
type OpacityTextureBinding = { effect: OpacityMaskEffectIR; effectIndex: number; mask?: THREE.Texture; maskUvScale: [number, number] };
type LayerPipelineSegment =
  | { kind: "shake"; bindings: ShakeTextureBinding[] }
  | { kind: "displacement"; order: LayerDisplacementOrder[] }
  | { kind: "multi-stage-wave"; bindings: MultiStageWaveTextureBinding[] }
  | { kind: "water-flow"; binding: WaterFlowTextureBinding }
  | { kind: "perspective"; effect: PerspectiveEffectIR }
  | { kind: "refraction"; binding: RefractionTextureBinding }
  | { kind: "glitter"; binding: GlitterTextureBinding }
  | { kind: "god-rays"; binding: GodRaysTextureBinding }
  | { kind: "blur"; binding: BlurTextureBinding }
  | { kind: "blur-precise"; binding: BlurPreciseTextureBinding }
  | { kind: "opacity-effect"; binding: OpacityTextureBinding }
  | { kind: "spin"; effect: SpinEffectIR }
  | { kind: "fisheye"; effect: FisheyeEffectIR };

type RuntimeColorPass = {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial | THREE.ShaderMaterial;
  target: THREE.WebGLRenderTarget;
};

type RuntimeNode = {
  id: string;
  source: ImageNodeIR;
  root: THREE.Object3D;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial | THREE.ShaderMaterial>;
  texture: THREE.Texture;
  /** Immutable model autosize window. Dynamic sequence/scroll evaluation is
   * rebuilt from this value every frame instead of erasing the TEX crop. */
  sourceWindowUv: SceneTextureUv;
  scrollEffect?: ScrollEffectIR;
  irisEffects: IrisEffectIR[];
  waterWaveEffects: WaterWaveEffectIR[];
  multiStageWaveEffects: MultiStageWaveEffectIR[];
  foliageSwayEffect?: FoliageSwayEffectIR;
  waterRippleEffect?: WaterRippleEffectIR;
  waterFlowEffect?: WaterFlowEffectIR;
  shakeEffects: ShakeLocalEffectIR[];
  shakeMaterials: THREE.ShaderMaterial[];
  glitterMaterials: THREE.ShaderMaterial[];
  godRaysMaterials: THREE.ShaderMaterial[];
  opacityMaterials: { material: THREE.ShaderMaterial; effect: OpacityMaskEffectIR }[];
  fisheyeMaterials: { material: THREE.ShaderMaterial; effect: FisheyeEffectIR }[];
  animationMaterials: THREE.ShaderMaterial[];
  waterFlowMaterial?: THREE.ShaderMaterial;
  colorPasses: RuntimeColorPass[];
  animatedImage: boolean;
  audioPrimary: boolean;
  dynamicText?: { lastValue?: string; nextCheckAt: number; frameSample?: { start: number; frames: number } };
  scriptText?: { property: RuntimeProperty<string>; lastValue?: string };
  /** Local transform after Scene properties/effects, before an MDAT parent is applied. */
  authoredLocalMatrix: THREE.Matrix4;
  puppet?: RuntimePuppet;
};

type RuntimeLightNode = {
  source: LightNodeIR;
  root: THREE.Object3D;
  light: THREE.PointLight | THREE.DirectionalLight;
};

/** Exact, bounded genericimage2 LIGHTING material inputs.  Only the verified
 * Puppet profile reaches this adapter; other generic material permutations
 * retain their existing compatibility boundary. */
type GenericImageLightingInputs = {
  normalMap: THREE.Texture;
  /** WE's `rg88` normal maps are extracted as separate grayscale previews.
   * Keeping both source channels prevents an R value being accidentally used
   * for Y as well, which creates a scene-wide diagonal false highlight. */
  normalMapGreen?: THREE.Texture;
  lights: readonly SceneLightInput[];
  ambientColor: readonly [number, number, number];
};

/**
 * Explicit P2 diagnostic modes. They are available only to the isolated
 * LightingV1 probe; normal SceneRuntime construction leaves this material
 * adapter off altogether. Keeping the axes separate tells a bad normal-space
 * conversion from an uncalibrated renderer-produced light uniform.
 */
export type GenericImageLightingProbeMode = "full" | "flat-normal" | "ambient-only";

/**
 * `genericimage2` exposes `g_LightsColorPremultiplied`, a renderer-produced
 * ABI rather than a direct serialisation of the Scene's light objects.  The
 * PBR adapter is consequently opt-in per runtime: normal playback deliberately
 * remains on the authored unlit fallback, while the isolated LightingV1 probe
 * can render it against a native desktop reference without changing users'
 * scenes.
 */

type RuntimePuppet = {
  model: PuppetModel;
  geometry: THREE.BufferGeometry;
  positionAttribute: THREE.BufferAttribute;
  /** Skin these authored basis vectors alongside the vertices. They use
   * custom attribute names so Three's shader-prefix declarations cannot
   * collide with the genericimage2 compatibility shader. */
  normalAttribute: THREE.BufferAttribute;
  tangentAttribute: THREE.BufferAttribute;
  boneOrder: number[];
  animationBoneOrder: number[];
  localBindMatrices: THREE.Matrix4[];
  /** Global bind-space transforms are retained for attachment conformance
   * diagnostics. They are deliberately separate from the inverse matrices
   * used by CPU skinning. */
  globalBindMatrices: THREE.Matrix4[];
  inverseBindMatrices: THREE.Matrix4[];
  animationById: Map<number, PuppetAnimation>;
  layers: Array<{ source: PuppetAnimationLayerIR; clock: PuppetLayerClock; consumedAnimationEvents: Set<string> }>;
  lastAnimationEvents: Array<{ animationId: number; name: string; timeSeconds: number }>;
  worldPoseMatrices: THREE.Matrix4[];
  poseMatrices: THREE.Matrix4[];
};

/**
 * A Puppet texture atlas belongs to the primary pose layer, not the global
 * scene stopwatch.  Prefer the first visible non-additive layer (the authored
 * replacement pose); additive layers are overlays and must not restart the
 * base atlas when they are enabled.
 */
function puppetAtlasController(
  puppet: RuntimePuppet | undefined,
  elapsedSeconds: number,
  userPropertyValues: Readonly<Record<string, unknown>>,
) {
  if (!puppet) return undefined;
  const candidates = puppet.layers.flatMap((candidate) => {
    if (!evaluateProperty(candidate.source.visible, elapsedSeconds, userPropertyValues)) return [];
    if (evaluateProperty(candidate.source.blend, elapsedSeconds, userPropertyValues) <= 0) return [];
    const animation = puppet.animationById.get(candidate.source.animationId);
    return animation ? [{ candidate, animation }] : [];
  });
  const selected = candidates.find(({ candidate }) => !candidate.source.additive) ?? candidates[0];
  return selected ? {
    animationId: selected.animation.id,
    animation: selected.animation,
    clock: selected.candidate.clock,
  } : undefined;
}

type ParticleWave<T extends ParticleOscillationIR = ParticleOscillationIR> = {
  op: T;
  phase: Float32Array;
  frequency: Float32Array;
  peak: Float32Array;
  axisPhases?: Float32Array;
};

type RuntimeParticleNode = {
  trail?: { samples: ParticleTrailSample[][]; pixels: Float32Array<ArrayBuffer>; texture: THREE.DataTexture };
  source: ParticleNodeIR;
  /** An instanced quad mesh. `points` is retained as the runtime field name
   * for the graph/legacy composition interface, not as a PointSprite claim. */
  points: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  positions: Float32Array<ArrayBuffer>;
  basePositions: Float32Array<ArrayBuffer>;
  velocities: Float32Array<ArrayBuffer>;
  baseColors: Float32Array<ArrayBuffer>;
  ages: Float32Array<ArrayBuffer>;
  lifetimes: Float32Array<ArrayBuffer>;
  positionWaves: ParticleWave<ParticlePositionOscillationIR>[];
  alphaWaves: ParticleWave[];
  sizeWaves: ParticleWave[];
  waveOffsets?: Float32Array;
  turbulenceSpeeds: Float32Array<ArrayBuffer>;
  operatorTurbulenceSpeeds: Float32Array<ArrayBuffer>;
  operatorTurbulencePhases: Float32Array<ArrayBuffer>;
  baseSizes: Float32Array<ArrayBuffer>;
  rotations: Float32Array<ArrayBuffer>;
  tilts: Float32Array<ArrayBuffer>;
  tiltVelocities: Float32Array<ArrayBuffer>;
  angularVelocities: Float32Array<ArrayBuffer>;
  baseAlphas: Float32Array<ArrayBuffer>;
  frameSeeds: Float32Array<ArrayBuffer>;
  frames: Float32Array<ArrayBuffer>;
  stretches: Float32Array<ArrayBuffer>;
  /** Event-follow is instanced per parent particle in Wallpaper Engine.  The
   * aggregate GPU mesh keeps that association explicitly so every live child
   * particle inherits its selected parent's displacement after birth. */
  followParentIndices: Int32Array<ArrayBuffer>;
  followParentPositions: Float32Array<ArrayBuffer>;
  activeCount: number;
  spawnAccumulator: number;
  // EventFollow owns one emitter clock per *parent* slot. A negative
  // clock marks a fresh slot that has not emitted its initial burst.
  follow?: { clocks: Float64Array; counts: Uint32Array; limit: number };
  /** Monotonic birth sequence used by spawn initializers. Unlike the live
   * array index, this continues when a dead slot is recycled. */
  spawnSequence: number;
  trailOffsets: THREE.InstancedBufferAttribute[];
  initialBurstPending: boolean;
  colorDirty: boolean;
  frameDirty: boolean;
  stretchDirty: boolean;
  /** Per-system deterministic PRNG state. Acceptance seeks reproduce the
   * exact same particle field after reset, not a merely similar random one. */
  randomState: number;
};

type RuntimeGroupNode = {
  source: GroupNodeIR;
  root: THREE.Object3D;
  /** Local transform after authored Scene properties, before an MDAT anchor. */
  authoredLocalMatrix: THREE.Matrix4;
};
type RuntimeAudioNode = { source: AudioNodeIR; audio: HTMLAudioElement };
type RuntimeGeneratedNode = {
  id: string;
  source: SolidLayerNodeIR | SceneCompositeNodeIR;
  root: THREE.Object3D;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial | THREE.ShaderMaterial>;
};

type RuntimeLifecycleEvent = {
  phase: string;
  elapsedSeconds: number;
  wallMilliseconds: number;
  nodeId?: string;
  detail?: string;
};

export type SceneAudioProvider = (deltaSeconds: number) => SceneAudioFrame;

export function normalizeScenePixelRatio(requested: number | undefined, fallback: number) {
  const value = Number.isFinite(requested) && Number(requested) > 0
    ? Number(requested)
    : Number.isFinite(fallback) && fallback > 0 ? fallback : 1;
  return Math.min(2, Math.max(0.25, value));
}

export type SceneRuntimeOptions = {
  mobileMediaCompatibility?: boolean;
  enableModels3D?: boolean;
  modelShaderUrls?: (path: string) => string[];
  onModelFailure?: (message: string) => void;
  /** Opt-in Mac host media bindings and design-space layer projection. */
  macMediaCompatibility?: boolean;
  enableParticles?: boolean;
  renderBackend?: SceneRenderBackendId;
  /** Override browser DPI for deterministic offscreen/native comparison. */
  pixelRatio?: number;
  /**
   * Acceptance-only LightingV1 material experiment. Never enable this for
   * ordinary scene playback: the native desktop oracle must approve each ABI
   * stage before the compatibility default changes.
   */
  experimentalGenericImageLightingPbr?: boolean;
  /** Native-capture hand-off only. Material metadata is never a witness. */
  nativeMaterialShaderWitnesses?: readonly NativeMaterialShaderWitness[];
  /** Diagnostic-only LightingV1 axis; ignored unless the experimental PBR
   * material is explicitly enabled for this runtime. */
  experimentalGenericImageLightingPbrMode?: GenericImageLightingProbeMode;
};
export type PuppetAnimationLayerControl = { playback: PuppetLayerPlayback; frame?: number };

/** Fractional frame position, matching common_particles.h's normalized lifetime. */
export function particleSpriteFrame(sequence: NonNullable<ParticleNodeIR["sequence"]>, age: number, lifetime: number, multiplier: number, seed: number): number {
  if (sequence.mode === "random-frame") return Math.min(sequence.frameCount - 1, Math.max(0, Math.floor(seed)));
  const phase = Math.max(0, Number.isFinite(age) ? age : 0) / Math.max(0.001, lifetime) * Math.max(0, Number.isFinite(multiplier) ? multiplier : 1);
  return (phase - Math.floor(phase)) * sequence.frameCount;
}

/** Bounded turbulent birth direction; the native noise kernel remains unverified. */
const particleNoise = new ImprovedNoise();

export function particleRandomScalar(bounds: readonly [number, number], exponent: number, unitRandom: number) {
  // High exponents bias toward the first authored endpoint, including reversed ranges.
  const weight = Math.pow(THREE.MathUtils.clamp(unitRandom, 0, 1), Math.max(0, exponent));
  return bounds[0] + (bounds[1] - bounds[0]) * weight;
}

export function particleOrientationBasis(orientation?: ParticlePresetIR["orientation"], worldToLocal?: THREE.Matrix4) {
  const axis = new THREE.Vector3(...(orientation?.axis ?? [0, 1, 0]));
  if (axis.lengthSq() < 1e-9) axis.set(0, 1, 0);
  axis.normalize();
  let right = new THREE.Vector3(1, 0, 0), up = new THREE.Vector3(0, 1, 0), forward = new THREE.Vector3(0, 0, 1);
  if (orientation?.mode === "upright") {
    up = axis;
    right.crossVectors(up, forward);
    if (right.lengthSq() < 1e-9) right.set(1, 0, 0);
    right.normalize();
    forward.crossVectors(right, up).normalize();
  } else if (orientation?.mode === "fixed") {
    forward = axis;
    right.crossVectors(Math.abs(axis.y) < 0.9 ? up : new THREE.Vector3(0, 0, 1), axis).normalize();
    up.crossVectors(forward, right).normalize();
  }
  if (orientation?.worldSpace && worldToLocal) {
    right.transformDirection(worldToLocal);
    up.transformDirection(worldToLocal);
    forward.transformDirection(worldToLocal);
  }
  return { right: right.toArray() as [number, number, number], up: up.toArray() as [number, number, number], forward: forward.toArray() as [number, number, number] };
}

export function particleTurbulentBirthVelocity(config: NonNullable<ParticlePresetIR["turbulence"]>, speed: number, phase: number, position: readonly [number, number, number] = [0, 0, 0], time = 0): [number, number, number] {
  const forward = new THREE.Vector3(...(config.forward ?? [0, 1, 0]));
  if (forward.lengthSq() < 1e-9) forward.set(0, 1, 0);
  forward.normalize();
  const normal = new THREE.Vector3(...(config.normal ?? [0, 0, 1]));
  const right = new THREE.Vector3().crossVectors(normal, forward);
  if (right.lengthSq() < 1e-9) right.crossVectors(Math.abs(forward.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0), forward);
  right.normalize();
  const noise = particleNoise.noise(position[0] * 0.01 + phase, position[1] * 0.01 + time * (config.timeScale ?? 0.1), position[2] * 0.01 + phase * 0.7);
  // Scale controls angular spread, not velocity amplitude; Offset rotates
  // the stream around its normal. This preserves the documented scale=0
  // straight stream and lets offset=3 turn falling petals downward.
  const angle = noise * Math.PI * config.scale + config.offset;
  const direction = forward.multiplyScalar(Math.cos(angle)).addScaledVector(right, Math.sin(angle));
  return direction.normalize().multiplyScalar(Math.max(0, Number.isFinite(speed) ? speed : 0)).toArray() as [number, number, number];
}

function createPuppetGeometry(model: PuppetModel) {
  const geometry = new THREE.BufferGeometry();
  // MDL vertices and Scene object origins share Wallpaper Engine's scene
  // coordinate system.  Texture rows need their own UV conversion, but
  // mirroring the geometry Y axis here moves an otherwise valid Puppet out
  // of its parent group's frame (and makes attachment offsets incorrect).
  const positionAttribute = new THREE.BufferAttribute(new Float32Array(model.positions), 3);
  positionAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", positionAttribute);
  const canonicalNormal = new Float32Array(model.positions.length);
  const canonicalTangent = new Float32Array(model.positions.length);
  for (let vertex = 0; vertex < model.positions.length / 3; vertex += 1) {
    canonicalNormal[vertex * 3 + 2] = 1;
    canonicalTangent[vertex * 3] = 1;
  }
  // genericimage2's builtin vertex shader ignores the MDL's optional surface
  // basis and begins from a canonical 2D normal/tangent before skinning. Keep
  // parsed metadata intact on PuppetModel for future 3D material profiles.
  const normalAttribute = new THREE.BufferAttribute(canonicalNormal, 3);
  const tangentAttribute = new THREE.BufferAttribute(canonicalTangent, 3);
  normalAttribute.setUsage(THREE.DynamicDrawUsage);
  tangentAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("puppetNormal", normalAttribute);
  geometry.setAttribute("puppetTangent", tangentAttribute);
  geometry.setAttribute("uv", new THREE.BufferAttribute(model.uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(model.indices, 1));
  if (model.clipping) geometry.userData.puppetClipping = model.clipping;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, positionAttribute, normalAttribute, tangentAttribute };
}

function createRuntimePuppet(model: PuppetModel, layers: PuppetAnimationLayerIR[]): RuntimePuppet {
  const { geometry, positionAttribute, normalAttribute, tangentAttribute } = createPuppetGeometry(model);
  const animationById = new Map(model.animations.map((animation) => [animation.id, animation]));
  const { boneOrder, animationBoneOrder, localBindMatrices, globalBindMatrices, inverseBindMatrices } = createPuppetBindPose(model);
  return {
    model,
    positionAttribute,
    normalAttribute,
    tangentAttribute,
    boneOrder,
    animationBoneOrder,
    localBindMatrices,
    globalBindMatrices,
    inverseBindMatrices,
    animationById,
    layers: layers.map((source) => ({
      source,
      clock: initialPuppetLayerClock(source, animationById.get(source.animationId)),
      consumedAnimationEvents: new Set<string>(),
    })),
    lastAnimationEvents: [],
    worldPoseMatrices: model.bones.map(() => new THREE.Matrix4()),
    poseMatrices: model.bones.map(() => new THREE.Matrix4()),
    geometry,
  };
}

function crossedPuppetAnimationEvents(animation: PuppetAnimation, previousSeconds: number, nextSeconds: number) {
  if (nextSeconds <= previousSeconds || animation.events.length === 0) return [] as PuppetAnimationEvent[];
  const cycleSeconds = animation.frameCount / animation.fps;
  if (!Number.isFinite(cycleSeconds) || cycleSeconds <= 0) return [] as PuppetAnimationEvent[];
  const periodSeconds = animation.mode === "mirror" ? cycleSeconds * 2 : cycleSeconds;
  const firstCycle = Math.max(0, Math.floor(previousSeconds / periodSeconds));
  const lastCycle = Math.min(firstCycle + 128, Math.floor(nextSeconds / periodSeconds));
  const crossings: PuppetAnimationEvent[] = [];
  for (let cycle = firstCycle; cycle <= lastCycle; cycle += 1) {
    for (const event of animation.events) {
      const eventSeconds = Math.min(Math.max(0, event.timeSeconds), cycleSeconds);
      const absoluteSeconds = cycle * periodSeconds + eventSeconds;
      if (absoluteSeconds > previousSeconds + 1e-8 && absoluteSeconds <= nextSeconds + 1e-8) crossings.push(event);
    }
  }
  return crossings;
}

function trackHasAuthoredTransform(track: PuppetAnimation["tracks"][number]) {
  const values = track.keyframes;
  for (let offset = 0; offset < values.length; offset += 9) {
    const positionOrRotation = Math.max(
      Math.abs(values[offset]), Math.abs(values[offset + 1]), Math.abs(values[offset + 2]),
      Math.abs(values[offset + 3]), Math.abs(values[offset + 4]), Math.abs(values[offset + 5]),
    );
    const scaleIsZero = Math.max(Math.abs(values[offset + 6]), Math.abs(values[offset + 7]), Math.abs(values[offset + 8])) <= 1e-6;
    const scaleIsOne = Math.max(Math.abs(values[offset + 6] - 1), Math.abs(values[offset + 7] - 1), Math.abs(values[offset + 8] - 1)) <= 1e-6;
    if (positionOrRotation > 1e-6 || (!scaleIsZero && !scaleIsOne)) return true;
  }
  return false;
}

function updateRuntimePuppet(
  puppet: RuntimePuppet,
  deltaSeconds: number,
  sceneElapsedSeconds: number,
  userPropertyValues: Readonly<Record<string, unknown>>,
  freezePose = false,
) {
  // MDLV0023 uses the same bind-pose/inverse-bind skinning convention as the
  // other supported MDL profiles.  Its earlier static shortcut skipped the
  // final affine chain entirely, so attached body parts could never follow
  // their animation layers.
  const emittedEvents: Array<{ animationId: number; name: string; timeSeconds: number }> = [];
  // MDLA event delivery belongs to the producer layer's cursor. Advance all
  // visible producers first, then release any statically-mapped consumers.
  for (const runtimeLayer of puppet.layers) {
    const { source: layer } = runtimeLayer;
    if (!evaluateProperty(layer.visible, sceneElapsedSeconds, userPropertyValues)) continue;
    const animation = puppet.animationById.get(layer.animationId);
    if (!animation || runtimeLayer.clock.playback !== "running") continue;
    const previousSeconds = runtimeLayer.clock.elapsedSeconds;
    runtimeLayer.clock = advancePuppetLayerClock(runtimeLayer.clock, deltaSeconds, evaluateProperty(layer.rate, sceneElapsedSeconds, userPropertyValues));
    for (const event of crossedPuppetAnimationEvents(animation, previousSeconds, runtimeLayer.clock.elapsedSeconds)) {
      emittedEvents.push({ animationId: animation.id, name: event.name, timeSeconds: event.timeSeconds });
    }
  }
  const emittedNames = new Set(emittedEvents.map((event) => event.name));
  for (const runtimeLayer of puppet.layers) {
    const trigger = runtimeLayer.source.startOnAnimationEvent;
    if (!trigger || !emittedNames.has(trigger.name)) continue;
    const key = `${trigger.name}:${runtimeLayer.source.animationId}`;
    if (trigger.once && runtimeLayer.consumedAnimationEvents.has(key)) continue;
    runtimeLayer.clock = setPuppetLayerClockPlayback(runtimeLayer.clock, "running");
    if (trigger.once) runtimeLayer.consumedAnimationEvents.add(key);
  }
  puppet.lastAnimationEvents = emittedEvents;
  const activeLayers = puppet.layers.flatMap((runtimeLayer) => {
    const { source: layer } = runtimeLayer;
    // A statically declared SceneScript init() may intentionally hold an
    // animation layer at its reference frame until an engine event resumes
    // it. `stop()` freezes that layer at frame zero; it does not remove its
    // pose from the skeleton. Dropping it changes the bind chain and can pull
    // independently attached head/hair meshes apart.
    if (!evaluateProperty(layer.visible, sceneElapsedSeconds, userPropertyValues)) return [];
    const animation = puppet.animationById.get(layer.animationId);
    if (!animation) return [];
    const blend = THREE.MathUtils.clamp(evaluateProperty(layer.blend, sceneElapsedSeconds, userPropertyValues), 0, layer.additive ? 8 : 1);
    if (blend <= 0) return [];
    // A sprite-sheet Puppet has two authored animation channels: MDLA changes
    // mesh pose while TEXS changes the sampled cell.  Keeping the layer clock
    // running but sampling pose at t=0 is an acceptance-only isolation mode;
    // it is not a fallback and cannot affect ordinary playback.
    return [{ layer, animation, blend, sampleElapsedSeconds: freezePose ? 0 : runtimeLayer.clock.elapsedSeconds }];
  });
  // MDLA layers are not averaged pose clips. A non-additive layer supplies
  // one absolute frame-zero replacement pose for each authored bone; every
  // visible layer then contributes only its frame-zero delta. Additive layers
  // therefore cannot dilute the body anchor before their own event starts.
  // This is the same replacement-plus-delta model used by open-wallpaper-
  // engine's WPPuppet runtime and preserves stopped layers at their frame 0.
  const localPosition = new THREE.Vector3();
  const localRotation = new THREE.Quaternion();
  const localScale = new THREE.Vector3();
  const targetPosition = new THREE.Vector3();
  const targetRotation = new THREE.Quaternion();
  const targetScale = new THREE.Vector3();
  const basePosition = new THREE.Vector3();
  const baseScale = new THREE.Vector3();
  const leftRotation = new THREE.Quaternion();
  const rightRotation = new THREE.Quaternion();
  const baseRotation = new THREE.Quaternion();
  const inverseBaseRotation = new THREE.Quaternion();
  const deltaRotation = new THREE.Quaternion();
  const weightedRotation = new THREE.Quaternion();
  const localPose = new THREE.Matrix4();
  for (const boneIndex of puppet.animationBoneOrder) {
    puppet.localBindMatrices[boneIndex].decompose(localPosition, localRotation, localScale);
    const replacement = activeLayers.find(({ layer, animation, blend, sampleElapsedSeconds }) => {
      if (layer.additive) return false;
      const track = animation.tracks[boneIndex];
      if (!track || !trackHasAuthoredTransform(track)) return false;
      // A non-additive MDLA track becomes the frame-zero replacement only
      // while its own sampled blend curves actually contribute.  The
      // Wallpaper Engine layer contract is per-bone: an authored track whose
      // curve is at zero must not replace a lower layer's base pose merely
      // because it exists in the animation file.
      const frameSample = samplePuppetTrackFrames(animation, track, sampleElapsedSeconds);
      return puppetPoseWeight(animation, boneIndex, frameSample, blend) > 0;
    });
    if (replacement) {
      const track = replacement.animation.tracks[boneIndex];
      basePosition.set(track.keyframes[0], track.keyframes[1], track.keyframes[2]);
      baseScale.set(track.keyframes[6], track.keyframes[7], track.keyframes[8]);
      puppetEulerToQuaternion(baseRotation, track.keyframes[3], track.keyframes[4], track.keyframes[5]);
      localPosition.copy(basePosition);
      localScale.copy(baseScale);
      localRotation.copy(baseRotation);
    }
    for (let layerIndex = 0; layerIndex < activeLayers.length; layerIndex += 1) {
      const { layer, animation, blend, sampleElapsedSeconds } = activeLayers[layerIndex];
      const track = animation?.tracks[boneIndex];
      if (!track || track.keyframes.length < 9 || !trackHasAuthoredTransform(track)) continue;
      const transform = samplePuppetTrack(animation, track, sampleElapsedSeconds);
      const frameSample = samplePuppetTrackFrames(animation, track, sampleElapsedSeconds);
      targetPosition.set(transform[0], transform[1], transform[2]);
      targetScale.set(transform[6], transform[7], transform[8]);
      const keyframes = track.keyframes;
      const leftOffset = frameSample.left * 9;
      const rightOffset = frameSample.right * 9;
      puppetEulerToQuaternion(leftRotation, keyframes[leftOffset + 3], keyframes[leftOffset + 4], keyframes[leftOffset + 5]);
      puppetEulerToQuaternion(rightRotation, keyframes[rightOffset + 3], keyframes[rightOffset + 4], keyframes[rightOffset + 5]);
      targetRotation.copy(leftRotation).slerp(rightRotation, frameSample.blend);
      basePosition.set(keyframes[0], keyframes[1], keyframes[2]);
      baseScale.set(keyframes[6], keyframes[7], keyframes[8]);
      puppetEulerToQuaternion(baseRotation, keyframes[3], keyframes[4], keyframes[5]);
      const deltaWeight = puppetPoseWeight(animation, boneIndex, frameSample, blend);
      targetPosition.sub(basePosition);
      targetScale.sub(baseScale);
      localPosition.addScaledVector(targetPosition, deltaWeight);
      localScale.addScaledVector(targetScale, deltaWeight);
      inverseBaseRotation.copy(baseRotation).invert();
      deltaRotation.copy(targetRotation).multiply(inverseBaseRotation);
      weightedRotation.identity().slerp(deltaRotation, deltaWeight);
      localRotation.multiply(weightedRotation);
    }
    localPose.compose(localPosition, localRotation, localScale);
    const parent = puppet.model.bones[boneIndex].animationParent ?? puppet.model.bones[boneIndex].parent;
    if (parent >= 0) puppet.worldPoseMatrices[boneIndex].multiplyMatrices(puppet.worldPoseMatrices[parent], localPose);
    else puppet.worldPoseMatrices[boneIndex].copy(localPose);
    puppet.poseMatrices[boneIndex].multiplyMatrices(puppet.worldPoseMatrices[boneIndex], puppet.inverseBindMatrices[boneIndex]);
  }
  const output = puppet.positionAttribute.array as Float32Array;
  const normalOutput = puppet.normalAttribute.array as Float32Array;
  const tangentOutput = puppet.tangentAttribute.array as Float32Array;
  const { positions, skinIndices, skinWeights } = puppet.model;
  const genericImageBasis = genericImage2PuppetSurfaceBasis();
  for (let vertexIndex = 0; vertexIndex < positions.length / 3; vertexIndex += 1) {
    const x = positions[vertexIndex * 3];
    const y = positions[vertexIndex * 3 + 1];
    const z = positions[vertexIndex * 3 + 2];
    let skinnedX = 0;
    let skinnedY = 0;
    let skinnedZ = 0;
    const [normalX, normalY, normalZ] = genericImageBasis.normal;
    const [tangentX, tangentY, tangentZ] = genericImageBasis.tangent;
    let skinnedNormalX = 0;
    let skinnedNormalY = 0;
    let skinnedNormalZ = 0;
    let skinnedTangentX = 0;
    let skinnedTangentY = 0;
    let skinnedTangentZ = 0;
    let influenced = false;
    for (let influence = 0; influence < 4; influence += 1) {
      const weight = skinWeights[vertexIndex * 4 + influence];
      if (weight <= 1e-6) continue;
      influenced = true;
      const elements = puppet.poseMatrices[skinIndices[vertexIndex * 4 + influence]].elements;
      skinnedX += (elements[0] * x + elements[4] * y + elements[8] * z + elements[12]) * weight;
      skinnedY += (elements[1] * x + elements[5] * y + elements[9] * z + elements[13]) * weight;
      skinnedZ += (elements[2] * x + elements[6] * y + elements[10] * z + elements[14]) * weight;
      skinnedNormalX += (elements[0] * normalX + elements[4] * normalY + elements[8] * normalZ) * weight;
      skinnedNormalY += (elements[1] * normalX + elements[5] * normalY + elements[9] * normalZ) * weight;
      skinnedNormalZ += (elements[2] * normalX + elements[6] * normalY + elements[10] * normalZ) * weight;
      skinnedTangentX += (elements[0] * tangentX + elements[4] * tangentY + elements[8] * tangentZ) * weight;
      skinnedTangentY += (elements[1] * tangentX + elements[5] * tangentY + elements[9] * tangentZ) * weight;
      skinnedTangentZ += (elements[2] * tangentX + elements[6] * tangentY + elements[10] * tangentZ) * weight;
    }
    // Unbound vertices retain the position and basis from createPuppetGeometry.
    if (!influenced) continue;
    output[vertexIndex * 3] = skinnedX;
    output[vertexIndex * 3 + 1] = skinnedY;
    output[vertexIndex * 3 + 2] = skinnedZ;
    normalOutput[vertexIndex * 3] = skinnedNormalX;
    normalOutput[vertexIndex * 3 + 1] = skinnedNormalY;
    normalOutput[vertexIndex * 3 + 2] = skinnedNormalZ;
    tangentOutput[vertexIndex * 3] = skinnedTangentX;
    tangentOutput[vertexIndex * 3 + 1] = skinnedTangentY;
    tangentOutput[vertexIndex * 3 + 2] = skinnedTangentZ;
  }
  puppet.positionAttribute.needsUpdate = true;
  puppet.normalAttribute.needsUpdate = true;
  puppet.tangentAttribute.needsUpdate = true;
}

/** Restore a Puppet's animation cursors and skinned geometry to authored t=0. */
function resetRuntimePuppet(puppet: RuntimePuppet, userPropertyValues: Readonly<Record<string, unknown>>) {
  for (const layer of puppet.layers) {
    layer.clock = initialPuppetLayerClock(layer.source, puppet.animationById.get(layer.source.animationId));
    layer.consumedAnimationEvents.clear();
  }
  puppet.lastAnimationEvents = [];
  updateRuntimePuppet(puppet, 0, 0, userPropertyValues);
}

export class SceneRuntime {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private modelRuntime?: SceneModelRuntime;
  private modelScripts?: import("./sceneModelScripts.ts").SceneModelScripts;
  private readonly modelOptions: Pick<SceneRuntimeOptions, "enableModels3D" | "modelShaderUrls" | "onModelFailure">;
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20_000);
  private readonly nodes = new Map<string, RuntimeNode>();
  private readonly generatedNodes = new Map<string, RuntimeGeneratedNode>();
  private readonly groupNodes = new Map<string, RuntimeGroupNode>();
  /** Formal light inputs. MeshBasic/RawShader paths do not consume these yet,
   * but retaining real Three lights keeps transforms/parenting ready for the
   * genericimage and WPE uniform adapters. */
  private readonly lightNodes = new Map<string, RuntimeLightNode>();
  private readonly particleNodes = new Map<string, RuntimeParticleNode>();
  /** Event children indexed by the parent lifecycle boundary that triggers them. */
  private readonly particleEventSpawnChildren = new Map<string, RuntimeParticleNode[]>();
  private readonly particleEventDeathChildren = new Map<string, RuntimeParticleNode[]>();
  /** Fractional fixed-step time retained between render frames. */
  private particleSimulationRemainderSeconds = 0;
  private readonly audioNodes = new Map<string, RuntimeAudioNode>();
  private readonly textures = new Set<THREE.Texture>();
  private readonly puppetClipTextures = new Map<string, THREE.Texture>();
  private legacyPuppetClipping?: PuppetClipRenderer;
  private readonly renderTargets = new Set<THREE.WebGLRenderTarget>();
  private readonly renderExecutor = new SceneRenderExecutor();
  /**
   * Dual render backends: the resource graph is the unified production path
   * and executes the compiled graph pass by pass. The legacy node renderer is
   * retained as an explicit diagnostic fallback for scenes without a graph.
   */
  private renderBackendId: SceneRenderBackendId;
  private readonly experimentalGenericImageLightingPbr: boolean;
  private readonly nativeMaterialShaderWitnesses: readonly NativeMaterialShaderWitness[];
  private readonly experimentalGenericImageLightingPbrMode: GenericImageLightingProbeMode;
  private graphBackend?: ResourceGraphBackend;
  // The browser-owned default framebuffer is not a scene resource: WebView
  // composition is allowed to discard or partially repaint it between frames.
  // Keep the graph's FinalComposite in an explicit persistent target, then
  // present that target in a separate, side-effect-free copy pass.  Apart from
  // making the output deterministic, this is what lets pause freeze exactly
  // the last fully composited scene instead of depending on browser backbuffer
  // retention.
  private finalCompositeTarget: THREE.WebGLRenderTarget | undefined;
  private readonly finalCompositeScene = new THREE.Scene();
  private readonly finalCompositeCamera = new THREE.Camera();
  private readonly finalCompositeGeometry = new THREE.PlaneGeometry(2, 2);
  private finalCompositeDecodeSrgb = false;
  private finalCompositeShader: { uniforms: Record<string, { value: unknown }> } | undefined;
  private readonly finalCompositeMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private sceneLayerTarget: THREE.WebGLRenderTarget | undefined;
  private sceneBlendScratchTarget: THREE.WebGLRenderTarget | undefined;
  /** Opt-in acceptance evidence for legacy SceneColor operations. */
  private recordLegacyCompositionDumps = false;
  private legacyCompositionDumpNodeIds: ReadonlySet<string> | undefined;
  private legacyCompositionDumps: { resourceId: string; width: number; height: number; pixels: Uint8Array }[] = [];
  private readonly sceneBlendScene = new THREE.Scene();
  private readonly sceneBlendMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uParticleBlend: { value: 0 },
      uSceneColor: { value: null },
      uLayerColor: { value: null },
      uBlendMode: { value: 0 },
    },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: WPE_SCENE_IMAGE_BLEND_FRAGMENT_SHADER,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    transparent: false,
    toneMapped: false,
  });
  private readonly sceneTargetCopyScene = new THREE.Scene();
  private readonly sceneTargetCopyMaterial = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: null } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: "varying vec2 vUv; uniform sampler2D uMap; void main() { gl_FragColor = texture2D(uMap, vUv); }",
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    transparent: false,
    toneMapped: false,
  });
  // A pause cannot rely on either the browser framebuffer or a live Scene
  // target. Both may be cleared/resized after the player state changes. Keep
  // an independent, alpha-opaque copy of the last fully presented composite.
  private pausedCompositeTarget: THREE.WebGLRenderTarget | undefined;
  private pausedCompositeCaptured = false;
  private readonly pausedCompositeScene = new THREE.Scene();
  private readonly pausedCompositeMaterial = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: null } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    // Keep the copy linear inside its target, and apply the renderer's display
    // transfer when presenting to the canvas, just like the live composite.
    fragmentShader: "varying vec2 vUv; uniform sampler2D uMap; void main() { gl_FragColor = vec4(texture2D(uMap, vUv).rgb, 1.0);\n#include <colorspace_fragment>\n}",
    depthTest: false,
    depthWrite: false,
    transparent: false,
    toneMapped: false,
  });
  private atlasPixels = 0;
  private colorPassPixels = 0;
  private readonly colorPassSourceSizes = new Map<THREE.WebGLRenderTarget, [number, number]>();
  private legacyHighResolutionApplied = false;
  private readonly requestedPixelRatio?: number;
  private designSize: [number, number] = [1920, 1080];
  private particlePerspective: ParticlePerspectiveSettings = { fov: 50, near: 0.01, far: 10000, distance: 1000 };
  private ambientColor: [number, number, number] = [0, 0, 0];
  private particleEnvironment: SceneParticleEnvironmentIR | undefined;
  private width = 1;
  private height = 1;
  private debug = false;
  private debugRoot = new THREE.Group();
  private frameHandle: number | undefined;
  private lastFrameTime: number | undefined;
  /**
   * Browser presentation cadence, deliberately separate from the graph
   * backend's CPU submission time.  `requestAnimationFrame` is the earliest
   * reliable place to see a missed frame caused by either CPU work, GPU queue
   * pressure, or WebView scheduling.  Keep a bounded rolling window so a
   * one-off shader compilation during load cannot taint a later diagnosis.
   */
  private readonly framePacingIntervalsMs: number[] = [];
  private lastFramePacingMs = 0;
  private readonly liveFrameBudget = new SceneFrameBudget();
  // Android may promote spare capacity to 60, but saturated scenes retain
  // the original 30fps ceiling to leave native IPC delivery headroom. No
  // graph work is omitted, and the two-frame GPU fence remains authoritative.
  private readonly mobileFrameBudget = new SceneFrameBudget(30);
  private livePerformanceProbe = false;
  private mediaFramePending = false;
  private coalescedMediaUpdates = 0;
  private elapsedSeconds = 0;
  /** See `setPuppetPlaybackMode`; always `full` outside targeted acceptance. */
  private puppetPlaybackMode: PuppetPlaybackMode = "full";
  /** Acceptance-only virtual civil clock. Undefined keeps real wall time. */
  private captureWallClockEpochMs: number | undefined;
  /** Scene-simulation time that corresponds to the capture-relative civil
   * clock epoch. Native recordings can warm the wallpaper before their first
   * retained frame, so simulation t=2 may still be capture/civil t=0. */
  private captureWallClockSceneOriginSeconds = 0;
  private playing = true;
  /**
   * Once the first full composite has been submitted, pausing is a strict
   * presentation freeze.  This guards every incidental renderer caller
   * (ResizeObserver, debug tools and trace probes), not only setPlaying().
   */
  private initialCompositeReady = false;
  private dynamicContent = false;
  private readonly videoSurfaces = new Map<string, SceneVideoSurface>();
  private frameDeltaSeconds = 0;
  private evaluatedFrameTime: number | undefined;
  private suppressImageLayers = false;
  private audioProvider: SceneAudioProvider | undefined;
  private audioIntensity = 1;
  private audioFrame = silentSceneAudioFrame();
  private userPropertyValues: Record<string, unknown> = {};
  /** Owned host input, captured once at the start of applyFrame(). */
  private frameSnapshot: SceneFrameSnapshot = createSceneFrameSnapshot({ audio: silentSceneAudioFrame() });
  /**
   * The legacy composition adapter implements the verified LUT profile with
   * its own material.  Retain that pass's compiler-owned visibility contract
   * so a user gate bypasses the capture layer in both backends instead of
   * applying LUT only in the resource graph.
   */
  private readonly legacyLutPassByNode = new Map<string, RenderPassIR>();
  private defaultFramebufferTrace: { target: [number, number]; alphaPixels: number; colorPixels: number; contributions: Record<string, { changedPixels: number }> } | undefined;
  private lastDefaultFramebufferTraceAt = -Infinity;
  // A Scene can look different a few minutes after opening even while its
  // render loop never stopped.  Keep a bounded, data-only timeline so a trace
  // distinguishes delayed decode/upload from a later pose or visibility
  // transition.  This is deliberately keyed by runtime node ids only.
  private readonly lifecycle: RuntimeLifecycleEvent[] = [];
  private lifecycleStartedAt = performance.now();
  private readonly firstFramebufferContribution = new Set<string>();
  private readonly scriptCore: SceneScriptCoreRuntime;
  private mediaSnapshot = createSceneScriptMediaSnapshot({});
  private readonly enableParticles: boolean;
  private disposed = false;
  // A live host can enable playback before asynchronous shader preparation.
  // Never execute a partial graph: its atomic failures would persist forever.
  private loadReady = false;
  private loadGeneration = 0;
  private contextLost = false;
  private readonly pointerWorld = new THREE.Vector3();
  private readonly pointerScreen = new THREE.Vector2();
  private readonly pointerScreenPrevious = new THREE.Vector2();
  private pointerActive = false;
  private pointerFrameTime: number | undefined;
  private readonly pointerFrameCurrent = new THREE.Vector2();
  private readonly pointerFramePrevious = new THREE.Vector2();
  private pointerInsideCanvas = false;
  private readonly cameraParallaxOffset = new THREE.Vector2();
  private cameraParallaxAmount = 0;
  private cameraParallax: SceneCameraParallaxIR = {
    enabled: { kind: "constant", value: false },
    amount: { kind: "constant", value: 0 },
    delay: { kind: "constant", value: 0 },
    mouseInfluence: { kind: "constant", value: 0 },
  };
  private cameraShake: SceneCameraShakeIR = {
    enabled: { kind: "constant", value: false },
    amplitude: { kind: "constant", value: 0.5 },
    roughness: { kind: "constant", value: 1 },
    speed: { kind: "constant", value: 1 },
  };
  private cameraShakeOffset: [number, number] = [0, 0];
  private updatePointerPosition(event: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const wasPointerActive = this.pointerActive;
    this.pointerInsideCanvas = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    const x = THREE.MathUtils.clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const y = THREE.MathUtils.clamp((event.clientY - rect.top) / rect.height, 0, 1);
    if (wasPointerActive) this.pointerScreenPrevious.copy(this.pointerScreen);
    this.pointerScreen.set(x * this.designSize[0], y * this.designSize[1]);
    if (!wasPointerActive) this.pointerScreenPrevious.copy(this.pointerScreen);
    this.pointerWorld.set(
      this.camera.left + x * (this.camera.right - this.camera.left),
      this.camera.top - y * (this.camera.top - this.camera.bottom),
      0,
    );
    this.pointerActive = true;
    return true;
  }
  private readonly pointerMoveHandler = (event: PointerEvent) => {
    if (!this.updatePointerPosition(event)) return;
    const world = [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z] as const;
    const screen = [this.pointerScreen.x, this.pointerScreen.y] as const;
    const hoverChanged = this.scriptCore.pointerHover(this.pointerInsideCanvas ? this.hoverableNodeAtPointer() : undefined, world, screen);
    const dragChanged = this.scriptCore.pointerMove(world, this.designSize, screen);
    if (hoverChanged || dragChanged) {
      this.applyFrame();
      this.render();
    }
  };
  private readonly pointerDownHandler = (event: PointerEvent) => {
    if (event.button !== 0 || !this.updatePointerPosition(event)) return;
    const clickNodeId = this.clickableNodeAtPointer();
    const clickAction = clickNodeId ? this.scriptCore.pointerClick(
      clickNodeId,
      event.timeStamp / 1_000,
      [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z],
      [this.pointerScreen.x, this.pointerScreen.y],
    ) : undefined;
    if (clickAction?.kind === "toggle-scene-audio") this.toggleSceneAudio(clickAction.layerName);
    const dragNodeId = this.draggableNodeAtPointer();
    const inputHandled = dragNodeId && this.scriptCore.pointerDown(
      dragNodeId,
      [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z],
      [this.pointerScreen.x, this.pointerScreen.y],
      event.button,
    );
    if (inputHandled) {
      event.preventDefault();
      this.renderer.domElement.setPointerCapture?.(event.pointerId);
    }
    if (inputHandled || clickAction?.kind === "input-updated") { this.applyFrame(); this.render(); }
  };
  private readonly pointerUpHandler = (event: PointerEvent) => {
    const changed = this.scriptCore.pointerUp(
      [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z],
      [this.pointerScreen.x, this.pointerScreen.y],
      event.button,
    );
    if (this.renderer.domElement.hasPointerCapture?.(event.pointerId)) this.renderer.domElement.releasePointerCapture(event.pointerId);
    if (changed) { this.applyFrame(); this.render(); }
  };
  private readonly pointerLeaveHandler = () => {
    this.pointerActive = false;
    this.pointerInsideCanvas = false;
    if (this.scriptCore.pointerHover(undefined, [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z], [this.pointerScreen.x, this.pointerScreen.y])) { this.applyFrame(); this.render(); }
  };
  private readonly contextLostHandler = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    if (this.mobileMediaCompatibility) this.mobileGpuFence.resetContext();
    this.stopLoop();
  };
  private readonly contextRestoredHandler = () => {
    this.contextLost = false;
    if (this.mobileMediaCompatibility) { this.mobileGpuFence.resetContext(); this.graphBackend?.restoreMobileTargetContext(); }
    if (getMacVisualPolicy()?.sceneRenderScale) this.resize(this.width, this.height);
    // A restored WebGL context has no retained framebuffer, so this is the
    // sole deliberate exception to the paused-frame rule.
    this.render(true);
    this.startLoop();
  };
  private readonly visibilityHandler = () => {
    this.syncVideoPlayback();
    if (document.hidden) this.stopLoop();
    else this.startLoop();
  };

  private stopMacAnimation?: () => void;
  private stopMacRatioObserver?: () => void;
  private stopMacVideoPolicyObserver?: () => void;
  private readonly macMediaCompatibility: boolean;
  private readonly mobileMediaCompatibility: boolean;
  private readonly continuousVideoPlayback: boolean;
  private readonly windowsVideoSync: boolean;
  private lastVideoSyncSeconds = -Infinity;
  private readonly mobileFrameWork: Array<{ at: number; applyMs: number; renderMs: number; totalMs: number }> = [];
  private mobileTickFrames = 0;
  private readonly mobileGpuFence = new SceneMobileGpuFence();
  private readonly mediaTextures?: SceneMediaTextureOwner;
  private readonly macFonts?: SceneFontOwner;
  private mediaTexturesRequested = false;
  private mediaArtworkUrl?: string;

  constructor(canvas: HTMLCanvasElement, options: SceneRuntimeOptions = {}) {
    this.modelOptions = options;
    this.requestedPixelRatio = options.pixelRatio;
    this.macMediaCompatibility = options.macMediaCompatibility === true;
    this.mobileMediaCompatibility = options.mobileMediaCompatibility === true;
    this.windowsVideoSync = runtimePlatform() === "windows";
    this.continuousVideoPlayback = this.macMediaCompatibility || this.windowsVideoSync;
    const desktopMedia = this.macMediaCompatibility || this.windowsVideoSync;
    this.scriptCore = new SceneScriptCoreRuntime({ clockMode: "render-synchronized", macSceneCompatibility: this.macMediaCompatibility, desktopMedia, mobileHostData: this.mobileMediaCompatibility });
    this.mediaTextures = desktopMedia ? new SceneMediaTextureOwner() : undefined;
    // Android also needs scene ownership: text nodes often share a large font,
    // and unowned FontFaces survive scene teardown in document.fonts.
    this.macFonts = this.macMediaCompatibility || this.mobileMediaCompatibility ? new SceneFontOwner() : undefined;
    this.enableParticles = options.enableParticles !== false;
    this.renderBackendId = options.renderBackend ?? "resource-graph";
    this.experimentalGenericImageLightingPbr = options.experimentalGenericImageLightingPbr === true;
    this.nativeMaterialShaderWitnesses = options.nativeMaterialShaderWitnesses ?? [];
    this.experimentalGenericImageLightingPbrMode = options.experimentalGenericImageLightingPbrMode ?? "full";
    // Development traces capture the composited canvas itself. Keep its
    // framebuffer until the trace has copied it; release builds retain the
    // browser's normal discard behaviour.
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: import.meta.env.DEV, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setPixelRatio(visualPixelRatio(normalizeScenePixelRatio(options.pixelRatio, window.devicePixelRatio || 1)));
    this.stopMacRatioObserver = observeSceneResolution(() => this.resize(this.width, this.height));
    if (this.macMediaCompatibility) {
      let active = getMacVisualPolicy()?.active ?? true;
      this.stopMacVideoPolicyObserver = subscribeMacVisualPolicy(() => {
        const nextActive = getMacVisualPolicy()?.active ?? true;
        if (active !== nextActive) this.lastFrameTime = undefined;
        active = nextActive;
        this.syncVideoPlayback();
      });
    }
    this.camera.position.set(0, 0, 10_000);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.debugRoot);
    this.finalCompositeMaterial.onBeforeCompile = (shader) => {
      this.finalCompositeShader = shader;
      injectFinalCompositeSrgbDecode(shader, this.finalCompositeDecodeSrgb);
    };
    this.finalCompositeMaterial.customProgramCacheKey = () => FINAL_COMPOSITE_DECODE_CACHE_KEY;
    this.finalCompositeScene.add(new THREE.Mesh(this.finalCompositeGeometry, this.finalCompositeMaterial));
    this.sceneBlendScene.add(new THREE.Mesh(this.finalCompositeGeometry, this.sceneBlendMaterial));
    this.sceneTargetCopyScene.add(new THREE.Mesh(this.finalCompositeGeometry, this.sceneTargetCopyMaterial));
    this.pausedCompositeScene.add(new THREE.Mesh(this.finalCompositeGeometry, this.pausedCompositeMaterial));
    canvas.addEventListener("webglcontextlost", this.contextLostHandler);
    canvas.addEventListener("webglcontextrestored", this.contextRestoredHandler);
    document.addEventListener("visibilitychange", this.visibilityHandler);
    window.addEventListener("pointermove", this.pointerMoveHandler, { passive: true });
    canvas.addEventListener("pointerdown", this.pointerDownHandler);
    canvas.addEventListener("pointerleave", this.pointerLeaveHandler);
    window.addEventListener("pointerup", this.pointerUpHandler);
    window.addEventListener("pointercancel", this.pointerUpHandler);
    window.addEventListener("blur", this.pointerLeaveHandler);
  }

  hasUsableContext() {
    return !this.contextLost && !this.renderer.getContext().isContextLost();
  }

  async load(ir: SceneIR, artifacts: Map<string, TextureArtifact>, renderGraph?: RenderGraphIR, gpuMemory?: PreparedSceneWallpaper["gpuMemory"]): Promise<RuntimeLoadResult> {
    if (this.disposed) throw new DOMException("SceneRuntime has been disposed.", "AbortError");
    const loadGeneration = ++this.loadGeneration;
    this.loadReady = false;
    const assertLoadActive = () => {
      if (this.disposed || loadGeneration !== this.loadGeneration) {
        throw new DOMException("SceneRuntime load was cancelled.", "AbortError");
      }
    };
    const awaitLoad = async <T,>(pending: Promise<T>) => {
      const result = await pending;
      if (this.disposed || loadGeneration !== this.loadGeneration) {
        if (result instanceof THREE.Texture) result.dispose();
        throw new DOMException("SceneRuntime load was cancelled.", "AbortError");
      }
      return result;
    };
    const requiresRenderGraph = ir.nodes.some((node) => (node.kind === "image" && !node.rasterText) || node.kind === "solid-layer" || node.kind === "scene-composite");
    if (import.meta.env.DEV && requiresRenderGraph && !renderGraph) {
      throw new Error("requiresRenderGraph 的节点不得进入 legacy runtime。");
    }
    this.clearScene();
    this.mediaTexturesRequested = renderGraph?.passes.some(pass => pass.samplers.some(sampler => sampler.systemTexture)) === true;
    this.mediaTextures?.setUrl(this.mediaTexturesRequested ? this.mediaArtworkUrl : undefined);
    this.stopLoop();
    this.initialCompositeReady = false;
    if (this.mobileMediaCompatibility) this.mobileGpuFence.dispose(this.renderer.getContext());
    this.pausedCompositeCaptured = false;
    this.elapsedSeconds = 0;
    this.liveFrameBudget.reset();
    this.mobileFrameBudget.reset();
    this.mediaFramePending = false;
    this.coalescedMediaUpdates = 0;
    this.mobileFrameWork.length = 0;
    this.mobileTickFrames = 0;
    this.resetLiveFramePacingEvidence();
    this.lifecycle.length = 0;
    this.firstFramebufferContribution.clear();
    this.lifecycleStartedAt = performance.now();
    this.recordLifecycle("load-start", undefined, `${ir.nodes.length} IR nodes`);
    this.designSize = ir.designSize;
    this.particlePerspective = ir.particlePerspective ?? { fov: 50, near: 0.01, far: 10000, distance: 1000 };
    this.ambientColor = ir.ambientColor;
    this.particleEnvironment = ir.particleEnvironment;
    this.cameraParallax = ir.cameraParallax;
    this.cameraParallaxOffset.set(0, 0);
    this.cameraShake = ir.cameraShake;
    this.userPropertyValues = { ...ir.userPropertyValues };
    this.legacyLutPassByNode.clear();
    this.scene.background = ir.clearColor[3] > 0
      ? new THREE.Color(ir.clearColor[0], ir.clearColor[1], ir.clearColor[2])
      : null;
    const diagnostics = [...ir.diagnostics, ...this.renderExecutor.prepare(renderGraph)];
    this.recordLifecycle("graph-prepared", undefined, `${renderGraph?.passes.length ?? 0} passes`);
    // A graph may retain an unsupported post-material pass for inspection
    // while keeping an independently verified Puppet base mesh visible. Only
    // failures that explicitly block their node may remove that node from the
    // runtime; this is a pass capability decision, never a scene-name rule.
    const graphBlockedNodeIds = new Set(renderGraph?.passes
      .filter((pass) => !pass.supported && pass.nodeId && pass.blocksNode !== false)
      .map((pass) => pass.nodeId!) ?? []);
    const graphNodeIds = new Set(renderGraph?.passes
      .filter((pass) => pass.supported && pass.nodeId && !graphBlockedNodeIds.has(pass.nodeId))
      .map((pass) => pass.nodeId!) ?? []);
    // The base material is selected from the graph, never from a node name or
    // an Effect-name branch.  This keeps the renderer bound to the same
    // preserved pass contract that the inspector shows.
    const graphBasePassByNode = new Map<string, RenderPassIR>(
      renderGraph?.passes
        .filter((pass) => pass.supported && pass.nodeId !== undefined && pass.kind === "base-texture")
        .map((pass) => [pass.nodeId!, pass]) ?? [],
    );
    // Runtime adapters are selected from the compiler's validated pass kind.
    // The runtime never promotes a source Effect merely because its name looks
    // familiar; unrecognised shader profiles remain isolated in the graph.
    const graphPassKindsByNode = new Map<string, Set<RenderPassIR["kind"]>>();
    const graphUnsupportedPassNodeIds = new Set<string>();
    const foliagePassNodes = new Set<string>();
    const clampedEffectMaps = new Set<string>();
    for (const pass of renderGraph?.passes ?? []) {
      if (!pass.nodeId) continue;
      if (!pass.supported) {
        graphUnsupportedPassNodeIds.add(pass.nodeId);
        continue;
      }
      const fragment = pass.sourceShaderPaths?.fragment.replaceAll("\\", "/") ?? "";
      if (/(?:^|\/)effects\/foliagesway\.frag$/i.test(fragment)) foliagePassNodes.add(pass.nodeId);
      for (const sampler of pass.samplers) {
        if (sampler.clampUv) clampedEffectMaps.add(sampler.textureId.toLowerCase());
      }
      const kinds = graphPassKindsByNode.get(pass.nodeId) ?? new Set<RenderPassIR["kind"]>();
      kinds.add(pass.kind);
      graphPassKindsByNode.set(pass.nodeId, kinds);
    }
    // Manifest preparation is deliberately conservative and may label a
    // Puppet as base-layer-only before the shader compiler has inspected its
    // complete chain. Once the Resource Graph proves a mesh-raster-first,
    // fully supported chain, retaining that warning would falsely claim the
    // effects were dropped even though the backend executes every pass.
    if (renderGraph) {
      const graphOwnedEffectNodeIds = new Set(ir.nodes.flatMap((node) => {
        if (node.kind !== "image") return [];
        const kinds = graphPassKindsByNode.get(node.id) ?? new Set<RenderPassIR["kind"]>();
        const unsupported = graphUnsupportedPassNodeIds.has(node.id);
        return resourceGraphOwnsPuppetEffectChain(Boolean(node.puppetPath), kinds, unsupported)
          || resourceGraphOwnsAuthoredEffectChain(kinds, unsupported)
          ? [node.id]
          : [];
      }));
      for (let index = diagnostics.length - 1; index >= 0; index -= 1) {
        const diagnostic = diagnostics[index]!;
        if (diagnostic.code === "NodeEffectFallback" && diagnostic.nodeId && graphOwnedEffectNodeIds.has(diagnostic.nodeId)) {
          diagnostics.splice(index, 1);
        }
      }
    }
    const samplerUvScaleByTextureId = new Map<string, [number, number]>();
    // A hidden raster-text node can be an effect input rather than a visible
    // layer (for example circular_text).  Its pixels are subsequently bent or
    // projected, so give it a denser backing Canvas while preserving the
    // authored logical dimensions in the WPE resolution ABI.
    const graphVirtualTextNodeIds = new Set<string>();
    for (const pass of renderGraph?.passes ?? []) {
      for (const sampler of pass.samplers) {
        if (sampler.uvScale) samplerUvScaleByTextureId.set(sampler.textureId.toLowerCase(), sampler.uvScale);
        const virtualText = /^node:(.+):virtual-text$/.exec(sampler.resourceId ?? "");
        if (virtualText) graphVirtualTextNodeIds.add(virtualText[1]!);
      }
    }
    const samplerUvScale = (textureId: string): [number, number] => samplerUvScaleByTextureId.get(textureId.toLowerCase()) ?? [1, 1];
    const graphLutPassByNode = new Map<string, RenderPassIR>(renderGraph?.passes
      .filter((pass) => pass.supported && pass.nodeId && pass.kind === "lut-color-grade")
      .map((pass) => [pass.nodeId!, pass]) ?? []);
    for (const [nodeId, pass] of graphLutPassByNode) this.legacyLutPassByNode.set(nodeId, pass);
    const graphProceduralPassByNode = new Map<string, RenderPassIR>(renderGraph?.passes
      .filter((pass) => pass.supported && pass.nodeId && pass.kind === "procedural-worley")
      .map((pass) => [pass.nodeId!, pass]) ?? []);
    const executionPaths = {
      graphExecutor: renderGraph ? graphNodeIds.size : 0,
      legacyRuntime: renderGraph ? 0 : ir.nodes.filter((node) => node.kind === "image" && !node.rasterText).length,
      isolated: ir.nodes.filter((node) => node.kind === "unsupported" && node.sourceType === "image").length,
      preview: 0,
    };
    const imageNodes: ImageNodeIR[] = ir.nodes
      .filter((node): node is ImageNodeIR => node.kind === "image")
      .filter((node) => !renderGraph || !graphBlockedNodeIds.has(node.id))
      .slice(0, 512)
      .map((node) => ({ ...node, effects: node.effects.filter((effect) => effect.kind === "scroll" || isBuiltinEffectEnabled(effect, ir.userPropertyValues)) }));
    const generatedNodes = ir.nodes
      .filter((node): node is SolidLayerNodeIR | SceneCompositeNodeIR => node.kind === "solid-layer" || node.kind === "scene-composite")
      .filter((node) => !renderGraph || !graphBlockedNodeIds.has(node.id))
      .slice(0, 128)
      .map((node) => ({ ...node, effects: node.effects.filter((effect) => isBuiltinEffectEnabled(effect, ir.userPropertyValues)) }));
    const groupNodes = ir.nodes.filter((node): node is GroupNodeIR => node.kind === "group").slice(0, 512);
    const allParticleNodes = ir.nodes.filter((node) => node.kind === "particle").slice(0, 256);
    const audioNodes = ir.nodes.filter((node): node is AudioNodeIR => node.kind === "audio").slice(0, 32);
    // A particle may enter the runtime only through its own compiler-approved
    // particle-sprite pass. This is deliberately per node: a REFRACT particle
    // remains isolated without suppressing independent, ordinary Sprite or
    // SpriteTrail systems in the same Scene.
    const graphParticleNodeIds = new Set(renderGraph?.passes
      .filter((pass) => pass.supported && pass.nodeId && (pass.kind === "particle-sprite" || pass.kind === "particle-refract"))
      .map((pass) => pass.nodeId!) ?? []);
    const sourceParticleNodes = this.enableParticles
      ? allParticleNodes.filter((node) => !renderGraph || graphParticleNodeIds.has(node.id))
      : [];
    const particleNodes: ParticleNodeIR[] = [];
    // Particle children are expanded after their parents. maxcount applies
    // to each follower instance, subject to the same scene-wide GPU budget.
    const perEmitter = sourceParticleNodes.map(node => particleInstanceCapacity(node.preset.maxCount, node.instanceOverride.count));
    const capacities = new Map<string, number>();
    const instances = sourceParticleNodes.map((node, index) => {
      const count = node.spawnMode === "event-follow" ? capacities.get(node.parentId!) ?? 0 : 1;
      capacities.set(node.id, Math.min(SCENE_PARTICLE_BUDGET, perEmitter[index] * count));
      return count;
    });
    const authoredParticleCapacities = perEmitter.map((capacity, index) => capacity * instances[index]);
    const overBudget = authoredParticleCapacities.reduce((sum, count) => sum + count, 0) > SCENE_PARTICLE_BUDGET;
    const requestedCapacities = overBudget
      ? sourceParticleNodes.map((node, index) => particleEmitterDemand(node, perEmitter[index]) * instances[index])
      : authoredParticleCapacities;
    const allocatedParticleCapacities = allocateParticleInstanceCapacities(requestedCapacities, SCENE_PARTICLE_BUDGET);
    for (const [index, node] of sourceParticleNodes.entries()) {
      const maxCount = allocatedParticleCapacities[index] ?? 0;
      if (maxCount <= 0) continue;
      particleNodes.push(maxCount === node.preset.maxCount ? node : { ...node, preset: { ...node.preset, maxCount } });
    }
    if (allocatedParticleCapacities.some((capacity, index) => capacity < authoredParticleCapacities[index]!)) {
      diagnostics.push({ code: "SceneParticleLimit", severity: "warning", message: "粒子数量达到全场 8192 个上限；已按各系统声明容量确定性缩放，保留所有非零系统的最小运行池。" });
    }
    const isolatedParticleCount = allParticleNodes.length - sourceParticleNodes.length;
    if ((!this.enableParticles || isolatedParticleCount > 0) && allParticleNodes.length > 0) {
      diagnostics.push({
        code: "ParticleGraphAdapterMissing",
        severity: "warning",
        message: `已隔离 ${this.enableParticles ? isolatedParticleCount : allParticleNodes.length} 个粒子节点：其材质尚未进入统一 Render Graph，不能绕过 Pass Executor 直接绘制。`,
      });
    }
    if (imageNodes.length < ir.nodes.filter((node) => node.kind === "image").length) {
      diagnostics.push({ code: "SceneNodeLimit", severity: "warning", message: "静态图层超过 512 个，超出部分已忽略。" });
    }
    this.scriptCore.reset(ir.scriptInventory, ir.userPropertyValues, ir.designSize);
    this.scriptCore.setMediaSnapshot(this.mediaSnapshot);
    if (ir.modelScene && this.modelOptions.enableModels3D) {
      const { SceneModelScripts } = await import("./sceneModelScripts.ts");
      this.modelScripts = new SceneModelScripts(ir.modelScene.scriptObjects ?? []);
      this.scriptCore.useModelScripts(this.modelScripts);
    }
    if (ir.modelScene && this.modelOptions.enableModels3D) this.modelRuntime = new SceneModelRuntime({
      renderer: this.renderer, ir, artifacts, core: this.scriptCore, userPropertyValues: () => this.userPropertyValues, dynamicLayers: () => this.modelScripts?.dynamicLayers ?? [],
      shaderUrls: this.modelOptions.modelShaderUrls ?? (() => []), outputSize: () => [this.width, this.height],
      parent: (id) => { const root = this.groupNodes.get(id)?.root ?? this.nodes.get(id)?.root ?? this.generatedNodes.get(id)?.root; if (!root) return undefined; root.updateWorldMatrix(true, false); let visible = root.visible; for (let parent = root.parent; parent; parent = parent.parent) visible &&= parent.visible; return { matrix: root.matrixWorld, visible }; },
      registerTexture: texture => { this.textures.add(texture); },
    });
    const registeredNodeIds = new Set([
      ...imageNodes.map((node) => node.id),
      ...generatedNodes.map((node) => node.id),
      ...groupNodes.map((node) => node.id),
      ...particleNodes.map((node) => node.id),
      ...audioNodes.map((node) => node.id),
    ]);
    for (const node of ir.nodes) {
      if (registeredNodeIds.has(node.id)) this.scriptCore.registerNodeIdentity(node.id, node.name, {}, node.kind);
    }
    for (const node of imageNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {
      visible: evaluateProperty(node.visible, 0, this.userPropertyValues),
      origin: evaluateProperty(node.position, 0, this.userPropertyValues),
      scale: evaluateProperty(node.scale, 0, this.userPropertyValues),
      angles: evaluateProperty(node.rotation, 0, this.userPropertyValues),
      opacity: evaluateProperty(node.opacity, 0, this.userPropertyValues),
      color: evaluateProperty(node.color, 0, this.userPropertyValues),
      brightness: evaluateProperty(node.brightness, 0, this.userPropertyValues),
    }, node.kind);
    for (const node of generatedNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {
      visible: evaluateProperty(node.visible, 0, this.userPropertyValues),
      origin: evaluateProperty(node.position, 0, this.userPropertyValues),
      scale: evaluateProperty(node.scale, 0, this.userPropertyValues),
      angles: evaluateProperty(node.rotation, 0, this.userPropertyValues),
      opacity: evaluateProperty(node.opacity, 0, this.userPropertyValues),
      color: evaluateProperty(node.color, 0, this.userPropertyValues),
      brightness: evaluateProperty(node.brightness, 0, this.userPropertyValues),
    }, node.kind);
    for (const node of groupNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {
      visible: evaluateProperty(node.visible, 0, this.userPropertyValues),
      origin: evaluateProperty(node.position, 0, this.userPropertyValues),
      scale: evaluateProperty(node.scale, 0, this.userPropertyValues),
      angles: evaluateProperty(node.rotation, 0, this.userPropertyValues),
    }, node.kind);
    for (const node of particleNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {
      visible: evaluateProperty(node.visible, 0, this.userPropertyValues),
      origin: evaluateProperty(node.position, 0, this.userPropertyValues),
    }, node.kind);
    for (const node of audioNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {}, node.kind);
    // Raw Effect override constants are compiled into RuntimeProperty values
    // by the graph compiler.  Register them through the same bounded VM as
    // ordinary layer properties; this gives audio/time/user-property scripts
    // one owner and prevents the GPU backend from growing a second evaluator.
    const graphMaterialScriptRegistrations = (renderGraph?.passes ?? []).flatMap((pass) => {
      if ((pass.kind !== "wpe-shader" && !(this.mediaTextures && pass.sourceShaderPaths)) || !pass.nodeId || !pass.constantBindingPaths) return [];
      return Object.entries(pass.constantBindingPaths).flatMap(([name, paths]) => {
        const value = pass.constants[name];
        return value && typeof value === "object" && (value as { kind?: unknown }).kind === "script"
          ? [this.scriptCore.register(pass.nodeId!, paths, value as RuntimeProperty<number>)]
          : [];
      });
    });
    const scriptRegistrations = imageNodes.flatMap((node) => [
      this.scriptCore.register(node.id, ["visible"], node.visible),
      this.scriptCore.register(node.id, ["position", "origin"], node.position),
      this.scriptCore.register(node.id, ["scale"], node.scale),
      this.scriptCore.register(node.id, ["angles", "rotation"], node.rotation),
      this.scriptCore.register(node.id, ["alpha", "opacity"], node.opacity),
      this.scriptCore.register(node.id, ["color"], node.color),
      this.scriptCore.register(node.id, ["brightness"], node.brightness),
      node.rasterText ? this.scriptCore.register(node.id, ["text"], node.rasterText.valueProperty) : undefined,
      ...node.effects.flatMap((effect) => (effect.scriptBindings ?? []).map((binding) => this.scriptCore.register(node.id, [binding.bindingPath], binding.value))),
    ]).concat(generatedNodes.flatMap((node) => [
      this.scriptCore.register(node.id, ["visible"], node.visible),
      this.scriptCore.register(node.id, ["position", "origin"], node.position),
      this.scriptCore.register(node.id, ["scale"], node.scale),
      this.scriptCore.register(node.id, ["angles", "rotation"], node.rotation),
      this.scriptCore.register(node.id, ["alpha", "opacity"], node.opacity),
      this.scriptCore.register(node.id, ["color"], node.color),
      this.scriptCore.register(node.id, ["brightness"], node.brightness),
      ...node.effects.flatMap((effect) => (effect.scriptBindings ?? []).map((binding) => this.scriptCore.register(node.id, [binding.bindingPath], binding.value))),
    ]), groupNodes.flatMap((node) => [
      this.scriptCore.register(node.id, ["visible"], node.visible),
      this.scriptCore.register(node.id, ["position", "origin"], node.position),
      this.scriptCore.register(node.id, ["scale"], node.scale),
      this.scriptCore.register(node.id, ["angles", "rotation"], node.rotation),
    ]), particleNodes.flatMap((node) => [
      this.scriptCore.register(node.id, ["visible"], node.visible),
      this.scriptCore.register(node.id, ["position", "origin"], node.position),
      node.instanceOverride.alphaProperty ? this.scriptCore.register(node.id, ["instanceoverride.alpha"], node.instanceOverride.alphaProperty) : undefined,
      node.instanceOverride.colorProperty && !this.scriptCore.isMapped(node.instanceOverride.colorProperty) ? this.scriptCore.register(node.id, ["instanceoverride.colorn", "instanceoverride.color", "colorn"], node.instanceOverride.colorProperty) : undefined,
      node.instanceOverride.rateProperty
        ? this.scriptCore.register(node.id, ["instanceoverride.rate", "rate"], node.instanceOverride.rateProperty)
        : undefined,
    ]), graphMaterialScriptRegistrations).filter((registration) => registration !== undefined);
    this.modelRuntime?.registerBindings();
    const mappedScripts = scriptRegistrations.filter((registration) => registration.status === "mapped");
    if (this.mediaTextures && mappedScripts.some(registration => ir.scriptInventory.bindings.some(binding => binding.id === registration.bindingId && binding.exports.includes("mediaThumbnailChanged")))) {
      diagnostics.push({ code: "SceneMediaPrimaryColorApproximated", severity: "warning", message: "媒体封面 primaryColor 使用每次解码一次的 16×16 透明度加权 RGB 均值；原生引擎的主色选择算法尚未验证，粒子及材质取色为近似还原。" });
    }
    const mappedAudioScripts = mappedScripts.filter((registration) => registration.profile === "audio-host-vm");
    const mappedInputScripts = mappedScripts.filter((registration) => registration.profile === "origin-drag" || registration.profile === "input-event-vm");
    const mappedHoverScripts = mappedScripts.filter((registration) => registration.profile === "hover-scale");
    const mappedMediaScripts = mappedScripts.filter((registration) => registration.profile === "media-text" || registration.profile === "media-playback" || registration.profile === "media-timeline" || registration.profile === "media-event-vm");
    const mappedAudioClickScripts = mappedScripts.filter((registration) => registration.profile === "double-click-audio");
    const deferredScripts = scriptRegistrations.filter((registration) => registration.status === "deferred");
    const rejectedScripts = scriptRegistrations.filter((registration) => registration.status === "rejected");
    let scriptCoverage = buildSceneScriptCoverageReport(ir.scriptInventory, scriptRegistrations);
    if (mappedScripts.length > 0) diagnostics.push({ code: "SceneScriptCoreMapped", severity: "warning", message: `已将 ${mappedScripts.length} 个属性绑定映射到受限 SceneScript Core；支持用户属性事件、有界 shared、getLayer 查询和静态目标 visible 写回。` });
    if (mappedAudioScripts.length > 0) diagnostics.push({ code: "SceneScriptAudioMapped", severity: "warning", message: `其中 ${mappedAudioScripts.length} 个绑定通过只读 Audio Host Adapter 进入 Opcode VM，支持 16/32/64 频段且仅使用 NanoMusic 当前曲目频谱。` });
    if (mappedInputScripts.length > 0) diagnostics.push({ code: "SceneScriptInputMapped", severity: "warning", message: `其中 ${mappedInputScripts.length} 个绑定使用受限拖拽或输入事件 VM；仅命中所属图层时分发指针事件，thisLayer 写入仅能进入绑定所有权队列。` });
    if (mappedHoverScripts.length > 0) diagnostics.push({ code: "SceneScriptHoverMapped", severity: "warning", message: `其中 ${mappedHoverScripts.length} 个 scale 绑定已将 WEMath 悬停插值编译为 Opcode VM Intrinsic。` });
    if (mappedMediaScripts.length > 0) diagnostics.push({ code: "SceneScriptMediaMapped", severity: "warning", message: `其中 ${mappedMediaScripts.length} 个媒体绑定通过只读 Media Host 与事件进入 Opcode VM，仅使用 NanoMusic 应用内媒体快照，不读取系统媒体会话。` });
    if (mappedAudioClickScripts.length > 0) diagnostics.push({ code: "SceneScriptAudioClickMapped", severity: "warning", message: `其中 ${mappedAudioClickScripts.length} 个双击绑定通过 Input Event VM Action Queue 切换独立 Scene 音效；该音效不会进入 NanoMusic 音乐频谱。` });
    if (deferredScripts.length > 0) {
      const reasons = Object.entries(scriptCoverage.deferredReasons)
        .map(([reason, count]) => `${reason} ×${count}`)
        .join("；");
      diagnostics.push({
        code: "SceneScriptCoreDeferred",
        severity: "warning",
        message: `${deferredScripts.length} 个脚本绑定超出首版 Core 语法或 Host API 白名单，继续使用静态值${reasons ? `：${reasons}` : "。"}`,
      });
    }
    if (rejectedScripts.length > 0) diagnostics.push({ code: "SceneScriptCoreRejected", severity: "warning", message: `${rejectedScripts.length} 个脚本绑定命中拒绝策略，未进入执行器。` });
    if (scriptCoverage.inventoryBindings > 0) diagnostics.push({
      code: "SceneScriptCoverage",
      severity: "warning",
      message: `SceneScript 覆盖：${scriptCoverage.mappedBindings}/${scriptCoverage.inventoryBindings} 映射（Opcode VM ${scriptCoverage.opcodeVmBindings}，Legacy Runtime ${scriptCoverage.legacyRuntimeBindings}，profile 编译器 ${scriptCoverage.profileFastCompilerBindings}，静态翻译 ${scriptCoverage.translatedStaticFallback}，延后 ${scriptCoverage.deferredBindings}，拒绝 ${scriptCoverage.rejectedBindings}）。`,
    });
    const sceneQueryDiagnostics = this.scriptCore.sceneQueryDiagnostics;
    if (sceneQueryDiagnostics.duplicateLayerNames.length > 0) diagnostics.push({
      code: "SceneScriptDuplicateLayerNames",
      severity: "warning",
      message: `${sceneQueryDiagnostics.duplicateLayerNames.length} 个 Scene 图层名称重复；getLayer(name) 按原始场景顺序返回首个图层。`,
    });
    if (sceneQueryDiagnostics.truncated) diagnostics.push({
      code: "SceneScriptLayerQueryLimit",
      severity: "warning",
      message: `SceneScript 图层查询限制为前 ${sceneQueryDiagnostics.indexedLayers} 层，共 ${sceneQueryDiagnostics.totalLayers} 层；超出部分不暴露给脚本。`,
    });
    this.scriptCore.advance(0, this.sceneWallClockDate(), this.audioFrame, this.audioIntensity);
    // Preserve the fully registered, post-init script state as the
    // deterministic time-series baseline.  Rewinding only elapsedSeconds
    // leaves module locals and script-owned layer mutations at their t=10
    // values, which is observably not a t=0 seek.
    this.scriptCore.captureDeterministicBaseline();
    let scriptHealth = this.scriptCore.runtimeHealth;
    if (scriptHealth.status !== "healthy") {
      const latest = scriptHealth.recentFaults.at(-1);
      diagnostics.push({
        code: scriptHealth.status === "isolated" ? "SceneScriptRuntimeIsolated" : "SceneScriptRuntimeDegraded",
        severity: "warning",
        nodeId: latest?.nodeId,
        message: `SceneScript 运行健康度 ${scriptHealth.status}：${scriptHealth.faultedBindings} 个绑定累计 ${scriptHealth.totalFaultEvents} 次故障，${scriptHealth.disabledBindings} 个绑定禁用，${scriptHealth.isolatedHandlers} 个处理器隔离${latest ? `；最近故障 ${latest.domain}/${latest.handler ?? "unknown"}: ${latest.message}` : ""}。`,
      });
    }
    for (const node of imageNodes) applyEffectScriptBindings(node, 0, this.userPropertyValues);
    const loader = new THREE.TextureLoader();
    const loadedByUrl = new Map<string, THREE.Texture>();
    const loadedPuppetBuffers = new Map<string, ArrayBuffer>();
    const preupload = this.mobileMediaCompatibility;
    const earlyUploads = new Map<THREE.Texture, number>();
    const earlyQueued = new Set<THREE.Texture>();
    const earlyDecodes = new Map<HTMLImageElement, Promise<void>>();
    const earlyNodeIds = new Set<string>();
    let earlyTail = Promise.resolve();
    if (preupload && renderGraph) {
      const authored = new Map(ir.nodes.map(node => [node.id, node]));
      const hidden = new Set<string>();
      const visible = (id: string) => {
        const visited = new Set<string>();
        for (let node = authored.get(id); node; node = node.parentId ? authored.get(node.parentId) : undefined) {
          if (visited.has(node.id) || !("visible" in node) || !evaluateProperty(node.visible, 0, this.userPropertyValues)) return false;
          visited.add(node.id);
        }
        return visited.size > 0;
      };
      for (const pass of renderGraph.passes) {
        if (pass.kind === "final-composite" && pass.nodeId && !visible(pass.nodeId)) hidden.add(pass.id);
      }
      const demand = buildSceneFrameDemand(renderGraph, hidden);
      for (const pass of renderGraph.passes) {
        if (pass.nodeId && visible(pass.nodeId) && demand.required.has(pass.id) &&
            pass.geometry === "layer" && (pass.kind === "base-texture" || pass.kind === "wpe-shader") &&
            renderGraph.resources.some(resource => resource.id === pass.inputs[0] && resource.kind === "external-texture")) {
          earlyNodeIds.add(pass.nodeId);
        }
      }
    }
    const enqueueEarlyTexture = (nodeId: string, texture: THREE.Texture) => {
      const image: unknown = texture.image;
      if (!earlyNodeIds.has(nodeId) || earlyQueued.has(texture) || earlyQueued.size >= 2 ||
          !(image instanceof HTMLImageElement) || image.width * image.height < 4_000_000) return;
      earlyQueued.add(texture);
      const version = texture.version;
      const decode = earlyDecodes.get(image) ?? image.decode().catch(() => {});
      earlyTail = earlyTail.then(async () => {
        await decode;
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (this.disposed || loadGeneration !== this.loadGeneration || !this.hasUsableContext() || texture.version !== version) return;
        this.renderer.initTexture(texture);
        earlyUploads.set(texture, version);
      }).catch(() => { /* retry through normal graph preparation */ });
    };

    for (const node of audioNodes) {
      const path = node.sourcePaths[0];
      const artifact = artifacts.get(path.toLocaleLowerCase());
      if (!artifact) {
        diagnostics.push({ code: "SceneAudioArtifactMissing", severity: "warning", nodeId: node.id, message: `Scene 音效 ${path} 缺少缓存资源，已跳过。` });
        continue;
      }
      const audio = new Audio(artifact.url);
      audio.preload = "none";
      audio.volume = node.volume;
      audio.loop = node.loop;
      this.audioNodes.set(node.id, { source: node, audio });
      if (!node.startSilent) diagnostics.push({ code: "SceneAudioAutoplaySuppressed", severity: "warning", nodeId: node.id, message: `Scene 音效 ${node.name ?? node.id} 的自动播放已禁用，仅允许用户手势触发。` });
    }
    const loadMaskTexture = async (
      maskTextureId: string,
      nodeId: string,
      effectName: "Iris" | "WaterWave" | "MultiStageWave" | "FoliageSway" | "Swing" | "WaterRipple" | "Shake" | "Glitter" | "GodRays" | "Blur" | "BlurPrecise" | "Opacity" | "PuppetClipping",
      coordinateSpace: "layer" | "puppet-atlas" = "layer",
    ) => {
      const maskArtifact = artifacts.get(maskTextureId.toLocaleLowerCase());
      if (!maskArtifact) {
        diagnostics.push({ code: `${effectName}MaskArtifactMissing`, severity: "warning", nodeId, message: `${effectName} 遮罩 ${maskTextureId} 缺少转换文件，该局部效果已隔离。` });
        return undefined;
      }
      const maskUrl = maskArtifact.channelUrl ?? maskArtifact.url;
      // A Puppet's MDLS UVs use a top-left atlas origin while TextureLoader
      // defaults to a bottom-left origin.  A mask must always use the exact
      // same convention as the texture it gates.  Keep variants separate:
      // a shared URL may legitimately be used by both a plane layer and a
      // Puppet, and mutating one cached texture would corrupt the other.
      const flipY = coordinateSpace === "puppet-atlas" ? PUPPET_ATLAS_FLIP_Y : true;
      const cacheKey = `mask:${flipY ? "flip-y" : "top-left"}:${maskUrl}`;
      let mask = loadedByUrl.get(cacheKey);
      if (mask) return mask;
      try {
        mask = await awaitLoad(loader.loadAsync(maskUrl));
        mask.colorSpace = THREE.LinearSRGBColorSpace;
        mask.flipY = flipY;
        mask.minFilter = THREE.LinearFilter;
        mask.magFilter = THREE.LinearFilter;
        mask.generateMipmaps = false;
        mask.needsUpdate = true;
        loadedByUrl.set(cacheKey, mask);
        this.textures.add(mask);
        return mask;
      } catch (error) {
        assertLoadActive();
        diagnostics.push({ code: `${effectName}MaskLoadFailed`, severity: "warning", nodeId, message: `${effectName} 遮罩 ${maskTextureId} 加载失败：${String(error)}` });
        return undefined;
      }
    };
    const loadEffectTexture = async (textureId: string, nodeId: string, effectName: string, repeat = true) => {
      const artifact = artifacts.get(textureId.toLocaleLowerCase());
      if (!artifact) {
        diagnostics.push({ code: `${effectName}TextureArtifactMissing`, severity: "warning", nodeId, message: `${effectName} 纹理 ${textureId} 缺少转换文件，该局部效果已隔离。` });
        return undefined;
      }
      const hasRgChannels = artifact.channelLayout === "rg" && artifact.channelUrl && artifact.channelGUrl;
      const cacheKey = `effect-data:${repeat ? "repeat" : "clamp"}:${hasRgChannels ? `${artifact.channelUrl}|${artifact.channelGUrl}` : artifact.url}`;
      let texture = loadedByUrl.get(cacheKey);
      if (texture) return texture;
      try {
        if (hasRgChannels) {
          const imageLoader = new THREE.ImageLoader();
          const [redImage, greenImage] = await Promise.all([
            awaitLoad(imageLoader.loadAsync(artifact.channelUrl!)),
            awaitLoad(imageLoader.loadAsync(artifact.channelGUrl!)),
          ]);
          if (redImage.width !== greenImage.width || redImage.height !== greenImage.height) {
            throw new Error("RG sampler channel dimensions do not match");
          }
          const read = (image: HTMLImageElement) => {
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) throw new Error("RG sampler canvas is unavailable");
            context.drawImage(image, 0, 0);
            return context.getImageData(0, 0, image.width, image.height).data;
          };
          texture = new THREE.DataTexture(
            packWpeRgSamplerPixels(read(redImage), read(greenImage)),
            redImage.width,
            redImage.height,
            THREE.RGBAFormat,
            THREE.UnsignedByteType,
          );
          texture.unpackAlignment = 1;
          texture.userData.wpeRgSampler = true;
          // Match TextureLoader's upload orientation used by the legacy
          // effect quads; vector-basis conversion remains in Shake itself.
          texture.flipY = true;
        } else {
          texture = await awaitLoad(loader.loadAsync(artifact.url));
        }
        texture.colorSpace = THREE.NoColorSpace;
        texture.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        texture.needsUpdate = true;
        loadedByUrl.set(cacheKey, texture);
        this.textures.add(texture);
        return texture;
      } catch (error) {
        assertLoadActive();
        diagnostics.push({ code: `${effectName}TextureLoadFailed`, severity: "warning", nodeId, message: `${effectName} 纹理 ${textureId} 加载失败：${String(error)}` });
        return undefined;
      }
    };
    /**
     * Generic-image normal/PBR samplers are numeric textures, not display
     * images.  Puppets additionally use the MDL top-left atlas convention, so
     * the auxiliary map must use exactly the same upload orientation as the
     * albedo or normal detail will be mirrored across every limb.
     */
    const loadMaterialDataTexture = async (textureId: string, nodeId: string, materialName: string, puppetAtlas: boolean) => {
      const artifact = artifacts.get(textureId.toLocaleLowerCase());
      if (!artifact) {
        diagnostics.push({ code: "GenericImageLightingSamplerArtifactMissing", severity: "warning", nodeId, message: `${materialName} 数据纹理 ${textureId} 缺少转换文件；保留无光照基础材质。` });
        return undefined;
      }
      const flipY = puppetAtlas ? PUPPET_ATLAS_FLIP_Y : true;
      const primaryUrl = artifact.channelLayout === "rg" ? artifact.channelUrl : artifact.url;
      if (!primaryUrl || (artifact.channelLayout === "rg" && !artifact.channelGUrl)) {
        diagnostics.push({ code: "GenericImageLightingSamplerChannelsMissing", severity: "warning", nodeId, message: `${materialName} RG 数据纹理 ${textureId} 缺少独立 R/G 通道；保留无光照基础材质。` });
        return undefined;
      }
      const cacheKey = `material-data:${flipY ? "flip-y" : "top-left"}:${primaryUrl}`;
      let texture = loadedByUrl.get(cacheKey);
      if (texture) return texture;
      try {
        texture = await awaitLoad(loader.loadAsync(primaryUrl));
        texture.colorSpace = THREE.NoColorSpace;
        texture.flipY = flipY;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        texture.needsUpdate = true;
        loadedByUrl.set(cacheKey, texture);
        this.textures.add(texture);
        return texture;
      } catch (error) {
        assertLoadActive();
        diagnostics.push({ code: "GenericImageLightingSamplerLoadFailed", severity: "warning", nodeId, message: `${materialName} 数据纹理 ${textureId} 加载失败；保留无光照基础材质：${String(error)}` });
        return undefined;
      }
    };
    const loadGenericImageNormalTexture = async (textureId: string, nodeId: string, puppetAtlas: boolean) => {
      const artifact = artifacts.get(textureId.toLocaleLowerCase());
      const normalMap = await loadMaterialDataTexture(textureId, nodeId, "genericimage2 normal", puppetAtlas);
      if (!normalMap || artifact?.channelLayout !== "rg") return normalMap ? { normalMap } : undefined;
      const greenUrl = artifact.channelGUrl;
      if (!greenUrl) return undefined;
      const flipY = puppetAtlas ? PUPPET_ATLAS_FLIP_Y : true;
      const cacheKey = `material-data:${flipY ? "flip-y" : "top-left"}:${greenUrl}`;
      let normalMapGreen = loadedByUrl.get(cacheKey);
      try {
        if (!normalMapGreen) {
          normalMapGreen = await awaitLoad(loader.loadAsync(greenUrl));
          normalMapGreen.colorSpace = THREE.NoColorSpace;
          normalMapGreen.flipY = flipY;
          normalMapGreen.minFilter = THREE.LinearFilter;
          normalMapGreen.magFilter = THREE.LinearFilter;
          normalMapGreen.generateMipmaps = false;
          normalMapGreen.needsUpdate = true;
          loadedByUrl.set(cacheKey, normalMapGreen);
          this.textures.add(normalMapGreen);
        }
        return { normalMap, normalMapGreen };
      } catch (error) {
        assertLoadActive();
        diagnostics.push({ code: "GenericImageLightingSamplerLoadFailed", severity: "warning", nodeId, message: `genericimage2 normal G 通道 ${textureId} 加载失败；保留无光照基础材质：${String(error)}` });
        return undefined;
      }
    };
    for (const node of groupNodes) {
      const root = new THREE.Object3D();
      root.name = node.name ?? node.id;
      root.visible = evaluateProperty(node.visible, 0, this.userPropertyValues);
      const position = evaluateProperty(node.position, 0, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, 0, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, 0, this.userPropertyValues);
      root.position.set(position[0], position[1], position[2]);
      root.scale.set(scale[0], scale[1], scale[2]);
      root.rotation.set(...wallpaperSceneEulerRadians(rotation));
      root.updateMatrix();
      this.groupNodes.set(node.id, { source: node, root, authoredLocalMatrix: root.matrix.clone() });
    }
    for (const node of ir.lights.slice(0, 64)) {
      const color = evaluateProperty(node.color, 0, this.userPropertyValues);
      const intensity = evaluateProperty(node.intensity, 0, this.userPropertyValues);
      const light = node.kind === "point"
        ? new THREE.PointLight(new THREE.Color(color[0], color[1], color[2]), intensity, Math.max(0, evaluateProperty(node.radius!, 0, this.userPropertyValues)))
        : new THREE.DirectionalLight(new THREE.Color(color[0], color[1], color[2]), intensity);
      light.castShadow = node.castShadow;
      // First P2 iteration preserves shadow intent but deliberately does not
      // allocate a map until a material/consumer requests it.
      light.shadow.autoUpdate = false;
      const root = new THREE.Object3D();
      root.name = node.name ?? `light:${node.id}`;
      root.add(light);
      if (light instanceof THREE.DirectionalLight) {
        const target = new THREE.Object3D();
        target.position.set(0, 0, -1);
        root.add(target);
        light.target = target;
      }
      this.lightNodes.set(node.id, { source: node, root, light });
    }
    for (const node of generatedNodes) {
      const geometry = new THREE.PlaneGeometry(node.size[0], node.size[1]);
      let material: THREE.MeshBasicMaterial | THREE.ShaderMaterial;
      if (node.kind === "solid-layer") {
        const color = evaluateProperty(node.color, 0, this.userPropertyValues);
        const brightness = Math.max(0, evaluateProperty(node.brightness, 0, this.userPropertyValues));
        material = new THREE.MeshBasicMaterial({
          color: new THREE.Color(color[0] * brightness, color[1] * brightness, color[2] * brightness),
          opacity: THREE.MathUtils.clamp(evaluateProperty(node.opacity, 0, this.userPropertyValues), 0, 1),
          transparent: true,
          depthTest: false,
          depthWrite: false,
          toneMapped: false,
        });
      } else {
        const lutPass = graphLutPassByNode.get(node.id);
        const proceduralPass = graphProceduralPassByNode.get(node.id);
        const lutTextureId = lutPass?.samplers[0]?.textureId;
        const lutTexture = lutTextureId ? await loadEffectTexture(lutTextureId, node.id, "LUT", false) : undefined;
        if (lutTexture && lutPass) {
          // WPE's lut_loader samples an RGBA8_UNORM table in raw encoded
          // space.  Keep legacy and graph on the same native-verified upload
          // contract; LUT_FLIP_Y remains a shader permutation.
          configureWpeLutTexture(lutTexture, this.renderer.capabilities.getMaxAnisotropy());
          material = createSceneLutMaterial(
            lutTexture,
            graphConstantNumber(lutPass.constants.multiply1, 1),
            graphConstantNumber(lutPass.constants.tc, 0),
            Number((lutPass.combos as Record<string, unknown>).QUAD_SIZE) === 16 ? 16 : 64,
          );
        } else if (proceduralPass) {
          material = createProceduralWorleyMaterial(proceduralPass, node.size);
        } else material = new THREE.ShaderMaterial({
          uniforms: {
            uSceneColor: { value: null },
            uViewport: { value: new THREE.Vector2(1, 1) },
            uTint: { value: new THREE.Color(1, 1, 1) },
            uOpacity: { value: 1 },
          },
          vertexShader: "void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
          fragmentShader: `
            uniform sampler2D uSceneColor;
            uniform vec2 uViewport;
            uniform vec3 uTint;
            uniform float uOpacity;
            void main() {
              vec2 sceneUv = gl_FragCoord.xy / max(uViewport, vec2(1.0));
              vec4 source = texture2D(uSceneColor, sceneUv);
              gl_FragColor = vec4(source.rgb * uTint, source.a * uOpacity);
            }
          `,
          transparent: true,
          blending: THREE.NormalBlending,
          depthTest: false,
          depthWrite: false,
          toneMapped: false,
        });
      }
      const mesh = new THREE.Mesh(geometry, material);
      // Passthrough nodes must only draw inside the ordered SceneColor
      // scheduler after the previous accumulator has been copied to an
      // immutable target. Keeping them hidden in the ordinary Scene prevents
      // accidental framebuffer feedback in traces or fallback renders.
      mesh.visible = node.kind !== "scene-composite";
      mesh.renderOrder = node.zIndex;
      const root = new THREE.Object3D();
      root.name = node.name ?? node.id;
      const position = evaluateProperty(node.position, 0, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, 0, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, 0, this.userPropertyValues);
      root.visible = evaluateProperty(node.visible, 0, this.userPropertyValues);
      root.position.set(position[0], position[1], position[2]);
      root.scale.set(scale[0], scale[1], scale[2]);
      root.rotation.set(...wallpaperSceneEulerRadians(rotation));
      root.add(mesh);
      this.generatedNodes.set(node.id, { id: node.id, source: node, root, mesh });
    }
    for (let node of imageNodes) {
      const artifact = node.rasterText ? undefined : artifacts.get(node.textureId.toLocaleLowerCase());
      if (!node.rasterText && !artifact) {
        const primary = node.id === ir.primaryLayerId;
        diagnostics.push({
          code: primary ? "PrimaryTextureArtifactMissing" : "TextureArtifactMissing",
          severity: "warning",
          nodeId: node.id,
          message: primary
            ? `主背景节点 ${node.name ?? node.id} 的纹理 ${node.textureId} 未生成可显示缓存，已保持项目预览回退。`
            : `节点 ${node.name ?? node.id} 缺少可显示纹理。`,
        });
        continue;
      }
      let texture: THREE.Texture | undefined;
      let initialDynamicTextValue: string | undefined;
      if (node.rasterText) {
        try {
          const fontArtifact = node.rasterText.fontPath ? artifacts.get(node.rasterText.fontPath.toLocaleLowerCase()) : undefined;
          initialDynamicTextValue = node.rasterText.dynamicBinding
            ? evaluateDynamicText(node.rasterText.dynamicBinding, this.sceneWallClockDate(), { media: this.mediaSnapshot })
            : evaluateProperty(node.rasterText.valueProperty, 0, this.userPropertyValues);
          texture = await awaitLoad(createRasterTextTexture(
            node,
            fontArtifact,
            initialDynamicTextValue,
            this.renderer.capabilities.maxTextureSize,
            sceneTextRasterStyle(node, 0, this.userPropertyValues),
            graphVirtualTextNodeIds.has(node.id) ? 2 : 1,
            { textBuffer: graphVirtualTextNodeIds.has(node.id) },
            this.macFonts,
          ));
          // Expand the local quad only. Scaling its parent would also stretch
          // the child clock and date and change their authored offsets.
          const logicalSize = texture.userData.sceneTextLogicalSize;
          if (logicalSize[0] > node.size[0]) node = { ...node, size: [logicalSize[0], node.size[1]] };
          // A graph virtual-text node is consumed as a texture by its effect
          // chain; preserve the text-buffer sampler contract instead of
          // treating it like an ordinary decoded image.
          configureWpeTextBufferSampling(texture);
          this.textures.add(texture);
          const fontInfo = texture.userData.sceneTextFont as { requestedPath?: unknown; status?: unknown } | undefined;
          if (fontInfo?.status === "loaded") {
            this.recordLifecycle("text-font-ready", node.id, String(fontInfo.requestedPath ?? "package font"));
          } else if (fontInfo?.status === "missing-artifact" || fontInfo?.status === "load-failed") {
            diagnostics.push({
              code: "TextFontFallback",
              severity: "warning",
              nodeId: node.id,
              message: `文本节点 ${node.name ?? node.id} 的包内字体 ${fontInfo.requestedPath} ${fontInfo.status === "missing-artifact" ? "未生成可加载资产" : "加载失败"}；已使用系统字体回退。`,
            });
          }
        } catch (error) {
          assertLoadActive();
          diagnostics.push({ code: "TextRasterFailed", severity: "warning", nodeId: node.id, message: `文本节点 ${node.name ?? node.id} 栅格化失败：${String(error)}` });
          continue;
        }
      } else if (artifact) {
        texture = loadedByUrl.get(artifact.url);
        if (!texture) {
          try {
            if (artifact.mediaKind === "video") {
              const surface = new SceneVideoSurface(artifact.url, { continuousPlayback: this.continuousVideoPlayback });
              this.videoSurfaces.set(artifact.url, surface);
              await awaitLoad(surface.ready);
              texture = surface.texture;
              this.recordLifecycle("video-ready", node.id, JSON.stringify(surface.evidence()));
            } else texture = await awaitLoad(loader.loadAsync(artifact.url));
            this.recordLifecycle("texture-ready", node.id, `${node.textureId}; ${((texture.image as { width?: number }).width ?? 0)}x${((texture.image as { height?: number }).height ?? 0)}`);
            texture.colorSpace = artifact.colorSpace === "linear" ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
            texture.minFilter = THREE.LinearFilter;
            texture.magFilter = THREE.LinearFilter;
            texture.generateMipmaps = false;
            loadedByUrl.set(artifact.url, texture);
            this.textures.add(texture);
          } catch (error) {
            assertLoadActive();
            if (artifact.mediaKind === "video") {
              this.videoSurfaces.get(artifact.url)?.dispose();
              this.videoSurfaces.delete(artifact.url);
            }
            const primary = node.id === ir.primaryLayerId;
            diagnostics.push({
              code: primary ? "PrimaryTextureLoadFailed" : "TextureLoadFailed",
              severity: "warning",
              nodeId: node.id,
              message: `${primary ? "主背景" : ""}纹理 ${node.textureId} 加载失败：${String(error)}`,
            });
            continue;
          }
        }
      }
      if (!texture) continue;
      const earlyImage: unknown = texture.image;
      if (earlyNodeIds.has(node.id) && earlyImage instanceof HTMLImageElement &&
          earlyImage.width * earlyImage.height >= 4_000_000 && earlyDecodes.size < 2 && !earlyDecodes.has(earlyImage)) {
        earlyDecodes.set(earlyImage, earlyImage.decode().catch(() => {}));
      }
      const scrollGraphReady = (graphPassKindsByNode.get(node.id) ?? new Set<RenderPassIR["kind"]>()).has("scroll");
      const scrollEffects = node.effects.filter((effect): effect is ScrollEffectIR => effect.kind === "scroll" && scrollGraphReady);
      if (scrollEffects.length > 1) {
        diagnostics.push({ code: "ScrollEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 包含 ${scrollEffects.length} 个 Scroll；当前仅执行第一组。` });
      }
      let nodeTexture = texture;
      const textureSequence = node.sequence ?? node.puppetSequence;
      const sourceFrame = textureSequence ? evaluateSpriteSequenceFrame(textureSequence, 0).frame : undefined;
      const sourceImage = texture.image as { width?: number; height?: number } | undefined;
      const sourceWidth = Math.max(1, sourceImage?.width ?? node.size[0]);
      const sourceHeight = Math.max(1, sourceImage?.height ?? node.size[1]);
      const autosizeUv = wpeAutosizeUvWindow(
        node.size,
        [sourceFrame?.width ?? sourceWidth, sourceFrame?.height ?? sourceHeight],
        [sourceFrame?.width ?? sourceWidth, sourceFrame?.height ?? sourceHeight],
        node.modelAutosize === true && (!node.puppetPath || Boolean(textureSequence)),
      );
      // MDL UVs normalize the logical image, while padded TEX bytes use a
      // larger physical surface. Puppets upload top-down, so their matching
      // window starts at UV zero (ordinary planes use bottom-left UVs).
      const puppetAutosizeUv = node.puppetPath && !textureSequence && node.modelAutosize
        ? wpePuppetAtlasUvWindow(node.size, [sourceWidth, sourceHeight]) : undefined;
      if (puppetAutosizeUv) { autosizeUv.scale = puppetAutosizeUv.scale; autosizeUv.offset = puppetAutosizeUv.offset; }
      const hasAutosizeWindow = autosizeUv.scale[0] < 1 - 1e-8 || autosizeUv.scale[1] < 1 - 1e-8;
      if (textureSequence || scrollEffects.length > 0 || hasAutosizeWindow) {
        nodeTexture = texture.clone();
        nodeTexture.needsUpdate = true;
        if (textureSequence) {
          const initialFrame = evaluateSpriteSequenceFrame(textureSequence, 0).frame;
          const textureSize = textureSequence.textureSize;
          if (initialFrame && textureSize) {
            nodeTexture.repeat.set(initialFrame.width / textureSize[0], initialFrame.height / textureSize[1]);
            nodeTexture.offset.set(initialFrame.x / textureSize[0], 1 - (initialFrame.y + initialFrame.height) / textureSize[1]);
          } else {
            nodeTexture.repeat.set(1 / textureSequence.columns, 1 / textureSequence.rows);
          }
        }
        if (hasAutosizeWindow) {
          // TEX autosize windows are top-left based. Preserve the selected
          // sprite region, if any, while converting that window to Three's
          // bottom-left UV convention.
          const composedUv = composeSceneTextureUv(
            { repeat: [nodeTexture.repeat.x, nodeTexture.repeat.y], offset: [nodeTexture.offset.x, nodeTexture.offset.y] },
            { repeat: autosizeUv.scale, offset: autosizeUv.offset },
          );
          nodeTexture.repeat.set(...composedUv.repeat);
          nodeTexture.offset.set(...composedUv.offset);
        }
        if (scrollEffects.length > 0) {
          nodeTexture.wrapS = THREE.RepeatWrapping;
          nodeTexture.wrapT = THREE.RepeatWrapping;
        }
        this.textures.add(nodeTexture);
      }
      const image = nodeTexture.image as { width?: number; height?: number } | undefined;
      const firstSequenceFrame = textureSequence ? evaluateSpriteSequenceFrame(textureSequence, 0).frame : undefined;
      const imageWidth = firstSequenceFrame?.width ?? (image?.width || node.size[0]) / (textureSequence?.columns ?? 1);
      const imageHeight = firstSequenceFrame?.height ?? (image?.height || node.size[1]) / (textureSequence?.rows ?? 1);
      const [planeWidth, planeHeight] = fittedSize(node.size[0], node.size[1], imageWidth, imageHeight, node.fitMode);
      let geometry: THREE.BufferGeometry = new THREE.PlaneGeometry(planeWidth, planeHeight);
      if (node.spineBatch) {
        geometry.dispose();
        geometry = new THREE.BufferGeometry();
        const { uv, indices, update } = node.spineBatch;
        const positions = new Float32Array(uv.length * 3 / 2);
        update(0, positions);
        geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
        geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
        geometry.setIndex(indices);
      }
      let puppet: RuntimePuppet | undefined;
      let skipPuppetNode = false;
      if (node.puppetPath && !node.sequence) {
        const puppetArtifact = artifacts.get(node.puppetPath.toLocaleLowerCase());
        if (!puppetArtifact) {
          skipPuppetNode = true;
          diagnostics.push({ code: "PuppetArtifactMissing", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 Puppet ${node.puppetPath} 缺少缓存资源；为避免显示完整 atlas，已跳过该节点。` });
        } else {
          try {
            let source = loadedPuppetBuffers.get(puppetArtifact.url);
            if (!source) {
              const response = await awaitLoad(fetch(puppetArtifact.url));
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              source = await awaitLoad(response.arrayBuffer());
              loadedPuppetBuffers.set(puppetArtifact.url, source);
            }
            const layers = node.puppetAnimationLayers ?? [];
            const model = parsePuppetModel(source, layers.map((layer) => layer.animationId));
            {
              puppet = createRuntimePuppet(model, layers);
              updateRuntimePuppet(puppet, 0, this.elapsedSeconds, this.userPropertyValues);
              this.recordLifecycle("puppet-ready", node.id, `${model.version}; ${model.positions.length / 3} vertices; ${model.bones.length} bones`);
              geometry.dispose();
              geometry = puppet.geometry;
              const mappedAnimationIds = new Set(model.animations.map((animation) => animation.id));
              const missingAnimationIds = layers.map((layer) => layer.animationId).filter((id) => !mappedAnimationIds.has(id));
              diagnostics.push({
                code: layers.length > 0 && missingAnimationIds.length === 0 ? "PuppetAnimationMapped" : "PuppetMeshMapped",
                severity: "warning",
                nodeId: node.id,
                message: layers.length > 0 && missingAnimationIds.length === 0
                  ? `节点 ${node.name ?? node.id} 已按 ${model.version}/${model.skeletonVersion}/${model.animationVersion}（${model.codecProfile}）映射 Puppet 网格、${model.bones.length} 根骨骼和 ${model.animations.length} 组稠密动画。`
                  : `节点 ${node.name ?? node.id} 已按 ${model.version}/${model.skeletonVersion}/${model.animationVersion}（${model.codecProfile}）映射 Puppet 变形网格；${missingAnimationIds.length > 0 ? `动画 ${missingAnimationIds.join(", ")} 无法解析，` : ""}保持安全静态姿态。`,
              });
              if (layers.some((layer) => layer.additive)) diagnostics.push({ code: "PuppetAdditiveLayerMapped", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的叠加 Puppet 动画已按参考姿态增量合成。` });
              if (node.puppetCropOffset && (Math.abs(node.puppetCropOffset[0]) > 1e-6 || Math.abs(node.puppetCropOffset[1]) > 1e-6)) diagnostics.push({ code: "PuppetCropMetadataPreserved", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 cropoffset 已保留为资产诊断元数据；渲染按 MDLS/MDLA 网格空间执行，不把编辑器裁剪元数据重复施加到顶点。` });
            }
          } catch (error) {
            assertLoadActive();
            puppet = undefined;
            skipPuppetNode = true;
            diagnostics.push({ code: "PuppetDecodeFailed", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 Puppet 解码失败；为避免显示完整 atlas，已隔离该节点：${String(error)}` });
          }
        }
      }
      if (skipPuppetNode) {
        geometry.dispose();
        continue;
      }
      if (puppet) {
        nodeTexture.flipY = PUPPET_ATLAS_FLIP_Y;
        nodeTexture.needsUpdate = true;
        const clipping = puppet.model.clipping;
        if (clipping) {
          for (const path of new Set(clipping.masks.map(mask => mask.texture))) {
            if (this.puppetClipTextures.has(path)) continue;
            const paint = await loadMaskTexture(path, node.id, "PuppetClipping", "puppet-atlas");
            if (paint) this.puppetClipTextures.set(path, paint);
          }
        }
      }
      enqueueEarlyTexture(node.id, nodeTexture);
      const graphBasePass = graphBasePassByNode.get(node.id);
      // genericimage2 VERSION=2/LIGHTING=1 has a formal RG normal sampler,
      // but a package declaration is not proof that the native draw selected
      // the lit permutation. Native capture may instead bind only albedo and
      // animation data. Keep it as a candidate until shader reflection has
      // provided a witness for this material ABI.
      let genericImageLighting: GenericImageLightingInputs | undefined;
      const genericImageLightingCandidate = Boolean(puppet
        && graphBasePass?.sourceShader?.toLocaleLowerCase() === "genericimage2"
        && genericImageLightingProfile(graphBasePass!).lighting);
      const hasNativeLightingWitness = genericImageLightingCandidate
        && hasNativeGenericImageLightingWitness(graphBasePass!, true, this.nativeMaterialShaderWitnesses);
      if (genericImageLightingCandidate && mayExecuteLightingV1Candidate(this.experimentalGenericImageLightingPbr, hasNativeLightingWitness)) {
        const normalTextureId = graphBasePass!.samplers.find((sampler) => sampler.name === "g_Texture1")?.textureId;
        const normalTextures = normalTextureId
          ? await loadGenericImageNormalTexture(normalTextureId, node.id, true)
          : undefined;
        if (normalTextures) {
          genericImageLighting = { ...normalTextures, lights: this.lightInputSnapshot, ambientColor: this.ambientColor };
          diagnostics.push({ code: "PuppetGenericImage2LightingPbrWitnessed", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 native shader reflection 已见证 genericimage2 LIGHTING ABI；已启用实验 RG normal、4 灯 PBR 与环境光材质路径。` });
        }
      } else if (genericImageLightingCandidate && this.experimentalGenericImageLightingPbr) {
        diagnostics.push({ code: "PuppetGenericImage2LightingCandidateDeferred", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 声明 genericimage2 LIGHTING，但尚无 native shader reflection 见证；保持无光照 Puppet 材质。` });
      }
      const color = evaluateProperty(node.color, 0, this.userPropertyValues);
      const brightness = Math.max(0, evaluateProperty(node.brightness, 0, this.userPropertyValues));
      const sourceIrisEffects = node.effects.filter((effect): effect is IrisEffectIR => effect.kind === "iris");
      if (sourceIrisEffects.length > 2) {
        diagnostics.push({ code: "IrisEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的遮罩位移超过 2 层，超出部分已隔离。` });
      }
      const irisBindings: { effect: IrisEffectIR; mask: THREE.Texture; uvScale: [number, number] }[] = [];
      for (const irisEffect of sourceIrisEffects.slice(0, 2)) {
        const mask = await loadMaskTexture(irisEffect.maskTextureId, node.id, "Iris", puppet ? "puppet-atlas" : "layer");
        if (mask) irisBindings.push({ effect: irisEffect, mask, uvScale: samplerUvScale(irisEffect.maskTextureId) });
      }
      const sourceWaterWaveEffects = node.effects.filter((effect): effect is WaterWaveEffectIR => effect.kind === "water-wave");
      if (sourceWaterWaveEffects.length > layerWaterWaveCapacity) {
        diagnostics.push({ code: "WaterWaveEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 包含 ${sourceWaterWaveEffects.length} 组 WaterWaves；当前兼容上限为 ${layerWaterWaveCapacity} 组。` });
      }
      const waterWaveBindings: WaterWaveBinding[] = [];
      const waveMasks: THREE.Texture[] = [];
      const waveSpace = puppet ? "puppet-atlas" : "layer";
      const waveSlot = (texture: THREE.Texture) => {
        const index = waveMasks.indexOf(texture);
        return index < 0 ? waveMasks.push(texture) - 1 : index;
      };
      for (const effect of sourceWaterWaveEffects.slice(0, layerWaterWaveCapacity)) {
        const mask = effect.maskTextureId && await loadMaskTexture(effect.maskTextureId, node.id, "WaterWave", waveSpace);
        const time = effect.timeOffsetTextureId && await loadMaskTexture(effect.timeOffsetTextureId, node.id, "WaterWave", waveSpace);
        if ((effect.maskTextureId && !mask) || (effect.timeOffsetTextureId && !time)) continue;
        let projection: THREE.Matrix3 | undefined;
        try {
          if (effect.points) projection = computeQuadToSquareHomography(effect.points);
        } catch {
          diagnostics.push({ code: "WaterWaveProjectionInvalid", severity: "warning", nodeId: node.id, message: "WaterWaves 透视四边形退化，已隔离该效果。" });
          continue;
        }
        const previousCount = waveMasks.length;
        const maskSlot = mask ? waveSlot(mask) : undefined;
        const timeSlot = time ? waveSlot(time) : undefined;
        if (waveMasks.length > layerWaterWaveCapacity) {
          waveMasks.length = previousCount;
          diagnostics.push({ code: "WaterWaveMaskLimit", severity: "warning", nodeId: node.id, message: "WaterWaves 遮罩和时间贴图超出图集通道上限。" });
          continue;
        }
        waterWaveBindings.push({ effect, maskSlot, timeSlot, projection });
      }
      const sourceMultiStageWaveEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "multi-stage-wave" ? [{ effect, effectIndex }] : []);
      if (sourceMultiStageWaveEntries.length > 8) {
        diagnostics.push({ code: "MultiStageWaveEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 包含 ${sourceMultiStageWaveEntries.length} 组多阶段波形；当前保守上限为 8 组。` });
      }
      const multiStageWaveBindings: MultiStageWaveTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceMultiStageWaveEntries.slice(0, 8)) {
        if (!effect.maskTextureId) {
          multiStageWaveBindings.push({ effect, effectIndex });
          continue;
        }
        const mask = await loadMaskTexture(effect.maskTextureId, node.id, "MultiStageWave", puppet ? "puppet-atlas" : "layer");
        if (mask) multiStageWaveBindings.push({ effect, effectIndex, mask });
      }
      if (multiStageWaveBindings.length !== sourceMultiStageWaveEntries.slice(0, 8).length) {
        diagnostics.push({ code: "MultiStageWaveMaskUnavailable", severity: "warning", nodeId: node.id, message: "多阶段波形的遮罩未完整加载；该可选 Pass 链将保持隔离，避免部分采样造成错误贴图。" });
        multiStageWaveBindings.length = 0;
      }
      const waterWaveTargets: THREE.WebGLRenderTarget[] = [];
      // Three sampler slots are already reserved. Bind small sets directly
      // without allocating or resampling a fullscreen RGBA render target.
      const packWaves = waveMasks.length > layerWaterWaveCapacity / waterWaveChannels.length;
      if (packWaves) {
        try {
          for (let offset = 0; offset < waveMasks.length; offset += 4) {
            waterWaveTargets.push(this.createMaskAtlas(waveMasks.slice(offset, offset + 4)));
          }
        } catch (error) {
          assertLoadActive();
          for (const target of waterWaveTargets) {
            this.renderTargets.delete(target);
            this.atlasPixels -= target.width * target.height;
            target.dispose();
          }
          waterWaveBindings.length = 0;
          waterWaveTargets.length = 0;
          diagnostics.push({ code: "WaterWaveAtlasFailed", severity: "warning", nodeId: node.id, message: `WaterWaves 遮罩打包失败，已隔离该节点的波动效果：${String(error)}` });
        }
      }
      const waterWaveTextures = packWaves ? waterWaveTargets.map(target => target.texture) : waveMasks;
      if (waterWaveTargets.length > 0) {
        diagnostics.push({ code: "WaterWaveAtlasPacked", severity: "warning", nodeId: node.id, message: `已将 ${waterWaveBindings.length} 组 WaterWaves 遮罩打包为 ${waterWaveTargets.length} 张 RGBA 图集。` });
      }
      const sourceFoliageEffects = node.effects.filter((effect): effect is FoliageSwayEffectIR => effect.kind === "foliage-sway");
      if (sourceFoliageEffects.length > 1) diagnostics.push({ code: "FoliageSwayEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 FoliageSway UV 效果。" });
      const foliageEffect = sourceFoliageEffects[0];
      const foliageMask = foliageEffect?.maskTextureId ? await loadMaskTexture(foliageEffect.maskTextureId, node.id, "FoliageSway", puppet ? "puppet-atlas" : "layer") : undefined;
      const noiseId = foliageEffect?.noiseTextureId ?? "materials/util/noise.tex";
      const foliageNoise = foliageEffect && (foliageEffect.noiseTextureId || artifacts.has(noiseId))
        ? await loadEffectTexture(noiseId, node.id, "FoliageNoise", !clampedEffectMaps.has(noiseId.toLowerCase())) : undefined;
      const foliageBinding = foliageEffect && (!foliageEffect.maskTextureId || foliageMask)
        ? { effect: foliageEffect, mask: foliageMask, noise: foliageNoise,
          maskUvScale: foliageEffect.maskTextureId ? samplerUvScale(foliageEffect.maskTextureId) : undefined }
        : undefined;
      const sourceSwingEffects = node.effects.filter((effect): effect is SwingEffectIR => effect.kind === "swing");
      const swingBindings: SwingBinding[] = [];
      // Leave texture units for the base, iris, wave atlases and ripple samplers.
      const swingLimit = 6;
      if (sourceSwingEffects.length > swingLimit) diagnostics.push({ code: "SwingEffectLimit", severity: "warning", nodeId: node.id, message: `每图层最多支持 ${swingLimit} 组 Swing 位移效果。` });
      for (const effect of sourceSwingEffects.slice(0, swingLimit)) {
        // The graph executes the authored noise lookup. The compatibility
        // shader only handles the analytic axis deformation.
        if (effect.noise) continue;
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "Swing", puppet ? "puppet-atlas" : "layer") : undefined;
        if (!effect.maskTextureId || mask) swingBindings.push({ effect, mask });
      }
      const sourceRippleEffects = node.effects.filter((effect): effect is WaterRippleEffectIR => effect.kind === "water-ripple");
      if (sourceRippleEffects.length > 1) diagnostics.push({ code: "WaterRippleEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 WaterRipple 效果。" });
      const rippleEffect = sourceRippleEffects[0];
      const rippleMask = rippleEffect?.maskTextureId ? await loadMaskTexture(rippleEffect.maskTextureId, node.id, "WaterRipple", puppet ? "puppet-atlas" : "layer") : undefined;
      const rippleNormal = rippleEffect ? await loadEffectTexture(rippleEffect.normalTextureId, node.id, "WaterRippleNormal", !clampedEffectMaps.has(rippleEffect.normalTextureId.toLowerCase())) : undefined;
      const rippleBinding = rippleEffect && (!rippleEffect.maskTextureId || rippleMask) && rippleNormal
        ? { effect: rippleEffect, mask: rippleMask, normal: rippleNormal, maskUvScale: rippleEffect.maskTextureId ? samplerUvScale(rippleEffect.maskTextureId) : undefined }
        : undefined;
      const sourceGlitterEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "glitter" ? [{ effect, effectIndex }] : []);
      if (sourceGlitterEntries.length > 4) diagnostics.push({ code: "GlitterEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 4 组 Glitter，超出部分已隔离。" });
      const glitterBindings: GlitterTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceGlitterEntries.slice(0, 4)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "Glitter", puppet ? "puppet-atlas" : "layer") : undefined;
        if (effect.maskTextureId && !mask) continue;
        glitterBindings.push({ effect, effectIndex, mask });
      }
      const sourceGodRaysEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "god-rays" ? [{ effect, effectIndex }] : []);
      if (sourceGodRaysEntries.length > 2) diagnostics.push({ code: "GodRaysEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 2 组 GodRays，超出部分已隔离。" });
      const godRaysBindings: GodRaysTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceGodRaysEntries.slice(0, 2)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "GodRays", puppet ? "puppet-atlas" : "layer") : undefined;
        if (effect.maskTextureId && !mask) continue;
        godRaysBindings.push({ effect, effectIndex, mask });
      }
      const sourceBlurEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "blur" ? [{ effect, effectIndex }] : []);
      if (sourceBlurEntries.length > 2) diagnostics.push({ code: "BlurEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 2 组标准 Blur，超出部分已隔离。" });
      const blurBindings: BlurTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceBlurEntries.slice(0, 2)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "Blur", puppet ? "puppet-atlas" : "layer") : undefined;
        if (effect.maskTextureId && !mask) continue;
        blurBindings.push({ effect, effectIndex, mask });
      }
      const sourcePreciseBlurEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "blur-precise" ? [{ effect, effectIndex }] : []);
      if (sourcePreciseBlurEntries.length > 2) diagnostics.push({ code: "BlurPreciseEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 2 组 BlurPrecise，超出部分已隔离。" });
      const preciseBlurBindings: BlurPreciseTextureBinding[] = [];
      for (const { effect, effectIndex } of sourcePreciseBlurEntries.slice(0, 2)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "BlurPrecise", puppet ? "puppet-atlas" : "layer") : undefined;
        if (effect.maskTextureId && !mask) continue;
        preciseBlurBindings.push({ effect, effectIndex, mask });
      }
      const sourceOpacityEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "opacity-mask" ? [{ effect, effectIndex }] : []);
      const opacityBindings: OpacityTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceOpacityEntries) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "Opacity", puppet ? "puppet-atlas" : "layer") : undefined;
        if (effect.maskTextureId && !mask) continue;
        opacityBindings.push({ effect, effectIndex, mask, maskUvScale: effect.maskTextureId ? samplerUvScale(effect.maskTextureId) : [1, 1] });
      }
      const sourceSpinEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "spin" ? [{ effect, effectIndex }] : []);
      const sourceFisheyeEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "fisheye" ? [{ effect, effectIndex }] : []);
      const shakePartition = partitionLocalShakeEffects(node.effects);
      const sourceShakeEntries = [...shakePartition.before, ...shakePartition.after].sort((left, right) => left.effectIndex - right.effectIndex);
      if (sourceShakeEntries.length > 5) {
        diagnostics.push({ code: "ShakeEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 包含 ${sourceShakeEntries.length} 组 Shake；当前局部位移上限为 5 组。` });
      }
      const shakeBindings: ShakeTextureBinding[] = [];
      for (const { effect: shakeEffect, effectIndex } of sourceShakeEntries.slice(0, 5)) {
        const flowMap = await loadEffectTexture(shakeEffect.flowTextureId, node.id, "ShakeFlowMap", false);
        if (!flowMap) continue;
        let opacityMask: THREE.Texture | undefined;
        if (shakeEffect.opacityTextureId) {
          opacityMask = await loadMaskTexture(shakeEffect.opacityTextureId, node.id, "Shake", puppet ? "puppet-atlas" : "layer");
          if (!opacityMask) continue;
        }
        shakeBindings.push({ effect: shakeEffect, effectIndex, flowMap, opacityMask });
      }
      const sourceFlowEffects = node.effects.filter((effect): effect is WaterFlowEffectIR => effect.kind === "water-flow");
      if (sourceFlowEffects.length > 1) diagnostics.push({ code: "WaterFlowEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 WaterFlow 颜色 Pass。" });
      const flowEffect = sourceFlowEffects[0];
      const flowMap = flowEffect ? await loadEffectTexture(flowEffect.flowTextureId, node.id, "WaterFlowMap", false) : undefined;
      const flowPhase = flowEffect ? await loadEffectTexture(flowEffect.phaseTextureId, node.id, "WaterFlowPhase") : undefined;
      const flowBinding = flowEffect && flowMap && flowPhase ? { effect: flowEffect, flowMap, phase: flowPhase } : undefined;
      const flowEffectIndex = shakePartition.waterFlowIndex;
      const sourcePerspectiveEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "perspective" ? [{ effect, effectIndex }] : []);
      if (sourcePerspectiveEntries.length > 1) diagnostics.push({ code: "PerspectiveEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 Perspective Pass。" });
      const perspectiveEntry = sourcePerspectiveEntries[0];
      const graphPassKinds = graphPassKindsByNode.get(node.id) ?? new Set<RenderPassIR["kind"]>();
      const sourceRefractionEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "refraction" ? [{ effect, effectIndex }] : []);
      if (sourceRefractionEntries.length > 1) diagnostics.push({ code: "RefractionEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个已验证的 Refraction Pass。" });
      const refractionEntry = sourceRefractionEntries[0];
      const refractionGraphReady = graphPassKinds.has("effect-compose") && graphPassKinds.has("refraction");
      const refractionNormal = refractionEntry && refractionGraphReady
        ? await loadEffectTexture(refractionEntry.effect.normalTextureId, node.id, "RefractionNormal")
        : undefined;
      const refractionBinding = refractionEntry && refractionNormal
        ? { effect: refractionEntry.effect, normal: refractionNormal }
        : undefined;
      // Raster text is an input texture for effects such as circular_text,
      // rather than only a directly composited mesh.  Its authored colour and
      // alpha must therefore be baked into the CanvasTexture.  Keep the mesh
      // modulation neutral to avoid applying them a second time in the legacy
      // direct-layer path.
      const rasterTextBakesStyle = node.rasterText !== undefined;
      const tint = rasterTextBakesStyle
        ? new THREE.Color(1, 1, 1)
        : new THREE.Color(color[0] * brightness, color[1] * brightness, color[2] * brightness);
      const opacity = rasterTextBakesStyle
        ? 1
        : THREE.MathUtils.clamp(evaluateProperty(node.opacity, 0, this.userPropertyValues), 0, 1);
      const hasDisplacementEffects = irisBindings.length > 0 || waterWaveBindings.length > 0 || foliageBinding !== undefined || swingBindings.length > 0 || rippleBinding !== undefined;
      const displacementByEffectIndex = new Map<number, LayerDisplacementOrder>();
      irisBindings.forEach(({ effect }, index) => displacementByEffectIndex.set(node.effects.indexOf(effect), { kind: "iris", index }));
      waterWaveBindings.forEach(({ effect }, index) => displacementByEffectIndex.set(node.effects.indexOf(effect), { kind: "water-wave", index }));
      if (foliageBinding) displacementByEffectIndex.set(node.effects.indexOf(foliageBinding.effect), { kind: "foliage-sway" });
      swingBindings.forEach(({ effect }, index) => displacementByEffectIndex.set(node.effects.indexOf(effect), { kind: "swing", index }));
      if (rippleBinding) displacementByEffectIndex.set(node.effects.indexOf(rippleBinding.effect), { kind: "water-ripple" });
      const allDisplacementOrder = [...displacementByEffectIndex.entries()].sort(([left], [right]) => left - right).map(([, order]) => order);
      const shakeByEffectIndex = new Map(shakeBindings.map((binding) => [binding.effectIndex, binding]));
      const glitterByEffectIndex = new Map(glitterBindings.map((binding) => [binding.effectIndex, binding]));
      const godRaysByEffectIndex = new Map(godRaysBindings.map((binding) => [binding.effectIndex, binding]));
      const blurByEffectIndex = new Map(blurBindings.map((binding) => [binding.effectIndex, binding]));
      const preciseBlurByEffectIndex = new Map(preciseBlurBindings.map((binding) => [binding.effectIndex, binding]));
      const opacityByEffectIndex = new Map(opacityBindings.map((binding) => [binding.effectIndex, binding]));
      const multiStageWaveByEffectIndex = new Map(multiStageWaveBindings.map((binding) => [binding.effectIndex, binding]));
      const enabledEffectIndexes = new Set([...shakeByEffectIndex.keys(), ...displacementByEffectIndex.keys(), ...multiStageWaveByEffectIndex.keys(), ...glitterByEffectIndex.keys(), ...godRaysByEffectIndex.keys(), ...blurByEffectIndex.keys(), ...preciseBlurByEffectIndex.keys(), ...opacityByEffectIndex.keys()]);
      sourceSpinEntries.forEach(({ effectIndex }) => enabledEffectIndexes.add(effectIndex));
      sourceFisheyeEntries.forEach(({ effectIndex }) => enabledEffectIndexes.add(effectIndex));
      if (flowBinding && flowEffectIndex >= 0) enabledEffectIndexes.add(flowEffectIndex);
      if (perspectiveEntry) enabledEffectIndexes.add(perspectiveEntry.effectIndex);
      if (refractionBinding && refractionEntry) enabledEffectIndexes.add(refractionEntry.effectIndex);
      const pipelineSegments: LayerPipelineSegment[] = [];
      for (const segment of segmentOrderedLayerEffects(node.effects, enabledEffectIndexes)) {
        if (segment.kind === "shake") {
          const bindings = segment.effectIndexes.flatMap((effectIndex) => {
            const binding = shakeByEffectIndex.get(effectIndex);
            return binding ? [binding] : [];
          });
          // Native WPE executes every authored Shake as its own pass.  A
          // later pass may carry a different opacity mask, so folding a
          // contiguous run into one material changes both mask ownership and
          // sampling order (the eye blink chain is one concrete witness).
          for (const passBindings of orderedShakePassBindings(bindings)) {
            pipelineSegments.push({ kind: "shake", bindings: passBindings });
          }
        } else if (segment.kind === "displacement") {
          const order = segment.effectIndexes.flatMap((effectIndex) => {
            const displacement = displacementByEffectIndex.get(effectIndex);
            return displacement ? [displacement] : [];
          });
          if (order.length > 0) pipelineSegments.push({ kind: "displacement", order });
        } else if (segment.kind === "multi-stage-wave") {
          const bindings = segment.effectIndexes.flatMap((effectIndex) => {
            const binding = multiStageWaveByEffectIndex.get(effectIndex);
            return binding ? [binding] : [];
          });
          if (bindings.length > 0) pipelineSegments.push({ kind: "multi-stage-wave", bindings });
        } else if (segment.kind === "glitter") {
          const binding = glitterByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "glitter", binding });
        } else if (segment.kind === "god-rays") {
          const binding = godRaysByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "god-rays", binding });
        } else if (segment.kind === "blur") {
          const binding = blurByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "blur", binding });
        } else if (segment.kind === "blur-precise") {
          const binding = preciseBlurByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "blur-precise", binding });
        } else if (segment.kind === "opacity-effect") {
          const binding = opacityByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "opacity-effect", binding });
        } else if (segment.kind === "spin") {
          const entry = sourceSpinEntries.find(({ effectIndex }) => effectIndex === segment.effectIndexes[0]);
          if (entry) pipelineSegments.push({ kind: "spin", effect: entry.effect });
        } else if (segment.kind === "fisheye") {
          const entry = sourceFisheyeEntries.find(({ effectIndex }) => effectIndex === segment.effectIndexes[0]);
          if (entry) pipelineSegments.push({ kind: "fisheye", effect: entry.effect });
        } else if (segment.kind === "perspective") {
          const entry = sourcePerspectiveEntries.find(({ effectIndex }) => effectIndex === segment.effectIndexes[0]);
          if (entry) pipelineSegments.push({ kind: "perspective", effect: entry.effect });
        } else if (segment.kind === "refraction") {
          const entry = sourceRefractionEntries.find(({ effectIndex }) => effectIndex === segment.effectIndexes[0]);
          if (entry && refractionBinding) pipelineSegments.push({ kind: "refraction", binding: refractionBinding });
        } else if (flowBinding) {
          pipelineSegments.push({ kind: "water-flow", binding: flowBinding });
        }
      }
      if (pulseMaterialPassIsIsolated(node.effects, graphPassKinds)) {
        // `effects/pulse` leaves g_ModelViewProjectionMatrix untouched and
        // modulates color and/or alpha in its fragment shader.  It is not a
        // node transform.  Until that material pass has a faithful graph
        // adapter, isolate it rather than converting it into a sinusoidal
        // scale of a Puppet attachment (which makes a head appear to breathe
        // independently of its body).
        diagnostics.push({
          code: "PulseMaterialPassIsolated",
          severity: "warning",
          nodeId: node.id,
          message: `节点 ${node.name ?? node.id} 的 Pulse 为颜色/Alpha 材质 Pass，但当前编译图没有可执行 Pulse pass；已隔离，绝不改动节点或 Puppet 几何。`,
        });
      }
      if (sourceRefractionEntries.length > 0 && !refractionBinding) {
        diagnostics.push({
          code: "RefractionComposePassIsolated",
          severity: "warning",
          nodeId: node.id,
          message: `节点 ${node.name ?? node.id} 的 Refraction 仅在“规范 Compose Pass + 初始透明 SceneColor + 已验证无 MASK permutation”成立时执行；当前依赖或法线纹理不完整，已隔离。`,
        });
      }
      const mappedShakeBindings = pipelineSegments.flatMap((segment) => segment.kind === "shake" ? segment.bindings : []);
      let material: THREE.MeshBasicMaterial | THREE.ShaderMaterial | undefined;
      let waterFlowMaterial: THREE.ShaderMaterial | undefined;
      const shakeMaterials: THREE.ShaderMaterial[] = [];
      const glitterMaterials: THREE.ShaderMaterial[] = [];
      const godRaysMaterials: THREE.ShaderMaterial[] = [];
      const blurMaterials: THREE.ShaderMaterial[] = [];
      const animationMaterials: THREE.ShaderMaterial[] = [];
      const opacityMaterials: { material: THREE.ShaderMaterial; effect: OpacityMaskEffectIR }[] = [];
      const fisheyeMaterials: { material: THREE.ShaderMaterial; effect: FisheyeEffectIR }[] = [];
      const colorPasses: RuntimeColorPass[] = [];
      let effectPipelineAllocationFailed = false;
      let layerInputBaseTexture = nodeTexture;
      if (puppet) {
        // Wallpaper Engine keeps effects in character-sheet UV space and uses
        // the skinned Puppet mesh only for the final draw. Assembling to a full
        // rectangular layer before the effects makes transparent atlas padding
        // visible whenever an effect changes RGB/alpha, and clips animated
        // vertices at the temporary canvas boundary.
        diagnostics.push({
          code: "PuppetAtlasPipelineMapped",
          severity: "warning",
          nodeId: node.id,
          message: `节点 ${node.name ?? node.id} 已按“图集效果链 → Puppet 最终网格”顺序渲染，避免透明图集底色和本地画布裁剪泄漏。`,
        });
        diagnostics.push({ code: "PuppetTextureOriginMapped", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 Puppet 图集已按 MDL 底左 UV 约定采样，并保留图片加载器的行方向转换。` });
      }
      const persistentPassCount = 0;
      // A scene effect is not allowed to turn a known-good base material into
      // an unverified full-atlas render.  In particular, Puppet meshes must
      // keep their MDL UV/pose path until every intermediate effect has a
      // first-class RenderPass adapter.  The graph currently owns the two
      // off-screen colour effects below; all other optional effects are
      // isolated here while the base texture still reaches the final mesh.
      // This is deliberately capability based (not asset/name based).
      const graphAdapterSegments: LayerPipelineSegment[] = pipelineSegments.filter((segment) => {
        if (segment.kind === "shake") return graphPassKinds.has("shake");
        if (segment.kind === "god-rays" || segment.kind === "blur-precise") return true;
        if (segment.kind === "multi-stage-wave") return graphPassKinds.has("multi-stage-wave");
        if (segment.kind === "opacity-effect") return graphPassKinds.has("opacity-effect");
        if (segment.kind === "spin") return graphPassKinds.has("spin");
        if (segment.kind === "fisheye") return graphPassKinds.has("fisheye");
        if (segment.kind === "water-flow") return graphPassKinds.has("water-flow");
        if (segment.kind === "perspective") return graphPassKinds.has("perspective");
        if (segment.kind === "refraction") return graphPassKinds.has("effect-compose") && graphPassKinds.has("refraction");
        // WaterWaves is a separate screen/material pass in the source engine.
        // Applying it directly to a skinned Puppet's atlas UVs changes a local
        // body region (the observed knee ripple), not the intended composed
        // pass.  Keep it isolated for Puppets until its target/mask contract
        // is represented as a proper Render Graph pass. Mixed displacement
        // chains remain isolated for the same reason.
        return segment.kind === "displacement"
          && !puppet
          && ((graphPassKinds.has("uv-displacement") && segment.order.every((effect) => effect.kind === "water-wave"))
            || (graphPassKinds.has("swing") && segment.order.every((effect) => effect.kind === "swing"))
            || (graphPassKinds.has("iris") && segment.order.every((effect) => effect.kind === "iris"))
            || (foliagePassNodes.has(node.id) && segment.order.every((effect) => effect.kind === "foliage-sway"))
            || (graphPassKinds.has("water-ripple") && segment.order.every((effect) => effect.kind === "water-ripple")));
      });
      const isolatedEffectSegments = pipelineSegments.filter((segment) => !graphAdapterSegments.includes(segment));
      const graphOwnsPuppetEffects = Boolean(renderGraph)
        && resourceGraphOwnsPuppetEffectChain(Boolean(puppet), graphPassKinds, graphUnsupportedPassNodeIds.has(node.id));
      const graphOwnsAuthoredEffects = Boolean(renderGraph)
        && resourceGraphOwnsAuthoredEffectChain(graphPassKinds, graphUnsupportedPassNodeIds.has(node.id));
      if (isolatedEffectSegments.length > 0 && !graphOwnsPuppetEffects && !graphOwnsAuthoredEffects) {
        diagnostics.push({
          code: "RenderGraphOptionalEffectIsolated",
          severity: "warning",
          nodeId: node.id,
          message: `节点 ${node.name ?? node.id} 的 ${isolatedEffectSegments.map((segment) => segment.kind).join(", ")} 效果尚无逐 Pass Graph adapter；已隔离效果并保留基础材质${puppet ? "和 Puppet 最终网格" : ""}。`,
        });
      }
      // A pure wave chain already computes all offsets in layer UV and
      // applies the source window once at the final read. Avoid allocating
      // two full-size colour targets per layer for this direct draw.
      const directWaves = pipelineSegments.length === 1 && graphAdapterSegments[0]?.kind === "displacement"
        && graphAdapterSegments[0].order.every(effect => effect.kind === "water-wave");
      const requiresPipeline = !puppet && graphAdapterSegments.length > 0 && !directWaves;
      const effectSurface = legacyEffectPipelineSurface(
        node.size,
        [imageWidth, imageHeight],
        {
          scale: [nodeTexture.repeat.x, nodeTexture.repeat.y],
          offset: [nodeTexture.offset.x, nodeTexture.offset.y],
        },
        requiresPipeline,
        puppet !== undefined,
      );
      const [layerPassWidth, layerPassHeight] = effectSurface.targetSize;
      if (requiresPipeline) {
        const pipelineTargets: THREE.WebGLRenderTarget[] = [];
        const sourceWindowTargets: THREE.WebGLRenderTarget[] = [];
        const auxiliaryTargets: THREE.WebGLRenderTarget[] = [];
        try {
          let layerInputTexture = layerInputBaseTexture;
          let fullPassCount = 0;
          const appendPass = (passMaterial: THREE.ShaderMaterial) => {
            const targetIndex = fullPassCount % 2;
            let target = pipelineTargets[targetIndex];
            if (!target) {
              target = this.createColorPassTarget(layerPassWidth, layerPassHeight);
              pipelineTargets[targetIndex] = target;
            }
            colorPasses.push(createRuntimeColorPass(passMaterial, target));
            layerInputTexture = target.texture;
            fullPassCount += 1;
            return target;
          };
          // Native image effects never run over the decoded TEX storage
          // surface. genericimage first rasterizes the selected
          // autosize/sequence/crop window into a logical node-sized target
          // (349x204 for the eye witness), then every Effect consumes that
          // target with identity UVs. Skipping this boundary makes masks and
          // flow maps stretch over atlas padding; applying the source UVs
          // again at final composition crops the already-filtered result a
          // second time.
          if (effectSurface.materializeSourceWindow) {
            const sourceWindowMaterial = createTextureCopyMaterial(
              nodeTexture,
              effectSurface.sourceUv.scale,
              effectSurface.sourceUv.offset,
            );
            const sourceWindowTarget = this.createColorPassTarget(layerPassWidth, layerPassHeight);
            sourceWindowTargets.push(sourceWindowTarget);
            animationMaterials.push(sourceWindowMaterial);
            colorPasses.push(createRuntimeColorPass(sourceWindowMaterial, sourceWindowTarget));
            layerInputTexture = sourceWindowTarget.texture;
          }
          for (const segment of graphAdapterSegments) {
            if (segment.kind === "shake") {
              const shakeMaterial = createShakeMaterial(layerInputTexture, segment.bindings);
              shakeMaterials.push(shakeMaterial);
              appendPass(shakeMaterial);
            } else if (segment.kind === "displacement") {
              const animationMaterial = createLayerAnimationMaterial(layerInputTexture, irisBindings.map(({ mask, uvScale }) => ({ texture: mask, uvScale })), waterWaveBindings, waterWaveTextures, packWaves, foliageBinding, swingBindings, rippleBinding, layerPassWidth / layerPassHeight, segment.order, new THREE.Color(1, 1, 1), 1, true);
              animationMaterials.push(animationMaterial);
              appendPass(animationMaterial);
            } else if (segment.kind === "multi-stage-wave") {
              const animationMaterial = createMultiStageWaveMaterial(layerInputTexture, segment.bindings, imageWidth, imageHeight, new THREE.Color(1, 1, 1), 1, true);
              animationMaterials.push(animationMaterial);
              appendPass(animationMaterial);
            } else if (segment.kind === "water-flow") {
              waterFlowMaterial = createWaterFlowMaterial(layerInputTexture, segment.binding.flowMap, segment.binding.phase, segment.binding.effect, new THREE.Color(1, 1, 1), 1, true);
              appendPass(waterFlowMaterial);
            } else if (segment.kind === "perspective") {
              const perspectiveMaterial = createPerspectiveMaterial(layerInputTexture, segment.effect, true);
              animationMaterials.push(perspectiveMaterial);
              appendPass(perspectiveMaterial);
            } else if (segment.kind === "refraction") {
              const refractionMaterial = createRefractionMaterial(layerInputTexture, segment.binding.normal, segment.binding.effect, true);
              animationMaterials.push(refractionMaterial);
              appendPass(refractionMaterial);
            } else if (segment.kind === "opacity-effect") {
              const opacityMaterial = createOpacityEffectMaterial(layerInputTexture, segment.binding.effect.alpha, segment.binding.mask, segment.binding.maskUvScale);
              opacityMaterials.push({ material: opacityMaterial, effect: segment.binding.effect });
              appendPass(opacityMaterial);
            } else if (segment.kind === "spin") {
              const spinMaterial = createSpinMaterial(layerInputTexture, segment.effect, layerPassWidth / layerPassHeight);
              animationMaterials.push(spinMaterial);
              appendPass(spinMaterial);
            } else if (segment.kind === "fisheye") {
              const fisheyeMaterial = createFisheyeMaterial(layerInputTexture, segment.effect);
              fisheyeMaterials.push({ material: fisheyeMaterial, effect: segment.effect });
              appendPass(fisheyeMaterial);
            } else if (segment.kind === "glitter") {
              const glitterMaterial = createGlitterMaterial(layerInputTexture, segment.binding.effect, segment.binding.mask, layerPassWidth / layerPassHeight);
              glitterMaterials.push(glitterMaterial);
              appendPass(glitterMaterial);
            } else if (segment.kind === "god-rays") {
              const sourceTexture = layerInputTexture;
              let halfTargetA = auxiliaryTargets[0];
              let halfTargetB = auxiliaryTargets[1];
              if (!halfTargetA) {
                halfTargetA = this.createColorPassTarget(layerPassWidth / 2, layerPassHeight / 2);
                auxiliaryTargets[0] = halfTargetA;
              }
              if (!halfTargetB) {
                halfTargetB = this.createColorPassTarget(layerPassWidth / 2, layerPassHeight / 2);
                auxiliaryTargets[1] = halfTargetB;
              }
              const prepareMaterial = createGodRaysPrepareMaterial(sourceTexture, segment.binding.effect, segment.binding.mask);
              godRaysMaterials.push(prepareMaterial);
              const castMaterial = createGodRaysCastMaterial(halfTargetA.texture, segment.binding.effect);
              godRaysMaterials.push(castMaterial);
              const blurHorizontalMaterial = createGaussianBlurMaterial(halfTargetB.texture, 1 / halfTargetB.width, 0);
              godRaysMaterials.push(blurHorizontalMaterial);
              const blurVerticalMaterial = createGaussianBlurMaterial(halfTargetA.texture, 0, 1 / halfTargetA.height);
              godRaysMaterials.push(blurVerticalMaterial);
              const combineMaterial = createGodRaysCombineMaterial(sourceTexture, halfTargetB.texture);
              godRaysMaterials.push(combineMaterial);
              colorPasses.push(createRuntimeColorPass(prepareMaterial, halfTargetA));
              colorPasses.push(createRuntimeColorPass(castMaterial, halfTargetB));
              colorPasses.push(createRuntimeColorPass(blurHorizontalMaterial, halfTargetA));
              colorPasses.push(createRuntimeColorPass(blurVerticalMaterial, halfTargetB));
              appendPass(combineMaterial);
            } else if (segment.kind === "blur-precise") {
              const sourceTexture = layerInputTexture;
              const horizontalMaterial = createGaussianBlurMaterial(sourceTexture, 0, 0, segment.binding.effect.kernel);
              blurMaterials.push(horizontalMaterial);
              const horizontalTarget = appendPass(horizontalMaterial);
              horizontalMaterial.uniforms.uStep.value.set(segment.binding.effect.scale[0] / horizontalTarget.width, 0);
              const verticalMaterial = segment.binding.mask || !segment.binding.effect.blurAlpha
                ? createPreciseBlurMaterial(horizontalTarget.texture, sourceTexture, segment.binding.mask, 0, segment.binding.effect.scale[1] / horizontalTarget.height, segment.binding.effect.kernel, segment.binding.effect.blurAlpha)
                : createGaussianBlurMaterial(horizontalTarget.texture, 0, segment.binding.effect.scale[1] / horizontalTarget.height, segment.binding.effect.kernel);
              blurMaterials.push(verticalMaterial);
              appendPass(verticalMaterial);
            } else {
              const sourceTexture = layerInputTexture;
              let quarterTargetA = auxiliaryTargets[2];
              let quarterTargetB = auxiliaryTargets[3];
              if (!quarterTargetA) {
                quarterTargetA = this.createColorPassTarget(layerPassWidth / 4, layerPassHeight / 4);
                auxiliaryTargets[2] = quarterTargetA;
              }
              if (!quarterTargetB) {
                quarterTargetB = this.createColorPassTarget(layerPassWidth / 4, layerPassHeight / 4);
                auxiliaryTargets[3] = quarterTargetB;
              }
              const copyMaterial = createTextureCopyMaterial(sourceTexture);
              const blurHorizontalMaterial = createGaussianBlurMaterial(quarterTargetA.texture, segment.binding.effect.scale[0] / quarterTargetA.width, 0, segment.binding.effect.kernel);
              const blurVerticalMaterial = createGaussianBlurMaterial(quarterTargetB.texture, 0, segment.binding.effect.scale[1] / quarterTargetB.height, segment.binding.effect.kernel);
              const combineMaterial = createBlurCombineMaterial(sourceTexture, quarterTargetA.texture, segment.binding.mask, segment.binding.effect.blurAlpha);
              blurMaterials.push(copyMaterial, blurHorizontalMaterial, blurVerticalMaterial, combineMaterial);
              colorPasses.push(createRuntimeColorPass(copyMaterial, quarterTargetA));
              colorPasses.push(createRuntimeColorPass(blurHorizontalMaterial, quarterTargetB));
              colorPasses.push(createRuntimeColorPass(blurVerticalMaterial, quarterTargetA));
              appendPass(combineMaterial);
            }
          }
          material = createGraphBaseMaterial(layerInputTexture, tint, opacity, graphBasePassByNode.get(node.id), genericImageLighting, this.experimentalGenericImageLightingPbr, hasNativeLightingWitness, this.experimentalGenericImageLightingPbrMode);
          material.userData.sceneEffectInputMaterialized = effectSurface.materializeSourceWindow;
          const auxiliaryTargetCount = auxiliaryTargets.filter(Boolean).length;
          diagnostics.push({ code: "OrderedLayerEffectPipelineMapped", severity: "warning", nodeId: node.id, message: `已按原始顺序映射 ${pipelineSegments.length} 个图层动画分段，使用 ${sourceWindowTargets.length} 张不可变输入目标、${pipelineTargets.length} 张全分辨率效果目标及 ${auxiliaryTargetCount} 张半/四分之一分辨率辅助目标。` });
        } catch (error) {
          assertLoadActive();
          effectPipelineAllocationFailed = true;
          for (const pass of colorPasses.slice(persistentPassCount)) {
            pass.geometry.dispose();
          }
          const failedMaterials = new Set<THREE.ShaderMaterial>(shakeMaterials);
          for (const glitterMaterial of glitterMaterials) failedMaterials.add(glitterMaterial);
          for (const godRaysMaterial of godRaysMaterials) failedMaterials.add(godRaysMaterial);
          for (const blurMaterial of blurMaterials) failedMaterials.add(blurMaterial);
          for (const animationMaterial of animationMaterials) failedMaterials.add(animationMaterial);
          for (const { material: opacityMaterial } of opacityMaterials) failedMaterials.add(opacityMaterial);
          for (const { material: fisheyeMaterial } of fisheyeMaterials) failedMaterials.add(fisheyeMaterial);
          if (waterFlowMaterial) failedMaterials.add(waterFlowMaterial);
          for (const failedMaterial of failedMaterials) failedMaterial.dispose();
          colorPasses.length = persistentPassCount;
          for (const target of [...sourceWindowTargets, ...pipelineTargets, ...auxiliaryTargets].filter((candidate): candidate is THREE.WebGLRenderTarget => candidate !== undefined)) {
            this.renderTargets.delete(target);
            this.colorPassSourceSizes.delete(target);
            this.colorPassPixels -= target.width * target.height;
            target.dispose();
          }
          shakeMaterials.length = 0;
          glitterMaterials.length = 0;
          godRaysMaterials.length = 0;
          animationMaterials.length = 0;
          opacityMaterials.length = 0;
          fisheyeMaterials.length = 0;
          waterFlowMaterial = undefined;
          material = undefined;
          diagnostics.push({ code: "LayerAnimationPipelineFailed", severity: "warning", nodeId: node.id, message: `图层动画 Ping-Pong Pass 创建失败，已回退安全基础动画：${String(error)}` });
        }
      }
      if (!material) {
        const hasGraphUvDisplacement = graphAdapterSegments.some((segment) => segment.kind === "displacement");
        const hasGraphMultiStageWave = graphAdapterSegments.some((segment) => segment.kind === "multi-stage-wave");
        material = hasDisplacementEffects && hasGraphUvDisplacement && isolatedEffectSegments.length === 0
          ? createLayerAnimationMaterial(nodeTexture, irisBindings.map(({ mask, uvScale }) => ({ texture: mask, uvScale })), waterWaveBindings, waterWaveTextures, packWaves, foliageBinding, swingBindings, rippleBinding, layerPassWidth / layerPassHeight, allDisplacementOrder, tint, opacity, false)
          // A verified multi-stage wave is safe to retain on a Puppet even if
          // neighbouring optional effects are isolated.  The adapter samples
          // only the declared source texture and validated R8 masks; it does
          // not consume an unsafe intermediate target.  Requiring the entire
          // material chain to be supported accidentally disabled hair motion
          // whenever an unrelated Iris/WaterWaves pass was isolated.
          : multiStageWaveBindings.length > 0 && hasGraphMultiStageWave
            ? createMultiStageWaveMaterial(nodeTexture, multiStageWaveBindings, imageWidth, imageHeight, tint, opacity, false)
            : createGraphBaseMaterial(layerInputBaseTexture, tint, opacity, graphBasePassByNode.get(node.id), genericImageLighting, this.experimentalGenericImageLightingPbr, hasNativeLightingWitness, this.experimentalGenericImageLightingPbrMode);
        if (material instanceof THREE.ShaderMaterial && material.userData.sceneBaseMaterial !== true) animationMaterials.push(material);
      }
      material.userData.sceneEffectPipelineAllocationFailed = effectPipelineAllocationFailed;
      configureBlendMode(material, node.blendMode);
      const mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial | THREE.ShaderMaterial> = node.audioBarInstances
        ? new THREE.InstancedMesh(geometry, material, node.audioBarInstances.count)
        : new THREE.Mesh(geometry, material);
      if (mesh instanceof THREE.InstancedMesh && node.audioBarInstances) {
        updateAudioBarInstanceMatrices(mesh, node.audioBarInstances, this.audioFrame, this.elapsedSeconds, this.userPropertyValues);
        // Instance positions span far beyond the source bar's reference
        // bounds; the static geometry sphere cannot safely cull the strip.
        mesh.frustumCulled = false;
      }
      // Puppet vertices can move far outside their atlas/reference-pose bounds.
      // A stale static bounding sphere would make correctly reassembled parts
      // disappear when Three.js performs frustum culling.
      if (puppet || node.spineBatch) mesh.frustumCulled = false;
      mesh.renderOrder = node.zIndex;
      const root = new THREE.Object3D();
      root.name = node.name ?? node.id;
      root.visible = evaluateProperty(node.visible, 0, this.userPropertyValues);
      const position = evaluateProperty(node.position, 0, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, 0, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, 0, this.userPropertyValues);
      const anchorPlacement = imageAnchorPlacement(node, node.size, this.macMediaCompatibility);
      const anchorOffset = anchorPlacement.rootOffset;
      // Model crop offsets describe source-image/editor bounds. They are not
      // a second scene transform: applying them here shifts separately
      // attached face details away from the Puppet attachment anchor.
      mesh.position.set(...anchorPlacement.meshOffset, 0);
      root.position.set(position[0] + anchorOffset[0], position[1] + anchorOffset[1], position[2]);
      root.scale.set(scale[0], scale[1], scale[2]);
      root.rotation.set(...wallpaperSceneEulerRadians(rotation));
      root.updateMatrix();
      root.add(mesh);
      this.nodes.set(node.id, {
        id: node.id,
        source: node,
        root,
        mesh,
        texture: nodeTexture,
        sourceWindowUv: { repeat: [...autosizeUv.scale], offset: [...autosizeUv.offset] },
        scrollEffect: scrollEffects[0],
        irisEffects: irisBindings.map(({ effect }) => effect),
        waterWaveEffects: waterWaveBindings.map(({ effect }) => effect),
        multiStageWaveEffects: multiStageWaveBindings.map(({ effect }) => effect),
        foliageSwayEffect: foliageBinding?.effect,
        waterRippleEffect: rippleBinding?.effect,
        waterFlowEffect: flowBinding?.effect,
        shakeEffects: mappedShakeBindings.map(({ effect }) => effect),
        shakeMaterials,
        glitterMaterials,
        godRaysMaterials,
        opacityMaterials,
        fisheyeMaterials,
        animationMaterials,
        waterFlowMaterial,
        colorPasses,
        animatedImage: artifact ? artifact.mediaKind === "video" || /embedded\.gif(?:$|[?#])/i.test(artifact.url) : false,
        audioPrimary: false,
        dynamicText: node.rasterText?.dynamicBinding && initialDynamicTextValue !== undefined
          ? { lastValue: initialDynamicTextValue, nextCheckAt: 0 }
          : undefined,
        scriptText: node.rasterText && this.scriptCore.isMapped(node.rasterText.valueProperty) && initialDynamicTextValue !== undefined
          ? { property: node.rasterText.valueProperty, lastValue: initialDynamicTextValue }
          : undefined,
        authoredLocalMatrix: root.matrix.clone(),
        puppet,
      });
    }
    for (const node of particleNodes) {
      try {
        let spriteTexture: THREE.Texture | undefined;
        let spriteIsAlphaMask = false;
        let spriteGreenTexture: THREE.Texture | undefined;
        let spriteIsRg = false;
        let normalTexture: THREE.Texture | undefined;
        let normalGreenTexture: THREE.Texture | undefined;
        let normalIsRg = false;
        let normalIsCompressed = false;
        let skipParticle = false;
        if (!node.textureId && node.fallbackShape === "skip") {
          diagnostics.push({ code: "ParticleTextureRequiredMissing", severity: "warning", nodeId: node.id, message: `粒子节点 ${node.name ?? node.id} 未解析到纹理且没有可靠替代，已跳过。` });
          skipParticle = true;
        }
        if (node.textureId) {
          const artifact = artifacts.get(node.textureId.toLocaleLowerCase());
          if (!artifact) {
            if (node.fallbackShape === "skip") {
              diagnostics.push({ code: "ParticleTextureRequiredMissing", severity: "warning", nodeId: node.id, message: `粒子纹理 ${node.textureId} 缺失且没有可靠替代，节点 ${node.name ?? node.id} 已跳过。` });
              skipParticle = true;
            } else {
              const fallbackName = node.fallbackShape === "soft-trail"
                ? "柔边拖尾"
                : node.fallbackShape === "solid-square" ? "实心方块" : "柔光圆点";
              diagnostics.push({ code: "ParticleTextureArtifactMissing", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 缺少转换文件，将使用${fallbackName}降级。` });
            }
          } else {
            const spriteUrl = artifact.channelLayout === "rg" ? artifact.channelUrl : artifact.url;
            const spriteGreenUrl = artifact.channelLayout === "rg" ? artifact.channelGUrl : undefined;
            if (!spriteUrl || (artifact.channelLayout === "rg" && !spriteGreenUrl)) {
              diagnostics.push({ code: "ParticleTextureChannelsMissing", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 的 RG 通道导出不完整，节点已隔离，避免把数据贴图当作不透明颜色贴图。` });
              skipParticle = true;
              continue;
            }
            spriteTexture = loadedByUrl.get(spriteUrl);
            if (!spriteTexture) {
              try {
                spriteTexture = await awaitLoad(loader.loadAsync(spriteUrl));
                spriteTexture.colorSpace = artifact.channelFallback || artifact.channelLayout === "rg"
                  ? THREE.NoColorSpace
                  : artifact.colorSpace === "linear" ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
                spriteTexture.minFilter = THREE.LinearFilter;
                spriteTexture.magFilter = THREE.LinearFilter;
                spriteTexture.generateMipmaps = false;
                loadedByUrl.set(spriteUrl, spriteTexture);
                this.textures.add(spriteTexture);
              } catch (error) {
                assertLoadActive();
                if (node.fallbackShape === "skip") {
                  diagnostics.push({ code: "ParticleTextureLoadFailed", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 加载失败且没有可靠替代，节点已跳过：${String(error)}` });
                  skipParticle = true;
                } else {
                  diagnostics.push({ code: "ParticleTextureLoadFailed", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 加载失败，将使用语义化降级：${String(error)}` });
                }
              }
            }
            if (spriteGreenUrl) {
              spriteGreenTexture = loadedByUrl.get(spriteGreenUrl);
              if (!spriteGreenTexture) {
                try {
                  spriteGreenTexture = await awaitLoad(loader.loadAsync(spriteGreenUrl));
                  spriteGreenTexture.colorSpace = THREE.NoColorSpace;
                  spriteGreenTexture.minFilter = THREE.LinearFilter;
                  spriteGreenTexture.magFilter = THREE.LinearFilter;
                  spriteGreenTexture.generateMipmaps = false;
                  loadedByUrl.set(spriteGreenUrl, spriteGreenTexture);
                  this.textures.add(spriteGreenTexture);
                } catch (error) {
                  assertLoadActive();
                  diagnostics.push({ code: "ParticleTextureChannelLoadFailed", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 的 G 通道加载失败，节点已隔离：${String(error)}` });
                  skipParticle = true;
                }
              }
              spriteIsRg = spriteGreenTexture !== undefined;
            }
            spriteIsAlphaMask = artifact.channelFallback === true;
            if (spriteIsAlphaMask) {
              diagnostics.push({
                code: "ParticleTextureChannelFallback",
                severity: "warning",
                nodeId: node.id,
                message: `粒子 Sprite ${node.textureId} 没有 RGBA 预览，已使用已验证的 R 通道作为 alpha 遮罩；颜色仍取粒子预设。`,
              });
            }
          }
        }
        const particleRefract = graphPassKindsByNode.get(node.id)?.has("particle-refract") === true;
        const normalTextureId = particleRefract ? node.material?.textures[1]?.textureId : undefined;
        if (particleRefract && normalTextureId) {
          const artifact = normalTextureId ? artifacts.get(normalTextureId.toLocaleLowerCase()) : undefined;
          if (!artifact) {
            diagnostics.push({ code: "ParticleRefractNormalMissing", severity: "warning", nodeId: node.id, message: `折射粒子 ${node.name ?? node.id} 缺少已验证的 normal sampler，运行时已隔离。` });
            skipParticle = true;
          } else {
            normalIsRg = artifact.channelLayout === "rg";
            normalIsCompressed = /^(bc[1237]|etc)/i.test(artifact.textureFormat ?? "");
            const normalUrl = normalIsRg ? artifact.channelUrl : artifact.url;
            if (!normalUrl || (normalIsRg && !artifact.channelGUrl)) {
              diagnostics.push({ code: "ParticleRefractNormalChannelsMissing", severity: "warning", nodeId: node.id, message: "折射粒子 normal 的数据通道不完整，节点已隔离。" });
              continue;
            }
            // The same asset may be bound as both albedo and normal (wet_snow).
            // A URL alone cannot identify its GPU transfer function.
            const normalCacheKey = `particle-normal:${normalUrl}`;
            normalTexture = loadedByUrl.get(normalCacheKey);
            if (!normalTexture) {
              try {
                normalTexture = await awaitLoad(loader.loadAsync(normalUrl));
                normalTexture.colorSpace = THREE.NoColorSpace;
                normalTexture.minFilter = THREE.LinearFilter;
                normalTexture.magFilter = THREE.LinearFilter;
                normalTexture.generateMipmaps = false;
                loadedByUrl.set(normalCacheKey, normalTexture);
                this.textures.add(normalTexture);
              } catch (error) {
                assertLoadActive();
                diagnostics.push({ code: "ParticleRefractNormalLoadFailed", severity: "warning", nodeId: node.id, message: `折射粒子 normal sampler ${normalTextureId} 加载失败，节点已隔离：${String(error)}` });
                skipParticle = true;
              }
            }
            if (normalIsRg && artifact.channelGUrl) {
              try {
                normalGreenTexture = loadedByUrl.get(artifact.channelGUrl);
                if (!normalGreenTexture) {
                  normalGreenTexture = await awaitLoad(loader.loadAsync(artifact.channelGUrl));
                  normalGreenTexture.colorSpace = THREE.NoColorSpace;
                  normalGreenTexture.minFilter = normalGreenTexture.magFilter = THREE.LinearFilter;
                  normalGreenTexture.generateMipmaps = false;
                  loadedByUrl.set(artifact.channelGUrl, normalGreenTexture);
                  this.textures.add(normalGreenTexture);
                }
              } catch (error) {
                assertLoadActive();
                diagnostics.push({ code: "ParticleRefractNormalLoadFailed", severity: "warning", nodeId: node.id, message: `折射粒子 normal 的 G 通道加载失败：${String(error)}` });
                skipParticle = true;
              }
            }
          }
        }
        if (skipParticle) continue;
        this.particleNodes.set(node.id, this.createParticleNode(node, spriteTexture, normalTexture, spriteIsAlphaMask, spriteGreenTexture, spriteIsRg, particleRefract, normalGreenTexture, normalIsRg, normalIsCompressed));
      } catch (error) {
        assertLoadActive();
        diagnostics.push({ code: "ParticleRuntimeFailed", severity: "warning", nodeId: node.id, message: `粒子节点 ${node.name ?? node.id} 创建失败：${String(error)}` });
      }
    }
    for (const node of groupNodes) {
      const runtimeNode = this.groupNodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId
        ? this.groupNodes.get(node.parentId)?.root ?? this.nodes.get(node.parentId)?.root ?? this.generatedNodes.get(node.parentId)?.root
        : undefined;
      (parent ?? this.scene).add(runtimeNode.root);
    }
    for (const node of imageNodes) {
      const runtimeNode = this.nodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId
        ? this.nodes.get(node.parentId)?.root ?? this.generatedNodes.get(node.parentId)?.root ?? this.groupNodes.get(node.parentId)?.root
        : undefined;
      (parent ?? this.scene).add(runtimeNode.root);
    }
    for (const node of generatedNodes) {
      const runtimeNode = this.generatedNodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId
        ? this.nodes.get(node.parentId)?.root ?? this.generatedNodes.get(node.parentId)?.root ?? this.groupNodes.get(node.parentId)?.root
        : undefined;
      (parent ?? this.scene).add(runtimeNode.root);
    }
    for (const node of ir.lights) {
      const runtimeLight = this.lightNodes.get(node.id);
      if (!runtimeLight) continue;
      const parent = node.parentId
        ? this.nodes.get(node.parentId)?.root ?? this.generatedNodes.get(node.parentId)?.root ?? this.groupNodes.get(node.parentId)?.root
        : undefined;
      (parent ?? this.scene).add(runtimeLight.root);
    }
    for (const node of particleNodes) {
      const runtimeNode = this.particleNodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId
        ? this.nodes.get(node.parentId)?.root ?? this.generatedNodes.get(node.parentId)?.root ?? this.groupNodes.get(node.parentId)?.root ?? this.particleNodes.get(node.parentId)?.points
        : undefined;
      (parent ?? this.scene).add(runtimeNode.points);
    }
    // World-space prewarm needs the complete emitter hierarchy at birth.
    for (const [index, source] of sourceParticleNodes.entries()) {
      if (source.spawnMode !== "event-follow") continue;
      const node = this.particleNodes.get(source.id);
      const parent = this.particleNodes.get(source.parentId!);
      if (!node || !parent) continue;
      const slots = parent.source.preset.maxCount;
      node.follow = { clocks: new Float64Array(slots), counts: new Uint32Array(slots), limit: perEmitter[index] };
    }
    for (const node of this.particleNodes.values()) this.resetParticleNode(node);
    this.rebuildParticleEventSpawnChildren();
    // The graph backend clones material metadata during prepare. Record the
    // same world-space surface witness before that clone exists, otherwise a
    // one-shot acceptance render would only gain lighting diagnostics on its
    // second frame.
    this.scene.updateMatrixWorld(true);
    for (const runtimeNode of this.nodes.values()) {
      if (runtimeNode.mesh.material instanceof THREE.ShaderMaterial
        && runtimeNode.mesh.material.userData.genericImageLighting === "genericimage2-v2") {
        updateGenericImageLightingUniforms(
          runtimeNode.mesh.material,
          this.lightInputSnapshot,
          this.ambientColor,
          runtimeNode.mesh.getWorldPosition(new THREE.Vector3()).toArray(),
        );
      }
    }
    // The source's largest rectangle is not necessarily an executable scene
    // background: it can be an isolated custom-shader layer.  Determine the
    // primary from the actual Graph-backed geometry after its parent chain and
    // transforms have been applied.  Otherwise one unsupported decorative
    // node can suppress every independently safe image/Puppet node.
    this.scene.updateMatrixWorld(true);
    const screenBounds = new THREE.Box3(
      new THREE.Vector3(0, 0, -Infinity),
      new THREE.Vector3(this.designSize[0], this.designSize[1], Infinity),
    );
    const visibleCoverage = (runtimeNode: RuntimeNode) => {
      const bounds = new THREE.Box3().setFromObject(runtimeNode.root);
      if (bounds.isEmpty()) return 0;
      const intersection = bounds.intersect(screenBounds);
      if (intersection.isEmpty()) return 0;
      return Math.max(0, intersection.max.x - intersection.min.x) * Math.max(0, intersection.max.y - intersection.min.y);
    };
    const graphPrimary = [...this.nodes.values()].sort((left, right) => visibleCoverage(right) - visibleCoverage(left))[0];
    const authoredPrimary = ir.primaryLayerId ? this.nodes.get(ir.primaryLayerId) : undefined;
    const primary = authoredPrimary ?? graphPrimary;
    // Direct programs can use RGB as packed control values shared between
    // meshes. A synthetic audio boost on just one layer breaks that encoding.
    if (primary && !primary.source.directImageMaterial) primary.audioPrimary = true;
    // Collage/portrait scenes commonly use a solid generated background plus
    // a deliberately partial-screen primary image.  Once the authored
    // largest image has loaded into the Graph it is a valid primary even when
    // its rectangle covers less than 70% of the canvas.  Keep the coverage
    // heuristic only as a fallback for manifests without a primary id; if the
    // authored primary failed to load it is absent here and preview fallback
    // safety remains unchanged.
    if (this.modelRuntime) { await awaitLoad(this.modelRuntime.load()); this.recordLifecycle("model-resources-ready", undefined, `${this.modelRuntime.count} model nodes`);
      if (this.modelScripts) { const wasm = await import("@jitl/quickjs-wasmfile-release-sync/wasm?url"); await awaitLoad(this.modelScripts.initialize(ir.designSize, this.userPropertyValues, wasm.default)); this.scriptCore.advance(0, this.sceneWallClockDate(), this.audioFrame, this.audioIntensity); scriptCoverage = buildSceneScriptCoverageReport(ir.scriptInventory, this.modelScripts.registrations(ir.scriptInventory)); scriptHealth = this.scriptCore.runtimeHealth; } }
    const hasPrimaryLayer = (this.modelRuntime?.count ?? 0) > 0 || authoredPrimary !== undefined || (
      graphPrimary !== undefined
      && visibleCoverage(graphPrimary) >= this.designSize[0] * this.designSize[1] * 0.7
    );
    if (!hasPrimaryLayer && !diagnostics.some((diagnostic) => diagnostic.code === "PrimaryTextureArtifactMissing" || diagnostic.code === "PrimaryTextureLoadFailed")) {
      diagnostics.push({ code: "PrimaryVisualLayerMissing", severity: "warning", message: "缺少可覆盖画布的基础图片层，保持项目预览回退。" });
    }
    this.suppressImageLayers = !hasPrimaryLayer;
    // Particles are not a self-contained fallback scene.  Without a verified
    // primary composite they may sample a data/atlas texture intended for an
    // upstream Pass and show large opaque squares above the project preview.
    // Keep them isolated with the missing primary instead of rendering an
    // arbitrary overlay.
    if (this.suppressImageLayers && this.particleNodes.size > 0) {
      for (const particle of this.particleNodes.values()) particle.points.visible = false;
      diagnostics.push({ code: "ParticleOverlayPrimaryMissing", severity: "warning", message: `缺少安全主图层；已隔离 ${this.particleNodes.size} 个粒子覆盖层，避免在项目预览上显示未合成的纹理块。` });
    }
    const overlayOnly = false;
    if (this.suppressImageLayers) this.scene.background = null;
    this.rebuildDebugOverlay();
    const artifactForPath = (path: string) => {
      for (const key of sceneArtifactPathKeys(path)) {
        const artifact = artifacts.get(key);
        if (artifact) return artifact;
      }
      return undefined;
    };
    const windows = !this.macMediaCompatibility && runtimePlatform() === "windows";
    const desktop2D = !ir.modelScene && !this.mobileMediaCompatibility && (windows || this.macMediaCompatibility);
    let targetPoolBytes: number | undefined;
    if (desktop2D && windows && gpuMemory?.length) {
      const gl = this.renderer.getContext();
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      if (info) targetPoolBytes = windowsTargetPoolBudget(String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)), gpuMemory);
    }
    this.graphBackend = renderGraph ? new ResourceGraphBackend({
      renderer: this.renderer,
      designSize: () => this.designSize,
      sceneHighResolution: () => Boolean(getMacVisualPolicy()?.sceneRenderScale),
      pointerPositionsNormalized: () => {
        if (!this.pointerActive) return { current: [0.5, 0.5], previous: [0.5, 0.5] };
        const normalize = (point: THREE.Vector2): [number, number] => [
          this.designSize[0] > 0 ? point.x / this.designSize[0] : 0.5,
          this.designSize[1] > 0 ? point.y / this.designSize[1] : 0.5,
        ];
        return { current: normalize(this.pointerFrameCurrent), previous: normalize(this.pointerFramePrevious) };
      },
      nodeTexture: (nodeId) => this.nodes.get(nodeId)?.texture,
      puppetClipTexture: (path) => this.puppetClipTextures.get(path),
      systemTexture: (name) => this.mediaTextures?.texture(name),
      mediaThumbnailElapsedSeconds: () => this.mediaTextures?.elapsedSeconds(this.elapsedSeconds),
      designSpaceLayerProjection: this.macMediaCompatibility || windows,
      mobileResourcePool: this.mobileMediaCompatibility,
      desktop2DTargetLifetimes: desktop2D,
      targetPoolBytes,
      nodeMesh: (nodeId) => this.nodes.get(nodeId)?.mesh ?? this.generatedNodes.get(nodeId)?.mesh,
      nodeIsPuppet: (nodeId) => this.nodes.get(nodeId)?.puppet !== undefined,
      nodePuppetEffectSpace: (nodeId) => this.nodes.get(nodeId)?.puppet?.model.effectCoordinateSpace,
      particlePoints: (nodeId) => this.particleNodes.get(nodeId)?.points,
      registerTarget: (target) => {
        this.renderTargets.add(target);
        target.addEventListener("dispose", () => { this.renderTargets.delete(target); });
      },
      userPropertyValues: () => this.userPropertyValues,
      updateTransforms: () => { this.scene.updateMatrixWorld(true); this.modelRuntime?.update(this.elapsedSeconds, this.frameDeltaSeconds); },
      modelScene: Boolean(this.modelRuntime),
      renderModelLayer: (id, width, height, textures) => this.modelRuntime?.renderLayer(id, width, height, textures),
      prepareFlatImageLighting: this.modelRuntime ? hdr => this.modelRuntime!.prepareFlatImageLighting(hdr) : undefined,
      writeModelLightUniforms: this.modelRuntime ? uniforms => this.modelRuntime!.writeLightUniforms(uniforms).map(light => light.id) : undefined,
      sceneTimeSeconds: () => this.elapsedSeconds,
      sceneFrameDeltaSeconds: () => this.frameDeltaSeconds,
      sceneAudioFrame: () => this.frameSnapshot.audio as SceneAudioFrame,
      sceneAudioIntensity: () => this.frameSnapshot.audioIntensity,
      artifactUrl: (path) => artifactForPath(path)?.url,
      artifactTexture: (path) => { const model = this.modelRuntime?.textureForPath(path); if (model) return model; const url = artifactForPath(path)?.url; return url ? this.videoSurfaces.get(url)?.texture : undefined; },
      artifact: artifactForPath,
      registerTexture: (texture) => { this.textures.add(texture); },
      sceneLights: () => this.lightInputSnapshot,
      sceneAmbientColor: () => this.ambientColor,
    }) : undefined;
    if (renderGraph) {
      this.graphBackend?.prepare(this.renderExecutor, renderGraph);
      await this.graphBackend?.prepareSamplers(renderGraph, preupload ? {pending: earlyTail, uploads: earlyUploads} : undefined);
      assertLoadActive();
      if (this.graphBackend?.flatImageLightingError) diagnostics.push({
        code: "GenericImage4DirectLightingDeferred", severity: "warning",
        message: "genericimage4 使用发光回退，无法准备直接光照：" + this.graphBackend.flatImageLightingError,
      });
      if (this.macMediaCompatibility) {
        await this.graphBackend?.prepareGpuPrograms(() => this.disposed || loadGeneration !== this.loadGeneration);
        assertLoadActive();
      }
    }
    this.dynamicContent = this.videoSurfaces.size > 0 || Boolean(this.modelRuntime) || this.cameraShakeMayAnimate() || this.scriptCore.animatedBindings > 0 || this.particleNodes.size > 0 || (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage, puppet }) => animatedImage
      || puppet !== undefined
      || source.rasterText?.dynamicBinding !== undefined
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline" || (property.kind === "script" && property.timeline !== undefined)))
      || [...this.generatedNodes.values()].some(({ source }) => source.effects.length > 0
        || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness]
          .some((property) => property.kind === "timeline" || (property.kind === "script" && property.timeline !== undefined)));
    assertLoadActive();
    this.loadReady = true;
    this.applyFrame();
    this.resize(this.width, this.height);
    // Do not resolve load while the default framebuffer still contains an
    // earlier resize/background frame.  Scene hosts use that resolution to
    // replace the project preview, so exposing it before FinalComposite has
    // actually been submitted creates a real (but misleading) blank first
    // presentation on texture-heavy Puppets.  This is deliberately renderer
    // lifecycle based -- it has no knowledge of a Workshop asset or node.
    await this.presentInitialComposite(loadGeneration);
    assertLoadActive();
    if (this.modelRuntime?.snapshot().failures.length) throw new Error(this.modelRuntime.snapshot().failures.join("; "));
    this.initialCompositeReady = true;
    this.recordLifecycle("initial-composite-submitted", undefined, `${this.nodes.size} image nodes, ${this.generatedNodes.size} generated nodes`);
    this.startLoop();
    this.recordLifecycle("loop-started", undefined, this.dynamicContent ? "dynamic" : "static");
    return {
      loadedModelNodes: this.modelRuntime?.count,
      renderedNodes: this.nodes.size + this.generatedNodes.size + this.particleNodes.size + (this.modelRuntime?.count ?? 0),
      renderedImageNodes: this.nodes.size,
      renderedParticleNodes: this.particleNodes.size,
      hasPrimaryLayer,
      overlayOnly,
      scriptCoverage,
      scriptHealth,
      diagnostics,
      executionPaths,
    };
  }

  getSceneScriptHealth() {
    return this.scriptCore.runtimeHealth;
  }

  setPlaying(playing: boolean) {
    if (this.playing === playing) return;
    this.playing = playing;
    this.syncVideoPlayback();
    if (playing) {
      this.pausedCompositeCaptured = false;
      this.recordLifecycle("play-resumed");
      this.startLoop();
    } else {
      this.capturePausedComposite();
      this.stopLoop();
      // Pausing must freeze the last fully submitted Scene frame.  Replacing
      // the live audio input with silence and then applying the frame again is
      // a state transition, not a pause: SceneScript bindings, audio-driven
      // transforms and Puppet attachments can all be recomputed with a
      // different input and visibly jump on the pause edge.  The existing
      // framebuffer already contains the exact last playing frame; retain it
      // until playback resumes, where the first tick obtains a fresh frame.
      this.lastFrameTime = undefined;
      this.recordLifecycle("pause-frame-retained");
      // The player pause can coincide with a WebView composition update.
      // Present the copy synchronously so that update can never reveal the
      // preceding intermediate/default framebuffer.
      this.presentPausedComposite();
    }
  }

  private syncVideoPlayback() {
    const playing = this.playing && !document.hidden && (getMacVisualPolicy()?.active ?? true);
    for (const surface of this.videoSurfaces.values()) surface.setPlaying(playing, this.elapsedSeconds);
    if (!playing || !this.windowsVideoSync || this.videoSurfaces.size < 2) return;
    if (this.elapsedSeconds >= this.lastVideoSyncSeconds && this.elapsedSeconds < this.lastVideoSyncSeconds + 0.25) return;
    this.lastVideoSyncSeconds = this.elapsedSeconds;
    const leaders = new Map<number, HTMLVideoElement>();
    for (const { video } of this.videoSurfaces.values()) {
      if (!Number.isFinite(video.duration) || video.duration <= 0) continue;
      const key = Math.round(video.duration * 1000);
      const leader = leaders.get(key);
      if (!leader) {
        leaders.set(key, video);
        continue;
      }
      // During a decoder stall, let it refill at normal speed. Once both
      // streams can play, take the shortest phase difference across the loop.
      const rate = video.readyState >= 3 && leader.readyState >= 3 && !video.paused && !leader.paused
        ? sceneVideoSyncRate(video.currentTime, leader.currentTime, video.duration)
        : 1;
      if (video.playbackRate !== rate) video.playbackRate = rate;
    }
  }

  setAudioProvider(provider: SceneAudioProvider | undefined) {
    this.audioProvider = provider;
    this.dynamicContent = this.videoSurfaces.size > 0 || Boolean(this.modelRuntime) || this.cameraShakeMayAnimate() || this.scriptCore.animatedBindings > 0 || this.particleNodes.size > 0 || (provider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage, puppet }) => animatedImage
      || puppet !== undefined
      || source.rasterText?.dynamicBinding !== undefined
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    if (provider) this.startLoop();
  }

  setAudioIntensity(intensity: number) {
    this.audioIntensity = THREE.MathUtils.clamp(Number.isFinite(intensity) ? intensity : 1, 0, 2);
    if (this.audioIntensity === 0) this.audioFrame = silentSceneAudioFrame();
    this.dynamicContent = this.videoSurfaces.size > 0 || Boolean(this.modelRuntime) || this.cameraShakeMayAnimate() || this.scriptCore.animatedBindings > 0 || this.particleNodes.size > 0 || (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage, puppet }) => animatedImage
      || puppet !== undefined
      || source.rasterText?.dynamicBinding !== undefined
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    if (this.dynamicContent) this.startLoop();
    else this.stopLoop();
    // A pause freezes the already-composited default framebuffer.  Audio
    // settings may update while paused, but must not submit a second scene
    // frame: doing so can expose a partially initialized graph pass.
    if (!this.playing) return;
    this.applyFrame();
    this.render();
  }

  setMediaSnapshot(snapshot: Partial<SceneScriptMediaSnapshot>) {
    this.mediaSnapshot = createSceneScriptMediaSnapshot(snapshot);
    for (const runtimeNode of this.nodes.values()) {
      const binding = runtimeNode.source.rasterText?.dynamicBinding;
      if ((binding?.kind === "media-field" || binding?.kind === "media-progress") && runtimeNode.dynamicText) {
        runtimeNode.dynamicText.nextCheckAt = 0;
      }
    }
    if (this.macMediaCompatibility && this.playing && this.dynamicContent) {
      // Host progress arrives independently of rAF. Commit the latest media
      // input once at the next scene frame, instead of submitting a second
      // full graph between frames. Event bindings see a coherent media input.
      this.mediaFramePending = true;
      this.coalescedMediaUpdates++;
      return;
    }
    if (this.scriptCore.setMediaSnapshot(this.mediaSnapshot)) {
      // React propagates `media.playing = false` immediately after the player
      // pauses.  Keep the value for the next active frame, but never recompute
      // or redraw the Scene while frozen: pause means retain, not rerender.
      if (!this.playing && this.nodes.size > 0) {
        this.recordLifecycle("paused-media-state-deferred");
        return;
      }
      this.applyFrame();
      this.render();
    }
  }

  /** Artwork stays an explicit graph sampler, outside package script fields. */
  setMediaArtwork(url: string | undefined) {
    this.mediaArtworkUrl = url;
    if (this.mediaTexturesRequested) this.mediaTextures?.setUrl(url);
  }

  patchUserPropertyValues(values: Readonly<Record<string, unknown>>) { this.setUserPropertyValues({ ...this.userPropertyValues, ...values }); }

  setUserPropertyValues(values: Readonly<Record<string, unknown>>) {
    this.userPropertyValues = { ...values };
    for (const { source, dynamicText } of this.nodes.values()) {
      const text = source.rasterText;
      const property = text?.valueProperty;
      if (!dynamicText || !text || property?.kind !== "script" || !property.scriptPropertyLinks) continue;
      const settings = { ...property.scriptProperties };
      for (const [key, link] of Object.entries(property.scriptPropertyLinks)) {
        if (typeof values[link] === typeof settings[key]) settings[key] = values[link];
      }
      const binding = recognizeDynamicTextBinding(property.scriptRef, settings, values);
      if (binding) {
        text.dynamicBinding = binding;
        dynamicText.nextCheckAt = 0;
      }
    }
    this.syncSceneScriptNodeHosts();
    if (this.scriptCore.setUserPropertyValues(this.userPropertyValues)) {
      if (!this.playing && this.nodes.size > 0) {
        this.recordLifecycle("paused-property-state-deferred");
        return;
      }
      this.applyFrame();
      this.render();
    }
  }

  private syncSceneScriptNodeHosts() {
    this.modelRuntime?.syncScriptHosts();
    for (const { source } of this.nodes.values()) this.scriptCore.registerNodeIdentity(source.id, source.name, {
      visible: evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      origin: evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues),
      scale: evaluateProperty(source.scale, this.elapsedSeconds, this.userPropertyValues),
      angles: evaluateProperty(source.rotation, this.elapsedSeconds, this.userPropertyValues),
      opacity: evaluateProperty(source.opacity, this.elapsedSeconds, this.userPropertyValues),
      color: evaluateProperty(source.color, this.elapsedSeconds, this.userPropertyValues),
      brightness: evaluateProperty(source.brightness, this.elapsedSeconds, this.userPropertyValues),
    }, source.kind);
    for (const { source } of this.groupNodes.values()) this.scriptCore.registerNodeIdentity(source.id, source.name, {
      visible: evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      origin: evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues),
      scale: evaluateProperty(source.scale, this.elapsedSeconds, this.userPropertyValues),
      angles: evaluateProperty(source.rotation, this.elapsedSeconds, this.userPropertyValues),
    }, source.kind);
    for (const { source } of this.generatedNodes.values()) this.scriptCore.registerNodeIdentity(source.id, source.name, {
      visible: evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      origin: evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues),
      scale: evaluateProperty(source.scale, this.elapsedSeconds, this.userPropertyValues),
      angles: evaluateProperty(source.rotation, this.elapsedSeconds, this.userPropertyValues),
      opacity: evaluateProperty(source.opacity, this.elapsedSeconds, this.userPropertyValues),
      color: evaluateProperty(source.color, this.elapsedSeconds, this.userPropertyValues),
      brightness: evaluateProperty(source.brightness, this.elapsedSeconds, this.userPropertyValues),
    }, source.kind);
    for (const { source } of this.particleNodes.values()) this.scriptCore.registerNodeIdentity(source.id, source.name, {
      visible: evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      origin: evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues),
    }, source.kind);
  }

  private cameraShakeMayAnimate() {
    return this.cameraShake.enabled.kind !== "constant" || this.cameraShake.enabled.value;
  }

  private updateSceneCameraProjection() {
    this.cameraShakeOffset = evaluateSceneCameraShake(
      this.cameraShake,
      this.elapsedSeconds,
      this.userPropertyValues,
      this.designSize,
    );
    const projection = sceneCameraProjection(
      this.designSize,
      [this.width, this.height],
      this.cameraShakeOffset,
    );
    this.camera.left = projection.left;
    this.camera.right = projection.right;
    this.camera.bottom = projection.bottom;
    this.camera.top = projection.top;
    this.camera.updateProjectionMatrix();
    const bounds = [projection.left, projection.right, projection.bottom, projection.top] as const;
    const particleMatrix = particlePerspectiveViewProjection(this.designSize, this.particlePerspective, bounds);
    for (const node of this.particleNodes.values()) {
      node.points.material.uniforms.uParticleViewProjection.value.copy(particleMatrix);
    }
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    const highResolution = Boolean(getMacVisualPolicy()?.sceneRenderScale);
    const original = runtimePlatform() === "windows" || getMacVisualPolicy() || this.legacyHighResolutionApplied
      ? visualPixelRatio(normalizeScenePixelRatio(this.requestedPixelRatio, window.devicePixelRatio || 1))
      : this.renderer.getPixelRatio();
    const gl = this.renderer.getContext();
    const viewport = highResolution ? gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | null : undefined;
    const maximum = highResolution ? Math.min(this.renderer.capabilities.maxTextureSize,
      Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)) || this.renderer.capabilities.maxTextureSize,
      viewport?.[0] ?? this.renderer.capabilities.maxTextureSize,
      viewport?.[1] ?? this.renderer.capabilities.maxTextureSize) : 1;
    const ratio = highResolution
      ? sceneHighResolutionPixelRatio(this.width, this.height, maximum, this.designSize, this.graphBackend?.presentationBytesAtDesignSize, getMacVisualPolicy()?.sceneRenderScale)
      : original;
    const changed = this.renderer.getPixelRatio() !== ratio
      || this.renderer.domElement.width !== Math.floor(this.width * ratio)
      || this.renderer.domElement.height !== Math.floor(this.height * ratio);
    if ((changed || highResolution !== this.legacyHighResolutionApplied) && (highResolution || this.legacyHighResolutionApplied)) {
      // Release old-sized pooled targets before allocating their replacements.
      this.graphBackend?.releasePresentationTargets();
    }
    if (highResolution || this.legacyHighResolutionApplied) {
      // setPixelRatio() first resizes using the *old* window size. Changing
      // both at once avoids a transient oversized framebuffer when a large
      // window shrinks and its permitted pixel ratio increases.
      this.renderer.setDrawingBufferSize(this.width, this.height, ratio);
      this.resizeColorPassTargets(highResolution, highResolution ? maximum : this.renderer.capabilities.maxTextureSize);
    } else {
      if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(this.width, this.height, false);
    }
    this.legacyHighResolutionApplied = highResolution;
    this.updateSceneCameraProjection();
    // Resizing WebGL render targets discards their contents.  While paused,
    // retain the old FinalComposite and scale that immutable image into the
    // resized browser framebuffer; the next active frame will allocate the
    // correctly sized target and recompute the graph.
    if (this.initialCompositeReady && !this.playing) {
      this.presentPausedComposite();
      return;
    }
    this.ensureFinalCompositeTarget();
    const particleScale = this.height / this.designSize[1] * this.renderer.getPixelRatio();
    for (const node of this.particleNodes.values()) node.points.material.uniforms.uViewportScale.value = particleScale;
    this.render();
  }

  setDebug(enabled: boolean) {
    this.debug = enabled;
    this.rebuildDebugOverlay();
    this.render();
  }

  /**
   * Controlled Puppet-layer state entry point for a future safe SceneScript
   * adapter and conformance harness. It intentionally accepts only an
   * existing node/layer id and documented playback operations; it does not
   * execute arbitrary script source.
   */
  setPuppetAnimationLayerControl(nodeId: string, animationId: number, control: PuppetAnimationLayerControl) {
    const puppet = this.nodes.get(nodeId)?.puppet;
    if (!puppet) return false;
    const runtimeLayer = puppet.layers.find((candidate) => candidate.source.animationId === animationId);
    const animation = puppet.animationById.get(animationId);
    if (!runtimeLayer || !animation) return false;
    const frameSeconds = Number.isFinite(control.frame)
      ? THREE.MathUtils.clamp(control.frame!, 0, Math.max(0, animation.frameCount - 1)) / animation.fps
      : undefined;
    runtimeLayer.clock = setPuppetLayerClockPlayback(runtimeLayer.clock, control.playback, frameSeconds);
    this.applyFrame(0);
    this.render();
    return true;
  }

  /** Samples the atlas with the same effective clock used by material UVs. */
  private sampleRuntimePuppetAtlas(runtimeNode: RuntimeNode) {
    const sequence = runtimeNode.source.puppetSequence;
    if (!sequence) return undefined;
    const controller = puppetAtlasController(runtimeNode.puppet, this.elapsedSeconds, this.userPropertyValues);
    // `pose-only` deliberately locks only TEXS. Preserve the controller's
    // state/metadata but replace the sampling cursor with its reference time.
    const effectiveController = this.puppetPlaybackMode === "pose-only" && controller
      ? { ...controller, clock: { ...controller.clock, elapsedSeconds: 0 } }
      : controller;
    return samplePuppetAtlasFrame(
      sequence,
      this.puppetPlaybackMode === "pose-only" ? 0 : this.elapsedSeconds,
      effectiveController,
    );
  }

  /**
   * Produces a bounded, serializable snapshot for the development trace sink.
   * This is intentionally geometry/material state, not a screenshot: it lets
   * conformance work distinguish a hidden node, an off-screen Puppet and a
   * transparent sampler without relying on clickable overlay controls.
   */
  /** Model telemetry must not trigger the full trace's synchronous GPU readbacks.
   * In particular, polling transforms while native audio plays must not stall
   * the WebView long enough to expire the timestamped PCM bridge. */
  getModelTraceSnapshot() {
    return { elapsedSeconds: this.elapsedSeconds, frameCount: this.renderer.info.render.frame,
      models: this.modelRuntime?.snapshot(), modelScripts: this.modelScripts?.snapshot(), stageTiming: this.mobileFrameTiming };
  }

  private get mobileFrameTiming() {
    if (!this.mobileMediaCompatibility || !this.mobileFrameWork.length) return undefined;
    const samples = this.mobileFrameWork;
    return { totalFrames: this.mobileTickFrames, gpuPacing: this.mobileGpuFence.snapshot(), recent: samples.slice(), samples: samples.length, last: samples.at(-1), mean: Object.fromEntries(
      (["applyMs", "renderMs", "totalMs"] as const).map(key => [key, samples.reduce((sum, frame) => sum + frame[key], 0) / samples.length])),
      peakMs: Math.max(...samples.map(frame => frame.totalMs)) };
  }

  getTraceSnapshot() {
    this.scene.updateMatrixWorld(true);
    const puppetComposite = this.measurePuppetCompositeContribution();
    const defaultFramebuffer = this.measureDefaultFramebufferContribution();
    const vector = (value: THREE.Vector3) => [roundTrace(value.x), roundTrace(value.y), roundTrace(value.z)];
    const matrix = (value: THREE.Matrix4) => value.elements.map(roundTrace);
    const boundsFromPositions = (positions: ArrayLike<number>) => {
      const minimum = new THREE.Vector3(Infinity, Infinity, Infinity);
      const maximum = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
      for (let index = 0; index + 2 < positions.length; index += 3) {
        minimum.x = Math.min(minimum.x, positions[index]);
        minimum.y = Math.min(minimum.y, positions[index + 1]);
        minimum.z = Math.min(minimum.z, positions[index + 2]);
        maximum.x = Math.max(maximum.x, positions[index]);
        maximum.y = Math.max(maximum.y, positions[index + 1]);
        maximum.z = Math.max(maximum.z, positions[index + 2]);
      }
      return Number.isFinite(minimum.x) ? { min: vector(minimum), max: vector(maximum) } : undefined;
    };
    const deviationFromSource = (current: ArrayLike<number>, source: ArrayLike<number>) => {
      const count = Math.min(current.length, source.length) / 3;
      if (count <= 0) return { max: 0, mean: 0 };
      let maximum = 0;
      let total = 0;
      for (let vertex = 0; vertex < count; vertex += 1) {
        const offset = vertex * 3;
        const dx = current[offset] - source[offset];
        const dy = current[offset + 1] - source[offset + 1];
        const dz = current[offset + 2] - source[offset + 2];
        const distance = Math.hypot(dx, dy, dz);
        maximum = Math.max(maximum, distance);
        total += distance;
      }
      return { max: roundTrace(maximum), mean: roundTrace(total / count) };
    };
    const visibleChain = (object: THREE.Object3D) => {
      const chain: { name: string; visible: boolean }[] = [];
      for (let current: THREE.Object3D | null = object; current; current = current.parent) {
        chain.push({ name: current.name || current.type, visible: current.visible });
      }
      return chain;
    };
    // This intentionally exposes *both* the local and inherited transforms.
    // A number of workshop scenes attach a transform-only group to a Puppet
    // bone and then place the actual eye/accessory image below that group. A
    // root position alone cannot tell whether the error is in the attachment,
    // the ordinary scene hierarchy, or the image material's local raster.
    const transformTrace = (object: THREE.Object3D) => ({
      local: matrix(object.matrix),
      world: matrix(object.matrixWorld),
      parentChain: (() => {
        const chain: Array<{ name: string; type: string; local: number[]; world: number[] }> = [];
        for (let current: THREE.Object3D | null = object; current; current = current.parent) {
          chain.push({
            name: current.name || current.type,
            type: current.type,
            local: matrix(current.matrix),
            world: matrix(current.matrixWorld),
          });
        }
        return chain;
      })(),
    });
    const cameraParallax = {
      enabled: evaluateProperty(this.cameraParallax.enabled, this.elapsedSeconds, this.userPropertyValues),
      amount: roundTrace(evaluateProperty(this.cameraParallax.amount, this.elapsedSeconds, this.userPropertyValues)),
      delay: roundTrace(evaluateProperty(this.cameraParallax.delay, this.elapsedSeconds, this.userPropertyValues)),
      mouseInfluence: roundTrace(evaluateProperty(this.cameraParallax.mouseInfluence, this.elapsedSeconds, this.userPropertyValues)),
      pointerActive: this.pointerActive,
      pointerInsideCanvas: this.pointerInsideCanvas,
      pointerScreen: [roundTrace(this.pointerScreen.x), roundTrace(this.pointerScreen.y)],
      pointerNormalized: [
        roundTrace(this.designSize[0] > 0 ? this.pointerScreen.x / this.designSize[0] : 0.5),
        roundTrace(this.designSize[1] > 0 ? this.pointerScreen.y / this.designSize[1] : 0.5),
      ],
      // Projection intentionally remains disabled until native gMVP captures
      // establish the exact depth/sign contract.  Recording it here proves
      // the source data is no longer silently discarded.
      projectionApplied: false,
    };
    const cameraShake = {
      enabled: evaluateProperty(this.cameraShake.enabled, this.elapsedSeconds, this.userPropertyValues),
      amplitude: roundTrace(evaluateProperty(this.cameraShake.amplitude, this.elapsedSeconds, this.userPropertyValues)),
      roughness: roundTrace(evaluateProperty(this.cameraShake.roughness, this.elapsedSeconds, this.userPropertyValues)),
      speed: roundTrace(evaluateProperty(this.cameraShake.speed, this.elapsedSeconds, this.userPropertyValues)),
      offset: this.cameraShakeOffset.map(roundTrace),
      projectionApplied: true,
    };
    return {
      // Versioned because layer timeline evidence is consumed by the local
      // trace inspector as an integration-test artifact.
      schemaVersion: 2,
      models: this.modelRuntime?.snapshot(),
      modelScripts: this.modelScripts?.snapshot(),
      elapsedSeconds: roundTrace(this.elapsedSeconds),
      videos: this.getVideoSurfaceEvidence(),
      frameCount: this.renderer.info.render.frame,
      lifecycle: this.lifecycle,
      designSize: this.designSize,
      viewport: [this.width, this.height],
      suppressImageLayers: this.suppressImageLayers,
      puppetPlaybackMode: this.puppetPlaybackMode,
      cameraParallax,
      cameraShake,
      graphExecutor: this.renderExecutor.hasGraph,
      nodes: [...this.nodes.values()].map((runtimeNode) => {
        const material = runtimeNode.mesh.material;
        const textureImage = runtimeNode.texture.image as { width?: number; height?: number } | undefined;
        const materialMap = material instanceof THREE.MeshBasicMaterial ? material.map : material.uniforms.uMap?.value as THREE.Texture | undefined;
        const worldBox = new THREE.Box3().setFromObject(runtimeNode.mesh);
        const puppet = runtimeNode.puppet;
        const puppetAtlas = this.sampleRuntimePuppetAtlas(runtimeNode);
        const activeLayers = puppet?.layers.map(({ source: layer, clock }) => {
          const animation = puppet.animationById.get(layer.animationId);
          // One representative MDLA track is enough to make the runtime's
          // clock, loop endpoint convention and sub-frame interpolation
          // externally auditable.  Every track within an animation shares
          // this clock; the per-bone matrices below remain the authoritative
          // geometry record.
          const timeline = animation?.tracks[0]
            ? inspectPuppetTrackTimeline(animation, animation.tracks[0])
            : undefined;
          const frameSample = animation?.tracks[0]
            ? samplePuppetTrackFrames(animation, animation.tracks[0], clock.elapsedSeconds)
            : undefined;
          return {
            animationId: layer.animationId,
            additive: layer.additive,
            initialPlayback: layer.initialPlayback ?? "running",
            startOnAnimationEvent: layer.startOnAnimationEvent,
            playback: clock.playback,
            elapsedSeconds: roundTrace(clock.elapsedSeconds),
            cycleSeconds: animation ? roundTrace(animation.frameCount / animation.fps) : undefined,
            fps: animation?.fps,
            frameCount: animation?.frameCount,
            timeline,
            frameSample: frameSample ? {
              left: frameSample.left,
              right: frameSample.right,
              blend: roundTrace(frameSample.blend),
            } : undefined,
            visible: evaluateProperty(layer.visible, this.elapsedSeconds, this.userPropertyValues),
            blend: roundTrace(evaluateProperty(layer.blend, this.elapsedSeconds, this.userPropertyValues)),
            rate: roundTrace(evaluateProperty(layer.rate, this.elapsedSeconds, this.userPropertyValues)),
            animationPresent: Boolean(animation),
          };
        });
        return {
          id: runtimeNode.id,
          name: runtimeNode.source.name,
          parentId: runtimeNode.source.parentId,
          puppetAttachment: runtimeNode.source.puppetAttachment,
          // Keep the pre-attachment transform visible to the acceptance
          // witness.  A cropped texture is not itself evidence that this
          // matrix should be translated; the attachment chain decides that.
          authoredLocalMatrix: matrix(runtimeNode.authoredLocalMatrix),
          graphRoute: this.renderExecutor.hasGraph ? "graph-executor" : "legacy-runtime",
          parallaxDepth: runtimeNode.source.parallaxDepth,
          visibleChain: visibleChain(runtimeNode.root),
          transform: transformTrace(runtimeNode.root),
          rootPosition: vector(runtimeNode.root.getWorldPosition(new THREE.Vector3())),
          rootScale: vector(runtimeNode.root.getWorldScale(new THREE.Vector3())),
          worldBounds: worldBox.isEmpty() ? undefined : { min: vector(worldBox.min), max: vector(worldBox.max) },
          material: {
            kind: material.type,
            opacity: roundTrace(material.opacity),
            transparent: material.transparent,
            blending: material.blending,
            depthTest: material.depthTest,
            depthWrite: material.depthWrite,
            renderOrder: runtimeNode.mesh.renderOrder,
            mapPresent: material instanceof THREE.MeshBasicMaterial ? Boolean(material.map) : Boolean(material.uniforms.uMap?.value),
          },
          texture: {
            imageWidth: textureImage?.width ?? 0,
            imageHeight: textureImage?.height ?? 0,
            flipY: runtimeNode.texture.flipY,
            repeat: [roundTrace(runtimeNode.texture.repeat.x), roundTrace(runtimeNode.texture.repeat.y)],
            offset: [roundTrace(runtimeNode.texture.offset.x), roundTrace(runtimeNode.texture.offset.y)],
            puppetAtlas: puppetAtlas ? {
              frame: puppetAtlas.index,
              timeSeconds: roundTrace(puppetAtlas.timeSeconds),
              source: puppetAtlas.source,
              loop: puppetAtlas.loop,
              controllerAnimationId: puppetAtlas.controllerAnimationId,
              controllerPlayback: puppetAtlas.controllerPlayback,
              controllerMode: puppetAtlas.controllerMode,
              controllerCycleSeconds: puppetAtlas.controllerCycleSeconds === undefined ? undefined : roundTrace(puppetAtlas.controllerCycleSeconds),
            } : undefined,
          },
          pipeline: {
            colorPasses: runtimeNode.colorPasses.length,
            finalSampler: materialMap === runtimeNode.texture ? "source-texture" : materialMap?.isRenderTargetTexture ? "render-target" : materialMap ? "other-texture" : "missing",
            // A direct UV pass still renders through the final Puppet mesh;
            // exposing its uniforms makes the distinction from a plain base
            // material auditable without relying on screenshot motion.
            uvDisplacementAdapters: runtimeNode.animationMaterials
              .filter((candidate) => candidate.uniforms.uWaveCount !== undefined)
              .map((candidate) => ({
                waveCount: Number(candidate.uniforms.uWaveCount.value ?? 0),
                time: roundTrace(Number(candidate.uniforms.uTime.value ?? 0)),
              })),
          },
          puppet: puppet ? {
            modelVersion: puppet.model.version,
            skeletonVersion: puppet.model.skeletonVersion,
            animationVersion: puppet.model.animationVersion,
            vertices: puppet.model.positions.length / 3,
            bones: puppet.model.bones.length,
            emittedEvents: puppet.lastAnimationEvents.map((event) => ({
              animationId: event.animationId,
              name: event.name,
              timeSeconds: roundTrace(event.timeSeconds),
            })),
            // This is a renderer-independent pose record.  It permits direct
            // comparison with a native implementation's bind, world-pose and
            // final skin matrices without using screenshot heuristics.
            conformanceBones: puppet.model.bones.map((bone, boneIndex) => ({
              index: boneIndex,
              parent: bone.parent,
              bindParent: bone.bindParent ?? bone.parent,
              animationParent: bone.animationParent ?? bone.parent,
              bind: [...bone.bindMatrix].map(roundTrace),
              worldPose: matrix(puppet.worldPoseMatrices[boneIndex]),
              finalSkin: matrix(puppet.poseMatrices[boneIndex]),
            })),
            attachments: puppet.model.attachments.map((attachment) => {
              const attachmentMatrix = new THREE.Matrix4().fromArray(attachment.matrix);
              // Keep every plausible MDAT attachment space in the capture
              // witness. `worldPose` is the renderer's active semantic; the
              // others are evidence for diagnosing an unfamiliar MDLS export,
              // not fallback transforms that silently change the scene.
              const attachmentAnchors = {
                worldPose: new THREE.Matrix4().multiplyMatrices(puppet.worldPoseMatrices[attachment.boneIndex], attachmentMatrix),
                skinPose: new THREE.Matrix4().multiplyMatrices(puppet.poseMatrices[attachment.boneIndex], attachmentMatrix),
                globalBind: new THREE.Matrix4().multiplyMatrices(puppet.globalBindMatrices[attachment.boneIndex], attachmentMatrix),
                attachmentLocal: attachmentMatrix.clone(),
              };
              const anchor = attachmentAnchors.worldPose;
              const children = [
                ...[...this.groupNodes.values()]
                  .filter((candidate) => candidate.source.parentId === runtimeNode.id && candidate.source.puppetAttachment === attachment.name)
                  .map((child) => ({ id: child.source.id, kind: "group" as const, root: child.root, authoredLocalMatrix: child.authoredLocalMatrix })),
                ...[...this.nodes.values()]
                  .filter((candidate) => candidate.source.parentId === runtimeNode.id && candidate.source.puppetAttachment === attachment.name)
                  .map((child) => ({ id: child.id, kind: "image" as const, root: child.root, authoredLocalMatrix: child.authoredLocalMatrix })),
              ]
                .map((child) => {
                  const declared = child.authoredLocalMatrix ?? child.root.matrix;
                  return {
                    id: child.id,
                    kind: child.kind,
                    authoredLocal: matrix(declared),
                    attachmentLocal: matrix(anchor),
                    resolvedLocal: matrix(child.root.matrix),
                    resolvedWorld: matrix(child.root.matrixWorld),
                    expectedResolvedLocal: matrix(composePuppetAttachmentLocal(anchor, declared)),
                  };
                });
              return {
                name: attachment.name,
                boneIndex: attachment.boneIndex,
                localMatrix: [...attachment.matrix].map(roundTrace),
                boneWorldPose: matrix(puppet.worldPoseMatrices[attachment.boneIndex]),
                boneSkinPose: matrix(puppet.poseMatrices[attachment.boneIndex]),
                boneGlobalBind: matrix(puppet.globalBindMatrices[attachment.boneIndex]),
                anchor: matrix(anchor),
                candidateAnchors: Object.fromEntries(
                  Object.entries(attachmentAnchors).map(([space, value]) => [space, matrix(value)]),
                ),
                children,
              };
            }),
            localVertexBounds: boundsFromPositions(puppet.positionAttribute.array),
            // A Puppet with no active layers must remain exactly in its source
            // (bind) geometry. This makes a non-zero value a direct indication
            // of a bind/inverse-bind or CPU skinning defect, rather than a
            // material, target, or screen-compositing issue.
            sourceGeometryDeviation: deviationFromSource(puppet.positionAttribute.array, puppet.model.positions),
            layers: activeLayers,
            gpuCoverage: this.measureNodeCoverage(runtimeNode),
            mainComposite: puppetComposite.contributions[runtimeNode.id],
          } : undefined,
        };
      }),
      groups: [...this.groupNodes.values()].map((runtimeGroup) => ({
        id: runtimeGroup.source.id,
        name: runtimeGroup.source.name,
        parentId: runtimeGroup.source.parentId,
        puppetAttachment: runtimeGroup.source.puppetAttachment,
        parallaxDepth: runtimeGroup.source.parallaxDepth,
        authoredLocalMatrix: matrix(runtimeGroup.authoredLocalMatrix),
        visibleChain: visibleChain(runtimeGroup.root),
        transform: transformTrace(runtimeGroup.root),
        rootPosition: vector(runtimeGroup.root.getWorldPosition(new THREE.Vector3())),
        rootScale: vector(runtimeGroup.root.getWorldScale(new THREE.Vector3())),
      })),
      mainComposite: {
        target: puppetComposite.target,
        alphaPixels: puppetComposite.alphaPixels,
        colorPixels: puppetComposite.colorPixels,
      },
      defaultFramebuffer,
    };
  }

  /**
   * RenderTarget diagnostics can differ from the browser's default framebuffer.
   * Periodically read the actual canvas framebuffer and compare it with each
   * Puppet hidden. This is intentionally development-only trace data.
   */
  private measureDefaultFramebufferContribution() {
    if (this.elapsedSeconds - this.lastDefaultFramebufferTraceAt < 4) return this.defaultFramebufferTrace;
    this.lastDefaultFramebufferTraceAt = this.elapsedSeconds;
    const puppets = [...this.nodes.values()].filter((node) => node.puppet);
    if (puppets.length === 0 || !this.hasUsableContext()) return this.defaultFramebufferTrace;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const width = Math.max(1, Math.floor(size.x));
    const height = Math.max(1, Math.floor(size.y));
    const gl = this.renderer.getContext();
    const read = () => {
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    try {
      this.render();
      const baseline = read();
      const contributions: Record<string, { changedPixels: number }> = {};
      for (const puppet of puppets) {
        const wasVisible = puppet.mesh.visible;
        puppet.mesh.visible = false;
        this.render();
        const withoutNode = read();
        puppet.mesh.visible = wasVisible;
        let changedPixels = 0;
        for (let offset = 0; offset < baseline.length; offset += 4) {
          if (Math.abs(baseline[offset] - withoutNode[offset]) > 3
            || Math.abs(baseline[offset + 1] - withoutNode[offset + 1]) > 3
            || Math.abs(baseline[offset + 2] - withoutNode[offset + 2]) > 3
            || Math.abs(baseline[offset + 3] - withoutNode[offset + 3]) > 3) changedPixels += 1;
        }
        contributions[puppet.id] = { changedPixels };
        if (changedPixels > 0 && !this.firstFramebufferContribution.has(puppet.id)) {
          this.firstFramebufferContribution.add(puppet.id);
          this.recordLifecycle("first-default-framebuffer-contribution", puppet.id, `${changedPixels} pixels`);
        }
      }
      let alphaPixels = 0;
      let colorPixels = 0;
      for (let offset = 0; offset < baseline.length; offset += 4) {
        if (baseline[offset + 3] > 3) alphaPixels += 1;
        if (baseline[offset] > 3 || baseline[offset + 1] > 3 || baseline[offset + 2] > 3) colorPixels += 1;
      }
      this.defaultFramebufferTrace = { target: [width, height], alphaPixels, colorPixels, contributions };
    } catch (error) {
      this.defaultFramebufferTrace = { target: [width, height], alphaPixels: 0, colorPixels: 0, contributions: { trace: { changedPixels: 0 } } };
      console.warn("[SceneRuntimeTrace] default framebuffer read failed", error);
    } finally {
      this.render();
    }
    return this.defaultFramebufferTrace;
  }

  /**
   * Tests whether a Puppet materially changes the final scene composition.
   * Unlike measureNodeCoverage this keeps every other node live, which makes
   * occlusion/order failures distinguishable from parsing and skinning faults.
   */
  private measurePuppetCompositeContribution() {
    const puppets = [...this.nodes.values()].filter((node) => node.puppet);
    const width = 320;
    const height = Math.max(1, Math.round(width * this.designSize[1] / this.designSize[0]));
    const empty = { target: [width, height] as [number, number], alphaPixels: 0, colorPixels: 0, contributions: {} as Record<string, { changedPixels: number; meanChannelDelta: number; maxChannelDelta: number; bounds?: { min: [number, number]; max: [number, number] } }> };
    if (puppets.length === 0) return empty;
    const target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false, stencilBuffer: false });
    const previousTarget = this.renderer.getRenderTarget();
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    const readPixels = () => {
      const pixels = new Uint8Array(width * height * 4);
      this.renderer.setRenderTarget(target);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear(true, false, false);
      this.renderer.render(this.scene, this.camera);
      this.renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      return pixels;
    };
    try {
      const baseline = readPixels();
      let alphaPixels = 0;
      let colorPixels = 0;
      for (let offset = 0; offset < baseline.length; offset += 4) {
        if (baseline[offset + 3] > 3) alphaPixels += 1;
        if (baseline[offset] > 3 || baseline[offset + 1] > 3 || baseline[offset + 2] > 3) colorPixels += 1;
      }
      const contributions: Record<string, { changedPixels: number; meanChannelDelta: number; maxChannelDelta: number; bounds?: { min: [number, number]; max: [number, number] } }> = {};
      for (const puppet of puppets) {
        const wasVisible = puppet.mesh.visible;
        puppet.mesh.visible = false;
        const withoutNode = readPixels();
        puppet.mesh.visible = wasVisible;
        let changedPixels = 0;
        let totalDelta = 0;
        let maxChannelDelta = 0;
        let minimumX = width;
        let minimumY = height;
        let maximumX = -1;
        let maximumY = -1;
        for (let offset = 0; offset < baseline.length; offset += 4) {
          const delta = Math.max(
            Math.abs(baseline[offset] - withoutNode[offset]),
            Math.abs(baseline[offset + 1] - withoutNode[offset + 1]),
            Math.abs(baseline[offset + 2] - withoutNode[offset + 2]),
            Math.abs(baseline[offset + 3] - withoutNode[offset + 3]),
          );
          if (delta > 3) {
            changedPixels += 1;
            totalDelta += delta;
            maxChannelDelta = Math.max(maxChannelDelta, delta);
            const pixel = offset / 4;
            const x = pixel % width;
            const y = Math.floor(pixel / width);
            minimumX = Math.min(minimumX, x);
            minimumY = Math.min(minimumY, y);
            maximumX = Math.max(maximumX, x);
            maximumY = Math.max(maximumY, y);
          }
        }
        contributions[puppet.id] = {
          changedPixels,
          meanChannelDelta: changedPixels === 0 ? 0 : roundTrace(totalDelta / changedPixels),
          maxChannelDelta,
          bounds: maximumX >= minimumX ? { min: [minimumX, minimumY], max: [maximumX, maximumY] } : undefined,
        };
      }
      return {
        target: [width, height] as [number, number],
        alphaPixels,
        colorPixels,
        contributions,
      };
    } catch {
      return empty;
    } finally {
      this.renderer.setRenderTarget(previousTarget);
      this.renderer.setClearColor(previousClearColor, previousClearAlpha);
      target.dispose();
      this.render();
    }
  }

  /** Renders one already-built node into a tiny off-screen target for trace-only diagnostics. */
  private measureNodeCoverage(node: RuntimeNode) {
    const width = 320;
    const height = Math.max(1, Math.round(width * this.designSize[1] / this.designSize[0]));
    const target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false, stencilBuffer: false });
    const pixels = new Uint8Array(width * height * 4);
    const rootVisibility = new Map([...this.nodes.values()].map((candidate) => [candidate.root, candidate.root.visible]));
    const requiredAncestors = new Set<THREE.Object3D>();
    for (let current: THREE.Object3D | null = node.root; current; current = current.parent) requiredAncestors.add(current);
    const previousTarget = this.renderer.getRenderTarget();
    const previousOverride = this.scene.overrideMaterial;
    const previousBackground = this.scene.background;
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    const countPixels = () => {
      this.renderer.setRenderTarget(target);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear(true, false, false);
      this.renderer.render(this.scene, this.camera);
      this.renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      let alphaPixels = 0;
      let colorPixels = 0;
      for (let offset = 0; offset < pixels.length; offset += 4) {
        if (pixels[offset + 3] > 3) alphaPixels += 1;
        if (pixels[offset] > 3 || pixels[offset + 1] > 3 || pixels[offset + 2] > 3) colorPixels += 1;
      }
      return { alphaPixels, colorPixels };
    };
    try {
      for (const [root] of rootVisibility) root.visible = requiredAncestors.has(root);
      this.scene.background = null;
      this.scene.overrideMaterial = null;
      const source = countPixels();
      const geometryMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
      this.scene.overrideMaterial = geometryMaterial;
      const geometry = countPixels();
      geometryMaterial.dispose();
      return { target: [width, height], source, geometry };
    } catch (error) {
      return { failed: String(error) };
    } finally {
      this.scene.overrideMaterial = previousOverride;
      this.scene.background = previousBackground;
      for (const [root, visible] of rootVisibility) root.visible = visible;
      this.renderer.setRenderTarget(previousTarget);
      this.renderer.setClearColor(previousClearColor, previousClearAlpha);
      target.dispose();
      this.render();
    }
  }

  /** Active render backend; the resource graph is the production default. */
  get renderBackend(): SceneRenderBackendId {
    return this.renderBackendId;
  }

  /**
   * Runtime backend switch for diagnostics. Switching to the resource graph
   * requires a prepared graph backend; the legacy pipeline remains reachable
   * only when explicitly requested.
   */
  setRenderBackend(id: SceneRenderBackendId): boolean {
    if (id === "resource-graph" && !this.graphBackend) return false;
    this.renderBackendId = id;
    // A backend switch is an explicit request to show the other renderer.
    // It must submit one frame even when the music-driven scene loop is
    // paused; otherwise dev diagnostics can misleadingly report zero graph
    // frames after an accepted switch.
    this.render(true);
    this.startLoop();
    return true;
  }

  /**
   * Selects a Puppet isolation mode for acceptance only.  It never chooses a
   * rendering fallback: normal app construction and all production callers
   * retain `full`.  Captures can compare `atlas-only` (TEXS moves, MDLA is
   * held at its reference pose) with `pose-only` (MDLA moves, TEXS frame 0).
   */
  setPuppetPlaybackMode(mode: PuppetPlaybackMode = "full") {
    this.puppetPlaybackMode = mode;
  }

  get puppetPlaybackModeSnapshot(): PuppetPlaybackMode {
    return this.puppetPlaybackMode;
  }

  /**
   * Development-only, deterministic pointer witness.  It changes no authored
   * scene property and exists solely to compare native camera-parallax
   * matrices at known normalized cursor positions.
   */
  setPointerForTest(normalizedX?: number, normalizedY?: number) {
    if (!Number.isFinite(normalizedX) || !Number.isFinite(normalizedY)) {
      this.pointerActive = false;
      this.pointerInsideCanvas = false;
      this.pointerScreen.set(this.designSize[0] * 0.5, this.designSize[1] * 0.5);
      this.pointerScreenPrevious.copy(this.pointerScreen);
    } else {
      const x = THREE.MathUtils.clamp(Number(normalizedX), 0, 1);
      const y = THREE.MathUtils.clamp(Number(normalizedY), 0, 1);
      this.pointerActive = true;
      this.pointerInsideCanvas = true;
      this.pointerScreen.set(x * this.designSize[0], y * this.designSize[1]);
      this.pointerScreenPrevious.copy(this.pointerScreen);
      this.pointerWorld.set(
        this.camera.left + x * (this.camera.right - this.camera.left),
        this.camera.top - y * (this.camera.top - this.camera.bottom),
        0,
      );
    }
    this.pointerFrameTime = undefined;
    this.updateCameraParallax(0, true);
    this.applyFrame();
    this.render(true);
    return this.getTraceSnapshot().cameraParallax;
  }

  /** Acceptance-only input injection; evaluated once with the next frame. */
  setPointerMotionForTest(normalizedX: number, normalizedY: number) {
    this.pointerActive = true;
    this.pointerScreen.set(THREE.MathUtils.clamp(normalizedX, 0, 1) * this.designSize[0], THREE.MathUtils.clamp(normalizedY, 0, 1) * this.designSize[1]);
  }

  /** Per-system simulation evidence for deterministic capture, without
   * reading back GPU buffers or exporting full particle arrays. */
  particleSimulationStatus() {
    return [...this.particleNodes.values()].map((node) => ({
      nodeId: node.source.id, name: node.source.name, activeCount: node.activeCount,
      capacity: node.source.preset.maxCount, births: node.spawnSequence,
      spawnMode: node.source.spawnMode, visible: node.points.visible,
      movementEnabled: node.source.preset.movementEnabled !== false,
      perspectiveRendering: node.source.preset.perspectiveRendering === true,
      refractAmount: node.points.material.uniforms.uUseRefraction.value > 0.5
        ? node.points.material.uniforms.uRefractAmount.value as number : undefined,
    }));
  }

  /** Graph-backend acceptance data: execution events and unimplemented kinds. */
  graphBackendStatus() {
    return this.graphBackend
      ? {
        activeBackend: this.renderBackendId,
        events: this.graphBackend.executionEvents,
        unimplementedKinds: this.graphBackend.unimplementedKinds,
        passStates: this.graphBackend.passDebugStates,
        effectFailure: this.graphBackend.effectFailure,
        effectFailures: this.graphBackend.effectFailures,
        gpuMemory: { ...this.graphBackend.gpuMemory, ownedRenderTargets: this.renderTargets.size },
        resolution: { highResolution: Boolean(getMacVisualPolicy()?.sceneRenderScale), requestedScale: getMacVisualPolicy()?.sceneRenderScale ?? 0,
          pixelRatio: this.renderer.getPixelRatio(), width: this.renderer.domElement.width, height: this.renderer.domElement.height,
          compatibilityPixels: this.colorPassPixels },
        frameTiming: this.graphBackend.frameTiming,
        gpuTiming: this.graphBackend.gpuTiming,
        framePacing: this.framePacing,
        liveSubmissionBudget: (this.mobileMediaCompatibility ? this.mobileFrameBudget : this.liveFrameBudget).evidence(this.liveFrameCeiling()),
        coalescedMediaUpdates: this.coalescedMediaUpdates,
        criticalOutputCoverage: this.graphBackend.criticalOutputCoverage,
      }
      : undefined;
  }

  /** Recent requestAnimationFrame cadence, independent from render CPU cost. */
  resetLiveFramePacingEvidence() {
    this.framePacingIntervalsMs.length = 0;
    this.lastFramePacingMs = 0;
  }

  private get framePacing(): Record<string, number> {
    const samples = this.framePacingIntervalsMs;
    if (samples.length === 0) return {
      lastIntervalMs: 0,
      meanIntervalMs: 0,
      p95IntervalMs: 0,
      peakIntervalMs: 0,
      over20Ms: 0,
      over33Ms: 0,
      samples: 0,
    };
    const sorted = [...samples].sort((left, right) => left - right);
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    const percentileIndex = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    const round = (value: number) => Math.round(value * 100) / 100;
    return {
      lastIntervalMs: round(this.lastFramePacingMs),
      meanIntervalMs: round(mean),
      p95IntervalMs: round(sorted[percentileIndex]),
      peakIntervalMs: round(sorted.at(-1) ?? 0),
      over20Ms: samples.filter((value) => value > 20).length,
      over33Ms: samples.filter((value) => value > 33).length,
      samples: samples.length,
    };
  }

  /** Current user-property snapshot driving visibility and material evaluation. */
  get userPropertySnapshot(): Readonly<Record<string, unknown>> {
    return this.userPropertyValues;
  }

  /** Last committed host input; useful for acceptance diagnostics. */
  get sceneFrameSnapshot(): SceneFrameSnapshot {
    return this.frameSnapshot;
  }

  /** Evaluated light inputs, exposed to capture reports and the next WPE ABI
   * stage. This is data, not a claim that every material already shades it. */
  get lightInputSnapshot() {
    this.scene.updateMatrixWorld(true);
    return [...this.lightNodes.values()].map(({ source, root, light }) => ({
      id: source.id,
      kind: source.kind,
      visible: root.visible,
      color: [light.color.r, light.color.g, light.color.b] as [number, number, number],
      intensity: light.intensity,
      radius: light instanceof THREE.PointLight ? light.distance : undefined,
      castShadow: source.castShadow,
      cascadeDistances: source.cascadeDistances,
      worldPosition: root.getWorldPosition(new THREE.Vector3()).toArray(),
      worldDirection: light instanceof THREE.DirectionalLight ? light.getWorldDirection(new THREE.Vector3()).toArray() : undefined,
    }));
  }

  /** Enables immediate per-pass readback in the graph backend (acceptance
   * capture only; expensive synchronous GPU stalls otherwise). */
  setGraphPassDumpRecording(enabled: boolean, resourcePrefixes?: readonly string[], nodeIds?: readonly string[]) {
    if (this.graphBackend) {
      this.graphBackend.recordPassDumps = enabled;
      this.graphBackend.passDumpResourcePrefixes = resourcePrefixes?.length ? [...resourcePrefixes] : undefined;
      this.graphBackend.passDumpNodeIds = nodeIds?.length ? [...nodeIds] : undefined;
    }
  }

  /** Topology witness used by the narrow live-composition evidence capture. */
  graphCompositeWitness(nodeId: string) {
    return this.graphBackend?.compositeWitness(nodeId);
  }

  /** Ordered SceneColor successors for one composition diagnostic. */
  graphSceneAccumulatorTrace(nodeId: string) {
    return this.graphBackend?.sceneAccumulatorTrace(nodeId);
  }

  /** Records compact per-pass report probes without retaining full PNG dumps. */
  setGraphPassProbeRecording(enabled: boolean) {
    if (this.graphBackend) this.graphBackend.recordPassProbes = enabled;
  }

  /** Acceptance-only fixed submission budget, never a production preference. */
  setLivePerformanceProbe(enabled: boolean) {
    this.livePerformanceProbe = enabled;
    this.setGraphPassProfiling(enabled);
  }

  /** Acceptance-only comparison against materialized layer operations. */
  setGraphPhysicalAliases(enabled: boolean, passIds?: readonly string[]) {
    if (this.graphBackend) { this.graphBackend.physicalAliasesEnabled = enabled; this.graphBackend.physicalTargetCopiesEnabled = enabled && !passIds; this.graphBackend.physicalAliasPassIds = passIds ? new Set(passIds) : undefined; }
  }

  /** Explicit acceptance readback only. Freeze the existing scene clock and
   * compare storage reuse against materialized operations with identical
   * geometry, uniforms, resolution, effects and audio input. Never polled. */
  compareGraphAliases() {
    if (!this.mobileMediaCompatibility || !this.graphBackend || !this.loadReady || document.hidden) throw new Error("Active mobile Scene required");
    const enabled = this.graphBackend.physicalAliasesEnabled;
    const copies = this.graphBackend.physicalTargetCopiesEnabled;
    const mobilePool = this.graphBackend.mobilePoolReuseEnabled;
    const demandPruning = this.graphBackend.mobileDemandPruningEnabled;
    const passIds = this.graphBackend.physicalAliasPassIds;
    const resume = this.playing;
    this.stopLoop();
    const gl = this.renderer.getContext(), width = this.renderer.domElement.width, height = this.renderer.domElement.height;
    const capture = (aliases: boolean) => {
      this.graphBackend!.physicalAliasesEnabled = aliases;
      this.graphBackend!.physicalTargetCopiesEnabled = aliases;
      this.graphBackend!.mobilePoolReuseEnabled = aliases;
      this.graphBackend!.mobileDemandPruningEnabled = aliases;
      // Exercise cached frame-demand traversal across repeated frozen frames.
      if (aliases) { this.render(true); this.render(true); }
      this.render(true);
      this.renderer.setRenderTarget(null);
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    const digest = (pixels: Uint8Array) => {
      let hash = 2166136261, lit = 0;
      for (let i = 0; i < pixels.length; i++) { hash = Math.imul(hash ^ pixels[i]!, 16777619); if (i % 4 !== 3 && pixels[i]! > 0) lit++; }
      return { hash: (hash >>> 0).toString(16), litChannels: lit };
    };
    const difference = (a: Uint8Array, b: Uint8Array) => {
      let changed = 0, total = 0, max = 0;
      for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i]! - b[i]!); if (d) changed++; total += d; max = Math.max(max, d); }
      return { changedChannels: changed, meanAbsolute: total / a.length, max };
    };
    try {
      const reference = capture(false), optimized = capture(true), control = capture(false);
      return { comparison: "mobile-pool-and-demand", width, height, time: this.elapsedSeconds, reference: digest(reference), optimized: digest(optimized),
        difference: difference(reference, optimized), controlDifference: difference(reference, control),
        loadedModels: this.modelRuntime?.count ?? 0, coverage: this.graphBackend.criticalOutputCoverage };
    } finally {
      this.graphBackend.physicalAliasesEnabled = enabled;
      this.graphBackend.physicalTargetCopiesEnabled = copies;
      this.graphBackend.mobilePoolReuseEnabled = mobilePool;
      this.graphBackend.mobileDemandPruningEnabled = demandPruning;
      this.graphBackend.physicalAliasPassIds = passIds;
      this.render(true);
      if (resume) this.startLoop();
    }
  }

  getPerformanceProbeContext() { return this.renderer.getContext(); }

  /** Acceptance-only A/B controls. Desktop rendering never enters this path. */
  setMobileRenderOptimizations(demand: boolean) {
    if (!this.mobileMediaCompatibility || !this.graphBackend) throw new Error("Mobile Scene required");
    this.graphBackend.mobileDemandPruningEnabled = demand;
    return { demand };
  }

  setMobileTargetResidency(enabled: boolean) {
    if (!this.mobileMediaCompatibility || !this.graphBackend) throw new Error("Mobile Scene required");
    this.graphBackend.setTargetResidency(enabled);
    return { enabled, budgetMiB:256 };
  }

  beginMobileTargetWindow() { if(this.mobileMediaCompatibility)this.graphBackend?.beginTargetWindow(); }

  /** Submission/flush probe only. Chromium's finish() does not wait for GPU. */
  async profileMobilePassCompletion(iterations = 3, passIds?: readonly string[]) {
    if (!this.mobileMediaCompatibility || !this.graphBackend || !this.loadReady || document.hidden) throw new Error("Ready mobile Scene required");
    if (this.graphBackend.passDrainProfile) throw new Error("Pass profile already running");
    const count = Math.max(1, Math.min(5, Math.floor(iterations)));
    const resume = this.playing;
    this.stopLoop();
    const gl = this.renderer.getContext();
    const emptyFinishMs: number[] = [];
    const profile = { selected: passIds ? new Set(passIds) : undefined, samples: [] as Array<Record<string, unknown>> };
    try {
      this.render(true); gl.finish();
      for (let i = 0; i < 8; i++) { const started = performance.now(); gl.finish(); emptyFinishMs.push(performance.now() - started); }
      this.graphBackend.passDrainProfile = profile;
      for (let i = 0; i < count; i++) {
        this.render(true);
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      return { mode: "pass-submission-with-flush", note: "Chromium WebGL finish is a flush. These are submission costs, not GPU completion/time.",
        iterations: count, emptyFinishMs, samples: profile.samples, coverage: this.graphBackend.criticalOutputCoverage,
        resolution: { width: this.renderer.domElement.width, height: this.renderer.domElement.height, pixelRatio: this.renderer.getPixelRatio() } };
    } finally {
      this.graphBackend.passDrainProfile = undefined;
      if (resume) this.startLoop();
    }
  }

  /** GPU-fence-confirmed full-frame sensitivity. Replay only idempotent
   * fullscreen NoBlending writes; do not remove/change any authored work. */
  async profileMobilePassSensitivity(passIds: readonly string[], repeats = 16, iterations = 3) {
    if (!this.mobileMediaCompatibility || !this.graphBackend || !this.loadReady || document.hidden) throw new Error("Ready mobile Scene required");
    const backend = this.graphBackend, gl = this.renderer.getContext();
    if (!("fenceSync" in gl) || backend.passReplayProfile || backend.passDrainProfile) throw new Error("Idle WebGL2 profiler required");
    const resume = this.playing, demand = backend.mobileDemandPruningEnabled;
    this.stopLoop();backend.mobileDemandPruningEnabled = false;
    const results: Array<Record<string, unknown>> = [];
    const wait = async () => {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);if (!sync) throw new Error("GPU fence unavailable");gl.flush();
      const started = performance.now();let polls = 0;
      try { for (;;) {
        const status = gl.clientWaitSync(sync, 0, 0);polls++;
        if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) return { polls, waitMs: performance.now() - started };
        if (status === gl.WAIT_FAILED || gl.isContextLost() || performance.now() - started > 20000) throw new Error("GPU completion probe failed/timed out");
        await new Promise(resolve => setTimeout(resolve, 1));
      } } finally {gl.deleteSync(sync);}
    };
    try {
      await wait();this.render(true);await wait();
      for (let i=0;i<Math.max(1,Math.min(5,iterations));i++) for (const repeat of [0,Math.max(1,Math.min(64,repeats))]) {
        backend.passReplayProfile = { selected:new Set(passIds),repeats:repeat,extraDraws:0 };
        const start=performance.now();this.render(true);const submitted=performance.now(),extraDraws=backend.passReplayProfile.extraDraws;
        const completed=await wait();results.push({ repeat,extraDraws,submissionMs:submitted-start,completionWaitMs:completed.waitMs,totalMs:performance.now()-start,polls:completed.polls });
        backend.passReplayProfile=undefined;
      }
      return { mode:"full-frame-fence-replay-sensitivity",note:"Full-frame GPU completion confirmed by fence; incremental wall-time sensitivity includes CPU/driver, not isolated shader GPU timestamp.",
        passIds,results,coverage:backend.criticalOutputCoverage,resolution:{width:this.renderer.domElement.width,height:this.renderer.domElement.height} };
    } finally {
      backend.passReplayProfile=undefined;backend.mobileDemandPruningEnabled=demand;
      this.render(true);if(resume)this.startLoop();
    }
  }

  resetGraphPerformanceEvidence() { this.graphBackend?.resetPerformanceEvidence(); }

  /** Lightweight CPU attribution, opt-in for diagnostics only. */
  setGraphPassProfiling(enabled: boolean) {
    if (this.graphBackend) this.graphBackend.profilePasses = enabled;
  }

  /**
   * Pins civil time (`new Date()` / `Date.now()` SceneScript semantics) while
   * an acceptance series seeks absolute scene time.  This is deliberately
   * separate from elapsedSeconds: real playback must continue to expose the
   * user's wall clock to clock/date wallpapers.
   */
  setCaptureWallClockEpoch(epochMilliseconds: number | undefined, sceneOriginSeconds = 0) {
    this.captureWallClockEpochMs = Number.isFinite(epochMilliseconds)
      ? Math.trunc(epochMilliseconds!)
      : undefined;
    this.captureWallClockSceneOriginSeconds = Number.isFinite(sceneOriginSeconds)
      ? Math.max(0, sceneOriginSeconds)
      : 0;
  }

  private captureRelativeSeconds() {
    return Math.max(0, this.elapsedSeconds - this.captureWallClockSceneOriginSeconds);
  }

  private sceneWallClockMilliseconds() {
    return this.captureWallClockEpochMs === undefined
      ? Date.now()
      : captureWallClockMilliseconds(this.captureWallClockEpochMs, this.captureRelativeSeconds());
  }

  private sceneWallClockDate() {
    return this.captureWallClockEpochMs === undefined
      ? new Date()
      : captureWallClockDate(this.captureWallClockEpochMs, this.captureRelativeSeconds());
  }

  /** Captures only legacy SceneColor blend boundaries when explicitly asked
   * for pass dumps. This lets acceptance compare the two backends at the
   * first framebuffer operation without making routine captures noisy. */
  setLegacyCompositionDumpRecording(enabled: boolean, nodeIds?: readonly string[]) {
    this.recordLegacyCompositionDumps = enabled;
    this.legacyCompositionDumpNodeIds = nodeIds?.length ? new Set(nodeIds) : undefined;
    this.legacyCompositionDumps = [];
  }

  /**
   * Deterministic single frame at an absolute scene time (acceptance capture
   * only). Evaluates all time-driven state (timelines, puppet clocks, shader
   * g_Time-adjacent values) at `seconds` and renders once, independent of the
   * rAF clock — pause the loop first for full determinism.
   */
  renderAtTime(seconds: number) {
    const target = Math.max(0, seconds);
    // Advance simulation by the true delta so particle/puppet/animation state
    // matches the absolute time instead of freezing at load state.
    const delta = Math.max(0, target - this.elapsedSeconds);
    this.elapsedSeconds = target;
    // Absolute capture evaluates a logical frame without an rAF tick. Sample
    // its owned audio provider here too; otherwise audio fixtures are reported
    // as enabled while material gates and spectra actually receive silence.
    if (this.audioProvider && this.audioIntensity > 0) this.audioFrame = this.audioProvider(delta || 1 / 60);
    this.applyFrame(delta, true);
    this.render(true);
  }

  async renderAtTimeAsync(seconds: number) {
    await Promise.all([...this.videoSurfaces.values()].map((surface) => surface.seek(seconds)));
    // Exact seek invalidates every UV clone, not only the decoder owner's
    // Texture. The rVFC callback may arrive after seeked; otherwise acceptance
    // samples the previous GPU frame while reporting the requested video time.
    for (const texture of this.textures) if (texture instanceof THREE.VideoTexture) texture.needsUpdate = true;
    this.renderAtTime(seconds);
  }

  getVideoSurfaceEvidence() {
    return [...this.videoSurfaces.values()].map((surface) => surface.evidence());
  }

  /**
   * Rewinds simulation to a deterministic t=0 (acceptance capture only):
   * resets the scene clock, previous-frame history and particle pools so a
   * repeated baseline capture reproduces within tolerance.
   */
  resetSimulationState() {
    this.cameraParallaxOffset.set(0, 0);
    this.elapsedSeconds = 0;
    this.particleSimulationRemainderSeconds = 0;
    this.pointerFrameTime = undefined;
    this.evaluatedFrameTime = undefined;
    this.scriptCore.restoreDeterministicBaseline();
    this.modelScripts?.rewind(this.userPropertyValues, this.sceneWallClockMilliseconds());
    this.graphBackend?.resetHistory();
    for (const node of this.nodes.values()) {
      if (node.puppet) resetRuntimePuppet(node.puppet, this.userPropertyValues);
      // Text bindings may read civil time.  The canvas contains the previous
      // seek's glyphs until it is explicitly invalidated, even if the next
      // virtual Date happens to format to the same string.
      if (node.dynamicText) {
        node.dynamicText.lastValue = undefined;
        node.dynamicText.nextCheckAt = 0;
        node.dynamicText.frameSample = undefined;
      }
      if (node.scriptText) node.scriptText.lastValue = undefined;
    }
    for (const node of this.particleNodes.values()) this.resetParticleNode(node);
  }

  /** Per-pass graph target pixels for acceptance debugging (graph backend only). */
  requestModelProbes() { this.modelRuntime?.requestProbes(); }

  dumpGraphPassTargets(): { resourceId: string; width: number; height: number; pixels: Uint8Array }[] {
    return this.graphBackend?.readDebugTargets()
      .map(({ resourceId, target, pixels }) => ({ resourceId, width: target.width, height: target.height, pixels })) ?? [];
  }

  /**
   * Read authored raster-text canvases before they enter a WPE text-buffer
   * sampler. This opt-in acceptance evidence separates missing/poor glyph
   * rasterisation from a later shader UV or compositing error.
   */
  dumpRasterTextSources(nodeIds?: readonly string[]): { resourceId: string; width: number; height: number; pixels: Uint8Array }[] {
    const selected = nodeIds?.length ? new Set(nodeIds) : undefined;
    const dumps: { resourceId: string; width: number; height: number; pixels: Uint8Array }[] = [];
    for (const node of this.nodes.values()) {
      if (!node.source.rasterText || (selected && !selected.has(node.id))) continue;
      const canvas = node.texture.image;
      if (!(canvas instanceof HTMLCanvasElement)) continue;
      const context = canvas.getContext("2d");
      if (!context) continue;
      try {
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        dumps.push({ resourceId: `node:${node.id}:virtual-text-source`, width: canvas.width, height: canvas.height, pixels: new Uint8Array(image.data) });
      } catch { /* a tainted canvas is diagnostic-only and must not abort capture */ }
    }
    for (const name of ["$mediaThumbnail", "$mediaPreviousThumbnail"] as const) {
      const canvas = this.mediaTextures?.texture(name)?.image;
      if (!(canvas instanceof HTMLCanvasElement)) continue;
      const context = canvas.getContext("2d");
      if (!context) continue;
      try {
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        dumps.push({ resourceId: `system:${name}:source`, width: canvas.width, height: canvas.height, pixels: new Uint8Array(image.data) });
      } catch { /* diagnostic readback must not abort a rendered frame */ }
    }
    return dumps;
  }

  /**
   * Read the pre-presentation composite.  Keeping this separate from the
   * canvas capture makes a colour-boundary mismatch diagnosable: if this
   * target agrees between backends but the canvas does not, the fault is in
   * final presentation rather than in the scene/pass graph.
   */
  dumpFinalCompositeTarget(): { width: number; height: number; pixels: Uint8Array } | undefined {
    const target = this.finalCompositeTarget;
    if (!target || !this.hasUsableContext()) return undefined;
    const pixels = readGraphTargetRgba8(this.renderer, target);
    return { width: target.width, height: target.height, pixels };
  }

  /**
   * Read the pixels that were actually presented to the canvas. This remains
   * available when no graph final target exists (for example an invalid or
   * completely unsupported scene), which is exactly when the visual-health
   * acceptance gate must still be able to distinguish black output from a
   * successful render.
   */
  dumpPresentedCanvasPixels(): { width: number; height: number; pixels: Uint8Array } | undefined {
    if (!this.hasUsableContext()) return undefined;
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const width = Math.max(1, Math.floor(size.x));
    const height = Math.max(1, Math.floor(size.y));
    const pixels = new Uint8Array(width * height * 4);
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return { width, height, pixels };
  }

  dumpLegacyCompositionTargets(): { resourceId: string; width: number; height: number; pixels: Uint8Array }[] {
    return this.legacyCompositionDumps.map((dump) => ({ ...dump, pixels: dump.pixels.slice() }));
  }

  /**
   * Opt-in node-pipeline evidence for a small, named set of image layers.
   * This is intentionally separate from SceneColor composition dumps: it lets
   * a graph WPE pass be compared with the legacy intermediate that fed the
   * same node, without exporting every target in the scene.
   */
  dumpLegacyColorPassTargets(nodeIds?: readonly string[]): { resourceId: string; width: number; height: number; pixels: Uint8Array }[] {
    if (!this.hasUsableContext()) return [];
    const selected = nodeIds?.length ? new Set(nodeIds) : undefined;
    const dumps: { resourceId: string; width: number; height: number; pixels: Uint8Array }[] = [];
    for (const node of this.nodes.values()) {
      if (selected && !selected.has(node.id)) continue;
      node.colorPasses.forEach((pass, index) => {
        try {
          const pixels = new Uint8Array(pass.target.width * pass.target.height * 4);
          this.renderer.readRenderTargetPixels(pass.target, 0, 0, pass.target.width, pass.target.height, pixels);
          dumps.push({ resourceId: `legacy:node:${node.id}:color-pass:${index}`, width: pass.target.width, height: pass.target.height, pixels });
        } catch { /* one unreadable debug target must not abort acceptance */ }
      });
    }
    return dumps;
  }

  render(force = false) {
    if (this.disposed || !this.loadReady) return;
    // `setPlaying(false)` is only meaningful if *all* later paths retain the
    // already-presented composite. ResizeObserver and DEV trace readback used
    // to bypass that promise and redraw a newly-mutated, paused graph.
    if (!force && this.initialCompositeReady && !this.playing) return;
    if (!this.hasUsableContext()) return;
    if (this.renderBackendId === "legacy-node-pipeline") this.legacyCompositionDumps = [];
    if (this.debug) {
      this.debugRoot.traverse((object) => {
        if (object instanceof THREE.BoxHelper) object.update();
      });
    }
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    this.renderer.setClearColor(0x000000, 0);
    const executeNodePipeline = (node: RuntimeNode) => {
      for (const colorPass of node.colorPasses) {
        this.renderer.setRenderTarget(colorPass.target);
        this.renderer.clear(true, false, false);
        this.renderer.render(colorPass.scene, colorPass.camera);
      }
    };
    const useGraphBackend = this.renderBackendId === "resource-graph" && this.graphBackend !== undefined;
    if (!useGraphBackend) {
      this.updateSceneCameraProjection();
      for (const node of this.particleNodes.values()) {
        node.points.material.uniforms.uRefractionUvScale.value.set(1, 1);
        node.points.updateWorldMatrix(true, false);
        node.points.material.uniforms.uParticleModelInverse.value.copy(node.points.matrixWorld).invert();
      }
    }
    if (!useGraphBackend && this.renderExecutor.hasGraph) {
      this.renderExecutor.executeNodePipelines((nodeId) => {
        const node = this.nodes.get(nodeId);
        if (node) executeNodePipeline(node);
      });
    } else if (!useGraphBackend) {
      for (const node of this.nodes.values()) executeNodePipeline(node);
    }
    // First resolve the entire graph into an app-owned FinalComposite target.
    // In particular, do not make pause correctness depend on whether WebView2
    // retains its default framebuffer after an rAF stops.
    const finalCompositeTarget = this.ensureFinalCompositeTarget();
    if (useGraphBackend) {
      // The graph retains linear working precision through presentation.
      // MeshBasic applies the renderer output transfer exactly once.
      this.setFinalCompositeDecodeSrgb(false);
      this.graphBackend!.renderFrame(finalCompositeTarget);
    } else {
      this.setFinalCompositeDecodeSrgb(false);
      const compositionPasses = this.renderExecutor.getSceneCompositionPasses();
      const hasSceneCapture = [...this.generatedNodes.values()].some(({ source }) => source.kind === "scene-composite");
      if (hasSceneCapture || this.puppetClipTextures.size > 0 || compositionPasses.some((pass) => pass.kind === "color-blend" || pass.kind === "particle-sprite" || pass.kind === "particle-refract")) {
        this.renderSceneComposition(finalCompositeTarget, compositionPasses);
      } else {
        this.renderer.setRenderTarget(finalCompositeTarget);
        this.renderer.clear(true, true, true);
        this.renderer.render(this.scene, this.camera);
      }
    }
    // Present only the resolved FinalComposite to the browser framebuffer.
    // This copy has no Scene/Puppet/material state and is therefore safe both
    // during normal playback and while the scene loop is paused.
    this.presentFinalComposite();
    this.renderer.setClearColor(previousClearColor, previousClearAlpha);
  }

  /**
   * Resolves texture, generated solid and SceneColor-capture layers in authored
   * order. A capture always samples an immutable copy of the completed lower
   * layers; a color-blend layer similarly uses isolated layer/scratch targets.
   * No pass samples and writes the same texture.
   */
  private renderSceneComposition(finalTarget: THREE.WebGLRenderTarget, compositionPasses: RenderPassIR[]) {
    const { layer, scratch } = this.ensureSceneCompositionTargets(finalTarget);
    const passByNode = new Map(compositionPasses
      .filter((pass) => pass.nodeId)
      .map((pass) => [pass.nodeId!, pass]));
    const orderedNodes = [...this.nodes.values(), ...this.generatedNodes.values()]
      .map((node, insertionIndex) => ({ node, insertionIndex }))
      .sort((left, right) => wallpaperLayerPaintOrder(left.node.source, right.node.source) || left.insertionIndex - right.insertionIndex)
      .map(({ node }) => node);
    const orderedLayers = [
      ...orderedNodes.map((node, insertionIndex) => ({ kind: "visual" as const, node, zIndex: node.source.zIndex, insertionIndex })),
      ...[...this.particleNodes.values()].map((node, insertionIndex) => ({ kind: "particle" as const, node, zIndex: node.source.zIndex, insertionIndex: orderedNodes.length + insertionIndex })),
    ].sort((left, right) => wallpaperLayerPaintOrder(left, right) || left.insertionIndex - right.insertionIndex);
    const meshVisibility = new Map(orderedNodes.map((node) => [node.mesh, node.mesh.visible]));
    const particleVisibility = new Map([...this.particleNodes.values()].map((node) => [node.points, node.points.visible]));
    const debugVisibility = this.debugRoot.visible;
    const previousBackground = this.scene.background;
    const previousAutoClear = this.renderer.autoClear;
    const hideImages = () => {
      for (const node of orderedNodes) node.mesh.visible = false;
    };
    const hideNonImages = () => {
      for (const node of this.particleNodes.values()) node.points.visible = false;
      this.debugRoot.visible = false;
    };
    const composeLayer = (blendMode: number, particleBlend = 0) => {
      this.sceneBlendMaterial.uniforms.uSceneColor.value = finalTarget.texture;
      this.sceneBlendMaterial.uniforms.uLayerColor.value = layer.texture;
      this.sceneBlendMaterial.uniforms.uBlendMode.value = blendMode;
      this.sceneBlendMaterial.uniforms.uParticleBlend.value = particleBlend;
      this.renderer.setRenderTarget(scratch);
      this.renderer.render(this.sceneBlendScene, this.finalCompositeCamera);
      this.sceneTargetCopyMaterial.uniforms.uMap.value = scratch.texture;
      this.renderer.setRenderTarget(finalTarget);
      this.renderer.render(this.sceneTargetCopyScene, this.finalCompositeCamera);
    };
    try {
      this.renderer.autoClear = false;
      this.renderer.setRenderTarget(finalTarget);
      if (previousBackground instanceof THREE.Color) this.renderer.setClearColor(previousBackground, 1);
      else this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear(true, true, true);
      this.scene.background = null;
      hideNonImages();
      for (const layerEntry of orderedLayers) {
        hideImages();
        hideNonImages();
        if (layerEntry.kind === "particle") {
          const particle = layerEntry.node;
          const authoredVisible = particleVisibility.get(particle.points) ?? true;
          if (!authoredVisible || particle.points.geometry.instanceCount <= 0) continue;
          const particlePass = passByNode.get(particle.source.id);
          if (particlePass?.kind === "particle-refract") {
            // Match Wallpaper Engine's particle REFRACT contract: snapshot
            // the completed lower SceneColor before drawing to the live
            // accumulator. Sampling finalTarget directly would be undefined
            // framebuffer feedback.
            this.sceneTargetCopyMaterial.uniforms.uMap.value = finalTarget.texture;
            this.renderer.setRenderTarget(scratch);
            this.renderer.setClearColor(0x000000, 0);
            this.renderer.clear(true, true, true);
            this.renderer.render(this.sceneTargetCopyScene, this.finalCompositeCamera);
            particle.points.material.uniforms.uSceneColor.value = scratch.texture;
            particle.points.material.uniforms.uViewport.value.set(scratch.width, scratch.height);
          }
          particle.points.visible = true;
          const particleBlend = particle.points.material.userData.particleDisplayBlend;
          this.renderer.setRenderTarget(particleBlend ? layer : finalTarget);
          if (particleBlend) {
            this.renderer.setClearColor(0x000000, 0);
            this.renderer.clear(true, false, false);
          }
          // A hidden parent prevents Three from traversing into the child.
          // Keep its transform traversable without drawing its sprites twice.
          const ancestors: [THREE.Object3D, number][] = [];
          for (let parent = particle.points.parent; parent && particleVisibility.has(parent as typeof particle.points); parent = parent.parent) {
            if (!particleVisibility.get(parent as typeof particle.points)) break;
            ancestors.push([parent, parent.layers.mask]);
            parent.visible = true;
            parent.layers.disableAll();
          }
          try { this.renderer.render(this.scene, this.camera); } finally {
            for (const [ancestor, mask] of ancestors) {
              ancestor.layers.mask = mask;
              ancestor.visible = false;
            }
          }
          if (particleBlend) composeLayer(0, particleBlend);
          continue;
        }
        const node = layerEntry.node;
        if (node.source.kind === "image" && node.source.emissiveBase) continue;
        const authoredVisible = meshVisibility.get(node.mesh) ?? true;
        const generated = "source" in node && (node.source.kind === "solid-layer" || node.source.kind === "scene-composite")
          ? node as RuntimeGeneratedNode
          : undefined;
        if (generated?.source.kind === "scene-composite") {
          if (!generated.root.visible) continue;
          if (this.recordLegacyCompositionDumps && (!this.legacyCompositionDumpNodeIds || this.legacyCompositionDumpNodeIds.has(node.id))) {
            const pixels = new Uint8Array(finalTarget.width * finalTarget.height * 4);
            this.renderer.readRenderTargetPixels(finalTarget, 0, 0, finalTarget.width, finalTarget.height, pixels);
            this.legacyCompositionDumps.push({
              resourceId: `legacy:scene-color:before:${node.id}`,
              width: finalTarget.width,
              height: finalTarget.height,
              pixels,
            });
          }
          // Preserve the lower-layer accumulator before making the capture
          // mesh visible. Sampling FinalComposite directly here would be an
          // undefined same-pass framebuffer feedback loop.
          this.sceneTargetCopyMaterial.uniforms.uMap.value = finalTarget.texture;
          this.renderer.setRenderTarget(scratch);
          this.renderer.setClearColor(0x000000, 0);
          this.renderer.clear(true, true, true);
          this.renderer.render(this.sceneTargetCopyScene, this.finalCompositeCamera);

          const captureMaterial = generated.mesh.material;
          if (!(captureMaterial instanceof THREE.ShaderMaterial)) continue;
          captureMaterial.uniforms.uSceneColor.value = scratch.texture;
          captureMaterial.uniforms.uViewport.value.set(scratch.width, scratch.height);
          generated.mesh.visible = true;
          this.renderer.setRenderTarget(finalTarget);
          this.renderer.render(this.scene, this.camera);
          if (this.recordLegacyCompositionDumps && (!this.legacyCompositionDumpNodeIds || this.legacyCompositionDumpNodeIds.has(node.id))) {
            const pixels = new Uint8Array(finalTarget.width * finalTarget.height * 4);
            this.renderer.readRenderTargetPixels(finalTarget, 0, 0, finalTarget.width, finalTarget.height, pixels);
            this.legacyCompositionDumps.push({
              resourceId: `legacy:scene-color:after:${node.id}`,
              width: finalTarget.width,
              height: finalTarget.height,
              pixels,
            });
          }
          continue;
        }
        node.mesh.visible = authoredVisible;
        const pass = passByNode.get(node.id);
        const drawLayer = (target: THREE.WebGLRenderTarget) => {
          this.renderer.setRenderTarget(target);
          const draw = () => this.renderer.render(this.scene, this.camera);
          // Graph converts the authored solid tint on its proxy. Legacy
          // draws the original mesh directly into a linear target.
          const solid = generated?.mesh.material;
          if (solid instanceof THREE.MeshBasicMaterial) {
            const authored = solid.color.clone();
            solid.color.convertSRGBToLinear();
            try { draw(); } finally { solid.color.copy(authored); }
          } else if ("puppet" in node && node.puppet?.model.clipping && authoredVisible && node.root.visible) {
            this.legacyPuppetClipping ??= new PuppetClipRenderer();
            this.legacyPuppetClipping.draw(this.renderer, node.mesh, this.camera, target, node.texture,
              path => this.puppetClipTextures.get(path), draw);
          } else draw();
        };
        if (pass?.kind !== "color-blend") {
          drawLayer(finalTarget);
          if (this.recordLegacyCompositionDumps && (!this.legacyCompositionDumpNodeIds || this.legacyCompositionDumpNodeIds.has(node.id))) {
            const pixels = new Uint8Array(finalTarget.width * finalTarget.height * 4);
            this.renderer.readRenderTargetPixels(finalTarget, 0, 0, finalTarget.width, finalTarget.height, pixels);
            this.legacyCompositionDumps.push({
              resourceId: `legacy:scene-color:after:${node.id}`,
              width: finalTarget.width,
              height: finalTarget.height,
              pixels,
            });
          }
          continue;
        }
        const blendKind = sceneImageBlendKind(pass.colorBlendMode);
        if (!blendKind) continue;
        this.renderer.setRenderTarget(layer);
        this.renderer.setClearColor(0x000000, 0);
        this.renderer.clear(true, true, true);
        drawLayer(layer);

        composeLayer(pass.colorBlendMode ?? 0);
        if (this.recordLegacyCompositionDumps && (!this.legacyCompositionDumpNodeIds || this.legacyCompositionDumpNodeIds.has(node.id))) {
          const pixels = new Uint8Array(finalTarget.width * finalTarget.height * 4);
          this.renderer.readRenderTargetPixels(finalTarget, 0, 0, finalTarget.width, finalTarget.height, pixels);
          this.legacyCompositionDumps.push({
            resourceId: `legacy:scene-color:after:${node.id}`,
            width: finalTarget.width,
            height: finalTarget.height,
            pixels,
          });
        }
      }
      // Debug helpers are not authored Scene layers and are composited last.
      hideImages();
      hideNonImages();
      this.debugRoot.visible = debugVisibility;
      this.renderer.setRenderTarget(finalTarget);
      this.renderer.render(this.scene, this.camera);
    } finally {
      for (const [mesh, visible] of meshVisibility) mesh.visible = visible;
      for (const [points, visible] of particleVisibility) points.visible = visible;
      this.debugRoot.visible = debugVisibility;
      this.scene.background = previousBackground;
      this.renderer.autoClear = previousAutoClear;
    }
  }

  /** Presents the immutable FinalComposite without evaluating Scene state. */
  private presentFinalComposite() {
    if (!this.finalCompositeTarget) return;
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    this.renderer.setRenderTarget(null);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.finalCompositeScene, this.finalCompositeCamera);
    this.renderer.setClearColor(previousClearColor, previousClearAlpha);
  }

  /**
   * Copies the last active composite into an independent target at the pause
   * boundary. The shader writes alpha=1 deliberately: a Scene's transparent
   * intermediate layers must never reveal the preview GIF below a paused
   * runtime canvas.
   */
  private capturePausedComposite() {
    const source = this.finalCompositeTarget;
    if (!source || !this.hasUsableContext()) return;
    if (this.pausedCompositeTarget && this.pausedCompositeTarget.texture.type !== source.texture.type) {
      this.pausedCompositeTarget.dispose();
      this.pausedCompositeTarget = undefined;
    }
    if (!this.pausedCompositeTarget) {
      this.pausedCompositeTarget = new THREE.WebGLRenderTarget(source.width, source.height, {
        format: THREE.RGBAFormat,
        type: source.texture.type,
        depthBuffer: false,
        stencilBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
      this.pausedCompositeTarget.texture.colorSpace = THREE.NoColorSpace;
      this.pausedCompositeTarget.texture.name = "scene-paused-composite";
    } else if (this.pausedCompositeTarget.width !== source.width || this.pausedCompositeTarget.height !== source.height) {
      this.pausedCompositeTarget.setSize(source.width, source.height);
    }
    const previousTarget = this.renderer.getRenderTarget();
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    this.pausedCompositeMaterial.uniforms.uMap.value = source.texture;
    this.renderer.setRenderTarget(this.pausedCompositeTarget);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.pausedCompositeScene, this.finalCompositeCamera);
    this.renderer.setRenderTarget(previousTarget);
    this.renderer.setClearColor(previousClearColor, previousClearAlpha);
    this.pausedCompositeCaptured = true;
    this.recordLifecycle("pause-composite-captured", undefined, `${source.width}x${source.height}`);
  }

  /** Presents only the immutable pause copy; it never evaluates Scene state. */
  private presentPausedComposite() {
    if (!this.pausedCompositeCaptured || !this.pausedCompositeTarget) {
      this.presentFinalComposite();
      return;
    }
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    this.pausedCompositeMaterial.uniforms.uMap.value = this.pausedCompositeTarget.texture;
    this.renderer.setRenderTarget(null);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.clear(true, true, true);
    this.renderer.render(this.pausedCompositeScene, this.finalCompositeCamera);
    this.renderer.setClearColor(previousClearColor, previousClearAlpha);
  }

  dispose() {
    if (this.mobileMediaCompatibility) this.mobileGpuFence.dispose(this.renderer.getContext());
    this.disposed = true;
    this.mediaTextures?.dispose();
    this.loadReady = false;
    this.loadGeneration += 1;
    this.graphBackend?.cancelPreparation();
    this.stopLoop();
    this.stopMacRatioObserver?.();
    this.stopMacVideoPolicyObserver?.();
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    window.removeEventListener("pointermove", this.pointerMoveHandler);
    this.renderer.domElement.removeEventListener("pointerdown", this.pointerDownHandler);
    this.renderer.domElement.removeEventListener("pointerleave", this.pointerLeaveHandler);
    window.removeEventListener("pointerup", this.pointerUpHandler);
    window.removeEventListener("pointercancel", this.pointerUpHandler);
    window.removeEventListener("blur", this.pointerLeaveHandler);
    this.renderer.domElement.removeEventListener("webglcontextlost", this.contextLostHandler);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.contextRestoredHandler);
    this.audioProvider = undefined;
    this.audioFrame = silentSceneAudioFrame();
    // Once the context is gone, every GL object it owned is already freed by
    // the driver. Deleting them again produces INVALID_OPERATION noise and
    // can trip "too many errors" suppression; skip the teardown of GL
    // resources and only release our JS references.
    const contextLost = !this.hasUsableContext();
    if (!contextLost) this.clearScene();
    else { this.macFonts?.clear(); this.graphBackend?.finishTargetTelemetry(); }
    this.finalCompositeTarget = contextLost ? undefined : (this.finalCompositeTarget?.dispose(), undefined);
    this.sceneLayerTarget = contextLost ? undefined : (this.sceneLayerTarget?.dispose(), undefined);
    this.sceneBlendScratchTarget = contextLost ? undefined : (this.sceneBlendScratchTarget?.dispose(), undefined);
    this.pausedCompositeTarget = contextLost ? undefined : (this.pausedCompositeTarget?.dispose(), undefined);
    if (!contextLost) {
      this.finalCompositeGeometry.dispose();
      this.finalCompositeMaterial.dispose();
      this.sceneBlendMaterial.dispose();
      this.sceneTargetCopyMaterial.dispose();
      this.pausedCompositeMaterial.dispose();
      this.renderer.dispose();
      // WKWebView retains contexts beyond JS renderer disposal. Scene switches
      // must relinquish the old Mac context after detaching its listeners.
      if (getMacVisualPolicy()) this.renderer.forceContextLoss();
    }
  }

  private ensureFinalCompositeTarget() {
    const drawingBufferSize = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const width = Math.max(1, Math.round(drawingBufferSize.x));
    const height = Math.max(1, Math.round(drawingBufferSize.y));
    const type = this.renderBackendId === "resource-graph" && supportsGraphHalfFloat(this.renderer) ? THREE.HalfFloatType : THREE.UnsignedByteType;
    if (this.finalCompositeTarget && this.finalCompositeTarget.texture.type !== type) {
      this.finalCompositeTarget.dispose();
      this.finalCompositeTarget = undefined;
    }
    if (!this.finalCompositeTarget) {
      this.finalCompositeTarget = new THREE.WebGLRenderTarget(width, height, {
        format: THREE.RGBAFormat,
        type,
        depthBuffer: true,
        stencilBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
      this.finalCompositeTarget.texture.colorSpace = THREE.NoColorSpace;
      this.finalCompositeTarget.texture.name = "scene-final-composite";
      this.finalCompositeMaterial.map = this.finalCompositeTarget.texture;
      this.finalCompositeMaterial.needsUpdate = true;
    } else if (this.finalCompositeTarget.width !== width || this.finalCompositeTarget.height !== height) {
      this.finalCompositeTarget.setSize(width, height);
    }
    return this.finalCompositeTarget;
  }

  /** Controls the explicit display-referred decode in the presentation shader. */
  private setFinalCompositeDecodeSrgb(enabled: boolean) {
    if (this.finalCompositeDecodeSrgb === enabled) return;
    this.finalCompositeDecodeSrgb = enabled;
    if (this.finalCompositeShader) this.finalCompositeShader.uniforms.uNanomusicDecodeSrgb.value = enabled;
  }

  private ensureSceneCompositionTargets(reference: THREE.WebGLRenderTarget) {
    const create = (name: string, depthBuffer: boolean) => {
      const target = new THREE.WebGLRenderTarget(reference.width, reference.height, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        depthBuffer,
        stencilBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
      target.texture.colorSpace = THREE.NoColorSpace;
      target.texture.name = name;
      return target;
    };
    if (!this.sceneLayerTarget) this.sceneLayerTarget = create("scene-color-layer", true);
    else if (this.sceneLayerTarget.width !== reference.width || this.sceneLayerTarget.height !== reference.height) {
      this.sceneLayerTarget.setSize(reference.width, reference.height);
    }
    if (!this.sceneBlendScratchTarget) this.sceneBlendScratchTarget = create("scene-color-ping-pong", false);
    else if (this.sceneBlendScratchTarget.width !== reference.width || this.sceneBlendScratchTarget.height !== reference.height) {
      this.sceneBlendScratchTarget.setSize(reference.width, reference.height);
    }
    return { layer: this.sceneLayerTarget, scratch: this.sceneBlendScratchTarget };
  }

  private clearScene() {
    this.legacyPuppetClipping?.dispose();
    this.legacyPuppetClipping = undefined;
    this.puppetClipTextures.clear();
    this.modelRuntime?.dispose(); this.modelRuntime = undefined;
    this.modelScripts?.dispose(); this.modelScripts = undefined;
    this.macFonts?.clear();
    // A desktop runtime is reused across wallpaper switches. The graph backend
    // owns per-graph materials, proxy meshes and shader programs; dropping the
    // reference without disposal leaked them on every switch and eventually
    // exhausted GPU/driver resources during broad Workshop corpus runs.
    const disposingBackend = this.graphBackend;
    disposingBackend?.dispose(true);
    this.graphBackend = undefined;
    for (const surface of this.videoSurfaces.values()) {
      this.textures.delete(surface.texture);
      surface.dispose();
    }
    this.videoSurfaces.clear();
    for (const node of this.nodes.values()) {
      node.mesh.geometry.dispose();
      node.mesh.material.dispose();
      for (const colorPass of node.colorPasses) {
        colorPass.geometry.dispose();
        colorPass.material.dispose();
      }
      node.root.removeFromParent();
    }
    this.nodes.clear();
    for (const node of this.generatedNodes.values()) {
      node.mesh.geometry.dispose();
      node.mesh.material.dispose();
      node.root.removeFromParent();
    }
    this.generatedNodes.clear();
    for (const node of this.lightNodes.values()) {
      node.light.shadow.map?.dispose();
      node.root.removeFromParent();
    }
    this.lightNodes.clear();
    for (const node of this.groupNodes.values()) node.root.removeFromParent();
    this.groupNodes.clear();
    this.suppressImageLayers = false;
    for (const node of this.particleNodes.values()) {
      node.points.geometry.dispose();
      node.points.material.dispose();
      node.points.removeFromParent();
    }
    this.particleNodes.clear();
    this.particleEventSpawnChildren.clear();
    this.particleEventDeathChildren.clear();
    for (const node of this.audioNodes.values()) {
      node.audio.pause();
      node.audio.removeAttribute("src");
      node.audio.load();
    }
    this.audioNodes.clear();
    for (const target of this.renderTargets) target.dispose();
    this.renderTargets.clear();
    this.atlasPixels = 0;
    this.colorPassPixels = 0;
    this.colorPassSourceSizes.clear();
    for (const texture of this.textures) texture.dispose();
    this.textures.clear();
    disposingBackend?.finishTargetTelemetry();
    this.dynamicContent = this.audioProvider !== undefined && this.audioIntensity > 0;
    this.clearDebugOverlay();
  }

  private draggableNodeAtPointer() {
    const point = this.pointerWorld;
    return [...this.nodes.values()]
      .filter((node) => node.root.visible && this.scriptCore.hasInputBinding(node.id))
      .flatMap((node) => {
        const bounds = new THREE.Box3().setFromObject(node.root);
        return point.x >= bounds.min.x && point.x <= bounds.max.x && point.y >= bounds.min.y && point.y <= bounds.max.y
          ? [node]
          : [];
      })
      .sort((left, right) => wallpaperLayerHitOrder(left.source, right.source))[0]?.id;
  }

  private hoverableNodeAtPointer() {
    const point = this.pointerWorld;
    return [...this.nodes.values()]
      .filter((node) => node.root.visible && this.scriptCore.hasHoverBinding(node.id))
      .flatMap((node) => {
        const bounds = new THREE.Box3().setFromObject(node.root);
        return point.x >= bounds.min.x && point.x <= bounds.max.x && point.y >= bounds.min.y && point.y <= bounds.max.y ? [node] : [];
      })
      .sort((left, right) => wallpaperLayerHitOrder(left.source, right.source))[0]?.id;
  }

  private clickableNodeAtPointer() {
    const point = this.pointerWorld;
    return [...this.nodes.values()]
      .filter((node) => node.root.visible && this.scriptCore.hasClickBinding(node.id))
      .flatMap((node) => {
        const bounds = new THREE.Box3().setFromObject(node.root);
        return point.x >= bounds.min.x && point.x <= bounds.max.x && point.y >= bounds.min.y && point.y <= bounds.max.y ? [node] : [];
      })
      .sort((left, right) => wallpaperLayerHitOrder(left.source, right.source))[0]?.id;
  }

  private toggleSceneAudio(layerName: string) {
    const normalized = layerName.toLocaleLowerCase();
    const node = [...this.audioNodes.values()].find(({ source }) => source.id.toLocaleLowerCase() === normalized
      || source.name?.toLocaleLowerCase() === normalized
      || source.sourcePaths.some((path) => path.split("/").at(-1)?.toLocaleLowerCase() === normalized));
    if (!node) return false;
    if (node.audio.paused || node.audio.ended) {
      node.audio.currentTime = 0;
      void node.audio.play().catch(() => undefined);
    } else {
      node.audio.pause();
      node.audio.currentTime = 0;
    }
    return true;
  }

  private recordLifecycle(phase: string, nodeId?: string, detail?: string) {
    this.lifecycle.push({
      phase,
      elapsedSeconds: roundTrace(this.elapsedSeconds),
      wallMilliseconds: Math.round(performance.now() - this.lifecycleStartedAt),
      nodeId,
      detail,
    });
    // Preserve the beginning of this load as well as its most recent events;
    // a late regression is otherwise impossible to compare with startup.
    if (this.lifecycle.length > 96) this.lifecycle.splice(48, this.lifecycle.length - 96);
  }

  private startLoop() {
    if (this.disposed || !this.loadReady || !this.playing || !this.dynamicContent || document.hidden || this.frameHandle !== undefined || this.stopMacAnimation) return;
    this.lastFrameTime = undefined;
    if (getMacVisualPolicy()) this.stopMacAnimation = startVisualAnimation(this.tick, this.mobileMediaCompatibility ? "scene" : "visual", undefined,
      this.mobileMediaCompatibility ? () => this.mobileFrameBudget.limit(this.liveFrameCeiling())
        : this.macMediaCompatibility ? () => this.livePerformanceProbe ? this.liveFrameCeiling() : this.liveFrameBudget.limit(this.liveFrameCeiling()) : undefined);
    else this.frameHandle = requestAnimationFrame(this.tick);
  }

  /**
   * Submit two FinalComposite frames separated by a browser frame before the
   * scene host is allowed to reveal the WebGL canvas.  The second submission
   * makes WebView2 present shader/texture work queued by the first one without
   * using an arbitrary wall-clock delay.
   */
  private async presentInitialComposite(loadGeneration: number) {
    if (this.disposed || loadGeneration !== this.loadGeneration || !this.hasUsableContext()) return;
    this.applyFrame();
    this.render();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (this.disposed || loadGeneration !== this.loadGeneration || !this.hasUsableContext()) return;
    this.applyFrame();
    this.render();
    this.renderer.getContext().flush();
  }

  private stopLoop() {
    this.stopMacAnimation?.();
    this.stopMacAnimation = undefined;
    if (this.frameHandle !== undefined) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = undefined;
    this.lastFrameTime = undefined;
  }

  private recordFramePacing(intervalMs: number) {
    if (!Number.isFinite(intervalMs) || intervalMs < 0) return;
    this.lastFramePacingMs = intervalMs;
    this.framePacingIntervalsMs.push(intervalMs);
    // Four seconds at 60Hz is enough to expose sustained frame misses while
    // retaining a compact, current diagnostic in the console/status report.
    if (this.framePacingIntervalsMs.length > 240) this.framePacingIntervalsMs.shift();
  }

  private readonly tick = (now: number) => {
    this.frameHandle = undefined;
    if (this.disposed || !this.loadReady || !this.playing || document.hidden) return;
    if (this.mobileMediaCompatibility && !this.mobileGpuFence.ready(this.renderer.getContext())) {
      if (!this.stopMacAnimation) this.frameHandle = requestAnimationFrame(this.tick);
      return;
    }
    let delta = 0;
    const interval = this.lastFrameTime === undefined ? undefined : now - this.lastFrameTime;
    const started = this.macMediaCompatibility || this.mobileMediaCompatibility ? performance.now() : 0;
    if (this.lastFrameTime !== undefined) {
      const intervalMs = Math.max(0, now - this.lastFrameTime);
      this.recordFramePacing(intervalMs);
      const step = sceneLiveFrameStep(intervalMs, this.macMediaCompatibility || this.mobileMediaCompatibility
        || (this.continuousVideoPlayback && this.videoSurfaces.size > 0));
      delta = step.delta;
      this.elapsedSeconds += step.elapsed;
      if (this.audioProvider && this.audioIntensity > 0) this.audioFrame = this.audioProvider(delta);
    } else if (this.audioProvider && this.audioIntensity > 0) {
      this.audioFrame = this.audioProvider(1 / 60);
    }
    this.lastFrameTime = now;
    try {
      this.applyFrame(delta);
      const applied = this.mobileMediaCompatibility ? performance.now() : 0;
      this.render();
      if (this.mobileMediaCompatibility) {
        this.mobileGpuFence.submitted(this.renderer.getContext());
        this.mobileTickFrames++;
        const finished = performance.now();
        this.mobileFrameWork.push({ at: finished, applyMs: applied - started, renderMs: finished - applied, totalMs: finished - started });
        if (this.mobileFrameWork.length > 240) this.mobileFrameWork.shift();
        if (interval !== undefined) this.mobileFrameBudget.observe(interval, finished - started, this.liveFrameCeiling());
      }
    }
    catch (error) {
      if (!this.modelRuntime) throw error;
      this.recordLifecycle("model-frame-failed", undefined, String(error));
      this.stopLoop();
      this.loadReady = false;
      this.modelOptions.onModelFailure?.(String(error));
      return;
    }
    if (this.macMediaCompatibility && !this.livePerformanceProbe && interval !== undefined) this.liveFrameBudget.observe(interval, performance.now() - started, this.liveFrameCeiling());
    if (!this.stopMacAnimation) this.frameHandle = requestAnimationFrame(this.tick);
  };

  private liveFrameCeiling() {
    // A conservative 30fps submission ceiling for embedded video scenes
    // leaves decoder/compositor headroom; it does not alter playback speed.
    const policy = getMacVisualPolicy();
    const fps = this.mobileMediaCompatibility ? policy?.sceneFps ?? policy?.fps : policy?.fps;
    return Math.min(fps ?? 60, this.videoSurfaces.size > 0 ? 30 : 60);
  }

  private commitMediaFrame() {
    if (this.mediaFramePending) {
      this.mediaFramePending = false;
      this.scriptCore.setMediaSnapshot(this.mediaSnapshot);
    }
  }

  private updateCameraParallax(deltaSeconds: number, absoluteTimeTick: boolean) {
    const read = <T,>(property: RuntimeProperty<T>) => evaluateProperty(property, this.elapsedSeconds, this.userPropertyValues);
    this.cameraParallaxAmount = read(this.cameraParallax.enabled) ? read(this.cameraParallax.amount) : 0;
    if (this.cameraParallaxAmount === 0) {
      this.cameraParallaxOffset.set(0, 0);
      return;
    }
    const strength = this.pointerActive ? this.cameraParallaxAmount * read(this.cameraParallax.mouseInfluence) : 0;
    const x = (this.pointerScreen.x - this.designSize[0] * 0.5) * strength;
    const y = (this.designSize[1] * 0.5 - this.pointerScreen.y) * strength;
    const delay = read(this.cameraParallax.delay);
    if (absoluteTimeTick || delay <= 0) {
      this.cameraParallaxOffset.set(x, y);
      return;
    }
    const blend = -Math.expm1(-Math.max(0, deltaSeconds) / delay);
    this.cameraParallaxOffset.x += (x - this.cameraParallaxOffset.x) * blend;
    this.cameraParallaxOffset.y += (y - this.cameraParallaxOffset.y) * blend;
  }

  private applyLayerParallax(
    position: THREE.Vector3,
    source: { parentId?: string; parallaxDepth?: readonly [number, number] },
    origin: readonly [number, number, number],
  ) {
    // Children inherit their root's displacement, including when they specify their own depth.
    if (!this.cameraParallaxAmount || source.parentId || !source.parallaxDepth) return;
    position.x += sceneLayerParallaxOffset(origin[0], this.designSize[0], source.parallaxDepth[0], this.cameraParallaxAmount, this.cameraParallaxOffset.x);
    position.y += sceneLayerParallaxOffset(origin[1], this.designSize[1], source.parallaxDepth[1], this.cameraParallaxAmount, this.cameraParallaxOffset.y);
  }

  private applyFrame(deltaSeconds = 0, absoluteTimeTick = false) {
    if (this.disposed || !this.loadReady) return;
    this.commitMediaFrame();
    this.mediaTextures?.commitFrame(this.elapsedSeconds);
    if (this.mediaTextures) this.scriptCore.setMediaThumbnailSnapshot(this.mediaTextures.snapshot());
    if (this.evaluatedFrameTime !== this.elapsedSeconds) {
      this.frameDeltaSeconds = Math.max(0, deltaSeconds);
      this.evaluatedFrameTime = this.elapsedSeconds;
    }
    if (this.pointerFrameTime !== this.elapsedSeconds) {
      this.pointerFramePrevious.copy(this.pointerFrameTime === undefined ? this.pointerScreen : this.pointerFrameCurrent);
      this.pointerFrameTime = this.elapsedSeconds;
    }
    this.pointerFrameCurrent.copy(this.pointerScreen);
    this.syncVideoPlayback();
    this.frameSnapshot = createSceneFrameSnapshot({
      runtimeSeconds: this.elapsedSeconds,
      deltaSeconds,
      audioIntensity: this.audioIntensity,
      canvasSize: this.designSize,
      cursorScreenPosition: [this.pointerScreen.x, this.pointerScreen.y],
      cursorWorldPosition: [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z],
      audio: this.audioFrame,
      media: this.mediaSnapshot,
      userProperties: this.userPropertyValues,
    });
    // Keep legacy fields synchronized with the owned values while all runtime
    // consumers are migrated to the frame contract.  This prevents live
    // analyser/media mutation half-way through a render without changing the
    // established rendering semantics in this foundational step.
    this.audioFrame = this.frameSnapshot.audio as SceneAudioFrame;
    this.userPropertyValues = { ...this.frameSnapshot.userProperties };
    this.mediaSnapshot = this.frameSnapshot.media;
    // Camera shake is a projection-space operation in native WPE. Applying it
    // once here moves the body Puppet, every attachment, and ordinary layers
    // coherently without contaminating any authored local/attachment matrix.
    this.updateSceneCameraProjection();
    this.updateCameraParallax(deltaSeconds, absoluteTimeTick);
    this.syncSceneScriptNodeHosts();
    this.scriptCore.advance(
      this.frameSnapshot.runtimeSeconds,
      this.sceneWallClockDate(),
      this.frameSnapshot.audio,
      this.frameSnapshot.audioIntensity,
      this.frameSnapshot.deltaSeconds,
      absoluteTimeTick,
    );
    for (const runtimeGroup of this.groupNodes.values()) {
      const { source } = runtimeGroup;
      const position = evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues);
      const scale = evaluateProperty(source.scale, this.elapsedSeconds, this.userPropertyValues);
      const rotation = evaluateProperty(source.rotation, this.elapsedSeconds, this.userPropertyValues);
      runtimeGroup.root.visible = this.scriptCore.sceneLayerPropertyValue(
        source.id,
        "visible",
        evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      );
      runtimeGroup.root.position.set(position[0], position[1], position[2]);
      this.applyLayerParallax(runtimeGroup.root.position, source, position);
      runtimeGroup.root.scale.set(scale[0], scale[1], scale[2]);
      runtimeGroup.root.rotation.set(...wallpaperSceneEulerRadians(rotation));
      runtimeGroup.root.updateMatrix();
      runtimeGroup.authoredLocalMatrix.copy(runtimeGroup.root.matrix);
    }
    for (const runtimeLight of this.lightNodes.values()) {
      const node = runtimeLight.source;
      const position = evaluateProperty(node.position, this.elapsedSeconds, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, this.elapsedSeconds, this.userPropertyValues);
      const color = evaluateProperty(node.color, this.elapsedSeconds, this.userPropertyValues);
      runtimeLight.root.visible = evaluateProperty(node.visible, this.elapsedSeconds, this.userPropertyValues);
      runtimeLight.root.position.set(position[0], position[1], position[2]);
      runtimeLight.root.rotation.set(...wallpaperSceneEulerRadians(rotation));
      runtimeLight.light.color.setRGB(color[0], color[1], color[2]);
      runtimeLight.light.intensity = Math.max(0, evaluateProperty(node.intensity, this.elapsedSeconds, this.userPropertyValues));
      if (runtimeLight.light instanceof THREE.PointLight && node.radius) runtimeLight.light.distance = Math.max(0, evaluateProperty(node.radius, this.elapsedSeconds, this.userPropertyValues));
    }
    for (const runtimeNode of this.generatedNodes.values()) {
      const node = runtimeNode.source;
      applyEffectScriptBindings(node, this.elapsedSeconds, this.userPropertyValues);
      const position = evaluateProperty(node.position, this.elapsedSeconds, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, this.elapsedSeconds, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, this.elapsedSeconds, this.userPropertyValues);
      const color = evaluateProperty(node.color, this.elapsedSeconds, this.userPropertyValues);
      const brightness = Math.max(0, evaluateProperty(node.brightness, this.elapsedSeconds, this.userPropertyValues));
      const opacity = THREE.MathUtils.clamp(evaluateProperty(node.opacity, this.elapsedSeconds, this.userPropertyValues), 0, 1);
      const nodeVisible = this.scriptCore.sceneLayerPropertyValue(
        node.id,
        "visible",
        evaluateProperty(node.visible, this.elapsedSeconds, this.userPropertyValues),
      );
      // A scene-composite LUT has no independent visual layer: disabling it
      // means preserving the already accumulated SceneColor.  The graph
      // achieves that through its trailing select; legacy achieves the same
      // contract by leaving this capture mesh out of the composition pass.
      const lutPass = node.kind === "scene-composite" ? this.legacyLutPassByNode.get(node.id) : undefined;
      const lutVisible = legacySceneCompositeLutVisible(lutPass, this.elapsedSeconds, this.userPropertyValues);
      runtimeNode.root.visible = nodeVisible && lutVisible;
      runtimeNode.root.position.set(position[0], position[1], position[2]);
      this.applyLayerParallax(runtimeNode.root.position, node, position);
      runtimeNode.root.scale.set(scale[0], scale[1], scale[2]);
      runtimeNode.root.rotation.set(...wallpaperSceneEulerRadians(rotation));
      if (node.kind === "scene-composite" && node.parentId) updateCompositeTransform(runtimeNode.root, node.capture);
      if (runtimeNode.mesh.material instanceof THREE.MeshBasicMaterial) {
        runtimeNode.mesh.material.color.setRGB(color[0] * brightness, color[1] * brightness, color[2] * brightness);
        runtimeNode.mesh.material.opacity = opacity;
      } else {
        runtimeNode.mesh.material.uniforms.uTint.value.setRGB(color[0] * brightness, color[1] * brightness, color[2] * brightness);
        runtimeNode.mesh.material.uniforms.uOpacity.value = opacity;
        if (runtimeNode.mesh.material.uniforms.uTime) runtimeNode.mesh.material.uniforms.uTime.value = this.elapsedSeconds;
      }
    }
    for (const runtimeNode of this.nodes.values()) {
      const node = runtimeNode.source;
      if (runtimeNode.mesh instanceof THREE.InstancedMesh && node.audioBarInstances) {
        updateAudioBarInstanceMatrices(
          runtimeNode.mesh,
          node.audioBarInstances,
          this.frameSnapshot.audio,
          this.elapsedSeconds,
          this.userPropertyValues,
        );
      }
      if (node.spineBatch) {
        const position = runtimeNode.mesh.geometry.getAttribute("position");
        node.spineBatch.update(this.elapsedSeconds, position.array as Float32Array);
        position.needsUpdate = true;
      }
      if (runtimeNode.puppet) {
        updateRuntimePuppet(
          runtimeNode.puppet,
          deltaSeconds,
          this.elapsedSeconds,
          this.userPropertyValues,
          this.puppetPlaybackMode === "atlas-only",
        );
      }
      applyEffectScriptBindings(node, this.elapsedSeconds, this.userPropertyValues);
      if (runtimeNode.dynamicText && node.rasterText?.dynamicBinding) {
        const now = this.sceneWallClockMilliseconds();
        const binding = node.rasterText.dynamicBinding;
        let frameRate: number | undefined;
        if (binding.kind === "frame-rate") {
          const state = runtimeNode.dynamicText;
          if (!state.frameSample || now < state.frameSample.start || now > state.nextCheckAt + 1000) {
            state.frameSample = { start: now, frames: 0 };
            state.nextCheckAt = now + binding.refreshMs;
          } else if (deltaSeconds > 0) state.frameSample.frames++;
          if (now >= state.nextCheckAt) {
            frameRate = state.frameSample.frames * 1000 / Math.max(1, now - state.frameSample.start);
            state.frameSample = { start: now, frames: 0 };
          }
        }
        if (now >= runtimeNode.dynamicText.nextCheckAt) {
          const value = evaluateDynamicText(binding, new Date(now), { media: this.mediaSnapshot, frameRate });
          if (value !== runtimeNode.dynamicText.lastValue) {
            const canvas = runtimeNode.texture.image;
            if (canvas instanceof HTMLCanvasElement) {
              drawRasterTextCanvas(node, canvas, value, sceneTextRasterStyle(node, this.elapsedSeconds, this.userPropertyValues), {
                textBuffer: Boolean(runtimeNode.texture.userData.sceneTextBuffer),
                fontFamily: runtimeNode.texture.userData.sceneTextFont?.family,
              });
              runtimeNode.texture.needsUpdate = true;
              runtimeNode.dynamicText.lastValue = value;
            }
          }
          runtimeNode.dynamicText.nextCheckAt = now + (binding.kind === "frame-rate" ? binding.refreshMs : Math.min(1_000, binding.refreshMs));
        }
      }
      if (runtimeNode.scriptText) {
        const value = evaluateProperty(runtimeNode.scriptText.property, this.elapsedSeconds, this.userPropertyValues);
        if (value !== runtimeNode.scriptText.lastValue) {
          const canvas = runtimeNode.texture.image;
          if (canvas instanceof HTMLCanvasElement) {
              drawRasterTextCanvas(node, canvas, value, sceneTextRasterStyle(node, this.elapsedSeconds, this.userPropertyValues), {
                textBuffer: Boolean(runtimeNode.texture.userData.sceneTextBuffer),
                fontFamily: runtimeNode.texture.userData.sceneTextFont?.family,
              });
            runtimeNode.texture.needsUpdate = true;
            runtimeNode.scriptText.lastValue = value;
          }
        }
      }
      const position = evaluateProperty(node.position, this.elapsedSeconds, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, this.elapsedSeconds, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, this.elapsedSeconds, this.userPropertyValues);
      let offsetX = 0;
      let offsetY = 0;
      let scaleMultiplier = 1;
      let rotationOffsetZ = 0;
      let effectBrightness = 1;
      if (runtimeNode.audioPrimary) {
        scaleMultiplier *= 1 + this.audioIntensity * (this.audioFrame.bass * 0.008 + this.audioFrame.beat * 0.006);
      }
      for (const effect of node.effects) {
        // A mapped shake is a local texture-space pass.  Applying the old
        // root-transform approximation as well moves the entire cropped
        // layer twice: once in design space and once in the pass target.  It
        // is especially visible on facial decal layers whose source atlas
        // contains several small, disconnected fragments.  Retain the root
        // fallback only when this runtime has no mapped shake pass.
        if (effect.kind === "shake" && shouldApplyRootShake(runtimeNode.shakeMaterials.length)) {
          const audioStrength = 0.55 + this.audioIntensity * (this.audioFrame.energy * 0.8 + this.audioFrame.beat * 0.35);
          const amplitude = Math.min(node.size[0], node.size[1]) * Math.min(effect.strength, 2) * 0.01 * audioStrength;
          const phase = this.elapsedSeconds * effect.speed * Math.PI * 2 + hashPhase(node.id);
          offsetX += Math.sin(phase * 1.73) * amplitude;
          offsetY += Math.cos(phase * 2.17) * amplitude;
        } else if (effect.kind === "sway") {
          const phase = this.elapsedSeconds * Math.min(effect.speed, 12) * Math.PI * 0.2 + hashPhase(node.id);
          const audioAmount = 0.65 + this.audioIntensity * (this.audioFrame.mid * 0.55 + this.audioFrame.highMid * 0.25);
          rotationOffsetZ += Math.sin(phase) * Math.min(effect.amount, 1) * 1.5 * audioAmount;
        } else if (effect.kind === "luminance") {
          const phase = this.elapsedSeconds * Math.min(effect.speed, 8) * Math.PI * 2 + hashPhase(node.id);
          const audioAmount = 0.6 + this.audioIntensity * (this.audioFrame.highMid * 0.55 + this.audioFrame.beat * 0.35);
          effectBrightness *= 1 + Math.sin(phase) * Math.min(effect.amount, 0.25) * audioAmount;
        }
      }
      runtimeNode.root.visible = !this.suppressImageLayers && this.scriptCore.sceneLayerPropertyValue(
        node.id,
        "visible",
        evaluateProperty(node.visible, this.elapsedSeconds, this.userPropertyValues),
      );
      if (node.mediaCard && runtimeNode.root.visible) {
        const media = this.mediaSnapshot;
        const binding = node.rasterText?.dynamicBinding;
        let show = media.playing && Boolean(media.title.trim());
        if (node.mediaCard === "cover" || node.mediaCard === "sleeve") {
          show &&= Boolean(this.mediaTextures?.snapshot().hasThumbnail) === (node.mediaCard === "cover");
        } else if (binding?.kind === "media-field") {
          const label = media[binding.field];
          show &&= Boolean(label) && /[^\x00-\x7f]/.test(label) === (node.mediaCard === "cjk");
        } else if (node.mediaCard === "progress") show &&= media.durationSeconds > 0;
        runtimeNode.root.visible = show;
      }
      const anchorPlacement = imageAnchorPlacement(node, node.size, this.macMediaCompatibility);
      const anchorOffset = anchorPlacement.rootOffset;
      runtimeNode.root.position.set(position[0] + anchorOffset[0] + offsetX, position[1] + anchorOffset[1] + offsetY, position[2]);
      this.applyLayerParallax(runtimeNode.root.position, node, position);
      runtimeNode.root.scale.set(scale[0] * scaleMultiplier, scale[1] * scaleMultiplier, scale[2]);
      const authoredRotation = wallpaperSceneEulerRadians(rotation);
      runtimeNode.root.rotation.set(
        authoredRotation[0],
        authoredRotation[1],
        authoredRotation[2] + THREE.MathUtils.degToRad(rotationOffsetZ),
      );
      runtimeNode.root.updateMatrix();
      runtimeNode.authoredLocalMatrix.copy(runtimeNode.root.matrix);
      const color = evaluateProperty(node.color, this.elapsedSeconds, this.userPropertyValues);
      const audioBrightness = runtimeNode.audioPrimary ? 1 + this.audioIntensity * (this.audioFrame.energy * 0.08 + this.audioFrame.beat * 0.025) : 1;
      const brightness = Math.max(0, evaluateProperty(node.brightness, this.elapsedSeconds, this.userPropertyValues)) * audioBrightness * effectBrightness;
      const additiveAudio = node.blendMode === "additive" ? 1 + this.audioIntensity * (-0.28 + this.audioFrame.highMid * 0.28 + this.audioFrame.beat * 0.12) : 1;
      const opacity = THREE.MathUtils.clamp(evaluateProperty(node.opacity, this.elapsedSeconds, this.userPropertyValues) * additiveAudio, 0, 1);
      for (const shakeMaterial of runtimeNode.shakeMaterials) shakeMaterial.uniforms.uTime.value = this.elapsedSeconds;
      for (const glitterMaterial of runtimeNode.glitterMaterials) glitterMaterial.uniforms.uTime.value = this.elapsedSeconds;
      for (const godRaysMaterial of runtimeNode.godRaysMaterials) {
        if (godRaysMaterial.uniforms.uTime) godRaysMaterial.uniforms.uTime.value = this.elapsedSeconds;
      }
      for (const { material: opacityMaterial, effect } of runtimeNode.opacityMaterials) {
        opacityMaterial.uniforms.uAlpha.value = effect.alpha;
      }
      for (const { material: fisheyeMaterial, effect } of runtimeNode.fisheyeMaterials) {
        fisheyeMaterial.uniforms.uDistortion.value = effect.distortion;
      }
      const firstEffect = runtimeNode.irisEffects[0];
      const firstOffset = firstEffect ? evaluateIrisOffset(firstEffect, this.elapsedSeconds) : [0, 0];
      const secondEffect = runtimeNode.irisEffects[1];
      const secondOffset = secondEffect ? evaluateIrisOffset(secondEffect, this.elapsedSeconds) : [0, 0];
      for (const animationMaterial of runtimeNode.animationMaterials) {
        // Not every animated material carries tint/opacity uniforms (spin,
        // fisheye, perspective and refraction only take uTime + their own
        // motion uniforms). Guard the shared update instead of crashing the
        // whole frame on the first tint-less material.
        const tintUniform = animationMaterial.uniforms.uTint?.value as THREE.Color | undefined;
        tintUniform?.setRGB(
          runtimeNode.colorPasses.length > 0 ? 1 : color[0] * brightness,
          runtimeNode.colorPasses.length > 0 ? 1 : color[1] * brightness,
          runtimeNode.colorPasses.length > 0 ? 1 : color[2] * brightness,
        );
        if (animationMaterial.uniforms.uOpacity) animationMaterial.uniforms.uOpacity.value = runtimeNode.colorPasses.length > 0 ? 1 : opacity;
        animationMaterial.uniforms.uTime.value = this.elapsedSeconds;
        const irisOffset0 = animationMaterial.uniforms.uIrisOffset0?.value as THREE.Vector2 | undefined;
        const irisOffset1 = animationMaterial.uniforms.uIrisOffset1?.value as THREE.Vector2 | undefined;
        irisOffset0?.set(firstOffset[0], firstOffset[1]);
        irisOffset1?.set(secondOffset[0], secondOffset[1]);
        for (let index = 0; index < Math.min(layerWaterWaveCapacity, runtimeNode.waterWaveEffects.length); index += 1) {
          const wave = runtimeNode.waterWaveEffects[index];
          const motion = animationMaterial.uniforms[`uWaveMotion${index}`]?.value as THREE.Vector4 | undefined;
          const shape = animationMaterial.uniforms[`uWaveShape${index}`]?.value as THREE.Vector2 | undefined;
          motion?.set(-Math.sin(wave.direction), Math.cos(wave.direction), wave.speed, wave.scale);
          shape?.set(wave.exponent, wave.strength);
        }
      }
      if (runtimeNode.waterFlowMaterial) runtimeNode.waterFlowMaterial.uniforms.uTime.value = this.elapsedSeconds;
      const rasterTextBakesStyle = node.rasterText !== undefined;
      if (runtimeNode.mesh.material instanceof THREE.MeshBasicMaterial) {
        runtimeNode.mesh.material.color.setRGB(
          rasterTextBakesStyle ? 1 : color[0] * brightness,
          rasterTextBakesStyle ? 1 : color[1] * brightness,
          rasterTextBakesStyle ? 1 : color[2] * brightness,
        );
        runtimeNode.mesh.material.opacity = rasterTextBakesStyle ? 1 : opacity;
      } else if (runtimeNode.mesh.material.userData.sceneBaseMaterial === true) {
        runtimeNode.mesh.material.uniforms.uTint.value.setRGB(
          rasterTextBakesStyle ? 1 : color[0] * brightness,
          rasterTextBakesStyle ? 1 : color[1] * brightness,
          rasterTextBakesStyle ? 1 : color[2] * brightness,
        );
        runtimeNode.mesh.material.uniforms.uOpacity.value = rasterTextBakesStyle ? 1 : opacity;
        updateGenericImageLightingUniforms(
          runtimeNode.mesh.material,
          this.lightInputSnapshot,
          this.ambientColor,
          runtimeNode.mesh.getWorldPosition(new THREE.Vector3()).toArray(),
        );
      }
      let frameOffsetX = 0;
      let frameOffsetY = 0;
      let frameRepeatX = 1;
      let frameRepeatY = 1;
      const textureSequence = node.sequence ?? node.puppetSequence;
      if (textureSequence) {
        const selected = node.puppetSequence
          // The predicate proves `source.puppetSequence`; the helper returns
          // undefined only when that same field is absent.
          ? this.sampleRuntimePuppetAtlas(runtimeNode)!
          : evaluateSpriteSequenceFrame(textureSequence, this.elapsedSeconds);
        if (selected.frame && textureSequence.textureSize) {
          const [textureWidth, textureHeight] = textureSequence.textureSize;
          if (node.puppetSequence) {
            const uv = puppetAtlasFrameUv(selected.frame, textureSequence.textureSize);
            [frameRepeatX, frameRepeatY] = uv.repeat;
            [frameOffsetX, frameOffsetY] = uv.offset;
          } else {
            // Screen-aligned image sequences retain Three's normal flipped
            // image convention. Puppet TEXS uses its own top-origin helper.
            frameRepeatX = selected.frame.width / textureWidth;
            frameRepeatY = selected.frame.height / textureHeight;
            frameOffsetX = selected.frame.x / textureWidth;
            frameOffsetY = 1 - (selected.frame.y + selected.frame.height) / textureHeight;
          }
        } else {
          const column = selected.index % textureSequence.columns;
          const row = Math.floor(selected.index / textureSequence.columns);
          frameRepeatX = 1 / textureSequence.columns;
          frameRepeatY = 1 / textureSequence.rows;
          frameOffsetX = column / textureSequence.columns;
          frameOffsetY = 1 - (row + 1) / textureSequence.rows;
        }
      }
      const sourceUv = composeSceneTextureUv(
        { repeat: [frameRepeatX, frameRepeatY], offset: [frameOffsetX, frameOffsetY] },
        runtimeNode.sourceWindowUv,
      );
      // A scroll effect has two deliberately separate implementations while
      // the dual backend migration is active.  The legacy node pipeline
      // applies it through Three's texture transform; the resource-graph
      // backend executes the authored WPE scroll pass.  Applying both makes
      // the WPE result get sampled a second time with the same offset, which
      // is especially visible on cropped/static mesh layers and is not a
      // valid Scene pass contract.
      //
      // Keep sequence framing on the texture in both backends.  It selects
      // the source cell before an effect pass; only the time-varying scroll
      // offset belongs exclusively to the legacy shortcut.
      const textureUv = sceneTextureUvForBackend(
        sourceUv,
        runtimeNode.scrollEffect,
        this.renderBackendId,
        this.elapsedSeconds,
        this.userPropertyValues,
      );
      runtimeNode.texture.repeat.set(...textureUv.repeat);
      runtimeNode.texture.offset.set(...textureUv.offset);
      if (runtimeNode.mesh.material instanceof THREE.ShaderMaterial && runtimeNode.mesh.material.userData.sceneBaseMaterial === true) {
        const uvRepeat = runtimeNode.mesh.material.uniforms.uUvRepeat?.value as THREE.Vector2 | undefined;
        const uvOffset = runtimeNode.mesh.material.uniforms.uUvOffset?.value as THREE.Vector2 | undefined;
        if (runtimeNode.mesh.material.userData.sceneEffectInputMaterialized === true) {
          // The source window was already resolved before the first Effect.
          // The terminal mesh samples that logical FBO exactly once.
          uvRepeat?.set(1, 1);
          uvOffset?.set(0, 0);
        } else {
          uvRepeat?.copy(runtimeNode.texture.repeat);
          uvOffset?.copy(runtimeNode.texture.offset);
        }
      }
      for (const animationMaterial of runtimeNode.animationMaterials) {
        animationMaterial.uniforms.uUvRepeat?.value.set(runtimeNode.texture.repeat.x, runtimeNode.texture.repeat.y);
        animationMaterial.uniforms.uUvOffset?.value.set(runtimeNode.texture.offset.x, runtimeNode.texture.offset.y);
      }
      if (runtimeNode.animatedImage) runtimeNode.texture.needsUpdate = true;
    }
    this.applyPuppetAttachments();
    for (const runtimeParticle of this.particleNodes.values()) {
      runtimeParticle.points.visible = this.scriptCore.sceneLayerPropertyValue(
        runtimeParticle.source.id,
        "visible",
        evaluateProperty(runtimeParticle.source.visible, this.elapsedSeconds, this.userPropertyValues),
      );
      const position = evaluateProperty(runtimeParticle.source.position, this.elapsedSeconds, this.userPropertyValues);
      const scale = evaluateProperty(runtimeParticle.source.scale, this.elapsedSeconds, this.userPropertyValues);
      const rotation = evaluateProperty(runtimeParticle.source.rotation, this.elapsedSeconds, this.userPropertyValues);
      runtimeParticle.points.position.set(position[0], position[1], position[2]);
      this.applyLayerParallax(runtimeParticle.points.position, runtimeParticle.source, position);
      runtimeParticle.points.scale.set(scale[0], scale[1], scale[2]);
      runtimeParticle.points.rotation.set(...wallpaperSceneEulerRadians(rotation));
      if (runtimeParticle.source.preset.orientation?.worldSpace && !runtimeParticle.source.preset.worldSpace) {
        runtimeParticle.points.updateWorldMatrix(true, false);
        const basis = particleOrientationBasis(runtimeParticle.source.preset.orientation, runtimeParticle.points.matrixWorld.clone().invert());
        for (const [name, value] of [["uOrientationRight", basis.right], ["uOrientationUp", basis.up], ["uOrientationForward", basis.forward]] as const) {
          runtimeParticle.points.material.uniforms[name]!.value.set(...value);
        }
      }
      if (runtimeParticle.initialBurstPending && (runtimeParticle.source.spawnMode === "independent" || runtimeParticle.follow)
        && runtimeParticle.source.preset.instantaneous > 0) {
        // Every independent instantaneous burst exists on the first draw.
        // Use zero elapsed time so the first fixed step still ages it once.
        this.updateParticles(0, runtimeParticle);
      }
    }
    if (deltaSeconds > 0) this.advanceParticleSimulation(deltaSeconds);
  }

  /** Fixed step prevents capture cadence from changing spawn/respawn order.
   * Keep catch-up bounded so a tab returning after a long suspension cannot
   * monopolise the renderer for minutes. */
  private advanceParticleSimulation(deltaSeconds: number) {
    const stepSeconds = 1 / 60;
    const maxSteps = 600; // ten seconds of deterministic catch-up per frame
    this.particleSimulationRemainderSeconds += Math.min(Math.max(0, deltaSeconds), 10);
    const steps = Math.min(maxSteps, Math.floor(this.particleSimulationRemainderSeconds / stepSeconds + 1e-8));
    for (let index = 0; index < steps; index += 1) this.updateParticles(stepSeconds);
    this.particleSimulationRemainderSeconds = Math.max(0, this.particleSimulationRemainderSeconds - steps * stepSeconds);
  }

  /**
   * Scene attachment is a Puppet-format relation, not a layer-name rule. An
   * MDAT entry identifies a parent bone and a local anchor matrix; an attached
   * child retains its complete editor-authored local transform below that
   * animated anchor. This lets independently decoded Puppet meshes (hair,
   * props, limbs) follow the same skeleton without discarding their pivot or
   * origin.
   */
  private applyPuppetAttachments() {
    const mdatMatrix = new THREE.Matrix4();
    const applyAttachment = (child: {
      source: Pick<ImageNodeIR | GroupNodeIR, "parentId" | "puppetAttachment">;
      root: THREE.Object3D;
      authoredLocalMatrix: THREE.Matrix4;
    }) => {
      const attachmentName = child.source.puppetAttachment;
      if (!attachmentName || !child.source.parentId) return;
      const parent = this.nodes.get(child.source.parentId);
      const parentPuppet = parent?.puppet;
      if (!parentPuppet) return;
      const attachment = parentPuppet.model.attachments.find((candidate) => candidate.name === attachmentName);
      if (!attachment) return;
      // Never derive the child input from its currently attached root: that
      // matrix already contains last frame's MDAT anchor.  Preserve the
      // authored matrix separately for images and transform-only groups, so
      // an attachment cannot be applied twice when a parent is also attached.
      // The exact local-space contract is:
      //   Mchild = MboneWorldPose * MmdatBoneLocal * MchildAuthored
      // The Puppet node's Scene matrix is deliberately absent here because
      // `child.root` is already parented below that node in the Three scene.
      const attachedLocal = resolvePuppetAttachmentLocal(
        parentPuppet.worldPoseMatrices[attachment.boneIndex],
        mdatMatrix.fromArray(attachment.matrix),
        child.authoredLocalMatrix,
      );
      attachedLocal.decompose(child.root.position, child.root.quaternion, child.root.scale);
      // `decompose` updates vector/quaternion fields only.  Render and trace
      // must observe this frame's attachment matrix now, not wait for Three's
      // next implicit matrix-auto-update during a different backend pass.
      child.root.updateMatrix();
      child.root.matrixWorldNeedsUpdate = true;
    };
    // Transform-only groups can be Puppet attachments too.  Apply them before
    // image children so eyes, facial details and accessories inherit the
    // correct animated bone through their ordinary parent hierarchy.
    for (const child of this.groupNodes.values()) applyAttachment(child);
    for (const child of this.nodes.values()) applyAttachment(child);
  }

  private createColorPassTarget(sourceWidth: number, sourceHeight: number) {
    const [width, height] = legacyColorPassTargetSize(
      sourceWidth,
      sourceHeight,
      this.renderer.capabilities.maxTextureSize,
      this.width,
      this.height,
    );
    const pixels = width * height;
    const maximumColorPassPixels = SCENE_LEGACY_MAX_PIXELS;
    if (!Number.isSafeInteger(pixels) || pixels <= 0 || this.colorPassPixels + pixels > maximumColorPassPixels) {
      throw new Error(`颜色 Pass 超过 ${maximumColorPassPixels} 像素的全场上限。`);
    }
    const target = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    target.texture.name = `scene-color-pass-${this.renderTargets.size}`;
    this.renderTargets.add(target);
    this.colorPassPixels += pixels;
    this.colorPassSourceSizes.set(target, [sourceWidth, sourceHeight]);
    return target;
  }

  private resizeColorPassTargets(highResolution: boolean, maximumDimension: number) {
    const targets = [...this.colorPassSourceSizes.keys()];
    const ratio = highResolution ? this.renderer.getPixelRatio() : 1;
    const sizes = fitSceneLegacyTargets(targets.map(target => {
      const [width, height] = this.colorPassSourceSizes.get(target)!;
      return legacyColorPassTargetSize(width, height, maximumDimension,
        this.width * ratio, this.height * ratio, highResolution);
    }));
    // Shrink before growing, so toggling does not temporarily retain both
    // sets of high-resolution compatibility buffers on the GPU.
    const changes = targets.map((target, index) => ({ target, size: sizes[index] }))
      .sort((a, b) => (a.size[0] * a.size[1] - a.target.width * a.target.height)
        - (b.size[0] * b.size[1] - b.target.width * b.target.height));
    for (const { target, size } of changes) target.setSize(...size);
    this.colorPassPixels = sizes.reduce((total, [w, h]) => total + w * h, 0);
  }

  private createMaskAtlas(masks: THREE.Texture[]) {
    if (masks.length === 0 || masks.length > 4) throw new Error("遮罩打包 Pass 仅接受 1 至 4 张纹理。");
    const dimensions = masks.map((mask) => mask.image as { width?: number; height?: number } | undefined);
    const maxTextureSize = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    const width = Math.min(maxTextureSize, Math.max(1, ...dimensions.map((image) => image?.width ?? 1)));
    const height = Math.min(maxTextureSize, Math.max(1, ...dimensions.map((image) => image?.height ?? 1)));
    const pixels = width * height;
    const maximumAtlasPixels = 16_777_216;
    if (!Number.isSafeInteger(pixels) || pixels <= 0 || this.atlasPixels + pixels > maximumAtlasPixels) {
      throw new Error(`遮罩图集超过 ${maximumAtlasPixels} 像素的全场上限。`);
    }
    const fallback = masks[0];
    const target = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    target.texture.name = `scene-mask-atlas-${this.renderTargets.size}`;
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uMask0: { value: masks[0] ?? fallback },
        uMask1: { value: masks[1] ?? fallback },
        uMask2: { value: masks[2] ?? fallback },
        uMask3: { value: masks[3] ?? fallback },
        uMaskCount: { value: masks.length },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMask0;
        uniform sampler2D uMask1;
        uniform sampler2D uMask2;
        uniform sampler2D uMask3;
        uniform float uMaskCount;
        varying vec2 vUv;
        void main() {
          float r = texture2D(uMask0, vUv).r;
          float g = uMaskCount > 1.5 ? texture2D(uMask1, vUv).r : 0.0;
          float b = uMaskCount > 2.5 ? texture2D(uMask2, vUv).r : 0.0;
          float a = uMaskCount > 3.5 ? texture2D(uMask3, vUv).r : 0.0;
          gl_FragColor = vec4(r, g, b, a);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const geometry = new THREE.PlaneGeometry(2, 2);
    const atlasScene = new THREE.Scene();
    atlasScene.add(new THREE.Mesh(geometry, material));
    const atlasCamera = new THREE.Camera();
    const previousTarget = this.renderer.getRenderTarget();
    const previousAutoClear = this.renderer.autoClear;
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    try {
      this.renderer.autoClear = true;
      this.renderer.setRenderTarget(target);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear(true, false, false);
      this.renderer.render(atlasScene, atlasCamera);
    } catch (error) {
      target.dispose();
      throw error;
    } finally {
      this.renderer.setRenderTarget(previousTarget);
      this.renderer.autoClear = previousAutoClear;
      this.renderer.setClearColor(previousClearColor, previousClearAlpha);
      geometry.dispose();
      material.dispose();
    }
    this.renderTargets.add(target);
    this.atlasPixels += pixels;
    return target;
  }

  private createParticleNode(
    source: ParticleNodeIR,
    spriteTexture?: THREE.Texture,
    normalTexture?: THREE.Texture,
    spriteIsAlphaMask = false,
    spriteGreenTexture?: THREE.Texture,
    spriteIsRg = false,
    refract = false,
    normalGreenTexture?: THREE.Texture,
    normalIsRg = false,
    normalIsCompressed = false,
  ): RuntimeParticleNode {
    const count = source.preset.maxCount;
    const positions = new Float32Array(count * 3);
    const basePositions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const baseColors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const alphas = new Float32Array(count);
    const ages = new Float32Array(count);
    const lifetimes = new Float32Array(count);
    const turbulenceSpeeds = new Float32Array(count);
    const operatorTurbulenceSpeeds = new Float32Array(count);
    const operatorTurbulencePhases = new Float32Array(count);
    const baseSizes = new Float32Array(count);
    const rotations = new Float32Array(count);
    const tilts = new Float32Array(count * 2);
    const tiltVelocities = new Float32Array(count * 2);
    const angularVelocities = new Float32Array(count);
    const baseAlphas = new Float32Array(count);
    const frameSeeds = new Float32Array(count);
    const frames = new Float32Array(count);
    const stretches = new Float32Array(count);
    const followParentIndices = new Int32Array(count);
    followParentIndices.fill(-1);
    const followParentPositions = new Float32Array(count * 3);
    const geometry = new THREE.InstancedBufferGeometry();
    // Dense sphere clouds can share a trajectory across several independent
    // birth positions. Keep one simulation slot and one draw call. The quad's
    // unused local Z selects the sample, never a depth in scene coordinates.
    const samples = refract ? 1 : particleTrailSamples(source);
    const trailOffsets: THREE.InstancedBufferAttribute[] = [];
    const vertices: number[] = [], uvs: number[] = [], indices: number[] = [];
    for (let i = 0; i < samples; i++) {
      vertices.push(-0.5, -0.5, i, 0.5, -0.5, i, 0.5, 0.5, i, -0.5, 0.5, i);
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
      const first = i * 4;
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
      if (i === 0) continue;
      const offset = new THREE.InstancedBufferAttribute(new Float32Array(count * 3), 3);
      geometry.setAttribute(`trailOffset${i}`, offset);
      trailOffsets.push(offset);
    }
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    let trail: RuntimeParticleNode["trail"];
    if (source.preset.renderer.kind === "rope-trail") {
      const ribbonPositions: number[] = [], ribbonUvs: number[] = [], ribbonIndices: number[] = [];
      for (let segment = 0; segment <= PARTICLE_TRAIL_SEGMENTS; segment++) {
        const t = segment / PARTICLE_TRAIL_SEGMENTS;
        ribbonPositions.push(t, -0.5, 0, t, 0.5, 0);
        ribbonUvs.push(t, 0, t, 1);
        if (segment < PARTICLE_TRAIL_SEGMENTS) {
          const first = segment * 2;
          ribbonIndices.push(first, first + 2, first + 1, first + 1, first + 2, first + 3);
        }
      }
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(ribbonPositions, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(ribbonUvs, 2));
      geometry.setIndex(ribbonIndices);
      const pixels = new Float32Array(count * (PARTICLE_TRAIL_SEGMENTS + 1) * 4);
      const texture = new THREE.DataTexture(pixels, PARTICLE_TRAIL_SEGMENTS + 1, count, THREE.RGBAFormat, THREE.FloatType);
      texture.minFilter = texture.magFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      this.textures.add(texture);
      trail = { samples: Array.from({ length: count }, () => []), pixels, texture };
    }
    geometry.setAttribute("particleIndex", new THREE.InstancedBufferAttribute(Float32Array.from({ length: count }, (_, index) => index), 1));
    geometry.setAttribute("particlePosition", new THREE.InstancedBufferAttribute(positions, 3));
    geometry.setAttribute("particleVelocity", new THREE.InstancedBufferAttribute(velocities, 3));
    geometry.setAttribute("particleColor", new THREE.InstancedBufferAttribute(colors, 3));
    geometry.setAttribute("particleSize", new THREE.InstancedBufferAttribute(sizes, 1));
    geometry.setAttribute("particleAlpha", new THREE.InstancedBufferAttribute(alphas, 1));
    geometry.setAttribute("particleRotation", new THREE.InstancedBufferAttribute(rotations, 1));
    geometry.setAttribute("particleTilt", new THREE.InstancedBufferAttribute(tilts, 2));
    geometry.setAttribute("particleFrame", new THREE.InstancedBufferAttribute(frames, 1));
    geometry.setAttribute("particleStretch", new THREE.InstancedBufferAttribute(stretches, 1));
    geometry.instanceCount = 0;
    const materialOverbrightValue = Number(source.material?.constants.ui_editor_properties_overbright ?? 1);
    const materialOverbright = Number.isFinite(materialOverbrightValue) ? Math.max(0, materialOverbrightValue) : 1;
    const spriteImage = spriteTexture?.image as { width?: number; height?: number } | undefined;
    const [cellWidth, cellHeight] = source.sequence?.cellUv
      ?? [1 / (source.sequence?.columns ?? 1), 1 / (source.sequence?.rows ?? 1)];
    const textureRatio = (spriteImage?.height ?? 1) * cellHeight / ((spriteImage?.width ?? 1) * cellWidth);
    const basis = particleOrientationBasis(source.preset.orientation);
    const projectionSettings = this.particlePerspective ?? { fov: 50, near: 0.01, far: 10000, distance: 1000 };
    const trailMode = source.preset.renderer.kind !== "sprite" || source.fallbackShape === "soft-trail";
    const cutout = particleCutoutParameters(source.material);
    const displayEmission = !refract && (source.blendMode === "translucent" || source.blendMode === "additive"
      || source.preset.persistentPerspectiveBurst || !!cutout);
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uViewportScale: { value: this.height / this.designSize[1] * this.renderer.getPixelRatio() },
        uParticlePerspective: { value: source.preset.perspectiveRendering ? 1 : 0 },
        // Native probes with sprite, trail, world-space and perspective
        // renderers all produce a 64-unit quad for a 128-unit size.
        uParticleQuadScale: { value: 0.5 },
        uParticleViewProjection: { value: particlePerspectiveViewProjection(this.designSize, projectionSettings) },
        uParticleProjectionSettings: { value: projectionSettings },
        uParticleEye: { value: new THREE.Vector3(this.designSize[0] / 2, this.designSize[1] / 2, projectionSettings.distance) },
        uParticleModelInverse: { value: new THREE.Matrix4() },
        uBrightness: { value: materialOverbright },
        uCutout: { value: new THREE.Vector3(...(cutout ?? [0, 1, 1])) },
        uMap: { value: spriteTexture ?? null },
        uMapG: { value: spriteGreenTexture ?? null },
        uUseMap: { value: spriteTexture ? 1 : 0 },
        uSolidPrimitive: { value: source.fallbackShape === "solid-square" ? 1 : 0 },
        uMapIsAlphaMask: { value: spriteIsAlphaMask ? 1 : 0 },
        uMapFormat: { value: spriteIsRg ? 2 : spriteIsAlphaMask ? 1 : 0 },
        uNormalMap: { value: normalTexture ?? null },
        uUseRefraction: { value: refract ? 1 : 0 },
        uUseNormal: { value: normalTexture ? 1 : 0 },
        uNormalMapG: { value: normalGreenTexture ?? null },
        uNormalFormat: { value: normalIsRg ? 1 : 0 },
        uNormalXBias: { value: normalIsCompressed ? 0.965 : 1 },
        uTextureRatio: { value: Number.isFinite(textureRatio) && textureRatio > 0 ? textureRatio : 1 },
        uOrientationRight: { value: new THREE.Vector3(...basis.right) },
        uOrientationUp: { value: new THREE.Vector3(...basis.up) },
        uOrientationForward: { value: new THREE.Vector3(...basis.forward) },
        uSceneColor: { value: null },
        uViewport: { value: new THREE.Vector2(1, 1) },
        uRefractAmount: { value: THREE.MathUtils.clamp(Number(source.material?.constants.ui_editor_properties_refract_amount ?? 0.05), -4, 4) },
        // Legacy draws directly into the viewport. The resource graph instead
        // draws a full design canvas and converts screen UV offsets at draw.
        uRefractionUvScale: { value: new THREE.Vector2(1, 1) },
        uAtlasGrid: { value: new THREE.Vector2(source.sequence?.columns ?? 1, source.sequence?.rows ?? 1) },
        uParticleCellUv: { value: new THREE.Vector2(cellWidth, cellHeight) },
        uFrameCount: { value: source.sequence?.frameCount ?? 1 },
        uFrameBlend: { value: source.sequence?.mode === "sequence" && source.frameBlending !== false ? 1 : 0 },
        // A missing, recognised global lightning mask is represented by the
        // same bounded primitive as a SpriteTrail.  This remains a visible
        // semantic fallback, not a claim that the absent artwork was loaded.
        uTrailMode: { value: trailMode ? 1 : 0 },
        uRopeMode: { value: trail ? 1 : 0 },
        uTrailHistory: { value: trail?.texture ?? null },
        uTrailHistorySize: { value: new THREE.Vector2(PARTICLE_TRAIL_SEGMENTS + 1, count) },
      },
      vertexShader: `
        attribute float particleIndex;
        attribute vec3 particlePosition;
        ${trailOffsets.map((_, i) => `attribute vec3 trailOffset${i + 1};`).join("\n")}
        attribute vec3 particleVelocity;
        attribute vec3 particleColor;
        attribute float particleSize;
        attribute float particleAlpha;
        attribute float particleRotation;
        attribute vec2 particleTilt;
        attribute float particleFrame;
        attribute float particleStretch;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vRotation;
        varying float vFrame;
        varying float vStretch;
        varying vec4 vRefractionTangents;
        varying vec2 vSpriteUv;
        uniform float uParticlePerspective;
        uniform float uParticleQuadScale;
        uniform mat4 uParticleViewProjection;
        uniform mat4 uParticleModelInverse;
        uniform vec3 uParticleEye;
        uniform float uViewportScale;
        uniform float uTextureRatio;
        uniform vec3 uOrientationRight;
        uniform vec3 uOrientationUp;
        uniform vec3 uOrientationForward;
        uniform float uTrailMode;
        uniform float uRopeMode;
        uniform sampler2D uTrailHistory;
        uniform vec2 uTrailHistorySize;
        vec3 trailPoint(float index) {
          vec2 lookup = vec2(clamp(index, 0.0, uTrailHistorySize.x - 1.0) + 0.5, particleIndex + 0.5) / uTrailHistorySize;
          return texture2D(uTrailHistory, lookup).xyz;
        }
        vec3 particleTangent(vec3 v, float cosine, float sine) {
          vec2 c = cos(particleTilt);
          vec2 s = sin(particleTilt);
          v = vec3(c.y * v.x + s.y * v.z, v.y, -s.y * v.x + c.y * v.z);
          v = vec3(v.x, c.x * v.y - s.x * v.z, s.x * v.y + c.x * v.z);
          v.xy = mat2(cosine, sine, -sine, cosine) * v.xy;
          return uOrientationRight * v.x + uOrientationUp * v.y + uOrientationForward * v.z;
        }
        void main() {
          vColor = particleColor;
          vAlpha = particleAlpha;
          vRotation = particleRotation;
          vFrame = particleFrame;
          vStretch = particleStretch;
          vec3 center = particlePosition;
          ${trailOffsets.map((_, i) => `if (position.z == ${i + 1}.0) center += trailOffset${i + 1};`).join("\n")}
          float trailStretch = mix(1.0, max(0.05, particleStretch), uTrailMode);
          float cosine = cos(particleRotation);
          // Authored sprite angles are clockwise. Trail angles are already
          // derived from a velocity in renderer coordinates.
          float sine = sin(particleRotation) * (uTrailMode > 0.5 ? 1.0 : -1.0);
          vec3 right = particleTangent(vec3(1.0, 0.0, 0.0), cosine, sine);
          vec3 up = particleTangent(vec3(0.0, 1.0, 0.0), cosine, sine);
          if (uTrailMode > 0.5) {
            right = vec3(cosine, sine, 0.0);
            up = vec3(-sine, cosine, 0.0);
          }
          if (uTrailMode > 0.5 && uRopeMode < 0.5 && uParticlePerspective > 0.5) {
            vec3 eye = ${source.preset.worldSpace ? "uParticleEye" : "(uParticleModelInverse * vec4(uParticleEye, 1.0)).xyz"};
            vec3 velocity = particleVelocity;
            float speed = length(velocity);
            vec3 ribbonRight = cross(center - eye, velocity);
            if (speed > 0.00001 && length(ribbonRight) > 0.00001) {
              right = normalize(ribbonRight);
              up = velocity / speed;
            }
          }
          float quadSize = particleSize * uParticleQuadScale;
          vec3 world = center + (right * position.x + up * position.y * trailStretch * uTextureRatio) * quadSize;
          if (uRopeMode > 0.5) {
            float sampleIndex = uv.x * (uTrailHistorySize.x - 1.0);
            vec3 centre = trailPoint(sampleIndex);
            vec2 tangent = trailPoint(sampleIndex + 1.0).xy - trailPoint(sampleIndex - 1.0).xy;
            float distance = length(tangent);
            vec2 normal = distance > 0.00001 ? vec2(-tangent.y, tangent.x) / distance : vec2(0.0, 1.0);
            world = centre + vec3(normal * position.y * particleSize, 0.0);
            if (uParticlePerspective > 0.5) {
              vec3 eye = ${source.preset.worldSpace ? "uParticleEye" : "(uParticleModelInverse * vec4(uParticleEye, 1.0)).xyz"};
              vec3 tangent3 = trailPoint(sampleIndex + 1.0) - trailPoint(sampleIndex - 1.0);
              vec3 ribbonRight = cross(centre - eye, tangent3);
              if (length(ribbonRight) > 0.00001) world = centre + normalize(ribbonRight) * position.y * particleSize;
            }
          }
          // World-space positions already include the control point at birth.
          vec4 scenePosition = ${source.preset.worldSpace ? "" : "modelMatrix *"} vec4(world, 1.0);
          gl_Position = uParticlePerspective > 0.5
            ? uParticleViewProjection * scenePosition
            : projectionMatrix * viewMatrix * scenePosition;
          // Perspective trails can cross the camera plane. Approximate the
          // native near fade using eye-space depth relative to the design plane.
          if (uParticlePerspective > 0.5 && uTrailMode > 0.5) {
            vAlpha *= smoothstep(0.0, 0.5 * uParticleEye.z, gl_Position.w);
          }
          mat4 tangentMatrix = ${source.preset.worldSpace ? "viewMatrix" : "modelViewMatrix"};
          vec3 screenRight = normalize((tangentMatrix * vec4(right, 0.0)).xyz);
          vec3 screenUp = normalize((tangentMatrix * vec4(up, 0.0)).xyz);
          vRefractionTangents = vec4(screenRight.x, screenUp.x, screenRight.y, screenUp.y);
          vSpriteUv = uv;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        varying float vRotation;
        varying float vFrame;
        varying float vStretch;
        varying vec4 vRefractionTangents;
        varying vec2 vSpriteUv;
        uniform float uBrightness;
        uniform sampler2D uMap;
        uniform sampler2D uMapG;
        uniform sampler2D uNormalMap;
        uniform sampler2D uSceneColor;
        uniform float uUseMap;
        uniform float uSolidPrimitive;
        uniform float uMapIsAlphaMask;
        uniform float uMapFormat;
        uniform float uUseRefraction;
        uniform float uUseNormal;
        uniform sampler2D uNormalMapG;
        uniform float uNormalFormat;
        uniform float uNormalXBias;
        uniform float uRefractAmount;
        uniform vec2 uRefractionUvScale;
        uniform vec2 uViewport;
        uniform vec2 uAtlasGrid;
        uniform vec2 uParticleCellUv;
        uniform float uFrameCount;
        uniform float uFrameBlend;
        uniform float uTrailMode;
        uniform vec3 uCutout;
        ${displayEmission ? WPE_SCENE_COLOR_TRANSFER : ""}
        vec2 frameUv(float frame, vec2 spriteUv) {
          float column = mod(frame, uAtlasGrid.x);
          float row = floor(frame / uAtlasGrid.x);
          return vec2((column + spriteUv.x) * uParticleCellUv.x,
            1.0 - (row + 1.0 - spriteUv.y) * uParticleCellUv.y);
        }
        vec4 spriteSample(vec2 uv) {
          vec4 sampleColor = texture2D(uMap, uv);
          if (uMapFormat > 1.5) return vec4(sampleColor.rrr, texture2D(uMapG, uv).r);
          if (uMapIsAlphaMask > 0.5) return vec4(1.0, 1.0, 1.0, sampleColor.r);
          return sampleColor;
        }
        void main() {
          float distanceToCenter = length(vSpriteUv - vec2(0.5));
          vec2 spriteUv = vSpriteUv;
          if (uTrailMode > 0.5 && (spriteUv.x < 0.0 || spriteUv.x > 1.0 || spriteUv.y < 0.0 || spriteUv.y > 1.0)) discard;
          float circleEdge = 1.0 - smoothstep(0.28, 0.5, distanceToCenter);
          float trailSide = 1.0 - smoothstep(0.32, 0.5, abs(spriteUv.x - 0.5) * 2.0);
          float trailEnds = 1.0 - smoothstep(0.38, 0.5, abs(spriteUv.y - 0.5));
          float softEdge = mix(circleEdge, trailSide * trailEnds, uTrailMode);
          softEdge = mix(softEdge, 1.0, uSolidPrimitive);
          float frame = floor(vFrame);
          vec2 atlasUv = frameUv(frame, spriteUv);
          vec4 sprite = mix(spriteSample(atlasUv), spriteSample(frameUv(min(uFrameCount - 1.0, frame + 1.0), spriteUv)), fract(vFrame) * uFrameBlend);
          vec3 spriteColor = mix(vec3(1.0), sprite.rgb, uUseMap);
          float spriteAlpha = mix(softEdge, sprite.a, uUseMap);
          float outputAlpha = vAlpha * spriteAlpha;
          ${cutout ? "outputAlpha = uCutout.z * smoothstep(uCutout.x, uCutout.y, outputAlpha);" : ""}
          vec3 outputColor = vColor * spriteColor * uBrightness;
          if (uUseRefraction > 0.5) {
            vec2 offset = vec2(0.0);
            if (uUseNormal > 0.5) {
              vec4 normalSample = texture2D(uNormalMap, atlasUv);
              vec2 normal = normalSample.ag * 2.0 - vec2(uNormalXBias, 1.0);
              float normalMask = normalSample.r;
              if (uNormalFormat > 0.5) {
                normal = vec2(texture2D(uNormalMapG, atlasUv).r, normalSample.r) * 2.0 - 1.0;
                normalMask = 1.0;
              }
              // common_particles.h projects normalized right/up tangents;
              // common_fragment.h preserves R as DXT5nm's displacement mask.
              offset = (vRefractionTangents.xy * normal.x + vRefractionTangents.zw * normal.y) * vec2(1.0, -1.0) * uRefractAmount * normalMask * vAlpha * uRefractionUvScale;
            }
            vec2 screenUv = gl_FragCoord.xy / max(uViewport, vec2(1.0));
            outputColor *= texture2D(uSceneColor, clamp(screenUv + offset, 0.0, 1.0)).rgb;
          }
          ${displayEmission ? `
            outputColor = clamp(vColor * wpeSceneEncodeSrgb(spriteColor) * uBrightness, 0.0, 1.0);
            outputAlpha = clamp(outputAlpha, 0.0, 1.0);
          ` : ""}
          gl_FragColor = vec4(outputColor, outputAlpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      depthTest: false,
      depthWrite: false,
    });
    configureBlendMode(material, source.blendMode);
    material.userData.particleDisplayBlend = displayEmission ? (source.blendMode === "additive" ? 2 : 1) : 0;
    const points = new THREE.Mesh(geometry, material);
    points.name = source.name ?? source.id;
    const position = evaluateProperty(source.position, 0, this.userPropertyValues);
    const scale = evaluateProperty(source.scale, 0, this.userPropertyValues);
    const rotation = evaluateProperty(source.rotation, 0, this.userPropertyValues);
    points.position.set(position[0], position[1], position[2]);
    points.scale.set(scale[0], scale[1], scale[2]);
    points.rotation.set(...wallpaperSceneEulerRadians(rotation));
    points.visible = evaluateProperty(source.visible, 0, this.userPropertyValues);
    points.renderOrder = source.zIndex;
    points.frustumCulled = false;
    const runtime: RuntimeParticleNode = {
      trail,
      trailOffsets,
      source,
      points,
      positions,
      basePositions,
      velocities,
      baseColors,
      ages,
      lifetimes,
      positionWaves: particleWaves(source.preset.oscillation, source.preset.additionalOscillations, count),
      alphaWaves: particleWaves(source.preset.alphaOscillation, source.preset.additionalAlphaOscillations, count),
      sizeWaves: particleWaves(source.preset.sizeOscillation, source.preset.additionalSizeOscillations, count),
      waveOffsets: source.preset.oscillation ? new Float32Array(count * 3) : undefined,
      turbulenceSpeeds,
      operatorTurbulenceSpeeds,
      operatorTurbulencePhases,
      baseSizes,
      rotations,
      tilts,
      tiltVelocities,
      angularVelocities,
      baseAlphas,
      frameSeeds,
      frames,
      stretches,
      followParentIndices,
      followParentPositions,
      activeCount: 0,
      spawnAccumulator: 0,
      spawnSequence: 0,
      initialBurstPending: true,
      colorDirty: true,
      frameDirty: true,
      stretchDirty: true,
      randomState: particleSeed(source.id),
    };
    return runtime;
  }

  /** Reset one particle system to its authored prewarm state.  This is shared
   * by initial load and renderAtTime's deterministic rewind. */
  private resetParticleNode(node: RuntimeParticleNode) {
    const { preset } = node.source;
    node.randomState = particleSeed(node.source.id);
    node.activeCount = 0;
    node.spawnAccumulator = 0;
    node.follow?.clocks.fill(-1);
    node.spawnSequence = 0;
    node.initialBurstPending = true;
    node.colorDirty = true;
    node.frameDirty = true;
    node.stretchDirty = true;
    node.points.geometry.instanceCount = 0;
    if (node.trail) {
      for (const samples of node.trail.samples) samples.length = 0;
      node.trail.pixels.fill(0);
      node.trail.texture.needsUpdate = true;
    }
    node.followParentIndices.fill(-1);
    node.followParentPositions.fill(0);
    // Prewarm must use exactly the same spawn, integration, fade and recycle
    // path as a live frame. Randomly assigning an initial age creates the
    // right count but the wrong positions/density, especially for fog.
    if (node.source.spawnMode === "independent" && preset.prewarmSeconds > 0) {
      const previousVisible = node.points.visible;
      node.points.visible = true;
      const fixedStep = 1 / 60;
      const fullSteps = Math.floor(preset.prewarmSeconds / fixedStep + 1e-8);
      for (let index = 0; index < fullSteps; index += 1) this.updateParticles(fixedStep, node);
      const remainder = preset.prewarmSeconds - fullSteps * fixedStep;
      if (remainder > 1e-8) this.updateParticles(remainder, node);
      node.points.visible = previousVisible;
    }
    // `resetSimulationState` mutates the CPU-side typed arrays after this
    // geometry has already been uploaded.  Without these flags Three keeps
    // the t=10 VBO contents for the repeated t=0 draw, making the graph
    // capture non-deterministic even though the PRNG state was rewound.
    for (const name of ["particlePosition", "particleVelocity", "particleColor", "particleSize", "particleAlpha", "particleRotation", "particleTilt", "particleFrame", "particleStretch"]) {
      const attribute = node.points.geometry.getAttribute(name) as THREE.BufferAttribute | undefined;
      if (attribute) attribute.needsUpdate = true;
    }
  }

  /** Index event children once their particle meshes have been parented.
   * The map avoids any name/path lookups in the fixed simulation loop. */
  private rebuildParticleEventSpawnChildren() {
    this.particleEventSpawnChildren.clear();
    this.particleEventDeathChildren.clear();
    for (const child of this.particleNodes.values()) {
      if (!child.source.parentId) continue;
      const childMap = child.source.spawnMode === "event-spawn"
        ? this.particleEventSpawnChildren
        : child.source.spawnMode === "event-death"
          ? this.particleEventDeathChildren
          : undefined;
      if (!childMap) continue;
      const children = childMap.get(child.source.parentId) ?? [];
      children.push(child);
      childMap.set(child.source.parentId, children);
    }
  }

  /** Spawn the bounded child burst authored by an event relation. Unlike
   * `eventfollow`, it never consumes the child's continuous emitter rate. */
  private spawnParticleEventChildren(parent: RuntimeParticleNode, parentIndex: number, event: "spawn" | "death") {
    const children = (event === "spawn" ? this.particleEventSpawnChildren : this.particleEventDeathChildren).get(parent.source.id);
    if (!children || children.length === 0) return;
    for (const child of children) {
      const probability = child.source.eventSpawn?.probability ?? 1;
      if (nextParticleRandom(child) > probability || child.activeCount >= child.source.preset.maxCount) continue;
      // Event child presets conventionally use rate=0 + instantaneous=N. A
      // legacy rate-only preset still receives one bounded representative
      // particle instead of silently disappearing.
      const burstCount = Math.max(1, child.source.preset.instantaneous);
      const origin = this.parentParticleOffset(parent, parentIndex, child);
      for (let burstIndex = 0; burstIndex < burstCount && child.activeCount < child.source.preset.maxCount; burstIndex += 1) {
        this.spawnParticle(child, child.activeCount, 0, origin);
        child.activeCount += 1;
        // Nested EventSpawn relations observe each real child birth too.
        this.spawnParticleEventChildren(child, child.activeCount - 1, "spawn");
      }
      child.points.geometry.instanceCount = child.activeCount;
    }
  }

  /** The child's control point already includes the emitter's translation.
   * Inherit the parent's displacement only, expressed in the child's space. */
  private parentParticleOffset(parent: RuntimeParticleNode, index: number, child: RuntimeParticleNode) {
    const point = new THREE.Vector3().fromArray(parent.positions, index * 3);
    const fromWorld = parent.source.preset.worldSpace;
    const toWorld = child.source.preset.worldSpace;
    if (fromWorld || toWorld) {
      parent.points.updateWorldMatrix(true, false);
      if (!fromWorld) point.applyMatrix4(parent.points.matrixWorld);
      if (toWorld) point.sub(new THREE.Vector3().setFromMatrixPosition(parent.points.matrixWorld));
      else parent.points.worldToLocal(point);
    }
    return point.toArray() as [number, number, number];
  }

  private particleControlPointTarget(
    node: RuntimeParticleNode,
    controlPointIndex: number,
    operatorOffset: readonly [number, number, number] = [0, 0, 0],
  ) {
    node.points.updateWorldMatrix(true, false);
    const controlPoint = node.source.preset.controlPoints?.[controlPointIndex];
    const baseOffset = new THREE.Vector3(...(controlPoint?.offset ?? [0, 0, 0]));
    let target: THREE.Vector3;
    if (controlPoint?.linkMouse) {
      const pointer = this.pointerActive
        ? this.pointerWorld.clone()
        : new THREE.Vector3(
          (this.camera.left + this.camera.right) * 0.5,
          (this.camera.top + this.camera.bottom) * 0.5,
          0,
        );
      target = node.points.worldToLocal(pointer).add(baseOffset);
    } else if (controlPoint?.worldSpace) {
      target = node.points.worldToLocal(baseOffset);
    } else {
      target = baseOffset;
    }
    if (node.source.preset.worldSpace) target.applyMatrix4(node.points.matrixWorld);
    return target.add(new THREE.Vector3(...operatorOffset));
  }

  private spawnParticle(node: RuntimeParticleNode, index: number, initialAge = 0, eventOrigin?: readonly [number, number, number], followParentIndex = -1) {
    const { preset } = node.source;
    const random = () => nextParticleRandom(node);
    const offset = index * 3;
    if (node.trail) node.trail.samples[index]!.length = 0;
    const shapeOffset = preset.emitterShape === "sphere"
      ? sampleSphereRandomOffset(preset.emitterDistance, preset.emitterDirections, random)
      : [
        randomBetween(preset.emitterBox[0][0], preset.emitterBox[1][0], random),
        randomBetween(preset.emitterBox[0][1], preset.emitterBox[1][1], random),
        randomBetween(preset.emitterBox[0][2], preset.emitterBox[1][2], random),
      ] as [number, number, number];
    for (let axis = 0; axis < 3; axis += 1) {
      if (preset.emitterShape === "box") {
        if (preset.emitterBoxInner) {
          shapeOffset[axis] = particleBoxDistance(shapeOffset[axis], preset.emitterBoxInner[axis], preset.emitterBox[1][axis]);
        }
        shapeOffset[axis] *= preset.emitterDirections[axis];
        if (preset.emitterBoxInner) continue;
      }
      const sign = preset.emitterSign?.[axis] ?? 0;
      if (sign !== 0) shapeOffset[axis] = Math.abs(shapeOffset[axis]) * Math.sign(sign);
    }
    if (node.trailOffsets.length) {
      // Keep the simulation's random stream unchanged when the budget varies.
      let seed = node.randomState ^ 0x9e3779b9;
      const sample = () => (seed = nextParticleRandomState(seed)) / 0x1_0000_0000;
      for (const attribute of node.trailOffsets) {
        const p = sampleSphereRandomOffset(preset.emitterDistance, preset.emitterDirections, sample);
        attribute.setXYZ(index, p[0] - shapeOffset[0], p[1] - shapeOffset[1], p[2] - shapeOffset[2]);
      }
    }
    const emitterControlPoint = this.particleControlPointTarget(node, preset.emitterControlPoint);
    let emitterX = (eventOrigin?.[0] ?? 0) + emitterControlPoint.x + preset.emitterOrigin[0] + shapeOffset[0];
    let emitterY = (eventOrigin?.[1] ?? 0) + emitterControlPoint.y + preset.emitterOrigin[1] + shapeOffset[1];
    let emitterZ = (eventOrigin?.[2] ?? 0) + emitterControlPoint.z + preset.emitterOrigin[2] + shapeOffset[2];
    if (followParentIndex >= 0 && node.source.parentId) {
      const parent = this.particleNodes.get(node.source.parentId);
      if (parent && parent.activeCount > 0) {
        const displacement = this.parentParticleOffset(parent, followParentIndex, node);
        emitterX += displacement[0];
        emitterY += displacement[1];
        emitterZ += displacement[2];
        node.followParentPositions.set(displacement, offset);
      }
    }
    node.followParentIndices[index] = followParentIndex;
    const lifetime = particleRandomScalar(preset.lifetime, preset.lifetimeExponent ?? 1, random()) * node.source.instanceOverride.lifetime;
    const age = Math.min(initialAge, lifetime * 0.95);
    node.ages[index] = age;
    node.lifetimes[index] = lifetime;
    sampleParticleWaves(node.positionWaves, index, random, true);
    if (node.waveOffsets) node.waveOffsets.fill(0, offset, offset + 3);
    node.turbulenceSpeeds[index] = preset.turbulence ? randomBetween(preset.turbulence.speed[0], preset.turbulence.speed[1], random) : 0;
    node.operatorTurbulenceSpeeds[index] = preset.velocityTurbulence ? randomBetween(preset.velocityTurbulence.speed[0], preset.velocityTurbulence.speed[1], random) : 0;
    node.operatorTurbulencePhases[index] = preset.velocityTurbulence
      ? randomBetween(preset.velocityTurbulence.phase[0], preset.velocityTurbulence.phase[1], random)
      : 0;
    node.rotations[index] = randomBetween(preset.rotation[0], preset.rotation[1], random);
    for (let axis = 0; axis < 2; axis += 1) {
      const bounds = preset.rotation3D;
      node.tilts[index * 2 + axis] = bounds ? bounds[0][axis] === bounds[1][axis] ? bounds[0][axis] : randomBetween(bounds[0][axis], bounds[1][axis], random) : 0;
      const velocityBounds = preset.angularVelocity3D;
      node.tiltVelocities[index * 2 + axis] = velocityBounds ? velocityBounds[0][axis] === velocityBounds[1][axis] ? velocityBounds[0][axis] : randomBetween(velocityBounds[0][axis], velocityBounds[1][axis], random) : 0;
    }
    node.angularVelocities[index] = randomBetween(preset.angularVelocity[0], preset.angularVelocity[1], random);
    sampleParticleWaves(node.alphaWaves, index, random, false);
    sampleParticleWaves(node.sizeWaves, index, random, false);
    node.frameSeeds[index] = node.source.sequence ? Math.floor(random() * node.source.sequence.frameCount) : 0;
    node.frames[index] = node.source.sequence ? particleSpriteFrame(node.source.sequence, age, lifetime, node.source.sequenceMultiplier ?? 1, node.frameSeeds[index]) : 0;
    node.stretches[index] = 1;
    node.colorDirty = true;
    node.frameDirty = true;
    node.stretchDirty = true;
    const hsv = preset.hsvColor ? hsvToRgb(
      randomBetween(preset.hsvColor.hue[0], preset.hsvColor.hue[1], random),
      randomBetween(preset.hsvColor.saturation[0], preset.hsvColor.saturation[1], random),
      randomBetween(preset.hsvColor.value[0], preset.hsvColor.value[1], random),
    ) : undefined;
    const radialLength = Math.hypot(...shapeOffset);
    const radialSpeed = randomBetween(preset.emitterSpeed[0], preset.emitterSpeed[1], random);
    let spawnVelocity: [number, number, number] = [0, 1, 2].map((axis) => (
      randomBetween(preset.velocity[0][axis], preset.velocity[1][axis], random)
      + (radialLength > 1e-9 ? shapeOffset[axis] / radialLength * radialSpeed : 0)
    )) as [number, number, number];
    if (preset.turbulence) {
      const phase = randomBetween(preset.turbulence.phase?.[0] ?? 0, preset.turbulence.phase?.[1] ?? Math.PI * 2, random);
      const birthVelocity = particleTurbulentBirthVelocity(preset.turbulence, node.turbulenceSpeeds[index], phase, [emitterX, emitterY, emitterZ], this.elapsedSeconds);
      spawnVelocity = spawnVelocity.map((value, axis) => value + birthVelocity[axis]) as [number, number, number];
    }
    let spawnPosition: [number, number, number] = [emitterX, emitterY, emitterZ];
    if (preset.mapSequenceAroundControlPoint) {
      const center = this.particleControlPointTarget(node, preset.mapSequenceAroundControlPoint.controlPoint);
      const mapped = particleMapSequenceAroundControlPoint(
        spawnPosition,
        spawnVelocity,
        [
          center.x + (eventOrigin?.[0] ?? 0),
          center.y + (eventOrigin?.[1] ?? 0),
          center.z + (eventOrigin?.[2] ?? 0),
        ],
        node.spawnSequence,
        preset.mapSequenceAroundControlPoint,
        random,
      );
      spawnPosition = mapped.position;
      spawnVelocity = mapped.velocity;
    }
    if (preset.mapSequenceBetweenControlPoints) {
      const start = this.particleControlPointTarget(node, preset.mapSequenceBetweenControlPoints.controlPointStart);
      const end = this.particleControlPointTarget(node, preset.mapSequenceBetweenControlPoints.controlPointEnd);
      const eventOffset: [number, number, number] = [eventOrigin?.[0] ?? 0, eventOrigin?.[1] ?? 0, eventOrigin?.[2] ?? 0];
      spawnPosition = particleMapSequenceBetweenControlPoints(
        spawnPosition,
        [start.x + eventOffset[0], start.y + eventOffset[1], start.z + eventOffset[2]],
        [end.x + eventOffset[0], end.y + eventOffset[1], end.z + eventOffset[2]],
        node.spawnSequence,
        preset.mapSequenceBetweenControlPoints,
      );
    }
    node.spawnSequence += 1;
    const instanceColor = node.source.instanceOverride.colorProperty
      ? evaluateProperty(node.source.instanceOverride.colorProperty, this.elapsedSeconds, this.userPropertyValues) : node.source.instanceOverride.color;
    for (let axis = 0; axis < 3; axis += 1) {
      const velocity = spawnVelocity[axis] * node.source.instanceOverride.speed;
      node.velocities[offset + axis] = velocity;
      node.basePositions[offset + axis] = spawnPosition[axis] + velocity * age;
      node.positions[offset + axis] = node.basePositions[offset + axis];
      const colorAttribute = node.points.geometry.getAttribute("particleColor") as THREE.BufferAttribute;
      const presetColor = hsv?.[axis] ?? randomBetween(preset.color[0][axis], preset.color[1][axis], random) / 255;
      // Still sample the preset above so a color override cannot change the
      // seeded sequence used by later particles for placement and motion.
      const baseColor = particleBirthColor(presetColor, instanceColor[axis], node.source.instanceOverride.replaceColor === true,
        !!preset.hasColorRandom && !!node.points.material.userData.particleDisplayBlend);
      node.baseColors[offset + axis] = baseColor;
      colorAttribute.array[offset + axis] = baseColor;
    }
    if (node.trail && preset.renderer.kind === "rope-trail") {
      appendParticleTrail(node.trail.samples[index]!, age, node.positions.subarray(offset, offset + 3), preset.renderer.length);
    }
    const sizeAttribute = node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute;
    const alphaAttribute = node.points.geometry.getAttribute("particleAlpha") as THREE.BufferAttribute;
    const stretchAttribute = node.points.geometry.getAttribute("particleStretch") as THREE.BufferAttribute;
    node.baseSizes[index] = particleRandomScalar(preset.size, preset.sizeExponent ?? 1, random()) * node.source.instanceOverride.size;
    node.baseAlphas[index] = particleRandomScalar(preset.alpha, preset.alphaExponent ?? 1, random());
    sizeAttribute.array[index] = node.baseSizes[index];
    alphaAttribute.array[index] = 0;
    stretchAttribute.array[index] = 1;
  }

  private updateParticles(deltaSeconds: number, onlyNode?: RuntimeParticleNode) {
    // Audio changes motion only through authored bindings and particle modules.
    const motionRate = 1;
    const environment = this.particleEnvironment
      ? evaluateSceneParticleEnvironment(this.particleEnvironment, this.elapsedSeconds, this.userPropertyValues)
      : { gravity: [0, 0, 0] as [number, number, number], wind: [0, 0, 0] as [number, number, number] };
    const nodes: Iterable<RuntimeParticleNode> = onlyNode ? [onlyNode] : this.particleNodes.values();
    for (const node of nodes) {
      const { preset } = node.source;
      if (!node.points.visible) continue;
      const instanceAlpha = node.source.instanceOverride.alphaProperty
        ? evaluateProperty(node.source.instanceOverride.alphaProperty, this.elapsedSeconds, this.userPropertyValues)
        : node.source.instanceOverride.alpha;
      node.points.updateWorldMatrix(true, false);
      node.points.material.uniforms.uParticleModelInverse.value.copy(node.points.matrixWorld).invert();
      const dragFactor = particleDragRetention(preset.drag, deltaSeconds);
      const angularDrag = particleDragRetention(preset.angularMotion?.drag ?? 0, deltaSeconds);
      const speed = node.source.instanceOverride.speed;
      // controlpointattract reads the selected control point itself. The
      // serialized origin is ignored, unlike the vortex offset.
      const attractors = (preset.attractors ?? (preset.attractor ? [preset.attractor] : [])).map(source => ({
        source, target: this.particleControlPointTarget(node, source.controlPoint),
      }));
      const vortex = preset.vortex;
      const vortexTarget = vortex ? this.particleControlPointTarget(node, vortex.controlPoint, vortex.offset) : undefined;
      const vortexAudio = vortex ? particleAudioEmissionMultiplier(vortex.audio, this.audioFrame) : 1;
      const applyFields = (offset: number, after: boolean) => {
        const position: [number, number, number] = [node.basePositions[offset], node.basePositions[offset + 1], node.basePositions[offset + 2]];
        for (const { source, target } of attractors) {
          if (Boolean(source.afterMovement) !== after) continue;
          const delta = particleControlPointVelocityDelta(position, [target.x, target.y, target.z],
            source.scale * speed, source.threshold, deltaSeconds);
          for (let axis = 0; axis < 3; axis++) node.velocities[offset + axis] += delta[axis];
        }
        if (vortex && vortexTarget && Boolean(vortex.afterMovement) === after) {
          const delta = particleVortexVelocityDelta(position, [vortexTarget.x, vortexTarget.y, vortexTarget.z],
            vortex, deltaSeconds * speed, vortexAudio);
          for (let axis = 0; axis < 3; axis++) node.velocities[offset + axis] += delta[axis];
        }
      };
      const fieldsBefore = attractors.some(a => !a.source.afterMovement) || (vortex && !vortex.afterMovement);
      const fieldsAfter = attractors.some(a => a.source.afterMovement) || vortex?.afterMovement;
      const eventParent = node.follow && node.source.parentId ? this.particleNodes.get(node.source.parentId) : undefined;
      if (node.source.spawnMode === "independent" || eventParent) {
        const instanceRate = node.source.instanceOverride.rateProperty
          ? evaluateProperty(node.source.instanceOverride.rateProperty, this.elapsedSeconds, this.userPropertyValues)
          : node.source.instanceOverride.rate;
        const audioRate = particleAudioEmissionMultiplier(preset.audioEmission, this.audioFrame);
        const births = preset.rate * node.source.instanceOverride.count * instanceRate * audioRate * deltaSeconds
          / (1 + node.trailOffsets.length);
        const follow = node.follow;
        if (follow) {
          follow.counts.fill(0, 0, eventParent!.activeCount);
          for (let i = 0; i < node.activeCount; i++) {
            const parent = node.followParentIndices[i];
            if (parent >= 0) follow.counts[parent]++;
          }
        }
        const emitters = eventParent?.activeCount ?? 1;
        for (let i = 0; i < emitters; i++) {
          const clock = follow ? follow.clocks[i] : node.initialBurstPending ? -1 : node.spawnAccumulator;
          const accumulated = Math.max(0, clock) + births;
          const burst = clock < 0 ? preset.instantaneous : 0;
          const available = follow ? follow.limit - follow.counts[i] : preset.maxCount;
          const count = Math.min(available, preset.maxCount - node.activeCount, burst + Math.floor(accumulated));
          for (let j = 0; j < count; j++) {
            this.spawnParticle(node, node.activeCount, 0, undefined, follow ? i : -1);
            node.activeCount++;
            this.spawnParticleEventChildren(node, node.activeCount - 1, "spawn");
          }
          // A full emitter drops missed births instead of banking them.
          if (follow) follow.clocks[i] = accumulated % 1;
          else node.spawnAccumulator = accumulated % 1;
        }
        node.initialBurstPending = false;
        node.points.geometry.instanceCount = node.activeCount;
      }
      const colorAttribute = node.points.geometry.getAttribute("particleColor") as THREE.BufferAttribute;
      const alphaAttribute = node.points.geometry.getAttribute("particleAlpha") as THREE.BufferAttribute;
      const sizeAttribute = node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute;
      const rotationAttribute = node.points.geometry.getAttribute("particleRotation") as THREE.BufferAttribute;
      const frameAttribute = node.points.geometry.getAttribute("particleFrame") as THREE.BufferAttribute;
      const stretchAttribute = node.points.geometry.getAttribute("particleStretch") as THREE.BufferAttribute;
      for (let index = 0; index < node.activeCount; index += 1) {
        const offset = index * 3;
        const followParentIndex = node.followParentIndices[index];
        if (eventParent && !preset.worldSpace && followParentIndex >= 0 && followParentIndex < eventParent.activeCount) {
          const displacement = this.parentParticleOffset(eventParent, followParentIndex, node);
          const delta = particleEventFollowDelta(
            displacement,
            [
              node.followParentPositions[offset],
              node.followParentPositions[offset + 1],
              node.followParentPositions[offset + 2],
            ],
          );
          node.basePositions[offset] += delta[0];
          node.basePositions[offset + 1] += delta[1];
          node.basePositions[offset + 2] += delta[2];
          node.followParentPositions.set(displacement, offset);
        }
        node.ages[index] += deltaSeconds * motionRate;
        if (node.ages[index] >= node.lifetimes[index]) {
          this.spawnParticleEventChildren(node, index, "death");
          this.retireParticle(node, index);
          index -= 1;
          continue;
        }
        const age = node.ages[index];
        const lifetime = node.lifetimes[index];
        if (fieldsBefore) applyFields(offset, false);
        const forcePosition: [number, number, number] = [node.basePositions[offset], node.basePositions[offset + 1], node.basePositions[offset + 2]];
        const turbulenceDelta = preset.velocityTurbulence ? particleTurbulenceVelocityVector(
          this.elapsedSeconds, node.operatorTurbulenceSpeeds[index] * node.source.instanceOverride.speed,
          node.operatorTurbulencePhases[index], preset.velocityTurbulence.scale,
          preset.velocityTurbulence.timeScale, preset.velocityTurbulence.mask, deltaSeconds, forcePosition,
        ) : [0, 0, 0];
        for (let axis = 0; axis < 3; axis += 1) {
          node.velocities[offset + axis] += turbulenceDelta[axis];
          if (preset.movementEnabled !== false) {
            const acceleration = preset.gravity[axis] * speed + environment.gravity[axis] + environment.wind[axis];
            node.velocities[offset + axis] += acceleration * deltaSeconds;
            node.basePositions[offset + axis] += node.velocities[offset + axis] * deltaSeconds * motionRate;
            node.velocities[offset + axis] *= dragFactor;
          }
          node.positions[offset + axis] = node.basePositions[offset + axis];
        }
        if (node.waveOffsets) {
          advanceParticleWaves(node, index, age, lifetime, deltaSeconds, node.waveOffsets);
        }
        if (fieldsAfter) applyFields(offset, true);
        if (node.trail && preset.renderer.kind === "rope-trail") {
          const samples = node.trail.samples[index]!;
          appendParticleTrail(samples, age, node.positions.subarray(offset, offset + 3), preset.renderer.length);
          writeParticleTrailRow(node.trail.pixels, index, samples, age, preset.renderer.length);
        }
        let alpha = particleAlphaFadeMultiplier(preset.fadeInTime, preset.fadeOutTime, age, lifetime);
        if (preset.additionalFades) {
          for (const fade of preset.additionalFades) {
            alpha *= particleAlphaFadeMultiplier(fade.fadeInTime, fade.fadeOutTime, age, lifetime);
          }
        }
        if (preset.alphaChange) alpha *= particleAlphaChangeMultiplier(preset.alphaChange, age, lifetime);
        if (preset.additionalAlphaChanges) {
          for (const change of preset.additionalAlphaChanges) alpha *= particleAlphaChangeMultiplier(change, age, lifetime);
        }
        const alphaOscillation = particleWaveGain(node.alphaWaves, index, age, lifetime);
        alphaAttribute.array[index] = node.baseAlphas[index] * instanceAlpha * alpha * alphaOscillation;
        const sizeOscillation = particleWaveGain(node.sizeWaves, index, age, lifetime);
        const sizeOverLife = preset.sizeChanges?.length
          ? particleSizeChangeMultiplier(preset.sizeChanges, age, lifetime)
          : preset.sizeChange ? particleAlphaChangeMultiplier(preset.sizeChange, age, lifetime) : preset.sizeOverLife ? Math.max(0, 1 - age / lifetime) : 1;
        sizeAttribute.array[index] = node.baseSizes[index] * sizeOscillation * sizeOverLife;
        if (preset.colorChange) {
          const position = particleLifetimePosition(age, lifetime);
          for (let channel = 0; channel < 3; channel++) {
            let gain = particleColorGain(preset.colorChange, position, channel);
            if (preset.additionalColorChanges) {
              for (const change of preset.additionalColorChanges) gain *= particleColorGain(change, position, channel);
            }
            colorAttribute.array[offset + channel] = node.baseColors[offset + channel] * gain;
          }
          node.colorDirty = true;
        }
        if (preset.renderer.kind === "sprite-trail") {
          const velocityX = node.velocities[offset];
          const velocityY = node.velocities[offset + 1];
          const speed = Math.hypot(velocityX, velocityY, node.velocities[offset + 2]);
          node.rotations[index] = Math.hypot(velocityX, velocityY) > 0.001 ? Math.atan2(velocityY, velocityX) - Math.PI / 2 : 0;
          stretchAttribute.array[index] = Math.max(0.05, THREE.MathUtils.clamp(speed * preset.renderer.length, preset.renderer.minLength, preset.renderer.maxLength));
        } else {
          // angularvelocityrandom only seeds state. It is the authored
          // angularmovement operator that permits the state to advance.
          if (preset.angularMotion) {
            for (let axis = 0; axis < 2; axis += 1) {
              const slot = index * 2 + axis;
              node.tiltVelocities[slot] += (preset.angularMotion.force3D?.[axis] ?? 0) * deltaSeconds;
              node.tilts[slot] += node.tiltVelocities[slot] * deltaSeconds;
              node.tiltVelocities[slot] *= angularDrag;
            }
            node.angularVelocities[index] += preset.angularMotion.force * deltaSeconds;
            node.rotations[index] += node.angularVelocities[index] * deltaSeconds;
            node.angularVelocities[index] *= angularDrag;
          }
          stretchAttribute.array[index] = 1;
        }
        rotationAttribute.array[index] = node.rotations[index];
        if (node.source.sequence) {
          frameAttribute.array[index] = particleSpriteFrame(node.source.sequence, age, lifetime, node.source.sequenceMultiplier ?? 1, node.frameSeeds[index]);
        }
      }
      const materialOverbrightValue = Number(node.source.material?.constants.ui_editor_properties_overbright ?? 1);
      const materialOverbright = Number.isFinite(materialOverbrightValue) ? Math.max(0, materialOverbrightValue) : 1;
      node.points.material.uniforms.uBrightness.value = materialOverbright;
      (node.points.geometry.getAttribute("particlePosition") as THREE.BufferAttribute).needsUpdate = true;
      (node.points.geometry.getAttribute("particleVelocity") as THREE.BufferAttribute).needsUpdate = true;
      (node.points.geometry.getAttribute("particleTilt") as THREE.BufferAttribute).needsUpdate = true;
      if (node.colorDirty) {
        for (const attribute of node.trailOffsets) attribute.needsUpdate = true;
        colorAttribute.needsUpdate = true;
        node.colorDirty = false;
      }
      (node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute).needsUpdate = true;
      rotationAttribute.needsUpdate = true;
      if (node.frameDirty || node.source.sequence?.mode === "sequence") {
        frameAttribute.needsUpdate = true;
        node.frameDirty = false;
      }
      if (node.stretchDirty || preset.renderer.kind === "sprite-trail") {
        stretchAttribute.needsUpdate = true;
        node.stretchDirty = false;
      }
      if (node.trail) node.trail.texture.needsUpdate = true;
      alphaAttribute.needsUpdate = true;
    }
  }

  /** Death frees capacity; only an emitter or event is allowed to create a
   * replacement. Compact every per-particle channel together so the GPU and
   * EventFollow children retain the surviving particle's identity. */
  private retireParticle(node: RuntimeParticleNode, index: number) {
    const last = node.activeCount - 1;
    const copy = (array: Float32Array | Int32Array, width = 1) => {
      if (index !== last) array.copyWithin(index * width, last * width, (last + 1) * width);
    };
    for (const array of [node.positions, node.basePositions, node.velocities, node.baseColors, node.followParentPositions]) copy(array, 3);
    for (const attribute of node.trailOffsets) copy(attribute.array as Float32Array, 3);
    for (const array of [node.tilts, node.tiltVelocities]) copy(array, 2);
    if (node.waveOffsets) copy(node.waveOffsets, 3);
    for (const group of [node.positionWaves, node.alphaWaves, node.sizeWaves]) {
      for (const wave of group) {
        copy(wave.frequency);
        copy(wave.phase);
        copy(wave.peak);
        if (wave.axisPhases) copy(wave.axisPhases, 2);
      }
    }
    for (const array of [node.ages, node.lifetimes,
      node.turbulenceSpeeds, node.operatorTurbulenceSpeeds, node.operatorTurbulencePhases, node.baseSizes,
      node.rotations, node.angularVelocities, node.baseAlphas,
      node.frameSeeds, node.frames, node.stretches, node.followParentIndices]) copy(array);
    for (const name of ["particleColor", "particleSize", "particleAlpha"]) {
      const attribute = node.points.geometry.getAttribute(name) as THREE.BufferAttribute;
      copy(attribute.array as Float32Array, attribute.itemSize);
    }
    if (node.trail) {
      node.trail.samples[index] = node.trail.samples[last];
      node.trail.samples[last] = [];
      const width = (PARTICLE_TRAIL_SEGMENTS + 1) * 4;
      copy(node.trail.pixels, width);
      node.trail.pixels.fill(0, last * width, (last + 1) * width);
    }
    for (const child of this.particleNodes.values()) {
      if (child.source.parentId !== node.source.id || child.source.spawnMode !== "event-follow") continue;
      if (child.follow) {
        child.follow.clocks[index] = child.follow.clocks[last];
        child.follow.clocks[last] = -1;
      }
      for (let slot = 0; slot < child.activeCount; slot++) {
        const parent = child.followParentIndices[slot];
        if (parent === index) child.followParentIndices[slot] = -1;
        else if (parent === last) child.followParentIndices[slot] = index;
      }
    }
    node.activeCount = last;
    node.points.geometry.instanceCount = last;
    node.colorDirty = node.frameDirty = node.stretchDirty = true;
  }

  private rebuildDebugOverlay() {
    this.clearDebugOverlay();
    if (!this.debug) return;
    const boundary = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(this.designSize[0], this.designSize[1])),
      new THREE.LineBasicMaterial({ color: 0x70e1ff, depthTest: false }),
    );
    boundary.position.set(this.designSize[0] / 2, this.designSize[1] / 2, 100);
    boundary.renderOrder = 10_000;
    this.debugRoot.add(boundary);
    for (const node of this.nodes.values()) {
      const box = new THREE.BoxHelper(node.mesh, 0xffcf66);
      box.material.depthTest = false;
      box.renderOrder = 10_001;
      this.debugRoot.add(box);
    }
  }

  private clearDebugOverlay() {
    this.debugRoot.traverse((object) => {
      const drawable = object as THREE.Mesh | THREE.LineSegments;
      drawable.geometry?.dispose();
      const material = drawable.material;
      if (Array.isArray(material)) material.forEach((item) => item.dispose());
      else material?.dispose();
    });
    this.debugRoot.clear();
  }
}

function createRuntimeColorPass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget): RuntimeColorPass {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  camera.position.z = 1;
  return { scene, camera, geometry, material, target };
}

function applyEffectScriptBindings(node: Pick<ImageNodeIR | SolidLayerNodeIR | SceneCompositeNodeIR, "effects">, timeSeconds: number, userPropertyValues: Readonly<Record<string, unknown>>) {
  for (const effect of node.effects) {
    for (const binding of effect.scriptBindings ?? []) {
      const value = evaluateProperty(binding.value, timeSeconds, userPropertyValues);
      if (!Number.isFinite(value)) continue;
      if (effect.kind === "water-wave" && binding.targetProperty === "direction") effect.direction = Math.atan2(Math.sin(value), Math.cos(value));
      else if (effect.kind === "water-wave" && binding.targetProperty === "strength") effect.strength = THREE.MathUtils.clamp(value, 0, 1);
      else if (effect.kind === "opacity-mask" && binding.targetProperty === "alpha") effect.alpha = THREE.MathUtils.clamp(value, 0, 1);
      else if (effect.kind === "fisheye" && binding.targetProperty === "distortion") effect.distortion = THREE.MathUtils.clamp(value, 0, 2.5);
    }
  }
}

/** Keep text anchored to its authored origin as the layer scales or rotates.
 * Children inherit the pivot, without inheriting the glyph rectangle offset. */
export function imageAnchorPlacement(node: Pick<ImageNodeIR, "alignment" | "rasterText">, size: readonly [number, number], localAnchor = false) {
  const offset = imageAnchorOffset(node, size);
  return localAnchor || node.rasterText ? { rootOffset: [0, 0] as [number, number], meshOffset: offset }
    : { rootOffset: offset, meshOffset: [0, 0] as [number, number] };
}

export function imageAnchorOffset(node: Pick<ImageNodeIR, "alignment" | "rasterText">, size: readonly [number, number]): [number, number] {
  if (node.rasterText?.anchor === "topleft") return [size[0] / 2, -size[1] / 2];
  // WPE raster text uses its horizontal/vertical alignment as the bounds
  // anchor as well as the glyph alignment. A left-aligned text origin is the
  // left edge of its rectangle, unlike an ordinary centered image mesh.
  if (node.rasterText) {
    const x = node.rasterText.horizontalAlign === "left"
      ? size[0] / 2
      : node.rasterText.horizontalAlign === "right" ? -size[0] / 2 : 0;
    const y = node.rasterText.verticalAlign === "top"
      ? -size[1] / 2
      : node.rasterText.verticalAlign === "bottom" ? size[1] / 2 : 0;
    return [x, y];
  }
  const alignment = node.alignment ?? "center";
  const x = alignment.includes("left") ? size[0] / 2 : alignment.includes("right") ? -size[0] / 2 : 0;
  const y = alignment.includes("top") ? -size[1] / 2 : alignment.includes("bottom") ? size[1] / 2 : 0;
  return [x, y];
}

function updateAudioBarInstanceMatrices(
  mesh: THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>,
  profile: NonNullable<ImageNodeIR["audioBarInstances"]>,
  audio: Readonly<SceneAudioFrame>,
  timeSeconds: number,
  userProperties: Readonly<Record<string, unknown>>,
) {
  const width = Math.max(0, evaluateProperty(profile.barWidth, timeSeconds, userProperties));
  const amplitude = Math.max(0, evaluateProperty(profile.amplitude, timeSeconds, userProperties));
  const spacing = Math.max(0, evaluateProperty(profile.spacing, timeSeconds, userProperties));
  const left = wpeAudioSpectrum(audio as SceneAudioFrame, "left", profile.count);
  const right = wpeAudioSpectrum(audio as SceneAudioFrame, "right", profile.count);
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  mesh.count = profile.count;
  for (let index = 0; index < profile.count; index += 1) {
    const signal = THREE.MathUtils.clamp(((left[index] ?? 0) + (right[index] ?? 0)) * 0.5, 0, 1);
    position.set(
      profile.direction[0] * spacing * (index + 1),
      profile.direction[1] * spacing * (index + 1),
      0,
    );
    scale.set(width, width, 1);
    scale[profile.scaleAxis] = signal * amplitude;
    mesh.setMatrixAt(index, matrix.compose(position, rotation, scale));
  }
  mesh.instanceMatrix.needsUpdate = true;
}

/**
 * Root-space shake predates the ordered local-pass adapter.  It remains a
 * compatibility fallback for effects that could not be mapped, but mapped
 * `shake` passes must own the motion exclusively.
 */
export type SceneCameraProjection = {
  left: number;
  right: number;
  bottom: number;
  top: number;
  viewWidth: number;
  viewHeight: number;
};

/** Native parallax spreads layer pivots around the canvas center, even with a stationary cursor. */
export function sceneLayerParallaxOffset(
  origin: number, designExtent: number, depth: number, amount: number, pointerOffset: number,
) {
  return depth * ((origin - designExtent * 0.5) * amount - pointerOffset);
}

/** Orthographic camera bounds shared by legacy and resource-graph drawing.
 * The shake value shifts the camera center, so every final layer receives the
 * same projection delta and parent/attachment-local separations stay intact. */
export function sceneCameraProjection(
  designSize: readonly [number, number],
  viewportSize: readonly [number, number],
  cameraOffset: readonly [number, number] = [0, 0],
): SceneCameraProjection {
  const designWidth = Math.max(1, designSize[0]);
  const designHeight = Math.max(1, designSize[1]);
  const viewportWidth = Math.max(1, viewportSize[0]);
  const viewportHeight = Math.max(1, viewportSize[1]);
  const viewportAspect = viewportWidth / viewportHeight;
  const designAspect = designWidth / designHeight;
  let viewWidth: number;
  let viewHeight: number;
  if (viewportAspect > designAspect) {
    viewWidth = designWidth;
    viewHeight = viewWidth / viewportAspect;
  } else {
    viewHeight = designHeight;
    viewWidth = viewHeight * viewportAspect;
  }
  const centerX = designWidth / 2 + cameraOffset[0];
  const centerY = designHeight / 2 + cameraOffset[1];
  return {
    left: centerX - viewWidth / 2,
    right: centerX + viewWidth / 2,
    bottom: centerY - viewHeight / 2,
    top: centerY + viewHeight / 2,
    viewWidth,
    viewHeight,
  };
}

export function shouldApplyRootShake(mappedShakePassCount: number): boolean {
  return mappedShakePassCount <= 0;
}

/**
 * Preserve Wallpaper Engine's authored pass order and per-pass resources.
 * Adjacent Shake effects may own different opacity masks, so sharing one
 * material/pass would change both mask ownership and sampling order.
 */
export function orderedShakePassBindings<T>(bindings: readonly T[]): T[][] {
  return bindings.map((binding) => [binding]);
}

/**
 * Native genericimage resolves an image model's selected TEX window into the
 * logical layer extent before the first image-space Effect. The final layer
 * then samples the completed Effect target with identity UVs. Puppet atlases
 * intentionally keep their separate MDL mesh-space contract.
 */
export function legacyEffectPipelineSurface(
  nodeSize: readonly [number, number],
  sourceSize: readonly [number, number],
  sourceUv: { scale: readonly [number, number]; offset: readonly [number, number] },
  hasRasterEffects: boolean,
  puppetAtlas: boolean,
) {
  const materializeSourceWindow = hasRasterEffects && !puppetAtlas;
  const targetSize: [number, number] = puppetAtlas || materializeSourceWindow
    ? [nodeSize[0], nodeSize[1]]
    : [sourceSize[0], sourceSize[1]];
  return {
    targetSize,
    materializeSourceWindow,
    sourceTargetRole: materializeSourceWindow ? "dedicated" as const : "source-texture" as const,
    firstEffectTargetIndex: 0 as const,
    sourceUv: {
      scale: [sourceUv.scale[0], sourceUv.scale[1]] as [number, number],
      offset: [sourceUv.offset[0], sourceUv.offset[1]] as [number, number],
    },
    finalUv: materializeSourceWindow
      ? { scale: [1, 1] as [number, number], offset: [0, 0] as [number, number] }
      : {
        scale: [sourceUv.scale[0], sourceUv.scale[1]] as [number, number],
        offset: [sourceUv.offset[0], sourceUv.offset[1]] as [number, number],
      },
  };
}

const WPE_SHAKE_PERIOD = 6.28318530718;

/** CPU witness for the period used by both WPE's packaged Shake shader and
 * NanoMusic's legacy adapter. WPE calls this engine constant `M_PI_2`, but its
 * authored value is 2*pi rather than the conventional pi/2. */
export function wallpaperShakeCyclePhase(timeSeconds: number, speed: number) {
  const phase = timeSeconds * speed;
  return phase - Math.floor(phase / WPE_SHAKE_PERIOD) * WPE_SHAKE_PERIOD;
}

/** Select the second numeric channel from a reconstructed RG88 sampler, while
 * retaining the legacy display-preview RA contract for non-RG artifacts. */
export function legacyShakeFlowChannels(
  sample: readonly [number, number, number, number],
  reconstructedRg: boolean,
): [number, number] {
  return [sample[0], reconstructedRg ? sample[1] : sample[3]];
}

/** WaterFlow uses the same native RG88 flowmask contract as Shake. The
 * reconstructed upload has an intentionally opaque alpha channel, so reading
 * `.ra` would turn every texel's Y vector into almost +1 and blend several
 * displaced copies of the entire layer. */
export function legacyWaterFlowVector(
  sample: readonly [number, number, number, number],
  reconstructedRg: boolean,
): [number, number] {
  const encoded = legacyShakeFlowChannels(sample, reconstructedRg);
  return [(encoded[0] - 0.498) * 2, -(encoded[1] - 0.498) * 2];
}

type SceneTextRasterStyle = {
  color: [number, number, number];
  opacity: number;
};

type SceneTextRasterLayout = {
  /**
   * WPE's hidden image-layer composites are data buffers for an effect, not
   * visual scene layers.  Textbuffer consumers (scroll/circular text) sample
   * their input from UV x=0 onward, so their string must occupy the leading
   * edge of the backing surface even when the authored visible text node has
   * a centered alignment.  The effect itself is responsible for alignment in
   * its own coordinate system.
   */
  textBuffer?: boolean;
  fontFamily?: string;
};

/** WPE textbuffer samplers consume their authored RGBA UNORM bytes directly. */
export const WPE_TEXT_BUFFER_COLOR_SPACE = THREE.NoColorSpace;

/**
 * Native WPE text buffers are single-level, linearly sampled RGBA8 textures.
 * Do not add mip levels here: layout effects receive the authored buffer size
 * through g_TextureNResolution and native capture confirms this sampler
 * contract for circular_text.
 */
export function configureWpeTextBufferSampling(texture: THREE.Texture) {
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 1;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Preserve text-buffer pixel density when an authored WPE effect samples it
 * offscreen.  A wide string fed into circular_text must not be arbitrarily
 * reduced to 2048px before its polar remap; the existing total-pixel budget
 * and the actual GPU texture limit remain the two hard bounds.
 */
export function sceneTextRasterScale(node: Pick<ImageNodeIR, "size">, maxTextureSize: number, preferredDensity = 1) {
  const safeWidth = Math.max(1, Math.min(16_384, node.size[0]));
  const safeHeight = Math.max(1, Math.min(16_384, node.size[1]));
  const textureLimit = Math.max(1, Math.min(16_384, Math.floor(maxTextureSize) || 2_048));
  const pixelScale = Math.sqrt(4_194_304 / (safeWidth * safeHeight));
  const requestedDensity = THREE.MathUtils.clamp(Number.isFinite(preferredDensity) ? preferredDensity : 1, 1, 4);
  return Math.min(requestedDensity, textureLimit / safeWidth, textureLimit / safeHeight, pixelScale);
}

function sceneTextRasterStyle(
  node: ImageNodeIR,
  timeSeconds: number,
  userPropertyValues: Readonly<Record<string, unknown>>,
): SceneTextRasterStyle {
  const color = evaluateProperty(node.color, timeSeconds, userPropertyValues);
  return {
    color: [
      THREE.MathUtils.clamp(color[0], 0, 1),
      THREE.MathUtils.clamp(color[1], 0, 1),
      THREE.MathUtils.clamp(color[2], 0, 1),
    ],
    opacity: THREE.MathUtils.clamp(evaluateProperty(node.opacity, timeSeconds, userPropertyValues), 0, 1),
  };
}

/** A scripted date can be exported with the bounds of "DAY" or "<Date>".
 * Reserve the widest weekday so a midnight change needs no new GPU texture. */
export function sceneCalendarTextWidth(
  text: NonNullable<ImageNodeIR["rasterText"]>, value: string, width: number, measure: (line: string) => number,
) {
  const binding = text.dynamicBinding;
  if (text.limitWidth || !binding || !["weekday-literals", "weekday", "calendar-date", "clock"].includes(binding.kind)) return width;
  const labels = binding.kind === "weekday-literals" ? binding.labels : [value];
  for (const label of labels) {
    for (const line of label.split(/\r?\n/)) {
      const advance = measure(line) + Math.max(0, Array.from(line).length - 1) * text.spacing[0];
      width = Math.max(width, Math.ceil(advance + 2 * text.padding[0]));
    }
  }
  return Math.min(16_384, width);
}

async function createRasterTextTexture(
  node: ImageNodeIR,
  fontArtifact?: TextureArtifact,
  value = node.rasterText?.value ?? "",
  maxTextureSize = 2_048,
  style: SceneTextRasterStyle = { color: [1, 1, 1], opacity: 1 },
  preferredDensity = 1,
  layout: SceneTextRasterLayout = {},
  fontOwner?: SceneFontOwner,
) {
  if (!node.rasterText) throw new Error("缺少文本栅格描述。");
  const canvas = document.createElement("canvas");
  let family = sceneTextCssFamily(node.rasterText.fontPath, node.id);
  const packageFont = isScenePackageFontPath(node.rasterText.fontPath);
  let fontStatus: "system" | "loaded" | "missing-artifact" | "load-failed" = packageFont ? "missing-artifact" : "system";
  if (packageFont && fontArtifact && typeof FontFace !== "undefined") {
    try {
      if (fontOwner) family = (await fontOwner.load(fontArtifact.url, family)).family;
      else {
        const font = new FontFace(family, `url("${fontArtifact.url}")`);
        await font.load();
        document.fonts.add(font);
      }
      fontStatus = "loaded";
    } catch {
      // Canvas falls back to the local CJK/system stack, but the status is
      // retained on the texture so reports do not claim package-font parity.
      fontStatus = "load-failed";
    }
  }
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建文本 Canvas 2D 上下文。");
  const text = node.rasterText;
  context.font = `${wallpaperTextPointSizePixels(text.pointSize)}px "${family}", "Microsoft YaHei", "PingFang SC", sans-serif`;
  const authoredWidth = Math.max(1, Math.min(16_384, node.size[0]));
  const safeWidth = layout.textBuffer ? authoredWidth
    : sceneCalendarTextWidth(text, value, authoredWidth, line => context.measureText(line).width);
  const safeHeight = Math.max(1, Math.min(16_384, node.size[1]));
  const sizedNode = { ...node, size: [safeWidth, safeHeight] as [number, number] };
  const rasterScale = sceneTextRasterScale(sizedNode, maxTextureSize, preferredDensity);
  const width = Math.max(1, Math.floor(safeWidth * rasterScale));
  const height = Math.max(1, Math.floor(safeHeight * rasterScale));
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > 4_194_304) throw new Error("文本纹理超过 4194304 像素上限。");
  canvas.width = width;
  canvas.height = height;
  drawRasterTextCanvas(sizedNode, canvas, value, style, { ...layout, fontFamily: family });
  const texture = new THREE.CanvasTexture(canvas);
  // Wallpaper Engine exposes text-buffer render targets as RGBA UNORM to the
  // consuming effect shader. The canvas has already received the authored
  // byte-domain text colour; marking it sRGB makes Three decode it a second
  // time before circular_text/scroll shaders blend it (e.g. 22 -> 2), which
  // turns dark ring text into near-invisible dots. Keep this generated WPE
  // buffer in raw shader space; final presentation remains the sole display
  // colour conversion boundary.
  texture.colorSpace = WPE_TEXT_BUFFER_COLOR_SPACE;
  configureWpeTextBufferSampling(texture);
  texture.name = `scene-text-${node.id}`;
  texture.userData.sceneTextFont = { requestedPath: node.rasterText.fontPath, status: fontStatus, family };
  texture.userData.sceneTextLogicalSize = [safeWidth, safeHeight];
  texture.userData.sceneTextRasterDensity = rasterScale;
  texture.userData.sceneTextBuffer = Boolean(layout.textBuffer);
  return texture;
}

// Canvas font bounds omit the font's line gap. Measure CSS normal once
// per text canvas (including that gap), outside subsequent clock updates.
const textLineRatios = new WeakMap<HTMLCanvasElement, number>();
function textLineRatio(canvas: HTMLCanvasElement, family: string) {
  const cached = textLineRatios.get(canvas);
  if (cached !== undefined) return cached;
  const sample = document.createElement("span");
  sample.style.cssText = "position:fixed;visibility:hidden;white-space:pre;line-height:normal;font-size:512px";
  sample.style.fontFamily = `"${family}", "Microsoft YaHei", "PingFang SC", sans-serif`;
  sample.textContent = "M";
  document.body.appendChild(sample);
  const ratio = sample.offsetHeight / 512;
  sample.remove();
  textLineRatios.set(canvas, ratio);
  return ratio;
}

function drawRasterTextCanvas(
  node: ImageNodeIR,
  canvas: HTMLCanvasElement,
  value: string,
  style: SceneTextRasterStyle = { color: [1, 1, 1], opacity: 1 },
  layout: SceneTextRasterLayout = {},
) {
  if (!node.rasterText) throw new Error("缺少文本栅格描述。");
  const rasterText = node.rasterText;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建文本 Canvas 2D 上下文。");
  const safeWidth = Math.max(1, Math.min(16_384, node.size[0]));
  const safeHeight = Math.max(1, Math.min(16_384, node.size[1]));
  const rasterScale = Math.min(canvas.width / safeWidth, canvas.height / safeHeight);
  const width = canvas.width;
  const height = canvas.height;
  const family = layout.fontFamily ?? sceneTextCssFamily(rasterText.fontPath, node.id);
  let fontSize = wallpaperTextPointSizePixels(rasterText.pointSize, rasterScale, layout.textBuffer);
  const letterSpacing = rasterText.spacing[0] * rasterScale;
  let lineHeight = Math.max(1, fontSize * 1.2 + rasterText.spacing[1] * rasterScale);
  const contentBox = sceneTextContentBox(width, height, rasterText.padding, rasterScale);
  context.font = `${fontSize}px "${family}", "Microsoft YaHei", "PingFang SC", sans-serif`;
  const maximumWidth = Math.max(1, contentBox.right - contentBox.left);
  const authoredMaximumWidth = Math.max(1, (rasterText.maxWidth ?? safeWidth) * rasterScale);
  const wrappingWidth = Math.min(maximumWidth, authoredMaximumWidth);
  const measureLine = (line: string) => {
    const glyphs = Array.from(line);
    return glyphs.reduce((total, glyph) => total + context.measureText(glyph).width, 0)
      + Math.max(0, glyphs.length - 1) * letterSpacing;
  };
  const lines = sceneTextLayoutLines(value, {
    limitWidth: rasterText.limitWidth === true,
    maxWidth: wrappingWidth,
    limitRows: rasterText.limitRows === true,
    maxRows: rasterText.maxRows ?? 256,
    ellipsis: rasterText.ellipsis === true,
  }, measureLine);
  // Direct multiline labels must fit their authored canvas. Effect text
  // buffers retain the full point-size ABI used by their shader layout.
  if (!layout.textBuffer && lines.length > 1) {
    const metrics = context.measureText("M");
    const fontHeight = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent;
    if (Number.isFinite(fontHeight) && fontHeight > 0) {
      const advance = textLineRatio(canvas, family) * fontSize;
      lineHeight = Math.max(1, (advance || fontHeight) + rasterText.spacing[1] * rasterScale);
    }
    // Spacing separates baselines. There is no trailing gap below the last row.
    const rowsHeight = (lines.length - 1) * lineHeight + (fontHeight > 0 ? fontHeight : fontSize * 1.2);
    const fit = Math.min(1, (contentBox.bottom - contentBox.top) / rowsHeight);
    fontSize *= fit;
    lineHeight *= fit;
    context.font = `${fontSize}px "${family}", "Microsoft YaHei", "PingFang SC", sans-serif`;
  }
  const contentHeight = lines.length * lineHeight;
  const firstCenterY = rasterText.verticalAlign === "top"
    ? contentBox.top + lineHeight / 2
    : rasterText.verticalAlign === "bottom"
      ? contentBox.bottom - contentHeight + lineHeight / 2
      : (contentBox.top + contentBox.bottom - contentHeight) / 2 + lineHeight / 2;
  context.clearRect(0, 0, width, height);
  const [red, green, blue] = style.color.map((channel) => Math.round(THREE.MathUtils.clamp(channel, 0, 1) * 255));
  context.fillStyle = `rgba(${red}, ${green}, ${blue}, ${THREE.MathUtils.clamp(style.opacity, 0, 1)})`;
  context.textBaseline = "middle";
  const horizontalAlign = layout.textBuffer ? "left" : rasterText.horizontalAlign;
  const drawLine = (line: string, baselineY: number) => {
    if (Math.abs(letterSpacing) < 0.001 || line.length < 2) {
      context.textAlign = horizontalAlign;
      const x = horizontalAlign === "left" ? contentBox.left : horizontalAlign === "right" ? contentBox.right : (contentBox.left + contentBox.right) / 2;
      context.fillText(line, x, baselineY, maximumWidth);
      return;
    }
    const glyphs = Array.from(line);
    const rawWidth = glyphs.reduce((total, glyph) => total + context.measureText(glyph).width, 0) + letterSpacing * (glyphs.length - 1);
    let x = horizontalAlign === "left" ? contentBox.left
      : horizontalAlign === "right" ? contentBox.right - rawWidth
        : (contentBox.left + contentBox.right - rawWidth) / 2;
    context.textAlign = "left";
    for (const glyph of glyphs) {
      context.fillText(glyph, x, baselineY, maximumWidth);
      x += context.measureText(glyph).width + letterSpacing;
    }
  };
  if (!layout.textBuffer) {
    context.textBaseline = "alphabetic";
    // Native positions lines using the font ascent/descent, even for
    // strings whose ink has no descenders or uses a fallback CJK glyph.
    const metrics = context.measureText("M");
    if (Number.isFinite(metrics.fontBoundingBoxAscent) && Number.isFinite(metrics.fontBoundingBoxDescent)) {
      const span = (lines.length - 1) * lineHeight;
      const baseline = rasterText.verticalAlign === "top" ? contentBox.top + metrics.fontBoundingBoxAscent
        : rasterText.verticalAlign === "bottom" ? contentBox.bottom - metrics.fontBoundingBoxDescent - span
        : (contentBox.top + contentBox.bottom + metrics.fontBoundingBoxAscent - span) / 2;
      lines.forEach((line, index) => drawLine(line, baseline + index * lineHeight));
      return;
    }
    context.textBaseline = "middle";
  }
  lines.forEach((line, index) => drawLine(line, firstCenterY + index * lineHeight));
}

/**
 * WPE text `padding` reserves render-target margin for downstream effects; it
 * is not CSS-style content padding. Applying it as an inset compresses short
 * clock/date layers (whose padding can exceed their logical width) to a
 * one-pixel draw box.
 */
export function sceneTextContentBox(width: number, height: number, _padding: readonly [number, number], _rasterScale = 1) {
  return { left: 0, top: 0, right: Math.max(1, width), bottom: Math.max(1, height) };
}

export function sceneTextLayoutLines(
  value: string,
  options: { limitWidth: boolean; maxWidth: number; limitRows: boolean; maxRows: number; ellipsis: boolean },
  measure: (line: string) => number,
) {
  const paragraphs = value.slice(0, 8192).split(/\r?\n/).slice(0, 256);
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    if (!options.limitWidth) {
      lines.push(paragraph);
      continue;
    }
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }
    let line = words[0]!;
    for (const word of words.slice(1)) {
      const candidate = `${line} ${word}`;
      if (measure(candidate) <= options.maxWidth) line = candidate;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  if (!options.limitRows || lines.length <= options.maxRows) return lines.slice(0, 256);
  const limited = lines.slice(0, Math.max(1, options.maxRows));
  if (!options.ellipsis) return limited;
  let last = limited.at(-1) ?? "";
  while (last.length > 0 && measure(`${last}…`) > options.maxWidth) last = last.slice(0, -1);
  limited[limited.length - 1] = `${last}…`;
  return limited;
}

/**
 * Wallpaper Engine stores text size in typographic points, while text-layer
 * geometry and Canvas rasterization use scene design pixels. Direct text
 * measurements with two fonts match 300 dpi. Effect input buffers retain
 * their independently calibrated four-pixel-per-point sampling layout.
 */
export function wallpaperTextPointSizePixels(pointSize: number, rasterScale = 1, textBuffer = false) {
  const safePointSize = Number.isFinite(pointSize) ? Math.max(1, pointSize) : 1;
  const safeRasterScale = Number.isFinite(rasterScale) ? Math.max(0, rasterScale) : 1;
  return Math.max(1, safePointSize * (textBuffer ? 4 : 300 / 72) * safeRasterScale);
}

/** Scene object `angles` are serialized in radians, matching Three.js Euler. */
export function wallpaperSceneEulerRadians(angles: readonly [number, number, number]): [number, number, number] {
  return [
    Number.isFinite(angles[0]) ? angles[0] : 0,
    Number.isFinite(angles[1]) ? angles[1] : 0,
    Number.isFinite(angles[2]) ? angles[2] : 0,
  ];
}

function createShakeMaterial(
  map: THREE.Texture,
  bindings: { effect: ShakeLocalEffectIR; flowMap: THREE.Texture; opacityMask?: THREE.Texture }[],
) {
  if (bindings.length === 0 || bindings.length > 5) throw new Error("Shake Pass 仅接受 1 至 5 组局部位移。");
  const fallback = bindings[0];
  const at = (index: number) => bindings[index] ?? fallback;
  const motion = (index: number) => {
    const effect = at(index).effect;
    return new THREE.Vector4(effect.speed, effect.strength, effect.bounds[0], effect.bounds[1]);
  };
  const friction = (index: number) => new THREE.Vector2(...at(index).effect.friction);
  const direction = (index: number) => at(index).effect.direction;
  const opacityMask = bindings[0].opacityMask ?? fallback.flowMap;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uFlowMap0: { value: at(0).flowMap },
      uFlowMap1: { value: at(1).flowMap },
      uFlowMap2: { value: at(2).flowMap },
      uFlowMap3: { value: at(3).flowMap },
      uFlowMap4: { value: at(4).flowMap },
      uFlowPackedRg0: { value: at(0).flowMap.userData.wpeRgSampler === true ? 1 : 0 },
      uFlowPackedRg1: { value: at(1).flowMap.userData.wpeRgSampler === true ? 1 : 0 },
      uFlowPackedRg2: { value: at(2).flowMap.userData.wpeRgSampler === true ? 1 : 0 },
      uFlowPackedRg3: { value: at(3).flowMap.userData.wpeRgSampler === true ? 1 : 0 },
      uFlowPackedRg4: { value: at(4).flowMap.userData.wpeRgSampler === true ? 1 : 0 },
      uOpacityMask: { value: opacityMask },
      uShakeMotion0: { value: motion(0) },
      uShakeMotion1: { value: motion(1) },
      uShakeMotion2: { value: motion(2) },
      uShakeMotion3: { value: motion(3) },
      uShakeMotion4: { value: motion(4) },
      uShakeFriction0: { value: friction(0) },
      uShakeFriction1: { value: friction(1) },
      uShakeFriction2: { value: friction(2) },
      uShakeFriction3: { value: friction(3) },
      uShakeFriction4: { value: friction(4) },
      uShakeDirection0: { value: direction(0) },
      uShakeDirection1: { value: direction(1) },
      uShakeDirection2: { value: direction(2) },
      uShakeDirection3: { value: direction(3) },
      uShakeDirection4: { value: direction(4) },
      uShakeCount: { value: bindings.length },
      uOpacityEnabled: { value: bindings[0].opacityMask ? 1 : 0 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uFlowMap0;
      uniform sampler2D uFlowMap1;
      uniform sampler2D uFlowMap2;
      uniform sampler2D uFlowMap3;
      uniform sampler2D uFlowMap4;
      uniform float uFlowPackedRg0;
      uniform float uFlowPackedRg1;
      uniform float uFlowPackedRg2;
      uniform float uFlowPackedRg3;
      uniform float uFlowPackedRg4;
      uniform sampler2D uOpacityMask;
      uniform vec4 uShakeMotion0;
      uniform vec4 uShakeMotion1;
      uniform vec4 uShakeMotion2;
      uniform vec4 uShakeMotion3;
      uniform vec4 uShakeMotion4;
      uniform vec2 uShakeFriction0;
      uniform vec2 uShakeFriction1;
      uniform vec2 uShakeFriction2;
      uniform vec2 uShakeFriction3;
      uniform vec2 uShakeFriction4;
      uniform float uShakeDirection0;
      uniform float uShakeDirection1;
      uniform float uShakeDirection2;
      uniform float uShakeDirection3;
      uniform float uShakeDirection4;
      uniform float uShakeCount;
      uniform float uOpacityEnabled;
      uniform float uTime;
      varying vec2 vUv;
      vec2 applyShake(vec2 sourceUv, vec4 flowSample, float packedRg, vec4 motion, vec2 friction, float directionMode) {
        float phase = motion.x * uTime;
        float offsetValue = sin(fract(phase / ${WPE_SHAKE_PERIOD}) * ${WPE_SHAKE_PERIOD}) * 0.498 + 0.5;
        float directionBranch = step(0.0, cos(phase));
        float easedDown = 1.0 - pow(max(0.0, 1.0 - offsetValue), friction.x);
        float easedUp = pow(max(0.0, offsetValue), friction.y);
        offsetValue = mix(easedDown, easedUp, directionBranch);
        offsetValue = clamp((offsetValue - motion.z) / max(0.0001, motion.w - motion.z), 0.0, 1.0);
        if (directionMode < 0.5) offsetValue = offsetValue * 2.0 - 1.0;
        else if (directionMode > 1.5) offsetValue -= 1.0;
        vec2 encodedFlow = mix(flowSample.ra, flowSample.rg, step(0.5, packedRg));
        vec2 flowVector = (encodedFlow - vec2(0.498)) * 2.0;
        // WPE flow maps encode vectors in a top-left UV basis. Three's
        // off-screen effect quads use bottom-left UVs, so the Y component is
        // contravariant even though the sampled texture itself is flipY'd.
        flowVector.y = -flowVector.y;
        return clamp(sourceUv + flowVector * offsetValue * motion.y * motion.y, vec2(0.0), vec2(1.0));
      }
      void main() {
        vec2 displacedUv = vUv;
        if (uShakeCount > 4.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap4, displacedUv), uFlowPackedRg4, uShakeMotion4, uShakeFriction4, uShakeDirection4);
        if (uShakeCount > 3.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap3, displacedUv), uFlowPackedRg3, uShakeMotion3, uShakeFriction3, uShakeDirection3);
        if (uShakeCount > 2.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap2, displacedUv), uFlowPackedRg2, uShakeMotion2, uShakeFriction2, uShakeDirection2);
        if (uShakeCount > 1.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap1, displacedUv), uFlowPackedRg1, uShakeMotion1, uShakeFriction1, uShakeDirection1);
        if (uShakeCount > 0.5) {
          vec2 baseUv = displacedUv;
          vec2 shiftedUv = applyShake(baseUv, texture2D(uFlowMap0, baseUv), uFlowPackedRg0, uShakeMotion0, uShakeFriction0, uShakeDirection0);
          if (uOpacityEnabled > 0.5) {
            float maskValue = texture2D(uOpacityMask, shiftedUv).r;
            gl_FragColor = mix(texture2D(uMap, baseUv), texture2D(uMap, shiftedUv), maskValue);
            return;
          }
          displacedUv = shiftedUv;
        }
        gl_FragColor = texture2D(uMap, displacedUv);
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  return material;
}

function createGlitterMaterial(
  map: THREE.Texture,
  effect: GlitterEffectIR,
  mask: THREE.Texture | undefined,
  baseAspect: number,
) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uMask: { value: mask ?? map },
      uMaskEnabled: { value: mask ? 1 : 0 },
      uGlitterParams: { value: new THREE.Vector4(effect.speed, effect.density, effect.scale, effect.opacity) },
      uGlitterColor: { value: new THREE.Color(effect.color[0], effect.color[1], effect.color[2]) },
      uBaseAspect: { value: Number.isFinite(baseAspect) && baseAspect > 0 ? baseAspect : 1 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uMask;
      uniform float uMaskEnabled;
      uniform vec4 uGlitterParams;
      uniform vec3 uGlitterColor;
      uniform float uBaseAspect;
      uniform float uTime;
      varying vec2 vUv;
      float randomValue(vec2 position) {
        return fract(sin(dot(position, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float smoothNoise(vec2 position) {
        vec2 cell = floor(position);
        vec2 local = fract(position);
        local = local * local * (3.0 - 2.0 * local);
        float a = randomValue(cell);
        float b = randomValue(cell + vec2(1.0, 0.0));
        float c = randomValue(cell + vec2(0.0, 1.0));
        float d = randomValue(cell + vec2(1.0, 1.0));
        return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
      }
      void main() {
        vec4 albedo = texture2D(uMap, vUv);
        vec2 glitterCoords = vec2(vUv.x * uBaseAspect, vUv.y) * uGlitterParams.z * 5.0;
        float noiseR = smoothNoise(glitterCoords);
        float noiseG = smoothNoise(glitterCoords + vec2(37.17, 91.53));
        noiseR *= 1.0 - noiseG;
        float density = uGlitterParams.y * uGlitterParams.y;
        float timer = fract(noiseR * 100.0 + uTime * uGlitterParams.x * density);
        float halfWidth = max(0.0001, density * 0.5);
        float glitter = smoothstep(0.5 - halfWidth, 0.5, timer) * (1.0 - smoothstep(0.5, 0.5 + halfWidth, timer));
        glitter = smoothstep(0.5, 1.0, glitter);
        glitter *= glitter;
        float maskValue = uMaskEnabled > 0.5 ? texture2D(uMask, vUv).r : 1.0;
        vec3 glitterColor = uGlitterColor * glitter;
        vec3 screenColor = vec3(1.0) - (vec3(1.0) - albedo.rgb) * (vec3(1.0) - glitterColor);
        albedo.rgb = mix(albedo.rgb, screenColor, uGlitterParams.w * maskValue);
        gl_FragColor = albedo;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  return material;
}

function createGodRaysPrepareMaterial(map: THREE.Texture, effect: GodRaysEffectIR, mask: THREE.Texture | undefined) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uMask: { value: mask ?? map },
      uMaskEnabled: { value: mask ? 1 : 0 },
      uThresholdNoise: { value: new THREE.Vector4(effect.threshold, effect.noiseAmount, effect.noiseScale, effect.noiseSmoothness) },
      uNoiseSpeed: { value: effect.noiseSpeed },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uMask;
      uniform float uMaskEnabled;
      uniform vec4 uThresholdNoise;
      uniform float uNoiseSpeed;
      uniform float uTime;
      varying vec2 vUv;
      float randomValue(vec2 position) {
        return fract(sin(dot(position, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float smoothNoise(vec2 position) {
        vec2 cell = floor(position);
        vec2 local = fract(position);
        local = local * local * (3.0 - 2.0 * local);
        float a = randomValue(cell);
        float b = randomValue(cell + vec2(1.0, 0.0));
        float c = randomValue(cell + vec2(0.0, 1.0));
        float d = randomValue(cell + vec2(1.0, 1.0));
        return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
      }
      void main() {
        vec4 sourceColor = texture2D(uMap, vUv);
        float maskValue = uMaskEnabled > 0.5 ? texture2D(uMask, vUv).r : 1.0;
        vec2 timeOffset = vec2(uTime, -uTime * 0.5) * uNoiseSpeed;
        float noise0 = smoothNoise((vUv + timeOffset) * uThresholdNoise.z);
        float noise1 = smoothNoise((vec2(vUv.y, -vUv.x) + timeOffset.yx) * uThresholdNoise.z * 0.633);
        float noiseValue = mix(sourceColor.a, sourceColor.a * noise0 * noise1, uThresholdNoise.y);
        float noiseAlpha = smoothstep(0.5 - uThresholdNoise.w, 0.5 + uThresholdNoise.w, noiseValue);
        float luminance = dot(vec3(0.11, 0.59, 0.3), sourceColor.rgb * sourceColor.a);
        // "active" is a reserved word in GLSL ES 3.00; name the mask otherwise.
        float rayVisibility = step(uThresholdNoise.x, luminance) * maskValue;
        gl_FragColor = vec4(sourceColor.rgb * sourceColor.a * rayVisibility, rayVisibility * noiseAlpha);
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
  return material;
}

function createGodRaysCastMaterial(map: THREE.Texture, effect: GodRaysEffectIR) {
  const sampleCount = effect.samples;
  const sampleDrop = sampleCount - 1;
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uCenterLength: { value: new THREE.Vector3(effect.center[0], effect.center[1], effect.rayLength) },
      uRayColor: { value: new THREE.Color(effect.color[0], effect.color[1], effect.color[2]) },
      uIntensity: { value: effect.intensity },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uCenterLength;
      uniform vec3 uRayColor;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        vec2 directionVector = uCenterLength.xy - vUv;
        float distanceValue = length(directionVector);
        vec2 direction = directionVector / max(0.00001, distanceValue);
        float rayDistance = distanceValue * uCenterLength.z;
        vec2 sampleUv = vUv + direction * rayDistance;
        vec2 sampleStep = direction * rayDistance / ${sampleDrop.toFixed(1)};
        vec4 rays = vec4(0.0);
        for (int index = 0; index < ${sampleCount}; index += 1) {
          rays += texture2D(uMap, clamp(sampleUv, vec2(0.0), vec2(1.0))) * (float(index) / ${sampleDrop.toFixed(1)});
          sampleUv -= sampleStep;
        }
        float scale = uIntensity * ${sampleCount === 50 ? "0.06" : "0.1"};
        gl_FragColor = vec4(rays.rgb * uRayColor * scale, clamp(rays.a * scale, 0.0, 1.0));
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createTextureCopyMaterial(
  map: THREE.Texture,
  uvRepeat: readonly [number, number] = [1, 1],
  uvOffset: readonly [number, number] = [0, 0],
) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uUvRepeat: { value: new THREE.Vector2(...uvRepeat) },
      uUvOffset: { value: new THREE.Vector2(...uvOffset) },
      // Retains the shared animation-material update ABI; source-window
      // materialization itself is time independent.
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec2 uUvRepeat;
      uniform vec2 uUvOffset;
      varying vec2 vUv;
      void main() { gl_FragColor = texture2D(uMap, vUv * uUvRepeat + uUvOffset); }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createOpacityEffectMaterial(
  map: THREE.Texture,
  alpha: number,
  mask: THREE.Texture | undefined,
  maskUvScale: [number, number],
) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uMask: { value: mask ?? map },
      uMaskEnabled: { value: mask ? 1 : 0 },
      uMaskUvScale: { value: new THREE.Vector2(...maskUvScale) },
      uAlpha: { value: THREE.MathUtils.clamp(alpha, 0, 1) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uMask;
      uniform float uMaskEnabled;
      uniform vec2 uMaskUvScale;
      uniform float uAlpha;
      varying vec2 vUv;
      void main() {
        vec4 color = texture2D(uMap, vUv);
        float maskValue = uMaskEnabled > 0.5 ? texture2D(uMask, vUv * uMaskUvScale).r : 1.0;
        color.a *= maskValue * uAlpha;
        gl_FragColor = color;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createSpinMaterial(map: THREE.Texture, effect: SpinEffectIR, aspect: number) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uTime: { value: 0 },
      uMotion: { value: new THREE.Vector4(effect.speed, effect.ratio, effect.axis, effect.phase) },
      uCenter: { value: new THREE.Vector2(...effect.center) },
      uMaskShape: { value: new THREE.Vector2(effect.size, effect.feather) },
      uAspect: { value: Number.isFinite(aspect) && aspect > 0 ? aspect : 1 },
      uElliptical: { value: effect.elliptical ? 1 : 0 },
      uRepeat: { value: effect.repeat ? 1 : 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform vec4 uMotion;
      uniform vec2 uCenter;
      uniform vec2 uMaskShape;
      uniform float uAspect;
      uniform float uElliptical;
      uniform float uRepeat;
      varying vec2 vUv;
      vec2 rotateVector(vec2 value, float angle) {
        float sine = sin(angle);
        float cosine = cos(angle);
        return vec2(value.x * cosine - value.y * sine, value.x * sine + value.y * cosine);
      }
      void main() {
        vec2 local = vUv - uCenter;
        local.x *= uAspect;
        if (uElliptical > 0.5) {
          local = rotateVector(local, uMotion.z);
          local.x *= uMotion.y;
        }
        vec2 softMaskLocal = local;
        local = rotateVector(local, uMotion.x * uTime + uMotion.w * 6.28318530718);
        if (uElliptical > 0.5) {
          local.x /= max(0.001, uMotion.y);
          local = rotateVector(local, -uMotion.z);
          softMaskLocal = rotateVector(softMaskLocal, -uMotion.z);
        }
        local.x /= max(0.001, uAspect);
        vec2 spunUv = local + uCenter;
        if (uRepeat > 0.5) spunUv = fract(spunUv);
        float localMask = 1.0 - smoothstep(uMaskShape.x - uMaskShape.y, uMaskShape.x + uMaskShape.y + 0.00001, length(softMaskLocal));
        gl_FragColor = mix(texture2D(uMap, vUv), texture2D(uMap, spunUv), localMask);
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createFisheyeMaterial(map: THREE.Texture, effect: FisheyeEffectIR) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uSize: { value: effect.size },
      uDistortion: { value: effect.distortion },
      uCenter: { value: new THREE.Vector2(...effect.center) },
      uBackground: { value: effect.background ? 1 : 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uSize;
      uniform float uDistortion;
      uniform vec2 uCenter;
      uniform float uBackground;
      varying vec2 vUv;
      void main() {
        const float maxFactor = 0.9998476951563913;
        vec2 xy = (vUv - uCenter) * 2.0 / max(0.01, uSize);
        float distanceValue = length(xy);
        vec2 warpedUv = vUv;
        float alpha = 1.0;
        if (distanceValue < 2.0 - maxFactor) {
          float projected = length(xy * maxFactor);
          float z = sqrt(max(0.0, 1.0 - projected * projected));
          float radius = atan(projected, z) / 3.14159265359;
          float phi = atan(xy.y, xy.x);
          warpedUv = vec2(radius * cos(phi), radius * sin(phi)) * uSize + uCenter;
        } else if (uBackground < 0.5) {
          alpha = 0.0;
        }
        vec4 color = texture2D(uMap, mix(vUv, warpedUv, uDistortion));
        color.a *= alpha;
        gl_FragColor = color;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function gaussianBlurSamples(kernel: 3 | 7 | 13) {
  const weights = kernel === 3
    ? [0.25, 0.5, 0.25]
    : kernel === 13
      ? [0.018544, 0.034167, 0.056332, 0.083333, 0.109719, 0.129618, 0.136574, 0.129618, 0.109719, 0.083333, 0.056332, 0.034167, 0.018544]
      : [0.071303, 0.131514, 0.189879, 0.214607, 0.189879, 0.131514, 0.071303];
  const radius = Math.floor(weights.length / 2);
  return weights.map((weight, index) => {
    const offset = index - radius;
    const uv = offset === 0 ? "vUv" : `vUv + uStep * ${offset.toFixed(1)}`;
    return `${index === 0 ? "vec4 color =" : "color +="} texture2D(uMap, ${uv}) * ${weight.toFixed(6)};`;
  }).join("\n        ");
}

function createGaussianBlurMaterial(map: THREE.Texture, stepX: number, stepY: number, kernel: 3 | 7 | 13 = 7) {
  const samples = gaussianBlurSamples(kernel);
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uStep: { value: new THREE.Vector2(stepX, stepY) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec2 uStep;
      varying vec2 vUv;
      void main() {
        ${samples}
        gl_FragColor = color;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createPreciseBlurMaterial(
  map: THREE.Texture,
  previousMap: THREE.Texture,
  mask: THREE.Texture | undefined,
  stepX: number,
  stepY: number,
  kernel: 3 | 7 | 13,
  blurAlpha: boolean,
) {
  const samples = gaussianBlurSamples(kernel);
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uPreviousMap: { value: previousMap },
      uMaskMap: { value: mask ?? previousMap },
      uStep: { value: new THREE.Vector2(stepX, stepY) },
      uHasMask: { value: mask ? 1 : 0 },
      uBlurAlpha: { value: blurAlpha ? 1 : 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uPreviousMap;
      uniform sampler2D uMaskMap;
      uniform vec2 uStep;
      uniform float uHasMask;
      uniform float uBlurAlpha;
      varying vec2 vUv;
      void main() {
        ${samples}
        vec4 previous = texture2D(uPreviousMap, vUv);
        float amount = uHasMask > 0.5 ? texture2D(uMaskMap, vUv).r : 1.0;
        color = mix(previous, color, clamp(amount, 0.0, 1.0));
        if (uBlurAlpha < 0.5) color.a = previous.a;
        gl_FragColor = color;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createBlurCombineMaterial(map: THREE.Texture, blurMap: THREE.Texture, mask: THREE.Texture | undefined, blurAlpha: boolean) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uBlurMap: { value: blurMap },
      uMaskMap: { value: mask ?? map },
      uHasMask: { value: mask ? 1 : 0 },
      uBlurAlpha: { value: blurAlpha ? 1 : 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uBlurMap;
      uniform sampler2D uMaskMap;
      uniform float uHasMask;
      uniform float uBlurAlpha;
      varying vec2 vUv;
      void main() {
        vec4 source = texture2D(uMap, vUv);
        vec4 blurred = texture2D(uBlurMap, vUv);
        if (uBlurAlpha < 0.5) blurred.a = source.a;
        float amount = uHasMask > 0.5 ? texture2D(uMaskMap, vUv).r : 1.0;
        gl_FragColor = mix(source, blurred, clamp(amount, 0.0, 1.0));
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createGodRaysCombineMaterial(map: THREE.Texture, raysMap: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uRaysMap: { value: raysMap },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uRaysMap;
      varying vec2 vUv;
      void main() {
        vec4 albedo = texture2D(uMap, vUv);
        vec4 rays = texture2D(uRaysMap, vUv);
        vec3 screenColor = vec3(1.0) - (vec3(1.0) - albedo.rgb) * (vec3(1.0) - clamp(rays.rgb, 0.0, 1.0));
        albedo.rgb = mix(albedo.rgb, screenColor, clamp(rays.a, 0.0, 1.0));
        albedo.a = clamp(albedo.a + rays.a, 0.0, 1.0);
        gl_FragColor = albedo;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

/**
 * Exact portable subset of Wallpaper Engine's multi-stage wave material.
 *
 * The IR gate only admits the source shader's default two-node permutation
 * (mask + no feather/damping/time-offset).  Every effect remains a separate
 * UV pass, composed in reverse source order just as a ping-pong pass chain
 * samples its predecessor.  This is intentionally a material capability
 * contract, not a Workshop/file/name exception.
 */
function createMultiStageWaveMaterial(
  map: THREE.Texture,
  bindings: MultiStageWaveTextureBinding[],
  width: number,
  height: number,
  tint: THREE.Color,
  opacity: number,
  offscreen: boolean,
) {
  const boundedBindings = bindings.slice(0, 8);
  const uniforms: Record<string, THREE.IUniform> = {
    uMap: { value: map },
    uTime: { value: 0 },
    uTint: { value: tint.clone() },
    uOpacity: { value: opacity },
    uResolution: { value: new THREE.Vector2(Math.max(1, width), Math.max(1, height)) },
    uUvRepeat: { value: map.repeat.clone() },
    uUvOffset: { value: map.offset.clone() },
  };
  for (const [index, { effect, mask }] of boundedBindings.entries()) {
    if (mask) uniforms[`uMultiStageMask${index}`] = { value: mask };
    uniforms[`uMultiStageMotion${index}`] = { value: new THREE.Vector4(effect.speed, effect.scale, effect.exponent, effect.strength) };
    uniforms[`uMultiStageCenters${index}`] = { value: new THREE.Vector4(...effect.centers[0], ...effect.centers[1]) };
    uniforms[`uMultiStageSizes${index}`] = { value: new THREE.Vector2(...effect.sizes) };
    uniforms[`uMultiStageTimeOffsets${index}`] = { value: new THREE.Vector2(...effect.timeOffsets) };
    uniforms[`uMultiStageTimeOffsetEnabled${index}`] = { value: effect.timeOffset ? 1 : 0 };
    uniforms[`uMultiStageDirection${index}`] = { value: effect.directionOffset };
    uniforms[`uMultiStageGlobalRotation${index}`] = { value: effect.globalRotation ? 1 : 0 };
  }
  const uniformDeclarations = boundedBindings.map(({ mask }, index) => `
      ${mask ? `uniform sampler2D uMultiStageMask${index};` : ""}
      uniform vec4 uMultiStageMotion${index};
      uniform vec4 uMultiStageCenters${index};
      uniform vec2 uMultiStageSizes${index};
      uniform vec2 uMultiStageTimeOffsets${index};
      uniform float uMultiStageTimeOffsetEnabled${index};
      uniform float uMultiStageDirection${index};
      uniform float uMultiStageGlobalRotation${index};`).join("\n");
  const waveFunctions = boundedBindings.map(({ mask }, index) => `
      vec2 applyMultiStageWave${index}(vec2 sourceUv) {
        vec2 p1 = uMultiStageCenters${index}.xy;
        vec2 p2 = uMultiStageCenters${index}.zw;
        vec2 sourceDirection = normalize(p2 - p1);
        vec2 normalDirection = vec2(sourceDirection.y, -sourceDirection.x);
        vec2 equalScale = vec2(
          max(1.0, uResolution.x / uResolution.y),
          max(1.0, uResolution.y / uResolution.x)
        );
        vec2 stageDirection = sourceDirection * equalScale;
        float r1 = uMultiStageSizes${index}.x;
        float r2 = uMultiStageSizes${index}.y;
        float lengthAlongStage = dot(p2 - p1, stageDirection) + r2;
        vec2 relativePos = sourceUv - p1;
        vec2 stagePos = vec2(dot(relativePos, stageDirection), abs(dot(relativePos, normalDirection)));
        float heightAtStage = mix(r1, r2, stagePos.x / max(0.000001, lengthAlongStage - r2));
        float stageMask = step(stagePos.x, lengthAlongStage) * step(-r1, stagePos.x) * step(stagePos.y, heightAtStage);
        float weight = min(1.0, smoothstep(-r1, lengthAlongStage, stagePos.x) + step(heightAtStage, stagePos.y));
        vec2 rotatingDirection = vec2(
          sourceDirection.x * cos(uMultiStageDirection${index}) - sourceDirection.y * sin(uMultiStageDirection${index}),
          sourceDirection.x * sin(uMultiStageDirection${index}) + sourceDirection.y * cos(uMultiStageDirection${index})
        );
        float useGlobalRotation = step(0.5, uMultiStageGlobalRotation${index});
        vec2 phaseDirection = mix(stageDirection, rotatingDirection, useGlobalRotation);
        vec2 offsetDirection = mix(normalDirection, vec2(rotatingDirection.y, -rotatingDirection.x), useGlobalRotation);
        float distanceValue = -uTime * uMultiStageMotion${index}.x + dot(sourceUv, phaseDirection) * uMultiStageMotion${index}.y;
        distanceValue += uMultiStageTimeOffsetEnabled${index} * (uMultiStageTimeOffsets${index}.x + 3.141592653589793) * 0.5;
        float wave = -sin(distanceValue);
        wave = sign(wave) * pow(abs(wave), uMultiStageMotion${index}.z);
        vec2 offset = wave * offsetDirection * uMultiStageMotion${index}.w * uMultiStageMotion${index}.w * (500.0 / uResolution);
        float parentMask = ${mask ? `texture2D(uMultiStageMask${index}, sourceUv).r` : "1.0"};
        return sourceUv + offset * weight * stageMask * parentMask;
      }`).join("\n");
  const orderedApplications = [...boundedBindings.keys()].reverse().map((index) => `displacedUv = applyMultiStageWave${index}(displacedUv);`).join("\n        ");
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform vec2 uResolution;
      uniform vec2 uUvRepeat;
      uniform vec2 uUvOffset;
      varying vec2 vUv;
      ${uniformDeclarations}
      ${waveFunctions}
      void main() {
        vec2 displacedUv = vUv;
        ${orderedApplications}
        vec4 color = texture2D(uMap, displacedUv * uUvRepeat + uUvOffset);
        gl_FragColor = vec4(color.rgb * uTint, color.a * uOpacity);
        ${offscreen ? "" : "#include <tonemapping_fragment>\n#include <colorspace_fragment>"}
      }
    `,
    transparent: !offscreen,
    blending: offscreen ? THREE.NoBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function createLayerAnimationMaterial(
  map: THREE.Texture,
  irisMaskMaps: { texture: THREE.Texture; uvScale: [number, number] }[],
  waterWaves: WaterWaveBinding[],
  waterWaveAtlases: THREE.Texture[],
  packWaves: boolean,
  foliage: { effect: FoliageSwayEffectIR; mask?: THREE.Texture; noise?: THREE.Texture; maskUvScale?: [number, number] } | undefined,
  swings: SwingBinding[],
  ripple: { effect: WaterRippleEffectIR; mask?: THREE.Texture; normal: THREE.Texture; maskUvScale?: [number, number] } | undefined,
  baseAspect: number,
  effectOrder: LayerDisplacementOrder[],
  tint: THREE.Color,
  opacity: number,
  offscreen: boolean,
) {
  const fallbackMask = irisMaskMaps[0]?.texture ?? waterWaveAtlases[0] ?? foliage?.mask ?? ripple?.mask;
  const firstMask = irisMaskMaps[0]?.texture ?? fallbackMask;
  const secondMask = irisMaskMaps[1]?.texture ?? firstMask;
  const waveMotion = ({ direction, speed, scale }: Pick<WaterWaveEffectIR, "direction" | "speed" | "scale">) =>
    new THREE.Vector4(-Math.sin(direction), Math.cos(direction), speed, scale);
  const displacementUniforms: Record<string, THREE.IUniform> = {};
  const displacementDeclarations: string[] = [];
  function displacementUniform(type: string, name: string, value: unknown) {
    displacementDeclarations.push(`uniform ${type} ${name};`);
    displacementUniforms[name] = { value };
    return name;
  }
  waterWaveAtlases.forEach((texture, index) => displacementUniform("sampler2D", `uWaveAtlas${index}`, texture));
  function waveSample(slot: number) {
    const { atlas, channel } = packWaves ? waterWaveShaderSlot(slot) : { atlas: slot, channel: "r" };
    return `texture2D(uWaveAtlas${atlas}, displacedUv).${channel}`;
  }
  const orderedUvOperations = [...effectOrder].reverse().map((effect, operationIndex) => {
    if (effect.kind === "iris") {
      const index = Math.min(1, Math.max(0, effect.index));
      return `float irisMask${operationIndex} = texture2D(uMaskMap${index}, displacedUv * uMaskUvScale${index}).r;\n        displacedUv = clamp(displacedUv + uIrisOffset${index} * irisMask${operationIndex}, vec2(0.0), vec2(1.0));`;
    }
    if (effect.kind === "water-wave") {
      const index = Math.min(layerWaterWaveCapacity - 1, Math.max(0, effect.index));
      const { effect: wave, projection, maskSlot, timeSlot } = waterWaves[index];
      const { secondWave } = wave;
      const mask = maskSlot === undefined ? "1.0" : waveSample(maskSlot);
      // WE common.h defines M_PI_2 as a full turn.
      const phase = timeSlot === undefined ? "0.0" : `(${waveSample(timeSlot)} * 6.28318530718)`;
      const matrix = projection ? displacementUniform("mat3", `uWaveProjection${index}`, projection) : "mat3(1.0)";
      displacementUniform("vec4", `uWaveMotion${index}`, waveMotion(wave));
      displacementUniform("vec2", `uWaveShape${index}`, new THREE.Vector2(wave.exponent, wave.strength));
      if (secondWave) {
        displacementUniform("vec4", `uSecondMotion${index}`, waveMotion(secondWave));
        displacementUniform("vec2", `uSecondShape${index}`, new THREE.Vector2(secondWave.exponent, secondWave.offset));
      }
      return `{
        vec3 projected = ${matrix} * vec3(displacedUv.x, 1.0 - displacedUv.y, 1.0);
        float phase = ${phase};
        float amount = waveValue(projected, uWaveMotion${index}, uWaveShape${index}.x, uTime, phase);
        ${secondWave ? `amount *= waveValue(projected, uSecondMotion${index}, uSecondShape${index}.x, uTime + uSecondShape${index}.y, phase);` : ""}
        float strength = uWaveShape${index}.y;
        displacedUv = clamp(displacedUv + amount * uWaveMotion${index}.yx * strength * strength * ${mask}, 0.0, 1.0);
      }`;
    }
    if (effect.kind === "foliage-sway") return "displacedUv = applyFoliageSway(displacedUv);";
    if (effect.kind === "swing") {
      const { effect: swing, mask } = swings[effect.index];
      const suffix = effect.index;
      const motion = displacementUniform("vec4", `uSwingMotion${suffix}`, new THREE.Vector4(swing.speed, swing.amount, swing.phase, swing.center));
      const points = displacementUniform("vec4", `uSwingPoints${suffix}`, new THREE.Vector4(...swing.point0, ...swing.point1));
      const shape = displacementUniform("vec3", `uSwingShape${suffix}`, new THREE.Vector3(swing.size, swing.feather, swing.doubleSided ? 1 : 0));
      const weight = mask ? `texture2D(${displacementUniform("sampler2D", `uSwingMask${suffix}`, mask)}, displacedUv).r` : "1.0";
      return `displacedUv = applySwing(displacedUv, ${motion}, ${points}, ${shape}, ${weight});`;
    }
    return "displacedUv = applyWaterRipple(displacedUv);";
  }).join("\n        ");
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uMaskMap0: { value: firstMask },
      uMaskMap1: { value: secondMask },
      uMaskUvScale0: { value: new THREE.Vector2(...(irisMaskMaps[0]?.uvScale ?? [1, 1])) },
      uMaskUvScale1: { value: new THREE.Vector2(...(irisMaskMaps[1]?.uvScale ?? irisMaskMaps[0]?.uvScale ?? [1, 1])) },
      uIrisOffset0: { value: new THREE.Vector2() },
      uIrisOffset1: { value: new THREE.Vector2() },
      uIrisCount: { value: irisMaskMaps.length },
      uWaveCount: { value: waterWaves.length },
      ...displacementUniforms,
      uFoliageMask: { value: foliage?.mask ?? fallbackMask },
      uFoliageNoise: { value: foliage?.noise ?? fallbackMask },
      uFoliageMaskUvScale: { value: new THREE.Vector2(...(foliage?.maskUvScale ?? [1, 1])) },
      uFoliageMotion: { value: new THREE.Vector4(foliage?.effect.speed ?? 0, foliage?.effect.strength ?? 0, foliage?.effect.phase ?? 0, foliage?.effect.power ?? 1) },
      uFoliageSpace: { value: new THREE.Vector4(foliage?.effect.noiseScale ?? 0, foliage?.effect.ratio ?? 1, foliage?.effect.direction ?? 0, 0) },
      uRippleMask: { value: ripple?.mask ?? fallbackMask },
      uRippleNormal: { value: ripple?.normal ?? fallbackMask },
      uRippleMaskUvScale: { value: new THREE.Vector2(...(ripple?.maskUvScale ?? [1, 1])) },
      uRippleMotion: { value: new THREE.Vector4(ripple?.effect.animationSpeed ?? 0, ripple?.effect.scale ?? 1, ripple?.effect.scrollSpeed ?? 0, ripple?.effect.direction ?? 0) },
      uRippleShape: { value: new THREE.Vector2(ripple?.effect.ratio ?? 1, ripple?.effect.strength ?? 0) },
      uBaseAspect: { value: Number.isFinite(baseAspect) && baseAspect > 0 ? baseAspect : 1 },
      uTime: { value: 0 },
      uTint: { value: tint.clone() },
      uOpacity: { value: opacity },
      uUvRepeat: { value: map.repeat.clone() },
      uUvOffset: { value: map.offset.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uMaskMap0;
      uniform sampler2D uMaskMap1;
      uniform vec2 uMaskUvScale0;
      uniform vec2 uMaskUvScale1;
      uniform vec2 uIrisOffset0;
      uniform vec2 uIrisOffset1;
      uniform float uIrisCount;
      ${displacementDeclarations.join("\n      ")}
      uniform sampler2D uFoliageMask;
      uniform sampler2D uFoliageNoise;
      uniform vec2 uFoliageMaskUvScale;
      uniform vec4 uFoliageMotion;
      uniform vec4 uFoliageSpace;
      uniform sampler2D uRippleMask;
      uniform sampler2D uRippleNormal;
      uniform vec2 uRippleMaskUvScale;
      uniform vec4 uRippleMotion;
      uniform vec2 uRippleShape;
      uniform float uBaseAspect;
      uniform float uTime;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform vec2 uUvRepeat;
      uniform vec2 uUvOffset;
      varying vec2 vUv;
      float waveValue(vec3 projected, vec4 motion, float exponent, float time, float phase) {
        float distanceValue = projected.z > 0.0 ? time * motion.z + dot(projected.xy / projected.z, motion.xy) * motion.w : 0.0;
        float wave = sin(distanceValue + phase);
        return sign(wave) * pow(abs(wave), exponent);
      }
      vec2 rotateVector(vec2 value, float angle) {
        float sine = sin(angle);
        float cosine = cos(angle);
        return vec2(value.x * cosine - value.y * sine, value.x * sine + value.y * cosine);
      }
      float signedPower(float value, float powerValue) {
        return sign(value) * pow(abs(value), powerValue);
      }
      float randomValue(vec2 position) {
        return fract(sin(dot(position, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float smoothNoise(vec2 position) {
        vec2 cell = floor(position);
        vec2 local = fract(position);
        local = local * local * (3.0 - 2.0 * local);
        float a = randomValue(cell);
        float b = randomValue(cell + vec2(1.0, 0.0));
        float c = randomValue(cell + vec2(0.0, 1.0));
        float d = randomValue(cell + vec2(1.0, 1.0));
        return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
      }
      vec2 applyFoliageSway(vec2 sourceUv) {
        vec2 editorUv = vec2(sourceUv.x, 1.0 - sourceUv.y);
        float maskValue = ${foliage?.mask ? "texture2D(uFoliageMask, sourceUv * uFoliageMaskUvScale).r" : "1.0"};
        float amplitude = uFoliageMotion.y * uFoliageMotion.y * 0.005 * maskValue;
        vec2 noiseUv = editorUv * uFoliageSpace.x;
        float noiseValue = ${foliage?.noise ? "texture2D(uFoliageNoise, vec2(noiseUv.x, 1.0 - noiseUv.y)).g" : "smoothNoise(noiseUv * 16.0)"};
        vec2 rotatedUv = rotateVector(editorUv, uFoliageSpace.z);
        float phaseValue = (noiseValue * 6.28318530718 + rotatedUv.x * 10.0 + rotatedUv.y * 5.0) * uFoliageMotion.z;
        float timeValue = uFoliageMotion.x * uTime;
        float sineSum = signedPower(sin(phaseValue + timeValue), uFoliageMotion.w)
          + signedPower(sin(phaseValue - timeValue * 0.16161616), uFoliageMotion.w)
          + signedPower(sin(phaseValue + timeValue * 0.0083333), uFoliageMotion.w)
          + signedPower(sin(phaseValue - timeValue * 0.00019841), uFoliageMotion.w);
        float cosineSum = signedPower(sin(0.4 + phaseValue - timeValue * 0.5), uFoliageMotion.w)
          + signedPower(sin(0.4 + phaseValue + timeValue * 0.041666666), uFoliageMotion.w)
          + signedPower(sin(0.4 + phaseValue - timeValue * 0.0013888889), uFoliageMotion.w)
          + signedPower(sin(0.4 + phaseValue + timeValue * 0.000024801587), uFoliageMotion.w);
        float aspect = max(0.001, uBaseAspect * uFoliageSpace.y);
        vec2 directionScale = rotateVector(vec2(1.0 / aspect, aspect), uFoliageSpace.z);
        return clamp(sourceUv + vec2(directionScale.x * sineSum, -directionScale.y * cosineSum) * amplitude, vec2(0.0), vec2(1.0));
      }
      vec2 applySwing(vec2 sourceUv, vec4 motion, vec4 points, vec3 shape, float weight) {
        // Work in top-origin, aspect-corrected space. Phase is in cycles.
        vec2 aspect = vec2(uBaseAspect, 1.0);
        vec2 line = (points.zw - points.xy) * aspect;
        float span = length(line);
        if (span < 0.000001) return sourceUv;
        vec2 along = line / span;
        vec2 across = vec2(-along.y, along.x);
        vec2 relative = (vec2(sourceUv.x, 1.0 - sourceUv.y) - points.xy) * aspect;
        float height = dot(relative, across);
        float position = dot(relative, along);
        float wave = sin(uTime * motion.x + motion.z * 6.28318530718) * motion.y;
        vec2 delta = wave * height * (along * (position - span * motion.w) + across * wave);
        // End caps clip the displaced coordinate. The side falloff uses the
        // original distance from the axis, including the single-sided gate.
        float x = position + dot(delta, along);
        float edge = shape.y;
        float coverage = smoothstep(-edge, 0.0, x) * (1.0 - smoothstep(span, span + edge, x));
        float reach = shape.x * (1.0 - abs(wave) * motion.y * 0.5);
        coverage *= 1.0 - smoothstep(reach - edge, reach + edge, height);
        coverage *= shape.z > 0.5 ? 1.0 - smoothstep(reach - edge, reach + edge, -height) : step(0.0, height);
        return clamp(sourceUv + vec2(delta.x / aspect.x, -delta.y) * coverage * weight, 0.0, 1.0);
      }
      vec2 applyWaterRipple(vec2 sourceUv) {
        vec2 editorUv = vec2(sourceUv.x, 1.0 - sourceUv.y);
        float maskValue = ${ripple?.mask ? "texture2D(uRippleMask, sourceUv * uRippleMaskUvScale).r" : "1.0"};
        float animation = uTime * uRippleMotion.x * uRippleMotion.x;
        vec2 scroll = rotateVector(vec2(0.0, 1.0), uRippleMotion.w) * uRippleMotion.z * uRippleMotion.z * uTime;
        vec2 rippleUv0 = (editorUv + vec2(animation) + scroll) * uRippleMotion.y;
        vec2 rippleUv1 = (editorUv * 1.333 - vec2(animation) + scroll) * uRippleMotion.y;
        rippleUv0 *= vec2(uBaseAspect, uRippleShape.x);
        rippleUv1 *= vec2(uBaseAspect, uRippleShape.x);
        rippleUv0.y = 1.0 - rippleUv0.y;
        rippleUv1.y = 1.0 - rippleUv1.y;
        vec3 normal0 = texture2D(uRippleNormal, rippleUv0).xyz * 2.0 - 1.0;
        vec3 normal1 = texture2D(uRippleNormal, rippleUv1).xyz * 2.0 - 1.0;
        vec3 rippleNormal = normalize(vec3(normal0.xy + normal1.xy, normal0.z));
        return clamp(sourceUv + vec2(rippleNormal.x, -rippleNormal.y) * uRippleShape.y * uRippleShape.y * maskValue, vec2(0.0), vec2(1.0));
      }
      void main() {
        vec2 displacedUv = vUv;
        ${orderedUvOperations}
        vec4 color = texture2D(uMap, displacedUv * uUvRepeat + uUvOffset);
        gl_FragColor = vec4(color.rgb * uTint, color.a * uOpacity);
        ${offscreen ? "" : "#include <tonemapping_fragment>\n#include <colorspace_fragment>"}
      }
    `,
    transparent: !offscreen,
    blending: offscreen ? THREE.NoBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * Column-vector homography mapping the authored unit square to its quad.
 * Wallpaper Engine evaluates inverse(squareToQuad(...)) for every output UV;
 * computing the inverse once on the CPU is equivalent and remains valid on
 * WebGL 1 implementations without GLSL mat3 inverse support.
 */
export function computeQuadToSquareHomography(points: PerspectiveEffectIR["points"]) {
  const [p0, p1, p2, p3] = points;
  const dx1 = p1[0] - p2[0];
  const dx2 = p3[0] - p2[0];
  const dx3 = p0[0] - p1[0] + p2[0] - p3[0];
  const dy1 = p1[1] - p2[1];
  const dy2 = p3[1] - p2[1];
  const dy3 = p0[1] - p1[1] + p2[1] - p3[1];
  const denominator = dx1 * dy2 - dx2 * dy1;
  let g = 0;
  let h = 0;
  if (Math.abs(dx3) > 1e-8 || Math.abs(dy3) > 1e-8) {
    if (Math.abs(denominator) < 1e-10) throw new Error("Perspective quad is degenerate.");
    g = (dx3 * dy2 - dx2 * dy3) / denominator;
    h = (dx1 * dy3 - dx3 * dy1) / denominator;
  }
  const squareToQuad = new THREE.Matrix3().set(
    p1[0] - p0[0] + g * p1[0], p3[0] - p0[0] + h * p3[0], p0[0],
    p1[1] - p0[1] + g * p1[1], p3[1] - p0[1] + h * p3[1], p0[1],
    g, h, 1,
  );
  if (Math.abs(squareToQuad.determinant()) < 1e-10) throw new Error("Perspective homography is singular.");
  return squareToQuad.invert();
}

/**
 * Wallpaper Engine image meshes use a top-left UV origin (top vertices carry
 * v=0). THREE.PlaneGeometry uses a bottom-left UV origin (top vertices carry
 * v=1). Perspective control points are authored in the former space, so the
 * control domain must be reflected once before evaluating the source shader's
 * inverse square-to-quad transform. Identity remains identity, while an
 * asymmetric quad is no longer mirrored to the opposite screen edge.
 */
export function wallpaperPerspectivePointsToThreeUv(points: PerspectiveEffectIR["points"]): PerspectiveEffectIR["points"] {
  return points.map(([x, y]) => [x, 1 - y]) as PerspectiveEffectIR["points"];
}

function createPerspectiveMaterial(map: THREE.Texture, effect: PerspectiveEffectIR, offscreen = false) {
  const convertedPoints = wallpaperPerspectivePointsToThreeUv(effect.points);
  const [point0, point1, point2, point3] = convertedPoints;
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uPoint0: { value: new THREE.Vector2(...point0) },
      uPoint1: { value: new THREE.Vector2(...point1) },
      uPoint2: { value: new THREE.Vector2(...point2) },
      uPoint3: { value: new THREE.Vector2(...point3) },
      uQuadToSquare: { value: computeQuadToSquareHomography(convertedPoints) },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uOpacity: { value: 1 },
      // Kept for the shared runtime material-update contract. Perspective is
      // static and intentionally does not consume this value.
      uTime: { value: 0 },
    },
    vertexShader: `
      uniform mat3 uQuadToSquare;
      varying vec3 vProjectedUv;
      void main() {
        vProjectedUv = uQuadToSquare * vec3(uv, 1.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uTint;
      uniform float uOpacity;
      varying vec3 vProjectedUv;
      void main() {
        vec2 projectedUv = vProjectedUv.xy / vProjectedUv.z;
        float mask = step(0.0, vProjectedUv.z);
        mask *= step(abs(projectedUv.x - 0.5), 0.5);
        mask *= step(abs(projectedUv.y - 0.5), 0.5);
        vec4 color = texture2D(uMap, projectedUv);
        gl_FragColor = vec4(color.rgb * uTint, color.a * uOpacity * mask);
        ${offscreen ? "" : "#include <tonemapping_fragment>\n#include <colorspace_fragment>"}
      }
    `,
    transparent: !offscreen,
    blending: offscreen ? THREE.NoBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function createRefractionMaterial(
  map: THREE.Texture,
  normal: THREE.Texture,
  effect: RefractionEffectIR,
  offscreen = false,
) {
  const signedSquaredStrength = Math.sign(effect.strength) * effect.strength * effect.strength;
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uNormal: { value: normal },
      uScale: { value: new THREE.Vector2(effect.scale[0], effect.scale[1]) },
      uSignedSquaredStrength: { value: signedSquaredStrength },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uNormal;
      uniform vec2 uScale;
      uniform float uSignedSquaredStrength;
      uniform vec3 uTint;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        // RG88 normal maps are the source shader's uncompressed normal
        // permutation. Only normal.xy participates in the refraction offset.
        vec2 normalXY = texture2D(uNormal, vUv * uScale).rg * 2.0 - 1.0;
        vec4 color = texture2D(uMap, vUv + normalXY * uSignedSquaredStrength);
        gl_FragColor = vec4(color.rgb * uTint, color.a * uOpacity);
        ${offscreen ? "" : "#include <tonemapping_fragment>\n#include <colorspace_fragment>"}
      }
    `,
    transparent: !offscreen,
    blending: offscreen ? THREE.NoBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function createWaterFlowMaterial(
  map: THREE.Texture,
  flowMap: THREE.Texture,
  phaseMap: THREE.Texture,
  effect: WaterFlowEffectIR,
  tint: THREE.Color,
  opacity: number,
  offscreen = false,
) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uFlowMap: { value: flowMap },
      uFlowPackedRg: { value: flowMap.userData.wpeRgSampler === true ? 1 : 0 },
      uPhaseMap: { value: phaseMap },
      uFlowParams: { value: new THREE.Vector4(effect.speed, effect.feather, effect.phaseScale, effect.strength) },
      uTime: { value: 0 },
      uTint: { value: tint.clone() },
      uOpacity: { value: opacity },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uFlowMap;
      uniform float uFlowPackedRg;
      uniform sampler2D uPhaseMap;
      uniform vec4 uFlowParams;
      uniform float uTime;
      uniform vec3 uTint;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float cycle0Raw = fract(uTime * uFlowParams.x);
        float cycle1Raw = fract(uTime * uFlowParams.x + 0.5);
        float cycle2Raw = fract(0.25 + uTime * uFlowParams.x);
        float cycle3Raw = fract(0.75 + uTime * uFlowParams.x);
        vec2 smoothRange = vec2(0.5 - uFlowParams.y, 0.5 + uFlowParams.y);
        float blend0 = smoothstep(smoothRange.x, smoothRange.y, 2.0 * abs(cycle0Raw - 0.5));
        float blend1 = smoothstep(smoothRange.x, smoothRange.y, 2.0 * abs(cycle2Raw - 0.5));
        vec4 flowSample = texture2D(uFlowMap, vUv);
        vec2 encodedFlow = mix(flowSample.ra, flowSample.rg, step(0.5, uFlowPackedRg));
        vec2 flowVector = (encodedFlow - vec2(0.498)) * 2.0;
        // WPE's flow vector is authored in a top-left UV basis. The texture
        // rows are already adapted by Three; the vector itself still changes
        // sign when consumed by the bottom-left off-screen quad.
        flowVector.y = -flowVector.y;
        float flowAmount = length(flowVector);
        vec2 baseOffset = flowVector * uFlowParams.w * 0.1;
        vec4 albedo = texture2D(uMap, vUv);
        vec4 flow0 = mix(
          texture2D(uMap, clamp(vUv + baseOffset * (cycle0Raw - 0.5), vec2(0.0), vec2(1.0))),
          texture2D(uMap, clamp(vUv + baseOffset * (cycle1Raw - 0.5), vec2(0.0), vec2(1.0))),
          blend0
        );
        vec4 flow1 = mix(
          texture2D(uMap, clamp(vUv + baseOffset * (cycle2Raw - 0.5), vec2(0.0), vec2(1.0))),
          texture2D(uMap, clamp(vUv + baseOffset * (cycle3Raw - 0.5), vec2(0.0), vec2(1.0))),
          blend1
        );
        float phase = texture2D(uPhaseMap, vUv * uFlowParams.z).r;
        vec4 flowed = mix(flow0, flow1, smoothstep(0.2, 0.8, phase));
        vec4 color = mix(albedo, flowed, flowAmount);
        gl_FragColor = vec4(color.rgb * uTint, color.a * uOpacity);
        ${offscreen ? "" : "#include <tonemapping_fragment>\n#include <colorspace_fragment>"}
      }
    `,
    transparent: !offscreen,
    blending: offscreen ? THREE.NoBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * Adapter for Wallpaper Engine's builtin generic-image material family.
 *
 * `genericimage2/4` are intentionally handled as a material profile rather
 * than as a special scene/effect path.  Their declared combo/constants remain
 * on RenderPassIR for inspection and future lighting/reflection stages; the
 * common albedo/alpha/tint contract is already executable here.  Unknown
 * shader profiles must never reach this adapter.
 */
/**
 * Mirrors the bounded genericimage2 LIGHTING path from WE's common_pbr.h.
 * Point-light colour is range-normalised before the shader's exact inverse
 * square term: editor intensity describes the light at its authored radius,
 * hence radiance = colour * intensity * radius². Directional lights are
 * already distance-independent. The profile is intentionally capped at the
 * engine ABI's four direct lights.
 */
function updateGenericImageLightingUniforms(
  material: THREE.ShaderMaterial,
  lights: readonly SceneLightInput[],
  ambientColor: readonly [number, number, number],
  surfaceWorldPosition?: readonly [number, number, number],
) {
  if (material.userData.genericImageLighting !== "genericimage2-v2") return;
  const packed = packLightingV1Uniforms(lights, ambientColor, { surfaceWorldPosition });
  const positions = material.uniforms.uLightPositions?.value as THREE.Vector3[] | undefined;
  const colors = material.uniforms.uLightsColorPremultiplied?.value as THREE.Vector4[] | undefined;
  if (!positions || !colors) return;
  for (let index = 0; index < 4; index += 1) {
    positions[index]?.fromArray(packed.positions[index]!);
  }
  for (let index = 0; index < 3; index += 1) {
    const rgba = packed.colorsPremultiplied[index]!;
    colors[index]?.set(rgba[0], rgba[1], rgba[2], rgba[3]);
  }
  (material.uniforms.uAmbientColor?.value as THREE.Color | undefined)?.setRGB(...packed.ambientColor);
  material.userData.lightingV1Audit = packed;
  material.uniformsNeedUpdate = true;
}

function createGenericImageLightingMaterial(
  map: THREE.Texture,
  tint: THREE.Color,
  opacity: number,
  inputs: GenericImageLightingInputs,
  probeMode: GenericImageLightingProbeMode,
) {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uNormalMap: { value: inputs.normalMap },
      uNormalMapGreen: { value: inputs.normalMapGreen ?? inputs.normalMap },
      uNormalMapIsSplit: { value: inputs.normalMapGreen ? 1 : 0 },
      uTint: { value: tint.clone() },
      uOpacity: { value: opacity },
      uUvRepeat: { value: map.repeat.clone() },
      uUvOffset: { value: map.offset.clone() },
      uAmbientColor: { value: new THREE.Color() },
      uLightPositions: { value: Array.from({ length: 4 }, () => new THREE.Vector3(0, 0, 1)) },
      uLightsColorPremultiplied: { value: Array.from({ length: 3 }, () => new THREE.Vector4(0, 0, 0, 0)) },
      // 0 = candidate, 1 = normal map replaced by the canonical +Z basis,
      // 2 = direct lights bypassed (ambient/albedo control image).
      uLightingProbeMode: { value: probeMode === "flat-normal" ? 1 : probeMode === "ambient-only" ? 2 : 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      // Keep genericimage2's actual ABI here rather than reconstructing PBR
      // in world space.  The builtin shader transforms *light vectors* into
      // the skinned tangent frame in its vertex stage, then evaluates a
      // tangent-space normal with a fixed +Z ortho view vector in fragment.
      // A world-space reconstruction looks plausible on a flat image but
      // changes specular response as a Puppet's bones rotate.
      varying vec4 vLight0DirectionL3X;
      varying vec4 vLight1DirectionL3Y;
      varying vec4 vLight2DirectionL3Z;
      uniform vec3 uLightPositions[4];
      attribute vec3 puppetNormal;
      attribute vec3 puppetTangent;
      void main() {
        vUv = uv;
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        mat3 normalModelMatrix = transpose(inverse(mat3(modelMatrix)));
        // This is the same basis construction as common_vertex.h:
        // BuildTangentSpace(g_NormalModelMatrix, normal, vec4(tangent, 1)).
        // Do not normalize individual columns: the source shader deliberately
        // passes its renderer's transformed basis directly to the mul helper.
        vec3 tangent = normalModelMatrix * puppetTangent;
        vec3 bitangent = normalModelMatrix * cross(puppetNormal, puppetTangent);
        vec3 normal = normalModelMatrix * puppetNormal;
        mat3 tangentSpace = mat3(tangent, bitangent, normal);
        vec3 light0 = tangentSpace * (uLightPositions[0] - worldPosition.xyz);
        vec3 light1 = tangentSpace * (uLightPositions[1] - worldPosition.xyz);
        vec3 light2 = tangentSpace * (uLightPositions[2] - worldPosition.xyz);
        vec3 light3 = tangentSpace * (uLightPositions[3] - worldPosition.xyz);
        vLight0DirectionL3X = vec4(light0, light3.x);
        vLight1DirectionL3Y = vec4(light1, light3.y);
        vLight2DirectionL3Z = vec4(light2, light3.z);
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uNormalMap;
      uniform sampler2D uNormalMapGreen;
      uniform int uNormalMapIsSplit;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform vec2 uUvRepeat;
      uniform vec2 uUvOffset;
      uniform vec3 uAmbientColor;
      uniform vec3 uLightPositions[4];
      uniform vec4 uLightsColorPremultiplied[3];
      uniform int uLightingProbeMode;
      varying vec2 vUv;
      varying vec4 vLight0DirectionL3X;
      varying vec4 vLight1DirectionL3Y;
      varying vec4 vLight2DirectionL3Z;

      vec3 fresnelSchlick(float cosTheta, vec3 f0) {
        return f0 + (vec3(1.0) - f0) * pow(max(1.0 - cosTheta, 0.001), 5.0);
      }
      float distributionGgx(vec3 n, vec3 h, float roughness) {
        float r2 = roughness * roughness;
        float r4 = r2 * r2;
        float nh = max(dot(n, h), 0.0);
        float denominator = nh * nh * (r4 - 1.0) + 1.0;
        return r4 / max(3.14159265359 * denominator * denominator, 0.0001);
      }
      float schlickGgx(float nv, float roughness) {
        float scaled = (roughness + 1.0) * (roughness + 1.0) / 8.0;
        return nv / max(nv * (1.0 - scaled) + scaled, 0.0001);
      }
      // Source-equivalent common_pbr.h ComputePBRLight.  Light and normal are in
      // genericimage2 tangent space, not world space.
      vec3 pbrLight(vec3 n, vec3 l, vec3 v, vec3 albedo, vec3 lightColor, float roughness, float metallic) {
        float distanceToLight = max(length(l), 0.001);
        l /= distanceToLight;
        vec3 h = normalize(v + l);
        vec3 f0 = mix(vec3(0.04), albedo, metallic);
        vec3 f = fresnelSchlick(max(dot(h, v), 0.0), f0);
        float ndf = distributionGgx(n, h, roughness);
        float geometry = schlickGgx(max(dot(n, v), 0.001), roughness) * schlickGgx(max(dot(n, l), 0.001), roughness);
        float nl = max(dot(n, l), 0.0);
        vec3 specular = (ndf * geometry * f) / max(4.0 * max(dot(n, v), 0.0) * max(nl, 0.001), 0.001);
        vec3 diffuse = (vec3(1.0) - metallic) * (vec3(1.0) - f) * albedo / 3.14159265359;
        vec3 radiance = lightColor / (distanceToLight * distanceToLight);
        return (diffuse + specular) * radiance * nl;
      }
      void main() {
        vec2 uv = vUv * uUvRepeat + uUvOffset;
        vec4 color = texture2D(uMap, uv);
        vec4 normalSample = texture2D(uNormalMap, uv);
        float normalY = uNormalMapIsSplit == 1 ? texture2D(uNormalMapGreen, uv).r : normalSample.g;
        vec2 compressedNormal = vec2(normalSample.r, normalY) * 2.0 - 1.0;
        vec3 tangentNormal = normalize(vec3(compressedNormal, sqrt(max(1.0 - dot(compressedNormal, compressedNormal), 0.0))));
        if (uLightingProbeMode == 1) tangentNormal = vec3(0.0, 0.0, 1.0);
        vec3 normal = tangentNormal;
        // genericimage2 uses this fixed tangent-space vector for orthographic
        // Scene rendering; substituting a world-space camera vector changes
        // Fresnel and produces Puppet-wide false highlights.
        vec3 viewDirection = vec3(0.0, 0.0, 1.0);
        vec3 albedo = color.rgb * uTint;
        // Exact genericimage2.frag light lane layout: RGB holds lights 0..2;
        // the three W lanes together hold the RGB radiance of light 3.
        vec3 light = vec3(0.0);
        if (uLightingProbeMode != 2) {
          light = pbrLight(normal, vLight0DirectionL3X.xyz, viewDirection, albedo, uLightsColorPremultiplied[0].rgb, 0.5, 0.5);
          light += pbrLight(normal, vLight1DirectionL3Y.xyz, viewDirection, albedo, uLightsColorPremultiplied[1].rgb, 0.5, 0.5);
          light += pbrLight(normal, vLight2DirectionL3Z.xyz, viewDirection, albedo, uLightsColorPremultiplied[2].rgb, 0.5, 0.5);
          light += pbrLight(normal, vec3(vLight0DirectionL3X.w, vLight1DirectionL3Y.w, vLight2DirectionL3Z.w), viewDirection, albedo,
            vec3(uLightsColorPremultiplied[0].w, uLightsColorPremultiplied[1].w, uLightsColorPremultiplied[2].w), 0.5, 0.5);
        }
        vec3 ambient = max(vec3(0.001), uAmbientColor) * color.rgb * uTint;
        gl_FragColor = vec4(ambient + light, color.a * uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.userData.sceneBaseMaterial = true;
  material.userData.genericImageLighting = "genericimage2-v2";
  updateGenericImageLightingUniforms(material, inputs.lights, inputs.ambientColor);
  return material;
}

function createGraphBaseMaterial(
  map: THREE.Texture,
  tint: THREE.Color,
  opacity: number,
  pass: RenderPassIR | undefined,
  lightingInputs?: GenericImageLightingInputs,
  experimentalGenericImageLightingPbr = false,
  hasNativeLightingWitness = false,
  experimentalGenericImageLightingPbrMode: GenericImageLightingProbeMode = "full",
): THREE.MeshBasicMaterial | THREE.ShaderMaterial {
  const shader = pass?.sourceShader?.toLocaleLowerCase() ?? "";
  if (!/^(?:generic(?:image)?\d*|basetexture|base_texture|default)$/.test(shader)) {
    return new THREE.MeshBasicMaterial({ map, color: tint, opacity, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  }
  if (mayExecuteLightingV1Candidate(experimentalGenericImageLightingPbr, hasNativeLightingWitness)
    && lightingInputs && shader === "genericimage2" && genericImageLightingProfile(pass ?? { sourceShader: undefined, combos: [] }).lighting) {
    return createGenericImageLightingMaterial(map, tint, opacity, lightingInputs, experimentalGenericImageLightingPbrMode);
  }
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uTint: { value: tint.clone() },
      uOpacity: { value: opacity },
      uUvRepeat: { value: map.repeat.clone() },
      uUvOffset: { value: map.offset.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform vec2 uUvRepeat;
      uniform vec2 uUvOffset;
      varying vec2 vUv;
      void main() {
        vec4 albedo = texture2D(uMap, vUv * uUvRepeat + uUvOffset);
        gl_FragColor = vec4(albedo.rgb * uTint, albedo.a * uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.userData.sceneBaseMaterial = true;
  return material;
}

function graphConstantNumber(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value && typeof value === "object" && "value" in value) return graphConstantNumber((value as { value?: unknown }).value, fallback);
  const parsed = typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function graphConstantVector(value: unknown, size: 2 | 3, fallback: number[]): number[] {
  const candidate = value && typeof value === "object" && "value" in value ? (value as { value?: unknown }).value : value;
  const entries = Array.isArray(candidate) ? candidate : typeof candidate === "string" ? candidate.trim().split(/[\s,]+/) : [];
  return Array.from({ length: size }, (_, index) => graphConstantNumber(entries[index], fallback[index] ?? 0));
}

function inverseSquareToQuad(points: number[][]) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = points;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  const determinant = dx1 * dy2 - dx2 * dy1;
  const g = Math.abs(determinant) > 1e-8 ? (dx3 * dy2 - dx2 * dy3) / determinant : 0;
  const h = Math.abs(determinant) > 1e-8 ? (dx1 * dy3 - dx3 * dy1) / determinant : 0;
  return new THREE.Matrix3().set(
    x1 - x0 + g * x1, x3 - x0 + h * x3, x0,
    y1 - y0 + g * y1, y3 - y0 + h * y3, y0,
    g, h, 1,
  ).invert();
}

/** Exact 2D tiled 3D-LUT contract used by Wallpaper Engine LUT passes. */
function createSceneLutMaterial(lut: THREE.Texture, multiply: number, translucentCompensation: number, quadSize: 16 | 64) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSceneColor: { value: null },
      uLut: { value: lut },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uOpacity: { value: 1 },
      uMultiply: { value: multiply },
      uTranslucentCompensation: { value: translucentCompensation },
      uQuadSize: { value: quadSize },
    },
    vertexShader: "void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      uniform sampler2D uSceneColor;
      uniform sampler2D uLut;
      uniform vec2 uViewport;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform float uMultiply;
      uniform float uTranslucentCompensation;
      uniform float uQuadSize;
      ${WPE_SCENE_COLOR_TRANSFER}
      vec3 sampleTiledLut(vec3 source) {
        float blue = source.b * (uQuadSize - 1.0);
        float grid = sqrt(uQuadSize);
        float tileSize = 1.0 / grid;
        float texelSize = 1.0 / (uQuadSize * grid);
        float halfTexel = texelSize * 0.5;
        float lowSlice = floor(blue);
        float highSlice = ceil(blue);
        vec2 lowTile = vec2(mod(lowSlice, grid), floor(lowSlice / grid));
        vec2 highTile = vec2(mod(highSlice, grid), floor(highSlice / grid));
        vec2 inset = vec2(halfTexel) + source.rg * (tileSize - texelSize);
        vec2 lowUv = lowTile * tileSize + inset;
        vec2 highUv = highTile * tileSize + inset;
        return mix(texture2D(uLut, lowUv).rgb, texture2D(uLut, highUv).rgb, fract(blue));
      }
      void main() {
        vec2 sceneUv = gl_FragCoord.xy / max(uViewport, vec2(1.0));
        vec4 source = texture2D(uSceneColor, sceneUv);
        source = clamp(source, 0.0, 1.0);
        // The LUT axes and entries both use display RGB.
        source.rgb = wpeSceneEncodeSrgb(source.rgb);
        vec3 graded = sampleTiledLut(source.rgb);
        float amount = clamp(uMultiply + uTranslucentCompensation * (1.0 - source.a), 0.0, 1.5);
        vec3 color = wpeSceneDecodeSrgb(mix(source.rgb, graded, amount)) * uTint;
        gl_FragColor = vec4(color, source.a * uOpacity);
      }
    `,
    transparent: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

function createProceduralWorleyMaterial(pass: RenderPassIR, size: [number, number]) {
  const constants = pass.constants;
  const points = [0, 1, 2, 3].map((index) => graphConstantVector(constants[`point${index}`], 2, index === 0 ? [0, 0] : index === 1 ? [1, 0] : index === 2 ? [1, 1] : [0, 1]));
  const low = graphConstantVector(constants["Color low"], 3, [0, 0, 0]);
  const high = graphConstantVector(constants["Color high"], 3, [1, 1, 1]);
  const threshold = graphConstantVector(constants.Thresholds, 2, [0, 1]);
  const offset = graphConstantVector(constants.Offset, 2, [0, 0]);
  const scale = graphConstantVector(constants.Scale, 2, [1, 1]);
  return new THREE.ShaderMaterial({
    uniforms: {
      uSceneColor: { value: null },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uTint: { value: new THREE.Color(1, 1, 1) },
      uOpacity: { value: 1 },
      uTime: { value: 0 },
      uInversePerspective: { value: inverseSquareToQuad(points) },
      uRatio: { value: new THREE.Vector2(1, Math.max(1, size[1]) / Math.max(1, size[0])) },
      uNoiseScale: { value: new THREE.Vector2(scale[0], scale[1]) },
      uOffset: { value: new THREE.Vector2(offset[0], offset[1]) },
      uColorLow: { value: new THREE.Color(low[0], low[1], low[2]) },
      uColorHigh: { value: new THREE.Color(high[0], high[1], high[2]) },
      uThreshold: { value: new THREE.Vector2(threshold[0], threshold[1]) },
      uThresholdOffset: { value: graphConstantNumber(constants["Thresholds offset"], 0) },
      uDepthFade: { value: graphConstantNumber(constants["Depth fade"], 1) },
      uExponent: { value: graphConstantNumber(constants.Exponent, 1) },
      uFractalInfluence: { value: graphConstantNumber(constants["Fractal influence"], 0.5) },
      uFractalScale: { value: graphConstantNumber(constants["Fractal scaling"], 2) },
      uFractals: { value: Math.max(1, Math.min(10, Math.round(graphConstantNumber(constants.Fractals, 1)))) },
      uGradient: { value: graphConstantNumber(constants.Gradient, 1) },
      uMagnitude: { value: graphConstantNumber(constants.Magnitude, 1) },
      uNoiseOpacity: { value: graphConstantNumber(constants.Opacity, 1) },
      uSeed: { value: graphConstantNumber(constants.Seed, 0) },
      uAnimationSpeed: { value: graphConstantNumber(constants.animationspeed, 1) },
      uScrollDirection: { value: graphConstantNumber(constants.scrollirection, 0) },
      uScrollSpeed: { value: graphConstantNumber(constants.scrollspeed, 0) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uSceneColor;
      uniform vec2 uViewport;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform float uTime;
      ${WPE_SCENE_COLOR_TRANSFER}
      uniform mat3 uInversePerspective;
      uniform vec2 uRatio;
      uniform vec2 uNoiseScale;
      uniform vec2 uOffset;
      uniform vec3 uColorLow;
      uniform vec3 uColorHigh;
      uniform vec2 uThreshold;
      uniform float uThresholdOffset;
      uniform float uDepthFade;
      uniform float uExponent;
      uniform float uFractalInfluence;
      uniform float uFractalScale;
      uniform float uFractals;
      uniform float uGradient;
      uniform float uMagnitude;
      uniform float uNoiseOpacity;
      uniform float uSeed;
      uniform float uAnimationSpeed;
      uniform float uScrollDirection;
      uniform float uScrollSpeed;
      varying vec2 vUv;
      vec2 hash23(vec3 p3) {
        p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }
      vec4 worley(vec3 uv, float magnitude, vec2 ratio, float seed) {
        vec2 indexUv = floor(uv.xy);
        vec2 fractUv = fract(uv.xy);
        vec4 values = vec4(0.0);
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec2 neighbor = vec2(float(x), float(y));
            vec2 pos = (indexUv + neighbor) * ratio;
            vec2 p = hash23(vec3(pos, seed));
            p = sin(uv.z + 6.28318530718 * p) * magnitude + 0.5;
            float clampedDistance = clamp(length(neighbor + p - fractUv), 0.0, 1.0);
            values.w = (1.0 - clampedDistance) + values.w * clampedDistance;
            values.rgb = vec3(values.w) * 0.75;
          }
        }
        values.w -= 0.25;
        return values - 0.5;
      }
      void main() {
        vec2 sceneUv = gl_FragCoord.xy / max(uViewport, vec2(1.0));
        vec4 source = texture2D(uSceneColor, sceneUv);
        // The authored quad is in top-left coordinates. The captured
        // framebuffer above stays in bottom-left texture coordinates.
        vec3 projected = uInversePerspective * vec3(vUv.x, 1.0 - vUv.y, 1.0);
        vec2 period = uNoiseScale * 10.0 * uRatio;
        vec2 scroll = vec2(sin(-uScrollDirection), cos(uScrollDirection)) * uTime * uScrollSpeed * 10.0;
        vec2 coord = projected.xy * period / max(abs(projected.z), 0.0001) + (uOffset + scroll) * uRatio * period;
        float animate = uTime * uAnimationSpeed * 4.0 + uSeed;
        vec4 value = vec4(0.0);
        float influence = 0.5;
        for (int i = 0; i < 10; i++) {
          if (float(i) >= uFractals) break;
          value += worley(vec3(coord, animate), uMagnitude * 0.5, uRatio, float(i + 1)) * influence;
          influence *= uFractalInfluence;
          coord *= uFractalScale;
          period *= uFractalScale;
        }
        vec4 cloud = max(vec4(0.0), (value + 0.25) * 2.0);
        // A reversed threshold ramp inverts the noise field.
        float span = uThreshold.y - uThreshold.x;
        cloud = max(vec4(0.0), (pow(cloud, vec4(uExponent)) - uThreshold.x) / (span == 0.0 ? 0.001 : span)) + uThresholdOffset;
        vec3 gradient = clamp((cloud.rgb - 0.5) / max(0.001, uGradient) + 0.5, 0.0, 1.0);
        cloud.rgb = mix(uColorLow, uColorHigh, gradient);
        cloud.a = mix(0.0, 1.0, clamp((clamp(cloud.a, 0.0, 1.0) - 0.5) / max(0.001, uGradient) + 0.5, 0.0, 1.0));
        float fade = clamp(smoothstep(0.0, 1.0, projected.z) / max(0.001, uDepthFade), 0.0, 1.0);
        vec3 color = wpeSceneDecodeSrgb(mix(wpeSceneEncodeSrgb(source.rgb), cloud.rgb, uNoiseOpacity * cloud.a * fade)) * uTint;
        gl_FragColor = vec4(color, source.a * uOpacity);
      }
    `,
    transparent: true,
    blending: THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}

function configureBlendMode(material: THREE.Material, blendMode: ImageNodeIR["blendMode"]) {
  material.blending = blendMode === "additive" ? THREE.AdditiveBlending : THREE.NormalBlending;
  if (blendMode !== "screen") return;
  material.premultipliedAlpha = true;
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.OneMinusDstColorFactor;
  material.blendDst = THREE.OneFactor;
  material.blendEquationAlpha = THREE.AddEquation;
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
}

function hashPhase(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0) / 0xffffffff * Math.PI * 2;
}

function roundTrace(value: number) {
  return Number.isFinite(value) ? Math.round(value * 10_000) / 10_000 : 0;
}

export function particleSeedForId(id: string) {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) hash = Math.imul(hash ^ id.charCodeAt(index), 16777619);
  // xorshift/LCG generators cannot use zero as their only state.
  return (hash >>> 0) || 0x6d2b79f5;
}

/** A WPE Event Follow child system remains attached to the same parent
 * particle after creation.  This is the local-space displacement inherited
 * by every child particle for one simulation step. */
export function particleEventFollowDelta(
  current: readonly [number, number, number],
  previous: readonly [number, number, number],
): [number, number, number] {
  return [0, 1, 2].map((axis) => {
    const next = current[axis];
    const prior = previous[axis];
    return Number.isFinite(next) && Number.isFinite(prior) ? next - prior : 0;
  }) as [number, number, number];
}

/** Exact spawn-time geometry of WPE's MapSequenceAroundControlPoint
 * initializer. It rotates the emitter offset around the authored axis and
 * adds a correspondingly rotated random velocity vector. */
export function particleMapSequenceAroundControlPoint(
  position: readonly [number, number, number],
  velocity: readonly [number, number, number],
  center: readonly [number, number, number],
  spawnSequence: number,
  config: NonNullable<ParticlePresetIR["mapSequenceAroundControlPoint"]>,
  random: () => number = Math.random,
): { position: [number, number, number]; velocity: [number, number, number] } {
  const axis = new THREE.Vector3(...config.axis);
  if (axis.lengthSq() <= 1e-12) axis.set(0, 0, 1);
  axis.normalize();
  const basis = Math.abs(axis.z) > 0.5
    ? new THREE.Vector3(0, 1, 0)
    : new THREE.Vector3(1, 0, 0);
  basis.addScaledVector(axis, -basis.dot(axis)).normalize();
  const tangent = basis.clone().cross(axis).normalize();
  const safeSequence = Number.isFinite(spawnSequence) ? Math.max(0, Math.floor(spawnSequence)) : 0;
  const angle = Math.PI * 2 * safeSequence / Math.max(1e-6, config.count)
    * (config.bounds[1] - config.bounds[0])
    + Math.PI * 2 * config.bounds[0];
  const relative = new THREE.Vector3(
    position[0] - center[0],
    position[1] - center[1],
    position[2] - center[2],
  );
  const parallel = axis.clone().multiplyScalar(relative.dot(axis));
  const radius = relative.clone().sub(parallel).length();
  const mappedPosition = new THREE.Vector3(...center)
    .add(parallel)
    .addScaledVector(basis, radius * Math.cos(angle))
    .addScaledVector(tangent, radius * Math.sin(angle));
  const initializerVelocity = new THREE.Vector3(
    randomBetween(config.speed[0][0], config.speed[1][0], random),
    randomBetween(config.speed[0][1], config.speed[1][1], random),
    randomBetween(config.speed[0][2], config.speed[1][2], random),
  ).applyAxisAngle(axis, -angle);
  const mappedVelocity = new THREE.Vector3(...velocity).add(initializerVelocity);
  return {
    position: mappedPosition.toArray() as [number, number, number],
    velocity: mappedVelocity.toArray() as [number, number, number],
  };
}

/** Exact spawn-time geometry of WPE's MapSequenceBetweenControlPoints
 * initializer. The particle keeps only its perpendicular emitter offset and
 * is advanced through the authored control-point line by birth sequence. */
export function particleMapSequenceBetweenControlPoints(
  position: readonly [number, number, number],
  start: readonly [number, number, number],
  end: readonly [number, number, number],
  spawnSequence: number,
  config: NonNullable<ParticlePresetIR["mapSequenceBetweenControlPoints"]>,
): [number, number, number] {
  const count = Math.max(2, Math.floor(config.count));
  const sequence = Number.isFinite(spawnSequence) ? Math.max(0, Math.floor(spawnSequence)) : 0;
  let index: number;
  if (config.limitBehavior === "clamp") index = Math.min(sequence, count - 1);
  else if (config.limitBehavior === "mirror") {
    const period = (count - 1) * 2;
    const value = sequence % period;
    index = value < count ? value : period - value;
  } else index = sequence % count;
  const amount = index / (count - 1);
  const path = new THREE.Vector3(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
  const relative = new THREE.Vector3(position[0] - start[0], position[1] - start[1], position[2] - start[2]);
  if (path.lengthSq() > 1e-12) {
    const direction = path.clone().normalize();
    relative.addScaledVector(direction, -relative.dot(direction));
  }
  return new THREE.Vector3(...start).addScaledVector(path, amount).add(relative).toArray() as [number, number, number];
}

/** Keep the original random draw and its sign, excluding the inner interval.
 * Equal nonzero extents generate two faces, not a filled volume. */
export function particleBoxDistance(sample: number, inner: number, outer: number) {
  if (outer <= 0 || inner <= 0) return sample;
  const min = Math.min(inner, outer);
  return (sample < 0 ? -min : min) + sample * (1 - min / outer);
}

// Native sprite and trail probes: an explicit colorrandom receives the
// override and the instance tint. Without it the tint is applied only once.
export function particleBirthColor(preset: number, color: number, replace: boolean, tintInitializer: boolean) {
  if (!replace) return preset * color;
  return tintInitializer ? Math.max(0, color) ** 2 : color;
}

/** Count scales both the live pool and the emission rate. */
export function particleInstanceCapacity(maxCount: number, countMultiplier: number) {
  if (!Number.isFinite(maxCount) || !Number.isFinite(countMultiplier)) return 0;
  return Math.max(0, Math.floor(Math.max(0, maxCount) * Math.max(0, countMultiplier)));
}

// When the shared pool is full, a fixed-rate follower only needs enough
// slots for the longest-lived generation, plus the initial burst. Reserve
// the full request for dynamic rates and event-driven bursts.
export function particleEmitterDemand(node: ParticleNodeIR, capacity: number) {
  const { preset, instanceOverride: instance } = node;
  if (node.spawnMode !== "event-follow" || preset.audioEmission
    || (instance.rateProperty && instance.rateProperty.kind !== "constant")) return capacity;
  const births = preset.rate * instance.count * instance.rate;
  const lifespan = Math.max(...preset.lifetime) * instance.lifetime;
  return Math.min(capacity, preset.instantaneous + Math.ceil(births * lifespan) + 1);
}

export function particleTrailSamples(node: ParticleNodeIR) {
  const p = node.preset;
  if (!p.trailRenderCount || !p.maxCount || node.spawnMode !== "independent"
    || p.renderer.kind !== "sprite-trail" || p.emitterShape !== "sphere" || p.worldSpace
    || p.instantaneous || p.audioEmission || p.emitterSign?.some(Boolean)
    || p.emitterSpeed.some(Boolean) || node.sequence) return 1;
  const requested = particleInstanceCapacity(p.trailRenderCount, node.instanceOverride.count);
  return Math.min(MAX_TRAIL_SAMPLES, Math.max(1, Math.floor(requested / p.maxCount)));
}

/**
 * Distribute the bounded global particle pool without allowing early large
 * systems to starve later child graphs. Wallpaper Engine particle trees often
 * place zero-emission carrier/root systems before the visually useful
 * children; sequential first-come allocation removes the effect while still
 * spending the full budget. This remains deterministic and never exceeds the
 * caller's hard cap.
 */
export function allocateParticleInstanceCapacities(capacities: readonly number[], budget: number) {
  const normalized = capacities.map((capacity) => Number.isFinite(capacity) ? Math.max(0, Math.floor(capacity)) : 0);
  const hardBudget = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 0;
  const total = normalized.reduce((sum, capacity) => sum + capacity, 0);
  if (total <= hardBudget) return normalized;
  const active = normalized.flatMap((capacity, index) => capacity > 0 ? [index] : []);
  const result = normalized.map(() => 0);
  if (hardBudget <= 0 || active.length === 0) return result;
  if (hardBudget < active.length) {
    for (let index = 0; index < hardBudget; index += 1) result[active[index]!] = 1;
    return result;
  }
  for (const index of active) result[index] = 1;
  let remaining = hardBudget - active.length;
  const residualTotal = active.reduce((sum, index) => sum + normalized[index]! - 1, 0);
  if (remaining <= 0 || residualTotal <= 0) return result;
  const remainders: { index: number; fraction: number }[] = [];
  for (const index of active) {
    const exact = (normalized[index]! - 1) * remaining / residualTotal;
    const addition = Math.min(normalized[index]! - 1, Math.floor(exact));
    result[index] += addition;
    remainders.push({ index, fraction: exact - addition });
  }
  remaining = hardBudget - result.reduce((sum, capacity) => sum + capacity, 0);
  remainders.sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (const candidate of remainders) {
    if (remaining <= 0) break;
    if (result[candidate.index]! >= normalized[candidate.index]!) continue;
    result[candidate.index]! += 1;
    remaining -= 1;
  }
  return result;
}

function particleSeed(id: string) {
  return particleSeedForId(id);
}

function nextParticleRandomState(state: number) {
  return (Math.imul(state, 1664525) + 1013904223) >>> 0;
}

function nextParticleRandom(node: RuntimeParticleNode) {
  node.randomState = nextParticleRandomState(node.randomState);
  return node.randomState / 0x1_0000_0000;
}

/** Deterministic PRNG trace used by unit tests and acceptance diagnostics. */
export function particleRandomTrace(id: string, count: number) {
  let state = particleSeedForId(id);
  const values: number[] = [];
  for (let index = 0; index < Math.max(0, Math.floor(count)); index += 1) {
    state = nextParticleRandomState(state);
    values.push(state / 0x1_0000_0000);
  }
  return values;
}

// Measured against an equal-strength gravity reference at three design
// resolutions. This gain is empirical for the 2D force operators.
const PARTICLE_FIELD_GAIN = 2 / 3;

/** Linear falloff from the control point to the threshold radius. */
export function particleControlPointVelocityDelta(
  position: readonly [number, number, number],
  target: readonly [number, number, number],
  scale: number,
  threshold: number,
  deltaSeconds: number,
): [number, number, number] {
  const difference: [number, number, number] = [
    target[0] - position[0],
    target[1] - position[1],
    target[2] - position[2],
  ];
  const distance = Math.hypot(...difference);
  if (!(distance > 1e-9) || distance >= Math.max(0, threshold)) return [0, 0, 0];
  const amount = (Number.isFinite(scale) ? scale : 0)
    * PARTICLE_FIELD_GAIN * (1 - distance / threshold)
    * Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0) / distance;
  return difference.map((component) => component === 0 ? 0 : component * amount) as [number, number, number];
}

/** Vortex velocity increment from WE's serialized operator contract. The
 * runtime stores particle Y in screen-oriented local space, so the reference
 * y-up cross product is reflected before it reaches the renderer. */
export function particleVortexVelocityDelta(
  position: readonly [number, number, number],
  center: readonly [number, number, number],
  vortex: NonNullable<ParticlePresetIR["vortex"]>,
  deltaSeconds: number,
  audioMultiplier = 1,
): [number, number, number] {
  const dt = Math.min(0.25, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const audio = Math.min(1, Math.max(0, Number.isFinite(audioMultiplier) ? audioMultiplier : 0));
  if (dt === 0 || audio === 0) return [0, 0, 0];
  const axisLength = Math.hypot(vortex.axis[0], vortex.axis[1], vortex.axis[2]);
  const axis: [number, number, number] = axisLength > 1e-9
    ? [vortex.axis[0] / axisLength, -vortex.axis[1] / axisLength, vortex.axis[2] / axisLength]
    : [0, 0, 1];
  const toParticle: [number, number, number] = [
    position[0] - center[0],
    position[1] - center[1],
    position[2] - center[2],
  ];
  const projection = toParticle[0] * axis[0] + toParticle[1] * axis[1] + toParticle[2] * axis[2];
  const radial: [number, number, number] = (vortex.flags & 1) !== 0
    ? [
      toParticle[0] - axis[0] * projection,
      toParticle[1] - axis[1] * projection,
      toParticle[2] - axis[2] * projection,
    ]
    : toParticle;
  const distance = Math.hypot(...radial);
  if (!(distance > 1e-6)) return [0, 0, 0];
  const inverseDistance = 1 / distance;
  const tangentRaw: [number, number, number] = [
    -(axis[1] * radial[2] - axis[2] * radial[1]),
    -(axis[2] * radial[0] - axis[0] * radial[2]),
    -(axis[0] * radial[1] - axis[1] * radial[0]),
  ];
  const tangentLength = Math.hypot(...tangentRaw);
  const tangent = tangentLength > 1e-9
    ? tangentRaw.map((value) => value / tangentLength) as [number, number, number]
    : [0, 0, 0] as [number, number, number];
  let speed = 0;
  let radialForce: [number, number, number] = [0, 0, 0];
  if ((vortex.flags & 4) !== 0) {
    const ringInner = Math.max(0, vortex.ringRadius - vortex.ringWidth * 0.5);
    const ringOuter = vortex.ringRadius + vortex.ringWidth * 0.5;
    if (distance >= ringInner && distance <= ringOuter) {
      const t = (distance - ringInner) / Math.max(vortex.ringWidth, 1e-6);
      speed = vortex.speedInner + (vortex.speedOuter - vortex.speedInner) * t;
    } else if (distance > ringOuter && distance <= ringOuter + vortex.ringPullDistance) {
      const pull = (distance - ringOuter) / Math.max(vortex.ringPullDistance, 1e-6);
      speed = vortex.speedOuter * (1 - pull);
      const force = -vortex.ringPullForce * pull;
      radialForce = radial.map((value) => value * inverseDistance * force) as [number, number, number];
    }
  } else {
    const span = vortex.distanceOuter - vortex.distanceInner + (vortex.calibratedPlanar ? 0 : 0.1);
    speed = span <= 0 || distance < vortex.distanceInner
      ? vortex.speedInner
      : distance > vortex.distanceOuter
        ? vortex.speedOuter
        : vortex.speedInner + (vortex.speedOuter - vortex.speedInner) * ((distance - vortex.distanceInner) / span);
  }
  const amount = dt * audio * (vortex.calibratedPlanar ? PARTICLE_FIELD_GAIN : 1);
  const result = tangent.map((component, axisIndex) => (component * speed + radialForce[axisIndex]!) * amount) as [number, number, number];
  if ((vortex.flags & 2) !== 0) {
    for (let axisIndex = 0; axisIndex < 3; axisIndex += 1) {
      result[axisIndex] -= radial[axisIndex]! * inverseDistance * vortex.centerForce * amount;
    }
  }
  return result;
}

function randomBetween(left: number, right: number, random: () => number = Math.random) {
  const minimum = Math.min(left, right);
  return minimum + random() * Math.abs(right - left);
}

/**
 * Sample a SphereRandom emitter as a uniform-volume ellipsoid.  The former
 * XY-only polar approximation put every particle into z=0 and concentrated
 * births around the centre, turning otherwise independent translucent sprites
 * into visibly stacked layers.  A zero direction component intentionally
 * collapses that axis for authored 2D emitters.
 */
export function sampleSphereRandomOffset(
  distance: readonly [number, number],
  directions: readonly [number, number, number],
  random: () => number = Math.random,
): [number, number, number] {
  const minimum = Math.max(0, Math.min(distance[0], distance[1]));
  const maximum = Math.max(minimum, Math.max(distance[0], distance[1]));
  const radius = Math.cbrt(minimum ** 3 + (maximum ** 3 - minimum ** 3) * random());
  const vertical = random() * 2 - 1;
  const azimuth = random() * Math.PI * 2;
  const planar = Math.sqrt(Math.max(0, 1 - vertical * vertical));
  return [
    Math.cos(azimuth) * planar * radius * directions[0],
    Math.sin(azimuth) * planar * radius * directions[1],
    vertical * radius * directions[2],
  ];
}

/** Drag is expressed in halvings per second for movement and angularmovement. */
export function particleDragRetention(drag: number, seconds: number) {
  return drag > 0 && seconds > 0 ? 2 ** (-drag * seconds) : 1;
}

/** One bounded angularmovement integration step, kept pure for conformance. */
export function integrateParticleAngularVelocity(angularVelocity: number, force: number, drag: number, deltaSeconds: number) {
  const dt = Math.min(0.25, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const acceleration = Number.isFinite(force) ? force : 0;
  const damping = Math.max(0, Number.isFinite(drag) ? drag : 0);
  return (angularVelocity + acceleration * dt) * particleDragRetention(damping, dt);
}

type ParticleAlphaChange = { startTime: number; endTime: number; startValue: number; endValue: number };
/** Compose authored growth and shrink windows from the birth size each frame. */
export function particleSizeChangeMultiplier(changes: readonly ParticleAlphaChange[], age: number, lifetime: number) {
  return changes.reduce((value, change) => value * particleAlphaChangeMultiplier(change, age, lifetime), 1);
}
type ParticleColorChange = {
  startTime: number;
  endTime: number;
  startValue: readonly [number, number, number];
  endValue: readonly [number, number, number];
};

function particleLifetimePosition(age: number, lifetime: number) {
  if (!Number.isFinite(age) || !Number.isFinite(lifetime) || lifetime <= 0) return 0;
  return THREE.MathUtils.clamp(age / lifetime, 0, 1);
}

function particleLifetimeCurve(position: number, start: number, end: number, startValue: number, endValue: number) {
  if (position <= start) return startValue;
  if (position > end || end <= start) return endValue;
  return THREE.MathUtils.lerp(startValue, endValue, (position - start) / (end - start));
}

/** WPE alphachange uses normalized lifetime. The numeric overload preserves
 * the old diagnostic helper contract for external callers only. */
export function particleAlphaChangeMultiplier(change: ParticleAlphaChange | number, age: number, lifetime = 1) {
  if (typeof change === "number") {
    const safeRate = Number.isFinite(change) ? change : 0;
    const safeAge = Math.max(0, Number.isFinite(age) ? age : 0);
    return Math.max(0, 1 + safeRate * safeAge);
  }
  return particleLifetimeCurve(
    particleLifetimePosition(age, lifetime),
    change.startTime,
    change.endTime,
    change.startValue,
    change.endValue,
  );
}

function particleColorGain(change: ParticleColorChange, position: number, channel: number) {
  return particleLifetimeCurve(position, change.startTime, change.endTime, change.startValue[channel], change.endValue[channel]);
}

/** WPE colorchange multiplies the initializer color over normalized lifetime. */
export function particleColorChangeMultiplier(change: ParticleColorChange, age: number, lifetime: number): [number, number, number] {
  const position = particleLifetimePosition(age, lifetime);
  return [particleColorGain(change, position, 0), particleColorGain(change, position, 1), particleColorGain(change, position, 2)];
}

// The native overlap samples match a bitwise union of two masked float32
// ramps. Keep the gain above one until it has multiplied the emitter alpha.
// Reuse a single scratch word in this synchronous hot path.
const fadeFloat = new Float32Array(1);
const fadeBits = new Uint32Array(fadeFloat.buffer);

/** WPE alphafade fields are normalized transition boundaries, not seconds. */
export function particleAlphaFadeMultiplier(fadeIn: number, fadeOut: number, age: number, lifetime: number) {
  const position = particleLifetimePosition(age, lifetime);
  if (position < fadeIn && position > fadeOut) {
    fadeFloat[0] = position / fadeIn;
    const incoming = fadeBits[0];
    fadeFloat[0] = (1 - position) / (1 - fadeOut);
    fadeBits[0] |= incoming;
    return fadeFloat[0];
  }
  if (position < fadeIn) return position / fadeIn;
  if (position > fadeOut) return (1 - position) / (1 - fadeOut);
  return 1;
}

/** Map WPE particle audio-processing mode 3 onto NanoMusic's player-owned
 * spectrum without reading system audio. WPE responds to the peak envelope
 * in the selected range: averaging all 64 bins incorrectly turns narrow-band
 * music into silence even though Native emits at the authored lower bound. */
export function particleAudioEmissionMultiplier(
  processing: { mode: 3; bounds: [number, number]; frequency: [number, number] } | undefined,
  frame: Readonly<SceneAudioFrame>,
) {
  if (!processing) return 1;
  const left = frame.left;
  if (!left.length) return 0;
  const frequencyStart = Math.min(processing.frequency[0], processing.frequency[1]);
  const frequencyEnd = Math.max(processing.frequency[0], processing.frequency[1]);
  const start = Math.min(left.length - 1, Math.floor(frequencyStart * left.length));
  const end = Math.min(left.length, Math.max(start + 1, Math.ceil(frequencyEnd * left.length)));
  let signal = 0;
  for (let index = start; index < end; index += 1) signal = Math.max(signal, left[index] ?? 0);
  if (signal <= 1e-6) return 0;
  const lower = processing.bounds[0];
  const upper = processing.bounds[1];
  if (Math.abs(upper - lower) <= 1e-6) return signal >= upper ? 1 : 0;
  return THREE.MathUtils.clamp((signal - lower) / (upper - lower), 0, 1);
}

/**
 * A deterministic, bounded force approximation for WE's noise-based
 * turbulence operator. It perturbs velocity rather than teleporting sprite
 * positions, so it composes with gravity/drag and remains frame-step safe.
 */
/** Curl of a coherent vector potential. Differentiating the same potential
 * across axes avoids unrelated scalar-noise pushes. This is a compatibility
 * kernel; WE's closed CPU noise kernel and random sequence remain unverified. */
export function particleCurlNoise(x: number, y: number, z: number): [number, number, number] {
  const epsilon = 0.01;
  const n = (component: number, a: number, b: number, c: number) => particleNoise.noise(
    a + component * 31.7, b + component * 17.3, c + component * 11.9,
  );
  const derivative = (component: number, axis: number) => {
    const p = [x, y, z], q = [x, y, z];
    p[axis] += epsilon; q[axis] -= epsilon;
    return (n(component, p[0], p[1], p[2]) - n(component, q[0], q[1], q[2])) / (2 * epsilon);
  };
  return [derivative(2, 1) - derivative(1, 2), derivative(0, 2) - derivative(2, 0), derivative(1, 0) - derivative(0, 1)];
}

export function particleTurbulenceVelocityVector(
  time: number, speed: number, phase: number, scale: number, timeScale: number,
  mask: readonly [number, number, number], deltaSeconds: number,
  position: readonly [number, number, number] = [0, 0, 0],
): [number, number, number] {
  const dt = Math.min(0.25, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const amplitude = Math.max(0, Number.isFinite(speed) ? speed : 0);
  if (dt === 0 || amplitude === 0) return [0, 0, 0];
  const spatial = Number.isFinite(scale) ? scale : 0;
  const temporal = (Number.isFinite(time) ? time : 0) * (Number.isFinite(timeScale) ? timeScale : 1);
  const curl = particleCurlNoise(position[0] * spatial + temporal + phase, position[1] * spatial + phase * 0.7, position[2] * spatial + phase * 1.3);
  const length = Math.hypot(...curl);
  if (length < 1e-8) return [0, 0, 0];
  return curl.map((value, axis) => value / length * amplitude * Math.max(-1, Math.min(1, mask[axis] ?? 0)) * dt) as [number, number, number];
}

/** Scalar compatibility interface; the runtime evaluates the field once per
 * particle, using the scene clock rather than restarting noise at each birth. */
export function particleTurbulenceVelocityDelta(
  time: number, speed: number, phase: number, scale: number, timeScale: number,
  mask: readonly [number, number, number], axis: number, deltaSeconds: number,
  position: readonly [number, number, number] = [0, 0, 0],
) {
  return particleTurbulenceVelocityVector(time, speed, phase, scale, timeScale, mask, deltaSeconds, position)[axis] ?? 0;
}

function particleWaves<T extends ParticleOscillationIR>(first: T | undefined, additional: T[] | undefined, count: number): ParticleWave<T>[] {
  if (!first) return [];
  return [first, ...(additional ?? [])].map(op => ({
    op, phase: new Float32Array(count), frequency: new Float32Array(count), peak: new Float32Array(count),
    axisPhases: "mask" in op ? new Float32Array(count * 2) : undefined,
  }));
}

function sampleParticleWaves(waves: ParticleWave[], index: number, random: () => number, position: boolean) {
  // Preserve the emitter's existing draw count, even when the module is
  // absent. Extra operators and scalar peaks use a separate local stream.
  const phase = random();
  if (!waves.length) return;
  let seed = ((phase * 0x1_0000_0000) ^ 0x6d2b79f5) >>> 0;
  const extra = () => (seed = nextParticleRandomState(seed)) / 0x1_0000_0000;
  for (let i = 0; i < waves.length; i++) {
    const wave = waves[i];
    const op = wave.op;
    wave.phase[index] = THREE.MathUtils.lerp(op.phase[0], op.phase[1], i ? extra() : phase);
    wave.frequency[index] = randomBetween(...op.frequency, i ? extra : random);
    wave.peak[index] = randomBetween(...op.scale, position && !i ? random : extra);
    // Native vertical motion varies even with a fixed authored phase.
    // Approximate the additional axis phases with repeatable local samples.
    if (wave.axisPhases) {
      wave.axisPhases[index * 2] = extra() * Math.PI * 2;
      wave.axisPhases[index * 2 + 1] = extra() * Math.PI * 2;
    }
  }
}

function particleWaveWeight(op: ParticleOscillationIR, t: number) {
  const up = op.blendIn ? particleLifetimeCurve(t, ...op.blendIn, 0, 1) : 1;
  const down = op.blendOut ? particleLifetimeCurve(t, ...op.blendOut, 1, 0) : 1;
  return up * down;
}

function particleWaveGain(waves: ParticleWave[], index: number, age: number, lifetime: number) {
  let gain = 1;
  for (const wave of waves) {
    const amount = 0.5 + 0.5 * Math.sin((age + wave.phase[index]) * wave.frequency[index]);
    const value = THREE.MathUtils.lerp(wave.op.scale[0], wave.peak[index], amount);
    gain *= THREE.MathUtils.lerp(1, value, particleWaveWeight(wave.op, age / lifetime));
  }
  return gain;
}

function advanceParticleWaves(node: RuntimeParticleNode, index: number, age: number, lifetime: number, dt: number, offsets: Float32Array) {
  const offset = index * 3;
  for (const wave of node.positionWaves) {
    const { op } = wave;
    if (op.onlyWhenMoving && !node.velocities[offset] && !node.velocities[offset + 1] && !node.velocities[offset + 2]) continue;
    const scale = wave.peak[index] * particleWaveWeight(op, age / lifetime);
    if (!scale || !dt) continue;
    const frequency = wave.frequency[index];
    // Incremental displacement keeps the birth position fixed. Blending
    // scales the current step, never the accumulated displacement.
    const angle = (age + wave.phase[index]) * frequency;
    for (let axis = 0; axis < 3; axis++) {
      if (!op.mask[axis]) continue;
      const end = angle + (axis ? wave.axisPhases![index * 2 + axis - 1] : 0);
      offsets[offset + axis] += (Math.sin(end) - Math.sin(end - dt * frequency)) * scale * op.mask[axis];
    }
  }
  for (let axis = 0; axis < 3; axis++) node.positions[offset + axis] += offsets[offset + axis];
}

function hsvToRgb(hue: number, saturation: number, value: number): [number, number, number] {
  const h = ((hue % 1) + 1) % 1 * 6;
  const chroma = value * saturation;
  const x = chroma * (1 - Math.abs(h % 2 - 1));
  const match = value - chroma;
  const rgb = h < 1 ? [chroma, x, 0]
    : h < 2 ? [x, chroma, 0]
      : h < 3 ? [0, chroma, x]
        : h < 4 ? [0, x, chroma]
          : h < 5 ? [x, 0, chroma]
            : [chroma, 0, x];
  return rgb.map((channel) => Math.min(1, Math.max(0, channel + match))) as [number, number, number];
}

function fittedSize(boxWidth: number, boxHeight: number, imageWidth: number, imageHeight: number, mode: "cover" | "contain" | "stretch"): [number, number] {
  if (mode === "stretch" || imageWidth <= 0 || imageHeight <= 0) return [boxWidth, boxHeight];
  const scale = mode === "cover"
    ? Math.max(boxWidth / imageWidth, boxHeight / imageHeight)
    : Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  return [imageWidth * scale, imageHeight * scale];
}
