import { parse } from "acorn";
import { embeddedSpineLayers, type SpineBatch } from "./sceneSpine.ts";
import type { SceneManifest, SceneTextureDescriptor, SceneUserPropertyDefinition, SceneMaterialDependency } from "../visualLibrary";
import { recognizeDynamicTextBinding } from "./sceneDynamicText.ts";
import type { DynamicTextBindingIR } from "./sceneDynamicText.ts";
import { scanSceneScriptInventory } from "./sceneScriptInventory.ts";
import type { SceneScriptInventory } from "./sceneScriptInventory.ts";

export type RuntimeProperty<T> =
  | { kind: "constant"; value: T }
  | { kind: "timeline"; defaultValue: T; tracks: TimelineTrack<T>[] }
  | {
    kind: "script";
    defaultValue: T;
    scriptRef?: string;
    scriptProperties?: Record<string, unknown>;
    scriptPropertyLinks?: Record<string, string>;
    timeline?: { defaultValue: T; tracks: TimelineTrack<T>[] };
    scriptMapped?: boolean;
    originOffsetKeys?: readonly string[];
    canvasOrigin?: { keys: readonly [string, string]; size: readonly [number, number] };
  }
  | { kind: "user-property"; defaultValue: T; propertyName: string }
  | { kind: "user-condition"; defaultValue: T; inactiveValue: T; propertyName: string; condition: string };

export type SceneDiagnostic = { code: string; severity: "warning" | "error"; message: string; nodeId?: string };

/** Wallpaper Engine serializes scene objects in painter order: array index 0
 * is submitted first and later objects may cover it. This is observable in
 * authored cutout/matte layers, which are stored after the content they mask. */
export function wallpaperLayerPaintOrder(
  left: { zIndex: number },
  right: { zIndex: number },
): number {
  return left.zIndex - right.zIndex;
}

/** Hit testing uses the inverse of painter submission: the last authored
 * (largest-index) visible layer is visually topmost and wins. */
export function wallpaperLayerHitOrder(
  left: { zIndex: number },
  right: { zIndex: number },
): number {
  return right.zIndex - left.zIndex;
}

export type TimelineKeyframe<T> = { time: number; value: T; easing: "linear" | "step" | "smooth" | "ease-in" | "ease-out" };
export type TimelineTrack<T> = { keyframes: TimelineKeyframe<T>[]; duration: number; loop: boolean; pingPong: boolean };
export type EffectGateIR = { propertyName: string; defaultValue: boolean };
export type EffectScriptBindingIR = { bindingPath: string; targetProperty: string; value: RuntimeProperty<number> };
export type WaveMotion = { speed: number; scale: number; exponent: number; direction: number };
export type PerspectivePoints = [[number, number], [number, number], [number, number], [number, number]];
export type BuiltinEffectIR = (
  | { kind: "shake"; speed: number; strength: number }
  | { kind: "shake-local"; speed: number; strength: number; friction: [number, number]; bounds: [number, number]; direction: 0 | 1 | 2; flowTextureId: string; opacityTextureId?: string }
  | { kind: "pulse"; audioMode: 0 | 1 | 2 | 3; speed: number; phase: number; amount: number; bounds: [number, number]; noiseSpeed: number; noiseAmount: number; power: number; tintLow: [number, number, number]; tintHigh: [number, number, number]; audioFrequencyMin: number; audioFrequencyMax: number; audioPower: number; audioBounds: [number, number]; audioAmount: number; noiseTextureId?: string; maskTextureId?: string }
  | { kind: "sway"; speed: number; amount: number }
  | { kind: "luminance"; speed: number; amount: number }
  | { kind: "iris"; profile: "standard" | "movement-noise"; speed: number; roughness: number; noiseAmount: number; scale: [number, number]; phase: number; maskTextureId: string }
  | (WaveMotion & {
    kind: "water-wave";
    strength: number;
    maskTextureId?: string;
    timeOffsetTextureId?: string;
    secondWave?: WaveMotion & { offset: number };
    points?: PerspectivePoints;
  })
  | {
    /**
     * The two-node multi-stage wave contract. A missing optional mask means
     * an authored global weight of one; it is not a substitute texture.
     * Selection uses uniforms/combos/samplers, never asset identity.
     */
    kind: "multi-stage-wave";
    speed: number;
    scale: number;
    exponent: number;
    strength: number;
    directionOffset: number;
    centers: [[number, number], [number, number]];
    sizes: [number, number];
    timeOffsets: [number, number];
    timeOffset: boolean;
    globalRotation: boolean;
    maskTextureId?: string;
  }
  | { kind: "foliage-sway"; speed: number; strength: number; phase: number; power: number; noiseScale: number; ratio: number; direction: number; maskTextureId?: string; noiseTextureId?: string }
  | { kind: "swing"; speed: number; amount: number; phase: number; center: number; feather: number; point0: [number, number]; point1: [number, number]; size: number; maskTextureId?: string; doubleSided?: boolean; noise?: boolean }
  | { kind: "water-ripple"; animationSpeed: number; scale: number; scrollSpeed: number; direction: number; ratio: number; strength: number; maskTextureId?: string; normalTextureId: string }
  | { kind: "water-flow"; speed: number; feather: number; phaseScale: number; strength: number; flowTextureId: string; phaseTextureId: string }
  | { kind: "perspective"; points: PerspectivePoints }
  | { kind: "refraction"; scale: [number, number]; strength: number; normalTextureId: string }
  | { kind: "glitter"; speed: number; density: number; scale: number; opacity: number; color: [number, number, number]; maskTextureId?: string }
  | { kind: "god-rays"; threshold: number; noiseAmount: number; noiseScale: number; noiseSmoothness: number; noiseSpeed: number; center: [number, number]; rayLength: number; intensity: number; color: [number, number, number]; samples: 30 | 50; maskTextureId?: string }
  | { kind: "blur"; scale: [number, number]; kernel: 3 | 7 | 13; blurAlpha: boolean; maskTextureId?: string }
  | { kind: "blur-precise"; scale: [number, number]; kernel: 3 | 7 | 13; blurAlpha: boolean; maskTextureId?: string }
  | { kind: "opacity-mask"; alpha: number; maskTextureId?: string }
  | { kind: "spin"; speed: number; center: [number, number]; ratio: number; axis: number; phase: number; size: number; feather: number; elliptical: boolean; repeat: boolean }
  | { kind: "fisheye"; size: number; distortion: number; center: [number, number]; background: boolean }
  | { kind: "scroll"; speedX: RuntimeProperty<number>; speedY: RuntimeProperty<number>; repeat: [number, number] }
) & {
  gate?: EffectGateIR;
  scriptBindings?: EffectScriptBindingIR[];
  /** Authored effect index; non-enumerable so it remains IR bookkeeping. */
  sourceEffectIndex?: number;
};

export function partitionLocalShakeEffects(effects: BuiltinEffectIR[]) {
  const waterFlowIndex = effects.findIndex((effect) => effect.kind === "water-flow");
  const entries = effects.flatMap((effect, effectIndex) => effect.kind === "shake-local" ? [{ effect, effectIndex }] : []);
  return {
    waterFlowIndex,
    before: entries.filter(({ effectIndex }) => waterFlowIndex < 0 || effectIndex < waterFlowIndex),
    after: entries.filter(({ effectIndex }) => waterFlowIndex >= 0 && effectIndex > waterFlowIndex),
  };
}

export type OrderedLayerEffectSegment = { kind: "shake" | "displacement" | "multi-stage-wave" | "water-flow" | "perspective" | "refraction" | "glitter" | "god-rays" | "blur" | "blur-precise" | "opacity-effect" | "pulse" | "spin" | "fisheye"; effectIndexes: number[] };

export function segmentOrderedLayerEffects(effects: BuiltinEffectIR[], enabledEffectIndexes?: ReadonlySet<number>) {
  const segments: OrderedLayerEffectSegment[] = [];
  for (let effectIndex = 0; effectIndex < effects.length; effectIndex += 1) {
    if (enabledEffectIndexes && !enabledEffectIndexes.has(effectIndex)) continue;
    const effect = effects[effectIndex];
    const kind = effect.kind === "shake-local"
      ? "shake"
      : effect.kind === "water-flow"
        ? "water-flow"
        : effect.kind === "perspective"
          ? "perspective"
        : effect.kind === "refraction"
          ? "refraction"
        : effect.kind === "glitter"
          ? "glitter"
          : effect.kind === "god-rays"
            ? "god-rays"
          : effect.kind === "blur"
            ? "blur"
      : effect.kind === "blur-precise"
            ? "blur-precise"
        : effect.kind === "opacity-mask"
          ? "opacity-effect"
        : effect.kind === "pulse"
          ? "pulse"
        : effect.kind === "spin"
          ? "spin"
        : effect.kind === "fisheye"
          ? "fisheye"
        : effect.kind === "multi-stage-wave"
          ? "multi-stage-wave"
        : ["iris", "water-wave", "foliage-sway", "swing", "water-ripple"].includes(effect.kind)
          ? "displacement"
          : undefined;
    if (!kind) continue;
    const previous = segments[segments.length - 1];
    if ((kind === "shake" || kind === "displacement" || kind === "multi-stage-wave") && previous?.kind === kind) previous.effectIndexes.push(effectIndex);
    else segments.push({ kind, effectIndexes: [effectIndex] });
  }
  return segments;
}
export type SpriteSequenceFrameIR = { imageIndex: number; duration: number; x: number; y: number; width: number; height: number };
export type SpriteSequenceIR = {
  columns: number;
  rows: number;
  frameCount: number;
  fps: number;
  loop: boolean;
  textureSize?: [number, number];
  totalDuration?: number;
  frames?: SpriteSequenceFrameIR[];
};
export type PuppetAnimationLayerIR = {
  animationId: number;
  name?: string;
  rate: RuntimeProperty<number>;
  blend: RuntimeProperty<number>;
  visible: RuntimeProperty<boolean>;
  additive: boolean;
  /**
   * A conservative, statically-recognized `init()` directive.  It records
   * the Wallpaper Engine animation-layer state without executing SceneScript
   * source in the renderer.
   */
  initialPlayback?: "stopped";
  /** Authored setFrame(frameCount * fraction) at animation-layer startup. */
  initialFrameFraction?: number;
  /** Bounded translation of the standard SceneScript animation-event gate. */
  startOnAnimationEvent?: { name: string; once: boolean };
};
export const SCENE_PARTICLE_BUDGET = 8_192;
export const MAX_TRAIL_SAMPLES = 4;

export type ParticleOscillationIR = {
  frequency: [number, number];
  scale: [number, number];
  phase: [number, number];
  blendIn?: [number, number];
  blendOut?: [number, number];
  onlyWhenMoving?: boolean;
};
export type ParticlePositionOscillationIR = ParticleOscillationIR & { mask: [number, number, number] };

export type ParticlePresetIR = {
  renderer: { kind: "sprite" } | { kind: "sprite-trail" | "rope-trail"; length: number; minLength: number; maxLength: number };
  /** `renderer` is optional in WE presets; its engine default is a sprite.
   * An explicitly empty renderer plus children is a transform/lifecycle
   * controller and must not draw the parent material. */
  rendererSource: "authored" | "engine-default" | "controller-only";
  orientation?: { mode: "screen" | "upright" | "fixed"; axis: [number, number, number]; worldSpace: boolean };
  /** General particle-system Worldspace flag. Spawned particles retain their
   * birth transform instead of following later emitter-system movement. */
  worldSpace: boolean;
  rate: number;
  /** One-shot emitter burst at system activation. */
  instantaneous: number;
  persistentPerspectiveBurst?: boolean;
  maxCount: number;
  /** Authored visual density before applying CPU simulation limits. */
  trailRenderCount?: number;
  lifetime: [number, number];
  lifetimeExponent?: number;
  size: [number, number];
  sizeExponent?: number;
  velocity: [[number, number, number], [number, number, number]];
  color: [[number, number, number], [number, number, number]];
  /** Explicit white colorrandom and an absent initializer have different override behavior. */
  hasColorRandom?: boolean;
  /** Authored initializer alpha. This multiplies alpha-fade at runtime. */
  alpha: [number, number];
  alphaExponent?: number;
  hsvColor?: { hue: [number, number]; saturation: [number, number]; value: [number, number] };
  emitterOrigin: [number, number, number];
  /** Emitter origins are relative to an authored control point. WPE's
   * default is slot 0; -1 is the bounded "no control point" sentinel. */
  emitterControlPoint: number;
  emitterDistance: [number, number];
  /** Radial speed applied by the emitter before initializer velocities. */
  emitterSpeed: [number, number];
  /** Axis scale of a SphereRandom emission domain (WE `directions`). */
  emitterDirections: [number, number, number];
  emitterSign?: [number, number, number];
  emitterShape: "sphere" | "box";
  /** Bounded approximation of WPE particle module audio-processing mode 3.
   * It remaps the selected player-spectrum window into an emission-rate
   * multiplier; module-local audio modifiers remain separately inventoried. */
  audioEmission?: { mode: 3; bounds: [number, number]; frequency: [number, number] };
  emitterBox: [[number, number, number], [number, number, number]];
  /** Minimum absolute distances on the three axes of a symmetric BoxRandom. */
  emitterBoxInner?: [number, number, number];
  gravity: [number, number, number];
  drag: number;
  oscillation?: ParticlePositionOscillationIR;
  alphaOscillation?: ParticleOscillationIR;
  sizeOscillation?: ParticleOscillationIR;
  additionalOscillations?: ParticlePositionOscillationIR[];
  additionalAlphaOscillations?: ParticleOscillationIR[];
  additionalSizeOscillations?: ParticleOscillationIR[];
  /** The angularmovement operator owns integration of angularvelocityrandom. */
  angularMotion?: { force: number; force3D?: [number, number, number]; drag: number };
  /** Bounded approximation of the operator-level turbulence force. */
  velocityTurbulence?: { speed: [number, number]; scale: number; timeScale: number; mask: [number, number, number]; phase: [number, number] };
  /** Vortex operator around a control point. Flags follow the serialized WE
   * contract: bit 0 infinite axis, bit 1 maintain distance, bit 2 ring. */
  vortex?: {
    afterMovement?: boolean;
    calibratedPlanar?: boolean;
    controlPoint: number;
    flags: number;
    axis: [number, number, number];
    offset: [number, number, number];
    distanceInner: number;
    distanceOuter: number;
    speedInner: number;
    speedOuter: number;
    centerForce: number;
    ringRadius: number;
    ringWidth: number;
    ringPullDistance: number;
    ringPullForce: number;
    audio?: { mode: 3; bounds: [number, number]; frequency: [number, number] };
  };
  /** Lifetime-normalized scalar curve supplied by alphachange. */
  alphaChange?: { startTime: number; endTime: number; startValue: number; endValue: number };
  additionalAlphaChanges?: NonNullable<ParticlePresetIR["alphaChange"]>[];
  additionalColorChanges?: NonNullable<ParticlePresetIR["colorChange"]>[];
  additionalFades?: { fadeInTime: number; fadeOutTime: number }[];
  /** Lifetime-normalized per-channel multiplier supplied by colorchange. */
  colorChange?: {
    startTime: number;
    endTime: number;
    startValue: [number, number, number];
    endValue: [number, number, number];
  };
  turbulence?: { speed: [number, number]; scale: number; offset: number; phase?: [number, number]; timeScale?: number; forward?: [number, number, number]; normal?: [number, number, number] };
  /** WPE control points are particle-system-local unless their flags request
   * mouse linkage or world space. Operators refer to these slots by index. */
  controlPoints?: { offset: [number, number, number]; linkMouse: boolean; worldSpace: boolean }[];
  /** Spawn-time ring distribution used by cursor petals and similar effects. */
  mapSequenceAroundControlPoint?: {
    controlPoint: number;
    count: number;
    bounds: [number, number];
    axis: [number, number, number];
    speed: [[number, number, number], [number, number, number]];
  };
  /** Spawn-time distribution along the line between two control points. */
  mapSequenceBetweenControlPoints?: {
    controlPointStart: number;
    controlPointEnd: number;
    count: number;
    limitBehavior: "repeat" | "mirror" | "clamp";
  };
  attractor?: { afterMovement?: boolean; controlPoint: number; origin: [number, number, number]; scale: number; threshold: number };
  attractors?: NonNullable<ParticlePresetIR["attractor"]>[];
  rotation: [number, number];
  rotation3D?: [[number, number, number], [number, number, number]];
  angularVelocity: [number, number];
  angularVelocity3D?: [[number, number, number], [number, number, number]];
  sizeOverLife: boolean;
  sizeChange?: { startTime: number; endTime: number; startValue: number; endValue: number };
  sizeChanges?: NonNullable<ParticlePresetIR["sizeChange"]>[];
  fadeInTime: number;
  fadeOutTime: number;
  prewarmSeconds: number;
  /** Velocity initializers do not integrate positions without Movement. */
  movementEnabled?: boolean;
  perspectiveRendering?: boolean;
  capability: {
    initializers: string[];
    operators: string[];
    approximatedOperators: string[];
    unsupportedModules: string[];
  };
};

export type ImageNodeIR = {
  kind: "image";
  mediaCard?: "face" | "cover" | "sleeve" | "latin" | "cjk" | "progress";
  spineBatch?: SpineBatch;
  /** The packaged material shades the actual layer geometry in one draw. */
  directImageMaterial?: boolean;
  id: string;
  name?: string;
  parentId?: string;
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  scale: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  /** Signed horizontal and vertical parallax depths in editor coordinates. */
  parallaxDepth: [number, number];
  opacity: RuntimeProperty<number>;
  color: RuntimeProperty<[number, number, number]>;
  brightness: RuntimeProperty<number>;
  size: [number, number];
  /** Which point of the authored image bounds is placed at `position`. */
  alignment?: "center" | "left" | "right" | "top" | "bottom" | "topleft" | "topright" | "bottomleft" | "bottomright";
  /** Bounded translation of the common Wallpaper Engine audio-bar script:
   * one source layer plus N dynamically-created copies driven by
   * registerAudioBuffers(). No package code is executed. */
  audioBarInstances?: {
    count: 16 | 32 | 64;
    direction: readonly [number, number];
    scaleAxis: "x" | "y";
    barWidth: RuntimeProperty<number>;
    amplitude: RuntimeProperty<number>;
    spacing: RuntimeProperty<number>;
  };
  zIndex: number;
  textureId: string;
  blendMode: "normal" | "translucent" | "additive" | "screen";
  /**
   * Wallpaper Engine's image-level colour blend selector.  Non-zero values
   * are not GPU blend factors: the engine injects an effectpassthrough pass
   * that samples the already-rendered frame.
   */
  colorBlendMode?: number;
  emissiveBase?: { color: [number, number, number]; brightness: RuntimeProperty<number>; hdr: boolean };
  fitMode: "cover" | "contain" | "stretch";
  compatibility: "fully-supported" | "supported-with-effect-fallback" | "base-layer-only";
  effects: BuiltinEffectIR[];
  sequence?: SpriteSequenceIR;
  /**
   * A Puppet retains its MDL mesh, but a `SPRITESHEET` material still selects
   * a TEXS frame before that mesh samples the atlas.  This is intentionally
   * separate from the screen-aligned image sequence adapter.
   */
  puppetSequence?: SpriteSequenceIR;
  puppetPath?: string;
  /** Named MDAT anchor on the parent Puppet, when the Scene object is attached. */
  puppetAttachment?: string;
  /**
   * Top-left offset of the cropped image model within its authoring canvas.
   * The Scene object's authored origin already places the cropped model, so
   * this remains canvas/UV metadata and must not be applied as another local
   * translation. An MDL Puppet carries its crop placement in its vertices.
   */
  modelCropOffset?: [number, number];
  /** The package texture model derives its visible TEX window from node size. */
  modelAutosize?: boolean;
  /** Crop metadata retained for Puppet diagnostics. */
  puppetCropOffset?: [number, number];
  puppetAnimationLayers?: PuppetAnimationLayerIR[];
  rasterText?: {
    value: string;
    fontPath?: string;
    pointSize: number;
    padding: [number, number];
    /** Authored character/line spacing in design-space pixels. */
    spacing: [number, number];
    horizontalAlign: "left" | "center" | "right";
    verticalAlign: "top" | "center" | "bottom";
    limitWidth?: boolean;
    maxWidth?: number;
    limitRows?: boolean;
    maxRows?: number;
    ellipsis?: boolean;
    anchor: "none" | "topleft";
    scripted: boolean;
    dynamicBinding?: DynamicTextBindingIR;
    valueProperty: RuntimeProperty<string>;
  };
};

export type SolidLayerNodeIR = {
  kind: "solid-layer";
  id: string;
  name?: string;
  parentId?: string;
  parallaxDepth?: [number, number];
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  scale: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  opacity: RuntimeProperty<number>;
  color: RuntimeProperty<[number, number, number]>;
  brightness: RuntimeProperty<number>;
  size: [number, number];
  zIndex: number;
  blendMode: "normal" | "translucent" | "additive";
  colorBlendMode?: number;
  effects: BuiltinEffectIR[];
};

/** A textureless Wallpaper Engine composition model.  `copyBackground`
 * distinguishes a scene capture from an effect-only transparent canvas: the
 * latter is commonly used for independent masks, text, and audio overlays. */
export type SceneCompositeNodeIR = {
  kind: "scene-composite";
  id: string;
  name?: string;
  parentId?: string;
  parallaxDepth?: [number, number];
  capture: "region" | "project";
  directLightShaft?: {
    constants: Record<string, unknown>;
    points: [number, number][];
    shaderPaths: { vertex: string; fragment: string };
  };
  /** Mirrors the authored `copybackground` flag. Omitted legacy data keeps
   * the historical capture default; explicit false must never sample the
   * SceneColor accumulator. */
  copyBackground?: boolean;
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  scale: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  opacity: RuntimeProperty<number>;
  color: RuntimeProperty<[number, number, number]>;
  brightness: RuntimeProperty<number>;
  size: [number, number];
  zIndex: number;
  blendMode: "normal" | "translucent" | "additive";
  colorBlendMode?: number;
  effects: BuiltinEffectIR[];
};

export type UnsupportedNodeIR = { kind: "unsupported"; id: string; name?: string; sourceType: string; reason: string };
export type ParticleNodeIR = {
  kind: "particle";
  id: string;
  name?: string;
  parentId?: string;
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  scale: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  /** Signed horizontal and vertical parallax depths in editor coordinates. */
  parallaxDepth: [number, number];
  zIndex: number;
  presetPath: string;
  textureId?: string;
  fallbackShape: "solid-square" | "soft-circle" | "soft-trail" | "skip";
  blendMode: "normal" | "translucent" | "additive";
  spawnMode: "independent" | "event-follow" | "event-spawn" | "event-death";
  /**
   * Event child systems are emitted at a parent particle lifecycle boundary.
   * This is deliberately distinct from `eventfollow`, whose authored rate
   * remains a continuous approximation.
   */
  eventSpawn?: { probability: number; sizeScale: number };
  /** Most instance modifiers multiply the preset. An explicit normalized
   * color replaces the birth color, including in child emitters. */
  instanceOverride: {
    alpha: number;
    alphaProperty?: RuntimeProperty<number>;
    color: [number, number, number];
    colorProperty?: RuntimeProperty<[number, number, number]>;
    replaceColor?: boolean;
    count: number;
    size: number;
    lifetime: number;
    rate: number;
    /** Dynamic WPE instance rate, including registerAudioBuffers bindings.
     * The numeric `rate` above remains the bounded load-time fallback. */
    rateProperty?: RuntimeProperty<number>;
    speed: number;
  };
  sequence?: { frameCount: number; columns: number; rows: number; fps: number; mode: "sequence" | "random-frame"; cellUv?: [number, number] };
  /** Particle sheets span normalized lifetime; TEX frame durations are image metadata only. */
  sequenceMultiplier?: number;
  frameBlending?: boolean;
  /** Preserved genericparticle material interface. The graph compiler, not
   * the runtime, decides whether this exact shader/sampler contract is safe. */
  material?: {
    path: string;
    shader?: string;
    combos: Record<string, unknown> | string[];
    constants: Record<string, unknown>;
    textures: { textureId: string; slot: string; colorSpace: string; alphaMode: string }[];
  };
  preset: ParticlePresetIR;
};
export type GroupNodeIR = {
  kind: "group";
  id: string;
  name?: string;
  parentId?: string;
  /**
   * A transform-only Scene object may itself be attached to a Puppet bone.
   * Its children then inherit the animated bone transform through the normal
   * scene hierarchy.  Keeping this on groups is essential for facial feature
   * and accessory groups authored below a character Puppet.
   */
  puppetAttachment?: string;
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  scale: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  /** See ImageNodeIR.parallaxDepth. Groups may carry a shared depth plane
   * for several Puppet-attached facial details. */
  parallaxDepth: [number, number];
  zIndex: number;
};
export type AudioNodeIR = {
  kind: "audio";
  id: string;
  name?: string;
  sourcePaths: string[];
  volume: number;
  startSilent: boolean;
  loop: boolean;
};
/**
 * A non-drawable Wallpaper Engine light.  Lights are deliberately kept out
 * of `SceneNodeIR`: they do not contribute a layer to SceneColor themselves,
 * but are first-class scene inputs for material and shadow passes.
 */
export type LightNodeIR = {
  kind: "point" | "directional";
  id: string;
  name?: string;
  parentId?: string;
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  color: RuntimeProperty<[number, number, number]>;
  intensity: RuntimeProperty<number>;
  /** Point-light radius, in design-space units. Directional lights omit it. */
  radius?: RuntimeProperty<number>;
  castShadow: boolean;
  /** WE cascade distances are retained even when the first shadow adapter
   * intentionally approximates them with one map. */
  cascadeDistances?: [number, number, number];
};
/**
 * Scene-wide particle forces from Wallpaper Engine's `general` block.
 * They remain RuntimeProperties so a user/timeline binding is evaluated once
 * per NanoMusic frame rather than being baked while the Scene IR is parsed.
 */
export type SceneParticleEnvironmentIR = {
  gravityDirection: RuntimeProperty<[number, number, number]>;
  gravityStrength: RuntimeProperty<number>;
  windEnabled: RuntimeProperty<boolean>;
  windDirection: RuntimeProperty<[number, number, number]>;
  windStrength: RuntimeProperty<number>;
};
/** Scene-level camera parallax contract from Wallpaper Engine's `general`.
 * The properties remain dynamic: user sliders and SceneScript bindings are
 * evaluated by the runtime rather than accidentally frozen during parsing. */
export type SceneCameraParallaxIR = {
  enabled: RuntimeProperty<boolean>;
  amount: RuntimeProperty<number>;
  delay: RuntimeProperty<number>;
  mouseInfluence: RuntimeProperty<number>;
};
/** Scene-level procedural camera motion from Wallpaper Engine's `general`
 * block. Amplitude is authored as a percentage of the orthographic design
 * extent; speed and roughness shape a deterministic continuous noise path. */
export type SceneCameraShakeIR = {
  enabled: RuntimeProperty<boolean>;
  amplitude: RuntimeProperty<number>;
  roughness: RuntimeProperty<number>;
  speed: RuntimeProperty<number>;
};
export type EvaluatedSceneParticleEnvironment = {
  gravity: [number, number, number];
  wind: [number, number, number];
};
export type ModelNodeIR = Pick<ImageNodeIR, "id" | "name" | "parentId" | "visible" | "position" | "scale" | "rotation" | "opacity" | "color" | "brightness" | "zIndex"> & {
  kind: "model"; modelPath: string; materials: SceneMaterialDependency[];
  perspective: boolean; castShadow: boolean;
};
export type ModelCameraIR = Pick<ModelNodeIR, "id" | "name" | "parentId" | "visible" | "position" | "rotation"> & { fov: RuntimeProperty<number>; zoom: RuntimeProperty<number>; path?: string };
export type ModelLightIR = Pick<ModelNodeIR, "id" | "name" | "parentId" | "visible" | "position" | "rotation" | "color"> & {
  kind: "point" | "directional" | "spot"; intensity: RuntimeProperty<number>; radius: RuntimeProperty<number>;
  exponent: RuntimeProperty<number>; innerCone: RuntimeProperty<number>; outerCone: RuntimeProperty<number>; castShadow: boolean;
};
export type ModelSceneIR = {
  full3D: boolean; eye: [number, number, number]; center: [number, number, number]; up: [number, number, number];
  fov: number; near: number; far: number; cameras: ModelCameraIR[]; lights: ModelLightIR[];
  scriptObjects?: Record<string, unknown>[]; hdr: boolean; skylightColor: [number, number, number];
};
export type SceneNodeIR = ImageNodeIR | ModelNodeIR | SolidLayerNodeIR | SceneCompositeNodeIR | ParticleNodeIR | GroupNodeIR | AudioNodeIR | UnsupportedNodeIR;
export type SceneIR = {
  version?: number;
  designSize: [number, number];
  modelScene?: ModelSceneIR;
  particlePerspective?: { fov: number; near: number; far: number; distance: number };
  clearColor: [number, number, number, number];
  /** `general.ambientcolor`: a material-lighting input, not a clear colour. */
  ambientColor: [number, number, number];
  particleEnvironment: SceneParticleEnvironmentIR;
  cameraParallax: SceneCameraParallaxIR;
  cameraShake: SceneCameraShakeIR;
  primaryLayerId?: string;
  nodes: SceneNodeIR[];
  lights: LightNodeIR[];
  diagnostics: SceneDiagnostic[];
  scriptInventory: SceneScriptInventory;
  userProperties: Record<string, SceneUserPropertyDefinition>;
  userPropertyValues: Record<string, unknown>;
};

function sceneForce(direction: readonly number[], strength: number): [number, number, number] {
  const length = Math.hypot(direction[0] ?? 0, direction[1] ?? 0, direction[2] ?? 0);
  const magnitude = Math.max(-10_000, Math.min(10_000, Number.isFinite(strength) ? strength : 0));
  if (length < 1e-6 || Math.abs(magnitude) < 1e-9) return [0, 0, 0];
  return [direction[0] / length * magnitude, direction[1] / length * magnitude, direction[2] / length * magnitude];
}

/** Evaluate the bounded scene-wide particle acceleration for one frame. */
export function evaluateSceneParticleEnvironment(
  environment: SceneParticleEnvironmentIR,
  timeSeconds = 0,
  userPropertyValues: Readonly<Record<string, unknown>> = {},
): EvaluatedSceneParticleEnvironment {
  const gravity = sceneForce(
    evaluateProperty(environment.gravityDirection, timeSeconds, userPropertyValues),
    evaluateProperty(environment.gravityStrength, timeSeconds, userPropertyValues),
  );
  const wind = evaluateProperty(environment.windEnabled, timeSeconds, userPropertyValues)
    ? sceneForce(
      evaluateProperty(environment.windDirection, timeSeconds, userPropertyValues),
      evaluateProperty(environment.windStrength, timeSeconds, userPropertyValues),
    )
    : [0, 0, 0] as [number, number, number];
  return { gravity, wind };
}

function cameraShakeHash(index: number, seed: number) {
  let value = (Math.trunc(index) | 0) ^ seed;
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value ^= value >>> 16;
  return (value >>> 0) / 0x7fffffff - 1;
}

function cameraShakeValueNoise(time: number, seed: number) {
  const lower = Math.floor(time);
  const fraction = time - lower;
  const smooth = fraction * fraction * (3 - 2 * fraction);
  const from = cameraShakeHash(lower, seed);
  const to = cameraShakeHash(lower + 1, seed);
  return from + (to - from) * smooth;
}

/** Evaluate WPE-style continuous camera noise in design-space units.
 *
 * Native MVP captures establish two important data semantics: the same offset
 * is present on every final layer draw, and amplitude 0.5 is bounded by 0.5%
 * of each orthographic design axis (26.905 x 11.53 for 5381 x 2306).  A
 * normalized octave blend preserves those bounds while roughness adds higher
 * frequency detail without changing authored amplitude. */
export function evaluateSceneCameraShake(
  shake: SceneCameraShakeIR,
  timeSeconds = 0,
  userPropertyValues: Readonly<Record<string, unknown>> = {},
  designSize: readonly [number, number] = [1920, 1080],
): [number, number] {
  if (!evaluateProperty(shake.enabled, timeSeconds, userPropertyValues)) return [0, 0];
  const amplitude = Math.max(0, Math.min(100, evaluateProperty(shake.amplitude, timeSeconds, userPropertyValues)));
  const speed = Math.max(-100, Math.min(100, evaluateProperty(shake.speed, timeSeconds, userPropertyValues)));
  const roughness = Math.max(0, Math.min(8, evaluateProperty(shake.roughness, timeSeconds, userPropertyValues)));
  if (amplitude <= 0 || Math.abs(speed) < 1e-9) return [0, 0];

  const wholeOctaves = Math.floor(roughness);
  const fractionalOctave = roughness - wholeOctaves;
  const sampleAxis = (seed: number) => {
    let sum = cameraShakeValueNoise(timeSeconds * speed, seed);
    let weight = 1;
    let weightSum = 1;
    for (let octave = 1; octave <= wholeOctaves; octave += 1) {
      weight *= 0.5;
      sum += cameraShakeValueNoise(timeSeconds * speed * 2 ** octave, seed + octave * 0x9e3779b) * weight;
      weightSum += weight;
    }
    if (fractionalOctave > 1e-9) {
      weight *= 0.5;
      const octave = wholeOctaves + 1;
      const blendedWeight = weight * fractionalOctave;
      sum += cameraShakeValueNoise(timeSeconds * speed * 2 ** octave, seed + octave * 0x9e3779b) * blendedWeight;
      weightSum += blendedWeight;
    }
    return sum / weightSum;
  };
  const amplitudeRatio = amplitude / 100;
  return [
    sampleAxis(0x51f15e) * Math.max(1, designSize[0]) * amplitudeRatio,
    sampleAxis(0x6d2b79) * Math.max(1, designSize[1]) * amplitudeRatio,
  ];
}

/**
 * Stable, scene-independent particle capability inventory for acceptance
 * reports. It deliberately says what was approximated or left inactive so a
 * visually incomplete particle layer is never misrepresented as a texture or
 * timing regression elsewhere in the graph.
 */
export function summarizeParticleCapabilities(scene: Pick<SceneIR, "nodes">) {
  return scene.nodes.flatMap((node) => node.kind === "particle" ? [{
    nodeId: node.id,
    name: node.name,
    presetPath: node.presetPath,
    renderer: node.preset.renderer.kind,
    rendererSource: node.preset.rendererSource,
    emitter: node.preset.emitterShape === "box" ? "boxrandom" : "sphererandom",
    emitterDirections: node.preset.emitterDirections,
    initializers: node.preset.capability.initializers,
    operators: node.preset.capability.operators,
    approximatedOperators: node.preset.capability.approximatedOperators,
    unsupportedModules: node.preset.capability.unsupportedModules,
    materialShader: node.material?.shader ?? "runtime-sprite",
    materialSamplerCount: node.material?.textures.length ?? (node.textureId ? 1 : 0),
  }] : []);
}

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => typeof value === "object" && value !== null && !Array.isArray(value);

function safeScriptProperties(value: unknown) {
  if (!isRecord(value)) return { values: {}, links: {} };
  const entries: [string, unknown][] = [];
  const links: [string, string][] = [];
  for (const [name, candidate] of Object.entries(value).slice(0, 128)) {
    if (typeof candidate === "string") entries.push([name, candidate.slice(0, 8_192)]);
    else if (typeof candidate === "number" && Number.isFinite(candidate)) entries.push([name, candidate]);
    else if (typeof candidate === "boolean") entries.push([name, candidate]);
    else if (isRecord(candidate)) {
      const nested = candidate.value;
      if (typeof nested === "string") entries.push([name, nested.slice(0, 8_192)]);
      else if (typeof nested === "number" && Number.isFinite(nested)) entries.push([name, nested]);
      else if (typeof nested === "boolean") entries.push([name, nested]);
      if (typeof candidate.user === "string") links.push([name, candidate.user]);
    }
  }
  return { values: Object.fromEntries(entries), links: Object.fromEntries(links) };
}

function finite(value: unknown, fallback: number) {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function vector(value: unknown, length: number, fallback: number[]) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.trim().split(/[\s,]+/)
      : typeof value === "number" && Number.isFinite(value)
        ? Array.from({ length }, () => value)
      : [];
  return Array.from({ length }, (_, index) => finite(source[index], fallback[index] ?? 0));
}

function vec3(value: unknown, fallback: [number, number, number]): [number, number, number] {
  return vector(value, 3, fallback) as [number, number, number];
}

function vec2(value: unknown, fallback: [number, number]): [number, number] {
  return vector(value, 2, fallback) as [number, number];
}

// Some SceneScript libraries export play + seek through a named shared
// function. Verify the definition and export once, without running any code.
function sharedPuppetSeeks(objects: unknown[]) {
  const helpers = new Set<string>();
  const ambiguous = new Set<string>();
  for (const object of objects) {
    if (!isRecord(object) || !isRecord(object.visible)) continue;
    const source = object.visible.script;
    if (typeof source !== "string" || source.length > 131072 || !source.includes("shared.") || !source.includes("setFrame")) continue;
    try {
      const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module" });
      const compact = (node: { start: number; end: number }) => source.slice(node.start, node.end).replace(/\s+/g, "");
      const definitions = new Set<string>();
      for (const stmt of body) {
        if (stmt.type !== "FunctionDeclaration" || !stmt.id || stmt.params.length !== 2 || stmt.body.body.length !== 2 || stmt.async || stmt.generator) continue;
        const [animation, fraction] = stmt.params;
        const parameter = fraction.type === "AssignmentPattern" ? fraction.left : fraction;
        const [play, seek] = stmt.body.body;
        if (animation.type !== "Identifier" || parameter.type !== "Identifier" || play.type !== "ExpressionStatement" || seek.type !== "ExpressionStatement") continue;
        const a = animation.name;
        if (compact(play.expression) === `${a}.play()` && compact(seek.expression) === `${a}.setFrame(${a}.frameCount*${parameter.name})`) {
          definitions.add(stmt.id.name);
        }
      }
      for (const stmt of body) {
        if (stmt.type !== "ExpressionStatement" || stmt.expression.type !== "AssignmentExpression") continue;
        const { left, right, operator } = stmt.expression;
        if (left.type !== "MemberExpression" || left.computed || left.object.type !== "Identifier" || left.object.name !== "shared" || left.property.type !== "Identifier") continue;
        const key = left.property.name;
        if (helpers.has(key) || operator !== "=" || right.type !== "Identifier" || !definitions.has(right.name)) ambiguous.add(key);
        else helpers.add(key);
      }
    } catch { /* Unsupported script libraries do not grant a seek binding. */ }
  }
  for (const name of ambiguous) helpers.delete(name);
  return helpers;
}

function initialPuppetFrameFraction(source: string, properties: Record<string, unknown>, helpers: ReadonlySet<string>) {
  if (!source.includes("setFrame") && !helpers.size) return;
  try {
    const program = parse(source, { ecmaVersion: "latest", sourceType: "module" });
    for (const entry of program.body) {
      if (entry.type !== "ExportNamedDeclaration" || entry.declaration?.type !== "FunctionDeclaration") continue;
      const init = entry.declaration;
      if (init.id?.name !== "init" || init.params.length !== 1 || init.params[0]?.type !== "Identifier") continue;
      if (init.body.body.length === 2) {
        const [statement, done] = init.body.body;
        if (statement.type !== "ExpressionStatement" || statement.expression.type !== "CallExpression" || statement.expression.arguments.length !== 2
          || done.type !== "ReturnStatement" || done.argument?.type !== "Identifier" || done.argument.name !== init.params[0].name) continue;
        const { callee, arguments: [target, amount] } = statement.expression;
        const name = /^shared\.([\w$]+)$/.exec(source.slice(callee.start, callee.end))?.[1];
        if (!name || !helpers.has(name)) continue;
        const receiver = source.slice(target.start, target.end);
        if (!/^(?:(["'])addEndedCallback\1\s+in\s+thisObject\s*\?\s*thisObject\s*:\s*)?thisObject\s*\.\s*getAnimation\s*\(\s*\)$/.test(receiver)) continue;
        const key = /^scriptProperties\.([\w$]+)$/.exec(source.slice(amount.start, amount.end))?.[1];
        const fraction = key && properties[key];
        if (typeof fraction === "number" && fraction >= 0 && fraction <= 1) return fraction;
        continue;
      }
      if (init.body.body.length !== 4) continue;
      const [alias, play, seek, done] = init.body.body;
      if (alias?.type !== "VariableDeclaration" || alias.declarations.length !== 1 || play?.type !== "ExpressionStatement" || seek?.type !== "ExpressionStatement") continue;
      const variable = alias.declarations[0];
      if (variable?.id.type !== "Identifier" || !variable.init || done?.type !== "ReturnStatement" || done.argument?.type !== "Identifier" || done.argument.name !== init.params[0].name) continue;
      // Only the stock self-animation bindings are supported. Parse statement
      // boundaries before inspecting expressions so quoted code, comments and
      // conditional seeks cannot become startup directives.
      const receiver = source.slice(variable.init.start, variable.init.end);
      if (!/^(?:(["'])addEndedCallback\1\s+in\s+thisObject\s*\?\s*thisObject\s*:\s*)?thisObject\s*\.\s*getAnimation\s*\(\s*\)$/.test(receiver)) continue;
      const name = variable.id.name;
      if (source.slice(play.expression.start, play.expression.end).replace(/\s+/g, "") !== name + ".play()") continue;
      const expr = source.slice(seek.expression.start, seek.expression.end).replace(/\s+/g, "");
      const prefix = name + ".setFrame(" + name + ".frameCount*scriptProperties.";
      if (!expr.startsWith(prefix) || !expr.endsWith(")")) continue;
      const key = expr.slice(prefix.length, -1);
      if (!/^[A-Za-z_$][\w$]*$/.test(key)) continue;
      const fraction = properties[key];
      if (typeof fraction === "number" && fraction >= 0 && fraction <= 1) return fraction;
    }
  } catch { /* Invalid or truncated SceneScript does not change the clock. */ }
}

function puppetAnimationLayers(value: unknown, helpers: ReadonlySet<string>): PuppetAnimationLayerIR[] {
  const records = Array.isArray(value) ? value.filter(isRecord) : isRecord(value) ? [value] : [];
  const boundedRecords = records.slice(0, 32);
  const initialStops = new Set<string>();
  const initialFrames = new Map<JsonRecord, number>();
  const animationEventStarts = new Map<string, { name: string; once: boolean }>();
  for (const record of boundedRecords) {
    const visibility = isRecord(record.visible) ? record.visible : undefined;
    const source = typeof visibility?.script === "string" ? visibility.script.slice(0, 8_192) : "";
    // This recognizes only an explicit, static `init()` stop directive. It
    // does not interpret arbitrary script or infer behavior from a layer's
    // name; later event-driven play directives remain a Script capability.
    if (!/export\s+function\s+init\s*\(/.test(source)) continue;
    const metadata = safeScriptProperties(visibility?.scriptproperties);
    const initialFrame = initialPuppetFrameFraction(source, metadata.values, helpers);
    if (initialFrame !== undefined) initialFrames.set(record, initialFrame);
    const callPattern = /thisLayer\s*\.\s*getAnimationLayer\s*\(\s*(?:scriptProperties\s*\.\s*([A-Za-z_$][\w$]*)|["']([^"']+)["'])\s*\)\s*\.\s*stop\s*\(\s*\)/g;
    for (const match of source.matchAll(callPattern)) {
      const target = match[1] ? metadata.values[match[1]] : match[2];
      if (typeof target === "string" && target.length > 0 && target.length <= 256) initialStops.add(target);
    }
    // This is deliberately a static capability translation, not a
    // SceneScript evaluator: a named MDLA event may only start the explicitly
    // named animation layer after the source's own event-name comparison.
    const eventPattern = /export\s+function\s+animationEvent\s*\([^)]*\)\s*\{[\s\S]{0,4096}?event\s*\.\s*name\s*={2,3}\s*(?:scriptProperties\s*\.\s*([A-Za-z_$][\w$]*)|["']([^"']+)["'])\s*[\s\S]{0,4096}?thisLayer\s*\.\s*getAnimationLayer\s*\(\s*(?:scriptProperties\s*\.\s*([A-Za-z_$][\w$]*)|["']([^"']+)["'])\s*\)\s*\.\s*play\s*\(\s*\)/g;
    for (const match of source.matchAll(eventPattern)) {
      const eventName = match[1] ? metadata.values[match[1]] : match[2];
      const target = match[3] ? metadata.values[match[3]] : match[4];
      if (typeof eventName !== "string" || eventName.length === 0 || eventName.length > 256) continue;
      if (typeof target !== "string" || target.length === 0 || target.length > 256) continue;
      const once = /\blet\s+\w+\s*=\s*true\b/.test(source)
        && /\bif\s*\(\s*\w+\s*&&\s*event\s*\.\s*name/.test(source)
        && /\b\w+\s*=\s*false\b/.test(source);
      animationEventStarts.set(target, { name: eventName, once });
    }
  }
  return boundedRecords.flatMap((layer) => {
    const animationId = Math.floor(finite(layer.animation, -1));
    if (animationId < 0) return [];
    const name = typeof layer.name === "string" ? layer.name : undefined;
    return [{
      animationId,
      name,
      rate: runtimeProperty(layer.rate, 1, (candidate, fallback) => Math.min(8, Math.max(0, finite(candidate, fallback)))),
      blend: runtimeProperty(layer.blend, 1, (candidate, fallback) => Math.min(layer.additive === true ? 8 : 1, Math.max(0, finite(candidate, fallback)))),
      visible: runtimeProperty(layer.visible, true, (candidate, fallback) => typeof candidate === "boolean" ? candidate : fallback),
      additive: layer.additive === true,
      ...(initialFrames.has(layer) ? { initialFrameFraction: initialFrames.get(layer) } : {}),
      ...(name && initialStops.has(name) ? { initialPlayback: "stopped" as const } : {}),
      ...(name && animationEventStarts.has(name) ? { startOnAnimationEvent: animationEventStarts.get(name)! } : {}),
    }];
  });
}

function decodeUserPropertyValue<T>(value: unknown, fallback: T): T {
  if (Array.isArray(fallback) && fallback.every((component) => typeof component === "number" && Number.isFinite(component))) {
    return vector(value, fallback.length, fallback) as T;
  }
  if (typeof fallback === "number") return finite(value, fallback) as T;
  if (typeof fallback === "boolean") return (typeof value === "boolean" ? value : fallback) as T;
  if (typeof fallback === "string") return (typeof value === "string" ? value : fallback) as T;
  return fallback;
}

// Some helper layers publish an RGB user setting through their Euler vector.
// The full WEColor module isn't supported. Preserve the authored base colour
// for dependent shaders instead of exposing a fabricated (0,0,0) rotation.
export function sharedColorAngles(visible: unknown, properties: Record<string, unknown>): RuntimeProperty<[number, number, number]> | undefined {
  if (!isRecord(visible) || typeof visible.script !== "string") return;
  const source = visible.script;
  if (!/\bimport\s+\*\s+as\s+WEColor\s+from\s+['"]WEColor['"]/.test(source)) return;
  const reads = source.matchAll(/\buserProperties\.(\w+)\.toString\(\)\.split\(['"] ['"]\)/g);
  for (const [, key] of reads) {
    if (!Object.hasOwn(properties, key)) continue;
    const publish = new RegExp(String.raw`\bthisLayer\.angles\s*=\s*new\s+Vec3\(\s*${key}\.x\s*,\s*${key}\.y\s*,\s*${key}\.z\s*\)`);
    if (publish.test(source)) return { kind: "user-property", propertyName: key, defaultValue: vec3(properties[key], [1, 1, 1]) };
  }
}

export function runtimeProperty<T>(value: unknown, fallback: T, decode: (value: unknown, fallback: T) => T): RuntimeProperty<T> {
  if (!isRecord(value)) return { kind: "constant", value: decode(value, fallback) };
  const defaultValue = decode(value.value, fallback);
  const tracks = parseTimeline(value.timeline ?? value.animation, defaultValue, decode);
  if (typeof value.script === "string") {
    const metadata = safeScriptProperties(value.scriptproperties);
    return {
      kind: "script",
      defaultValue: tracks.length > 0 ? evaluateTimelineTracks(defaultValue, tracks, 0) : defaultValue,
      scriptRef: value.script,
      scriptProperties: metadata.values,
      ...(Object.keys(metadata.links).length > 0 ? { scriptPropertyLinks: metadata.links } : {}),
      ...(tracks.length > 0 ? { timeline: { defaultValue, tracks } } : {}),
    };
  }
  if (tracks.length > 0) return { kind: "timeline", defaultValue, tracks };
  const propertyName = typeof value.property === "string" ? value.property : typeof value.user === "string" ? value.user : undefined;
  if (propertyName) return { kind: "user-property", defaultValue, propertyName };
  const conditionalUser = isRecord(value.user) ? value.user : undefined;
  const conditionalName = typeof conditionalUser?.name === "string" ? conditionalUser.name : undefined;
  if (conditionalName && typeof defaultValue === "boolean") {
    return {
      kind: "user-condition",
      defaultValue,
      inactiveValue: false as T,
      propertyName: conditionalName,
      condition: String(conditionalUser?.condition ?? "1"),
    };
  }
  return { kind: "constant", value: defaultValue };
}

/**
 * Recognise the stock bounded audio-bar construction pattern without running
 * SceneScript. The accepted script may only clone one model a fixed
 * 16/32/64 times, read audioData.average[i], and assign per-copy origin/scale.
 * Anything with a different mutation shape stays in the normal isolated VM
 * path.
 */
function recognizeAudioBarInstances(value: unknown): ImageNodeIR["audioBarInstances"] | undefined {
  if (!isRecord(value) || typeof value.script !== "string") return undefined;
  const script = value.script;
  if (!/\bthisScene\.createLayer\s*\(/.test(script)
    || !/\bengine\.registerAudioBuffers\s*\(/.test(script)
    || !/\baudioData\.average\s*\[\s*\w+\s*\]/.test(script)
    || !/\bbar\.scale\s*=\s*scale\b/.test(script)
    || !/\bbar\.origin\s*=\s*origin\b/.test(script)) return undefined;

  const resolutionToken = /\bregisterAudioBuffers\s*\(\s*(?:engine\.AUDIO_RESOLUTION_)?(16|32|64)\s*\)/.exec(script)?.[1];
  const count = Number(resolutionToken);
  if (count !== 16 && count !== 32 && count !== 64) return undefined;
  const boundedLoop = new RegExp(`for\\s*\\(\\s*var\\s+\\w+\\s*=\\s*(?:0|1)\\s*;[^;]*<\\s*${count}\\s*;`).test(script);
  if (!boundedLoop) return undefined;

  const widthProperty = /\bnew\s+Vec3\s*\(\s*(?:0\s*\+\s*)?scriptProperties\.(\w+)\s*\)/.exec(script)?.[1];
  const amplitudeMatch = /\bscale\.(x|y)\s*=\s*\w+\s*\*\s*scriptProperties\.(\w+)/.exec(script);
  const spacingMatch = /\borigin\.(x|y)\s*(\+=|-=)\s*scriptProperties\.(\w+)/.exec(script);
  if (!widthProperty || !amplitudeMatch || !spacingMatch) return undefined;
  const scriptProperties = isRecord(value.scriptproperties) ? value.scriptproperties : {};
  const numericProperty = (name: string, fallback: number, maximum: number) => runtimeProperty(
    scriptProperties[name],
    fallback,
    (candidate, defaultValue) => Math.min(maximum, Math.max(0, finite(candidate, defaultValue))),
  );
  const direction: [number, number] = spacingMatch[1] === "x"
    ? [spacingMatch[2] === "+=" ? 1 : -1, 0]
    : [0, spacingMatch[2] === "+=" ? 1 : -1];
  return {
    count,
    direction,
    scaleAxis: amplitudeMatch[1] as "x" | "y",
    barWidth: numericProperty(widthProperty, 1, 4),
    amplitude: numericProperty(amplitudeMatch[2], 1, 8),
    spacing: numericProperty(spacingMatch[3], 16, 512),
  };
}

/**
 * Effect-pass constant overrides use the same serialized property shape as
 * layer properties, but they do not belong to a built-in effect IR.  Keep the
 * conversion here so the render graph can register them with SceneScriptCore
 * without inventing a second script evaluator in the GPU backend.
 */
export function materialConstantRuntimeProperty(value: unknown): RuntimeProperty<number> | undefined;
export function materialConstantRuntimeProperty(value: unknown, vectorConstants: boolean): RuntimeProperty<number | number[]> | undefined;
export function materialConstantRuntimeProperty(value: unknown, vectorConstants = false): RuntimeProperty<number | number[]> | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.script !== "string") {
    // Effect constants use the same scalar animation tracks as layer alpha.
    // Keep plain values and user bindings in their original material format.
    if (typeof value.value !== "number" || !(value.animation || value.timeline)) return undefined;
    const property = runtimeProperty(value, value.value, finite);
    return property.kind === "timeline" ? property : undefined;
  }
  const components = Array.isArray(value.value) ? value.value : typeof value.value === "string" ? value.value.trim().split(/\s+/).map(Number) : [];
  if (vectorConstants && components.length >= 2 && components.length <= 4 && components.every(component => typeof component === "number" && Number.isFinite(component) && Math.abs(component) <= 1e6)) {
    return runtimeProperty(value, [...components] as number[], (candidate, fallback) => {
      const vector = Array.isArray(candidate) ? candidate : typeof candidate === "string" ? candidate.trim().split(/\s+/).map(Number) : [];
      return vector.length === components.length && vector.every(component => typeof component === "number" && Number.isFinite(component) && Math.abs(component) <= 1e6) ? [...vector] as number[] : fallback;
    });
  }
  return runtimeProperty(value, finite(value.value, 0), (candidate, fallback) => finite(candidate, fallback));
}

function parseTimeline<T>(source: unknown, fallback: T, decode: (value: unknown, fallback: T) => T): TimelineTrack<T>[] {
  if (source === undefined || source === null) return [];
  const componentTrack = parseComponentTimeline(source, fallback, decode);
  if (componentTrack) return [componentTrack];
  const candidates = Array.isArray(source) && source.some((item) => isRecord(item) && (Array.isArray(item.keyframes) || Array.isArray(item.frames)))
    ? source
    : [source];
  const tracks: TimelineTrack<T>[] = [];
  for (const candidate of candidates) {
    const record = isRecord(candidate) ? candidate : {};
    const rawFrames = Array.isArray(candidate)
      ? candidate
      : Array.isArray(record.keyframes)
        ? record.keyframes
        : Array.isArray(record.frames)
          ? record.frames
          : [];
    const fps = Math.max(1, finite(record.fps, 30));
    const keyframes = rawFrames.flatMap((raw, index): TimelineKeyframe<T>[] => {
      if (!isRecord(raw)) return [];
      const time = Math.max(0, raw.time !== undefined
        ? finite(raw.time, index / fps)
        : raw.timestamp !== undefined
          ? finite(raw.timestamp, index / fps)
          : finite(raw.frame, index) / fps);
      const easingName = String(raw.easing ?? raw.interpolation ?? "linear").toLowerCase();
      const easing = easingName === "step" || easingName === "hold"
        ? "step"
        : easingName === "smooth" || easingName === "smoothstep"
          ? "smooth"
          : easingName === "ease-in" || easingName === "easein"
            ? "ease-in"
            : easingName === "ease-out" || easingName === "easeout"
              ? "ease-out"
              : "linear";
      return [{ time, value: decode(raw.value ?? raw.data, fallback), easing }];
    }).sort((left, right) => left.time - right.time);
    if (keyframes.length === 0) continue;
    tracks.push({
      keyframes,
      duration: Math.max(keyframes.at(-1)?.time ?? 0, finite(record.duration, 0)),
      loop: record.loop !== false,
      pingPong: record.pingpong === true || record.pingPong === true,
    });
  }
  return tracks;
}

function parseComponentTimeline<T>(source: unknown, fallback: T, decode: (value: unknown, fallback: T) => T): TimelineTrack<T> | undefined {
  if (!isRecord(source) || !(Array.isArray(fallback) || typeof fallback === "number")) return undefined;
  const options = isRecord(source.options) ? source.options : {};
  // Paused scalar animations start on an authored event. The media adapter
  // supplies ordinary keyframes when it has a clock for that event.
  if (typeof fallback === "number" && options.startpaused === true) return undefined;
  const components = Array.isArray(fallback) ? fallback : [fallback];
  const componentCount = Math.min(4, components.length);
  const channelFrames = Array.from({ length: componentCount }, (_, channel) => {
    const rawFrames = source[`c${channel}`];
    if (!Array.isArray(rawFrames)) return [];
    return rawFrames.slice(0, 1_024).flatMap((raw, index) => {
      if (!isRecord(raw)) return [];
      const frame = Math.max(0, finite(raw.frame, index));
      if (!Number.isFinite(frame) || frame > 1_000_000) return [];
      const front = isRecord(raw.front) ? raw.front : undefined;
      const back = isRecord(raw.back) ? raw.back : undefined;
      const smooth = (front !== undefined && front.enabled !== false) || (back !== undefined && back.enabled !== false);
      return [{ frame, value: finite(raw.value ?? raw.data, 0), smooth }];
    }).sort((left, right) => left.frame - right.frame);
  });
  if (!channelFrames.some((frames) => frames.length > 0)) return undefined;
  const fps = Math.min(240, Math.max(1, finite(options.fps ?? source.fps, 30)));
  const frames = [...new Set(channelFrames.flatMap((items) => items.map((item) => item.frame)))].sort((left, right) => left - right).slice(0, 4_096);
  if (frames.length === 0) return undefined;
  const relative = source.relative === true;
  const componentAt = (channel: number, frame: number) => {
    const items = channelFrames[channel];
    if (items.length === 0) return relative ? 0 : finite(components[channel], 0);
    const nextIndex = items.findIndex((item) => item.frame >= frame);
    if (nextIndex < 0) return items.at(-1)?.value ?? 0;
    if (nextIndex === 0) return items[0].value;
    const previous = items[nextIndex - 1];
    const next = items[nextIndex];
    if (frame === next.frame) return next.value;
    const amount = (frame - previous.frame) / Math.max(Number.EPSILON, next.frame - previous.frame);
    const eased = previous.smooth ? amount * amount * (3 - 2 * amount) : amount;
    return previous.value + (next.value - previous.value) * eased;
  };
  const keyframes = frames.map((frame): TimelineKeyframe<T> => {
    const values = components.map((component, channel) => {
      if (channel >= componentCount) return component;
      const value = componentAt(channel, frame);
      return relative ? finite(component, 0) + value : value;
    });
    const smooth = channelFrames.some((items) => {
      const previous = [...items].reverse().find((item) => item.frame <= frame);
      return previous?.smooth === true;
    });
    return { time: frame / fps, value: decode(Array.isArray(fallback) ? values : values[0], fallback), easing: smooth ? "smooth" : "linear" };
  });
  const declaredLength = Math.max(0, finite(options.length ?? source.length, 0)) / fps;
  const mode = String(options.mode ?? source.mode ?? "loop").toLowerCase();
  return {
    keyframes,
    duration: Math.max(keyframes.at(-1)?.time ?? 0, declaredLength),
    loop: !["single", "once", "clamp"].includes(mode),
    pingPong: ["mirror", "pingpong", "ping-pong"].includes(mode),
  };
}

function componentTimelineWithScript(value: unknown) {
  if (!isRecord(value) || typeof value.script !== "string") return false;
  const animation = isRecord(value.animation) ? value.animation : isRecord(value.timeline) ? value.timeline : undefined;
  return animation !== undefined && [0, 1, 2, 3].some((channel) => Array.isArray(animation[`c${channel}`]));
}

function effectTextureId(value: unknown) {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  let path = value.trim().replaceAll("\\", "/").replace(/^\/+/, "");
  if (!path.toLowerCase().startsWith("materials/")) path = `materials/${path}`;
  if (!path.toLowerCase().endsWith(".tex")) path += ".tex";
  return path;
}

function numericEffectScriptBinding(value: unknown, bindingPath: string, targetProperty: string, fallback: number): EffectScriptBindingIR | undefined {
  if (!isRecord(value) || typeof value.script !== "string") return undefined;
  return {
    bindingPath,
    targetProperty,
    value: runtimeProperty(value, fallback, (candidate, defaultValue) => finite(candidate, defaultValue)),
  };
}

function builtinEffects(object: JsonRecord, nodeId: string, diagnostics: SceneDiagnostic[]): BuiltinEffectIR[] {
  const result: BuiltinEffectIR[] = [];
  for (const [effectIndex, rawEffect] of (Array.isArray(object.effects) ? object.effects : []).entries()) {
    if (!isRecord(rawEffect)) continue;
    const visibility = isRecord(rawEffect.visible) ? rawEffect.visible : undefined;
    const propertyName = typeof visibility?.user === "string"
      ? visibility.user
      : typeof visibility?.property === "string"
        ? visibility.property
        : undefined;
    const effectVisibility = visibility ? visibility.value : rawEffect.visible;
    if (effectVisibility === false && !propertyName) continue;
    const gate = propertyName ? { propertyName, defaultValue: effectVisibility !== false } : undefined;
    const resultStart = result.length;
    const file = String(rawEffect.file ?? "").replaceAll("\\", "/").toLowerCase();
    const firstPass = Array.isArray(rawEffect.passes) && isRecord(rawEffect.passes[0]) ? rawEffect.passes[0] : {};
    const constants = isRecord(firstPass.constantshadervalues) ? firstPass.constantshadervalues : {};
    const standardIris = /(?:^|\/)iris(?:\/|$)/.test(file);
    const movementIris = /(?:^|\/)iris_movement__(?:\/|$)/.test(file);
    const waterWave = /(?:^|\/)waterwaves(?:\/|$)/.test(file);
    const foliageSway = /(?:^|\/)foliagesway(?:\/|$)/.test(file);
    const waterRipple = /(?:^|\/)waterripple(?:\/|$)/.test(file);
    const waterFlow = /(?:^|\/)waterflow(?:\/|$)/.test(file);
    const standardBlur = /(?:^|\/)blur(?:\/|$)/.test(file) && !/(?:^|\/)blurprecise(?:\/|$)/.test(file);
    const preciseBlur = /(?:^|\/)blurprecise(?:\/|$)/.test(file);
    const standardScroll = /(?:^|\/)scroll(?:\/|$)/.test(file);
    const standardOpacity = /(?:^|\/)opacity(?:\/|$)/.test(file);
    const standardPulse = /(?:^|\/)pulse(?:\/|$)/.test(file);
    const standardSpin = /(?:^|\/)spin(?:\/|$)/.test(file);
    const standardFisheye = /(?:^|\/)fisheye(?:\/|$)/.test(file);
    const perspectiveEffect = /(?:^|\/)perspective(?:\/|$)/.test(file);
    const refractionEffect = /(?:^|\/)(?:refraction|refract)(?:\/|$)/.test(file);
    // A multi-stage-wave pass is deliberately recognized by its complete
    // executable contract, rather than its material path.  The profile below
    // is the original shader's two-node branch: no feather/damping, optional
    // time offsets, an optional R8 parent mask, and two authored anchors.
    // Other permutations remain explicit unsupported capabilities until their
    // whole shader contract is ported.
    const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
    const multiStageCandidate = "center1" in constants && "center2" in constants
      && "size1" in constants && "size2" in constants
      && "speed" in constants && "scale" in constants && "exponent" in constants
      && "strength" in constants && "directionOffset" in constants;
    const multiStageNodeCount = Math.floor(finite(combos.NODE_COUNT ?? combos.node_count, 2));
    // Defaults are part of the shader interface. In particular TIMEOFFSET is
    // enabled and FEATHER is enabled when the material does not override them.
    const multiStageFeather = Math.floor(finite(combos.FEATHER ?? combos.feather, 1));
    const multiStageTimeOffset = Math.floor(finite(combos.TIMEOFFSET ?? combos.timeoffset, 1));
    const multiStageDamping = Math.floor(finite(combos.DAMPING ?? combos.damping, 0));
    const multiStageVerticalLinkage = Math.floor(finite(combos.VERTICAL_LINKAGE ?? combos.vertical_linkage, 0));
    const multiStageGlobalStrength = Math.floor(finite(combos.GLOBAL_STRENGTH ?? combos.global_strength, 1));
    const multiStageDebug = Math.floor(finite(combos.DEBUG ?? combos.debug, 0));
    const multiStageMask = effectTextureId(Array.isArray(firstPass.textures) ? firstPass.textures[1] : undefined);
    const multiStageContractSupported = multiStageCandidate
      && multiStageNodeCount === 2
      && multiStageFeather === 0
      && (multiStageTimeOffset === 0 || multiStageTimeOffset === 1)
      && multiStageDamping === 0
      && multiStageVerticalLinkage === 0
      && multiStageGlobalStrength === 1
      && multiStageDebug === 0;
    if (multiStageCandidate && !multiStageContractSupported) {
      diagnostics.push({ code: "MultiStageWaveCapabilityUnsupported", severity: "warning", nodeId, message: `节点 ${nodeId} 的多阶段波形使用尚未实现的节点数、羽化、阻尼、纵向联动、强度或调试变体；该可选 Pass 已隔离。` });
    }
    if (multiStageContractSupported) {
      result.push({
        kind: "multi-stage-wave",
        speed: Math.min(50, Math.max(-50, finite(constants.speed, 5))),
        scale: Math.min(1_000, Math.max(0.01, finite(constants.scale, 10))),
        exponent: Math.min(4, Math.max(0.51, finite(constants.exponent, 1))),
        strength: Math.min(1, Math.max(0, finite(constants.strength, 0.1))),
        directionOffset: finite(constants.directionOffset, 0),
        centers: [vec2(constants.center1, [0, 0]), vec2(constants.center2, [0.1, 0.1])],
        sizes: [Math.min(10, Math.max(0.0001, finite(constants.size1, 0.1))), Math.min(10, Math.max(0.0001, finite(constants.size2, 0.1)))],
        timeOffsets: [finite(constants.angle1, 0), finite(constants.angle2, 0)],
        timeOffset: multiStageTimeOffset === 1,
        globalRotation: Math.floor(finite(combos.GLOBAL_ROTATION ?? combos.global_rotation, 0)) !== 0,
        ...(multiStageMask ? { maskTextureId: multiStageMask } : {}),
      });
    } else if (standardSpin) {
      result.push({
        kind: "spin",
        speed: Math.min(5, Math.max(-5, finite(constants.speed, 1))),
        center: vec2(constants.center, [0.5, 0.5]),
        ratio: Math.min(10, Math.max(0.001, finite(constants.ratio, 1))),
        axis: finite(constants.angle, 0),
        phase: finite(constants.phase, 0),
        size: Math.min(1, Math.max(0, finite(constants.size, 0.1))),
        feather: Math.min(0.2, Math.max(0, finite(constants.feather, 0.002))),
        elliptical: Math.floor(finite(combos.ELLIPTICAL ?? combos.elliptical, 1)) !== 0,
        repeat: Math.floor(finite(combos.REPEAT ?? combos.repeat, 1)) !== 0,
      });
    } else if (standardFisheye) {
      const distortionValue = constants.distortion;
      const rawDistortion = finite(isRecord(distortionValue) ? distortionValue.value : distortionValue, 1);
      const distortionBinding = numericEffectScriptBinding(distortionValue, `effects[${effectIndex}].passes[0].constantshadervalues.distortion`, "distortion", rawDistortion);
      result.push({
        kind: "fisheye",
        size: Math.min(4, Math.max(0.01, finite(constants.size, 1))),
        distortion: Math.min(2.5, Math.max(0, rawDistortion)),
        center: vec2(constants.center, [0.5, 0.5]),
        background: Math.floor(finite(combos.BACKGROUND ?? combos.background, 1)) !== 0,
        ...(distortionBinding ? { scriptBindings: [distortionBinding] } : {}),
      });
    } else if (standardOpacity) {
      const alphaValue = constants.alpha;
      const rawAlpha = finite(isRecord(alphaValue) ? alphaValue.value : alphaValue, 1);
      const alphaBinding = numericEffectScriptBinding(alphaValue, `effects[${effectIndex}].passes[0].constantshadervalues.alpha`, "alpha", rawAlpha);
      const maskTextureId = effectTextureId(Array.isArray(firstPass.textures) ? firstPass.textures[1] : undefined);
      result.push({
        kind: "opacity-mask",
        alpha: Math.min(1, Math.max(0, rawAlpha)),
        ...(maskTextureId ? { maskTextureId } : {}),
        ...(alphaBinding ? { scriptBindings: [alphaBinding] } : {}),
      });
    } else if (standardScroll) {
      const repeat = vec2(isRecord(constants.repeat) ? constants.repeat.value : constants.repeat, [1, 1]);
      const speedX = runtimeProperty(constants.speedx ?? constants.speedX, 0, (value, defaultValue) => Math.min(10, Math.max(-10, finite(value, defaultValue))));
      const speedY = runtimeProperty(constants.speedy ?? constants.speedY, 0, (value, defaultValue) => Math.min(10, Math.max(-10, finite(value, defaultValue))));
      const scrollScriptBindings: EffectScriptBindingIR[] = [];
      if (speedX.kind === "script") scrollScriptBindings.push({ bindingPath: `effects[${effectIndex}].passes[0].constantshadervalues.speedx`, targetProperty: "speedX", value: speedX });
      if (speedY.kind === "script") scrollScriptBindings.push({ bindingPath: `effects[${effectIndex}].passes[0].constantshadervalues.speedy`, targetProperty: "speedY", value: speedY });
      result.push({
        kind: "scroll",
        speedX,
        speedY,
        repeat: [Math.min(100, Math.max(0.001, repeat[0])), Math.min(100, Math.max(0.001, repeat[1]))],
        ...(scrollScriptBindings.length > 0 ? { scriptBindings: scrollScriptBindings } : {}),
      });
    } else if (perspectiveEffect && ["point0", "point1", "point2", "point3"].every((key) => key in constants)) {
      result.push({
        kind: "perspective",
        points: [
          vec2(constants.point0, [0, 0]),
          vec2(constants.point1, [1, 0]),
          vec2(constants.point2, [1, 1]),
          vec2(constants.point3, [0, 1]),
        ],
      });
    } else if (refractionEffect) {
      const passes = Array.isArray(rawEffect.passes) ? rawEffect.passes : [];
      const refractPass = isRecord(passes[1]) ? passes[1] : firstPass;
      const refractConstants = isRecord(refractPass.constantshadervalues) ? refractPass.constantshadervalues : {};
      const refractTextures = Array.isArray(refractPass.textures) ? refractPass.textures : [];
      const normalTextureId = effectTextureId(refractTextures[1]);
      if (!normalTextureId) {
        diagnostics.push({ code: "RefractionNormalMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 Refraction 缺少法线图，已隔离该效果。` });
        continue;
      }
      result.push({
        kind: "refraction",
        scale: vec2(refractConstants.scale, [1, 1]),
        // The source shader accepts [-1, 1] and applies
        // sign(strength) * strength^2. Preserve the sign here; clamping it to
        // positive values changes both direction and authored intensity.
        strength: Math.min(1, Math.max(-1, finite(refractConstants.strength, 0.1))),
        normalTextureId,
      });
    } else if (standardIris || movementIris) {
      const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
      const followCursor = Math.floor(finite(combos.FOLLOWCURSOR ?? combos.followcursor, movementIris ? 1 : 0));
      const manualControl = Math.floor(finite(combos.MANUALCONTROL ?? combos.manualcontrol, 0));
      if (movementIris && (followCursor !== 0 || manualControl !== 0)) {
        // Cursor/manual Iris Movement+ is executed by the preserved Workshop
        // shader in the Resource Graph. It deliberately stays out of the
        // declarative legacy Iris adapter, which only models the noise branch.
        continue;
      }
      const maskTextureId = effectTextureId(Array.isArray(firstPass.textures) ? firstPass.textures[1] : undefined);
      if (!maskTextureId) {
        diagnostics.push({ code: "IrisMaskMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 Iris 效果缺少 R8 遮罩，已隔离该效果。` });
        continue;
      }
      const scale = vec2(constants.scale, [1, 1]);
      const scaleMultiplier = movementIris ? vec2(constants.scalemultiplier, [1, 1]) : [1, 1];
      result.push({
        kind: "iris",
        profile: movementIris ? "movement-noise" : "standard",
        speed: Math.min(30, Math.max(0.01, finite(constants.speed, 1))),
        roughness: Math.min(1, Math.max(0.001, finite(constants.rough, 1))),
        noiseAmount: Math.min(10, Math.max(0, finite(constants.noiseamount, 0))),
        scale: [
          Number(Math.min(100, Math.max(-100, scale[0] * scaleMultiplier[0])).toFixed(6)),
          Number(Math.min(100, Math.max(-100, scale[1] * scaleMultiplier[1])).toFixed(6)),
        ],
        phase: Math.min(10_000, Math.max(-10_000, finite(constants.phase, 0))),
        maskTextureId,
      });
    } else if (waterWave) {
      const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
      const perspective = Math.floor(finite(combos.PERSPECTIVE ?? combos.perspective, 0));
      const dualWaves = Math.floor(finite(combos.DUALWAVES ?? combos.dualwaves, 0));
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const masked = finite(combos.MASK ?? combos.mask, textures[1] ? 1 : 0);
      const timed = finite(combos.TIMEOFFSET ?? combos.timeoffset, textures[2] ? 1 : 0);
      if ([perspective, dualWaves, masked, timed].some(mode => mode !== 0 && mode !== 1)) {
        diagnostics.push({ code: "WaterWaveModeUnsupported", severity: "warning", nodeId, message: `节点 ${nodeId} 的 WaterWaves 组合模式无效，已隔离该效果。` });
        continue;
      }
      const maskTextureId = masked ? effectTextureId(textures[1]) : undefined;
      if (masked && !maskTextureId) {
        diagnostics.push({ code: "WaterWaveMaskMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 WaterWaves 启用了遮罩但未提供纹理，已隔离该效果。` });
        continue;
      }
      const timeOffsetTextureId = timed && textures[2] !== "util/black" ? effectTextureId(textures[2]) : undefined;
      const waveValue = (field: string, fallback: number, min: number, max: number) => {
        const raw = constants[field];
        return Math.min(max, Math.max(min, finite(isRecord(raw) ? raw.value : raw, fallback)));
      };
      const rawDirection = finite(isRecord(constants.direction) ? constants.direction.value : constants.direction, 0);
      const directionBinding = numericEffectScriptBinding(constants.direction, `effects[${effectIndex}].passes[0].constantshadervalues.direction`, "direction", rawDirection);
      const rawStrength = finite(isRecord(constants.strength) ? constants.strength.value : constants.strength, 0.1);
      const strengthBinding = numericEffectScriptBinding(constants.strength, `effects[${effectIndex}].passes[0].constantshadervalues.strength`, "strength", rawStrength);
      result.push({
        kind: "water-wave",
        speed: waveValue("speed", 5, 0, 50),
        scale: waveValue("scale", 200, 0, 1000),
        exponent: waveValue("exponent", 1, 0.51, 4),
        ...(dualWaves ? { secondWave: {
          direction: waveValue("direction2", 0, -1000, 1000),
          speed: waveValue("speed2", 3, 0, 50),
          scale: waveValue("scale2", 66, 0, 1000),
          exponent: waveValue("exponent2", 1, 0.51, 4),
          offset: waveValue("offset2", 0, -5, 5),
        } } : {}),
        ...(perspective ? { points: [
          vec2(constants.point0, [0, 0]), vec2(constants.point1, [1, 0]),
          vec2(constants.point2, [1, 1]), vec2(constants.point3, [0, 1]),
        ] as PerspectivePoints } : {}),
        ...(timeOffsetTextureId ? { timeOffsetTextureId } : {}),
        strength: Math.min(1, Math.max(0, rawStrength)),
        // Preserve an already-normalized authored value verbatim.  Running it
        // through sin/cos/atan2 introduces tiny drift that is visible in the
        // pass inspector and makes deterministic fixture comparisons noisy.
        direction: rawDirection >= -Math.PI && rawDirection <= Math.PI
          ? rawDirection
          : Math.atan2(Math.sin(rawDirection), Math.cos(rawDirection)),
        ...(maskTextureId ? { maskTextureId } : {}),
        scriptBindings: [directionBinding, strengthBinding].filter((binding): binding is EffectScriptBindingIR => binding !== undefined),
      });
    } else if (foliageSway) {
      const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
      const mode = Math.floor(finite(combos.MODE ?? combos.mode, 0));
      if (mode !== 0) {
        diagnostics.push({ code: "FoliageSwayModeUnsupported", severity: "warning", nodeId, message: `节点 ${nodeId} 的 FoliageSway 使用顶点模式，已隔离该效果。` });
        continue;
      }
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const maskTextureId = effectTextureId(textures[1]);
      const noiseTextureId = effectTextureId(textures[2]);
      if (!maskTextureId && Number(combos.MASK ?? combos.mask)) {
        diagnostics.push({ code: "FoliageSwayMaskMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 FoliageSway 启用遮罩但未提供纹理，已隔离该效果。` });
        continue;
      }
      const rawDirection = finite(constants.scrolldirection, 0);
      result.push({
        kind: "foliage-sway",
        speed: Math.min(20, Math.max(0, finite(constants.speeduv, 5))),
        strength: Math.min(1, Math.max(0, finite(constants.strength, 0.4))),
        phase: Math.min(2, Math.max(0, finite(constants.phase, 0.5))),
        power: Math.min(2, Math.max(0.01, finite(constants.power, 1))),
        noiseScale: Math.min(1, Math.max(0, finite(constants.scale, 0.05))),
        ratio: Math.min(10, Math.max(0.01, finite(constants.ratio, 0.3))),
        direction: rawDirection >= -Math.PI && rawDirection <= Math.PI
          ? rawDirection
          : Math.atan2(Math.sin(rawDirection), Math.cos(rawDirection)),
        ...(maskTextureId ? { maskTextureId } : {}),
        ...(noiseTextureId ? { noiseTextureId } : {}),
      });
    } else if (waterRipple) {
      const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
      const perspective = Math.floor(finite(combos.PERSPECTIVE ?? combos.perspective, 0));
      const specular = Math.floor(finite(combos.SPECULAR ?? combos.specular, 0));
      if (perspective !== 0 || specular !== 0) {
        diagnostics.push({ code: "WaterRippleModeUnsupported", severity: "warning", nodeId, message: `节点 ${nodeId} 的 WaterRipple 使用透视或高光分支，已隔离该效果。` });
        continue;
      }
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const maskTextureId = effectTextureId(textures[1]);
      const normalTextureId = effectTextureId(textures[2]);
      if ((!maskTextureId && Number(combos.MASK ?? combos.mask)) || !normalTextureId) {
        diagnostics.push({ code: "WaterRippleTextureMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 WaterRipple 缺少遮罩或法线纹理，已隔离该效果。` });
        continue;
      }
      const rawDirection = finite(constants.scrolldirection, 0);
      result.push({
        kind: "water-ripple",
        animationSpeed: Math.min(0.5, Math.max(0, finite(constants.animationspeed, 0.15))),
        scale: Math.min(10, Math.max(0, finite(constants.scale, 1))),
        scrollSpeed: Math.min(0.5, Math.max(0, finite(constants.scrollspeed, 0))),
        direction: Math.atan2(Math.sin(rawDirection), Math.cos(rawDirection)),
        ratio: Math.min(10, Math.max(0, finite(constants.ratio, 1))),
        strength: Math.min(1, Math.max(0, finite(constants.ripplestrength, 0.1))),
        ...(maskTextureId ? { maskTextureId } : {}),
        normalTextureId,
      });
    } else if (waterFlow) {
      const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
      const positionMode = Math.floor(finite(combos.POSITION ?? combos.position, 0));
      if (positionMode !== 0) {
        diagnostics.push({ code: "WaterFlowPositionModeUnsupported", severity: "warning", nodeId, message: `节点 ${nodeId} 的 WaterFlow 使用 Pre/Post 定位模式，已隔离该效果。` });
        continue;
      }
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const flowTextureId = effectTextureId(textures[1]);
      const phaseTextureId = effectTextureId(textures[2]);
      if (!flowTextureId || !phaseTextureId) {
        diagnostics.push({ code: "WaterFlowTextureMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 WaterFlow 缺少 RG 流向图或相位纹理，已隔离该效果。` });
        continue;
      }
      result.push({
        kind: "water-flow",
        speed: Math.min(2, Math.max(0.01, finite(constants.speed, 1))),
        feather: Math.min(0.5, Math.max(0.1, finite(constants.feather, 0.4))),
        phaseScale: Math.min(10, Math.max(0.01, finite(constants.phasescale, 2))),
        strength: Math.min(2, Math.max(0.01, finite(constants.strength, 1))),
        flowTextureId,
        phaseTextureId,
      });
    } else if (/(?:^|\/)swing(?:\/|$)/.test(file)) {
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
      const masked = finite(combos.MASK ?? combos.mask, textures[1] ? 1 : 0) !== 0;
      const maskTextureId = masked ? effectTextureId(textures[1]) : undefined;
      if (masked && !maskTextureId) {
        diagnostics.push({ code: "SwingMaskMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 Swing 启用了位移遮罩但未提供纹理，已隔离该效果。` });
        continue;
      }
      result.push({
        kind: "swing",
        speed: Math.min(10, Math.max(-10, finite(constants.speed, 2))),
        amount: Math.min(1, Math.max(-1, finite(constants.amount, 0.2))),
        phase: Math.min(Math.PI * 4, Math.max(-Math.PI * 4, finite(constants.phase, 0))),
        center: Math.min(8, Math.max(0, finite(constants.center, 0.5))),
        feather: Math.min(1, Math.max(0.00001, finite(constants.feather, 0.01))),
        point0: vec2(constants.point0, [0.25, 0.5]),
        point1: vec2(constants.point1, [0.75, 0.5]),
        size: Math.min(4, Math.max(0, finite(constants.size, 0.4))),
        ...(maskTextureId ? { maskTextureId } : {}),
        ...(finite(combos.DOUBLESIDED ?? combos.doublesided, 0) ? { doubleSided: true } : {}),
        ...(finite(combos.NOISE ?? combos.noise, 0) ? { noise: true } : {}),
      });
    } else if (/(?:^|\/)shake(?:\/|$)/.test(file)) {
      const combos = isRecord(firstPass.combos) ? firstPass.combos : {};
      const audioProcessing = Math.floor(finite(combos.AUDIOPROCESSING ?? combos.audioprocessing, 0));
      const noise = Math.floor(finite(combos.NOISE ?? combos.noise, 0));
      const timeOffset = Math.floor(finite(combos.TIMEOFFSET ?? combos.timeoffset, 0));
      if (audioProcessing !== 0 || noise !== 0 || timeOffset !== 0) {
        diagnostics.push({ code: "ShakeModeUnsupported", severity: "warning", nodeId, message: `节点 ${nodeId} 的 Shake 使用音频、噪声或时间偏移分支，已隔离该效果。` });
        continue;
      }
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const flowTextureId = effectTextureId(textures[1]);
      if (!flowTextureId) {
        diagnostics.push({ code: "ShakeFlowMapMissing", severity: "warning", nodeId, message: `节点 ${nodeId} 的 Shake 缺少 RG 流向图，已隔离该效果。` });
        continue;
      }
      const friction = vec2(constants.friction, [1, 1]);
      const bounds = vec2(constants.bounds, [0, 1]);
      const rawDirection = Math.floor(finite(combos.DIRECTION ?? combos.direction, 0));
      result.push({
        kind: "shake-local",
        speed: Math.min(10, Math.max(0, finite(constants.speed, 1))),
        strength: Math.min(0.5, Math.max(0.01, finite(constants.strength, 0.1))),
        friction: [Math.min(10, Math.max(0.01, friction[0])), Math.min(10, Math.max(0.01, friction[1]))],
        bounds: [Math.min(1, Math.max(0, bounds[0])), Math.min(1, Math.max(0.0001, bounds[1]))],
        direction: (rawDirection === 1 ? 1 : rawDirection === 2 ? 2 : 0),
        flowTextureId,
        opacityTextureId: effectTextureId(textures[3]),
      });
    } else if (/(?:^|\/)glitter(?:\/|$)/.test(file)) {
      const passes = Array.isArray(rawEffect.passes) ? rawEffect.passes : [];
      const combinePass = isRecord(passes[1]) ? passes[1] : {};
      const combineConstants = isRecord(combinePass.constantshadervalues) ? combinePass.constantshadervalues : {};
      const combineTextures = Array.isArray(combinePass.textures) ? combinePass.textures : [];
      result.push({
        kind: "glitter",
        speed: Math.min(2, Math.max(0, finite(constants.speed, 1))),
        density: Math.min(1, Math.max(0.01, finite(constants.density, 0.5))),
        scale: Math.min(5, Math.max(0.1, finite(combineConstants.scale, 1))),
        opacity: Math.min(5, Math.max(0, finite(combineConstants.alpha, 1))),
        color: vec3(combineConstants.color, [1, 1, 1]).map((channel) => Math.min(4, Math.max(0, channel))) as [number, number, number],
        maskTextureId: effectTextureId(combineTextures[2]),
      });
    } else if (preciseBlur) {
      const passes = Array.isArray(rawEffect.passes) ? rawEffect.passes : [];
      const horizontalPass = isRecord(passes[0]) ? passes[0] : {};
      const verticalPass = isRecord(passes[1]) ? passes[1] : {};
      const horizontalConstants = isRecord(horizontalPass.constantshadervalues) ? horizontalPass.constantshadervalues : {};
      const verticalConstants = isRecord(verticalPass.constantshadervalues) ? verticalPass.constantshadervalues : {};
      const horizontalCombos = isRecord(horizontalPass.combos) ? horizontalPass.combos : {};
      const verticalCombos = isRecord(verticalPass.combos) ? verticalPass.combos : {};
      const verticalTextures = Array.isArray(verticalPass.textures) ? verticalPass.textures : [];
      const kernelMode = Math.floor(finite(verticalCombos.KERNEL ?? verticalCombos.kernel ?? horizontalCombos.KERNEL ?? horizontalCombos.kernel, 0));
      const horizontalScale = vec2(horizontalConstants.scale, [1, 1]);
      const verticalScale = vec2(verticalConstants.scale, horizontalScale);
      result.push({
        kind: "blur-precise",
        scale: [Math.min(2, Math.max(0.01, horizontalScale[0])), Math.min(2, Math.max(0.01, verticalScale[1]))],
        kernel: kernelMode === 2 ? 3 : kernelMode === 1 ? 7 : 13,
        blurAlpha: Math.floor(finite(verticalCombos.BLURALPHA ?? verticalCombos.bluralpha, 1)) !== 0,
        maskTextureId: effectTextureId(verticalTextures[2]),
      });
    } else if (standardBlur) {
      const passes = Array.isArray(rawEffect.passes) ? rawEffect.passes : [];
      const horizontalPass = isRecord(passes[1]) ? passes[1] : {};
      const combinePass = isRecord(passes[3]) ? passes[3] : {};
      const blurConstants = isRecord(horizontalPass.constantshadervalues) ? horizontalPass.constantshadervalues : {};
      const blurCombos = isRecord(horizontalPass.combos) ? horizontalPass.combos : {};
      const combineCombos = isRecord(combinePass.combos) ? combinePass.combos : {};
      const combineTextures = Array.isArray(combinePass.textures) ? combinePass.textures : [];
      const kernelMode = Math.floor(finite(blurCombos.KERNEL ?? blurCombos.kernel, 0));
      const scale = vec2(blurConstants.scale, [1, 1]);
      result.push({
        kind: "blur",
        scale: [Math.min(8, Math.max(0, scale[0])), Math.min(8, Math.max(0, scale[1]))],
        kernel: kernelMode === 2 ? 3 : kernelMode === 1 ? 7 : 13,
        blurAlpha: Math.floor(finite(combineCombos.BLURALPHA ?? combineCombos.bluralpha, 1)) !== 0,
        maskTextureId: effectTextureId(combineTextures[1]),
      });
    } else if (standardPulse) {
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const rawAudioMode = Math.floor(finite(combos.AUDIOPROCESSING ?? combos.audioprocessing, 0));
      const audioMode = (rawAudioMode >= 1 && rawAudioMode <= 3 ? rawAudioMode : 0) as 0 | 1 | 2 | 3;
      const frequencyMin = Math.min(15, Math.max(0, Math.floor(finite(constants.frequencymin, 0))));
      const frequencyMax = Math.min(15, Math.max(frequencyMin, Math.floor(finite(constants.frequencymax, 1))));
      result.push({
        kind: "pulse",
        audioMode,
        speed: Math.min(10, Math.max(0, finite(constants.speed, 3))),
        phase: finite(constants.phase, 0),
        amount: Math.min(2, Math.max(0, finite(constants.amount, 1))),
        bounds: vec2(constants.bounds, [0, 1]),
        noiseSpeed: Math.min(1, Math.max(0, finite(constants.noisespeed, .5))),
        noiseAmount: Math.min(2, Math.max(0, finite(constants.noiseamount, 0))),
        power: Math.min(4, Math.max(0, finite(constants.power, 1))),
        tintLow: vec3(constants.tintlow, [1, 1, 1]),
        tintHigh: vec3(constants.tinthigh, [1, 1, 1]),
        audioFrequencyMin: frequencyMin,
        audioFrequencyMax: frequencyMax,
        audioPower: Math.min(4, Math.max(0, finite(constants.audioexponent, 1))),
        audioBounds: vec2(constants.audiobounds, [.5, 1]),
        audioAmount: Math.min(2, Math.max(0, finite(constants.audioamount, 1))),
        ...(effectTextureId(textures[1]) ? { noiseTextureId: effectTextureId(textures[1]) } : {}),
        ...(effectTextureId(textures[2]) ? { maskTextureId: effectTextureId(textures[2]) } : {}),
      });
    } else if (/(?:^|\/)godrays(?:\/|$)/.test(file)) {
      const passes = Array.isArray(rawEffect.passes) ? rawEffect.passes : [];
      const castPass = isRecord(passes[1]) ? passes[1] : {};
      const castConstants = isRecord(castPass.constantshadervalues) ? castPass.constantshadervalues : {};
      const castCombos = isRecord(castPass.combos) ? castPass.combos : {};
      const caster = Math.floor(finite(castCombos.CASTER ?? castCombos.caster, 0));
      if (caster < 0 || caster > 1) {
        diagnostics.push({ code: "GodRaysCasterUnsupported", severity: "warning", nodeId, message: `节点 ${nodeId} 的 GodRays 使用方向投射模式，已隔离该效果。` });
        continue;
      }
      const textures = Array.isArray(firstPass.textures) ? firstPass.textures : [];
      const direction = finite(castConstants.direction, 0);
      const center = caster === 1
        ? [0.5 - Math.cos(direction) * 3, 0.5 - Math.sin(direction) * 3] as [number, number]
        : vec2(castConstants.center, [0.5, 0.5]);
      const color = vec3(castConstants.color, [1, 1, 1]);
      const sampleMode = Math.floor(finite(castCombos.SAMPLES ?? castCombos.samples, 0));
      result.push({
        kind: "god-rays",
        threshold: Math.min(1, Math.max(0, finite(constants.raythreshold, 0.5))),
        noiseAmount: Math.min(1, Math.max(0, finite(constants.noiseamount, 0.4))),
        noiseScale: Math.min(10, Math.max(0.01, finite(constants.noisescale, 3))),
        noiseSmoothness: Math.min(0.5, Math.max(0.01, finite(constants.noisesmoothness, 0.2))),
        noiseSpeed: Math.min(1, Math.max(0.01, finite(constants.noisespeed, 0.15))),
        center: [Math.min(4.5, Math.max(-3.5, center[0])), Math.min(4.5, Math.max(-3.5, center[1]))],
        rayLength: Math.min(1, Math.max(0.01, finite(castConstants.raylength, 0.5))),
        intensity: Math.min(2, Math.max(0.01, finite(castConstants.rayintensity, 1))),
        color: color.map((channel) => Math.min(4, Math.max(0, channel))) as [number, number, number],
        samples: sampleMode === 1 ? 50 : 30,
        maskTextureId: effectTextureId(textures[1]),
      });
      if (caster === 1) diagnostics.push({ code: "GodRaysDirectionalApproximated", severity: "warning", nodeId, message: `节点 ${nodeId} 的方向 GodRays 已映射为画布外投射中心。` });
    }
    if (result.length > resultStart) {
      for (let index = resultStart; index < result.length; index += 1) {
        result[index] = { ...result[index], ...(gate ? { gate } : {}) };
        Object.defineProperty(result[index], "sourceEffectIndex", { value: effectIndex, enumerable: false });
      }
    }
  }
  if (result.length > 0) {
    const kinds = [...new Set(result.map((effect) => effect.kind))].join(", ");
    diagnostics.push({ code: "BuiltinEffectMapped", severity: "warning", nodeId, message: `节点 ${nodeId} 已映射 ${result.length} 个安全内置效果：${kinds}。` });
  }
  return result;
}

export function evaluateIrisOffset(effect: Extract<BuiltinEffectIR, { kind: "iris" }>, timeSeconds: number): [number, number] {
  const time = Math.max(0, Number.isFinite(timeSeconds) ? timeSeconds : 0) * effect.speed + effect.phase;
  const lowTime = Math.floor(time);
  const motion2: [number, number] = [Math.sin(1.9 * lowTime), Math.sin(1.9 * (lowTime + 1))];
  const motion4: [number, number, number, number] = [
    Math.sin(2.5 * lowTime + 1),
    Math.sin(2.5 * lowTime + 2),
    Math.sin(2.5 * (lowTime + 1) + 1),
    Math.sin(2.5 * (lowTime + 1) + 2),
  ];
  const moveStart: [number, number] = [motion2[0] + motion4[0], motion2[0] + motion4[1]];
  const moveEnd: [number, number] = [motion2[1] + motion4[2], motion2[1] + motion4[3]];
  const fraction = time - lowTime;
  const rawBlend = Math.cos(fraction * Math.PI) * -0.5 + 0.5;
  const edge = 1 - effect.roughness;
  const normalized = Math.min(1, Math.max(0, (rawBlend - edge) / Math.max(0.001, 1 - edge)));
  const blend = normalized * normalized * (3 - 2 * normalized);
  const x = moveStart[0] + (moveEnd[0] - moveStart[0]) * blend + Math.sin(time) * effect.noiseAmount;
  const y = moveStart[1] + (moveEnd[1] - moveStart[1]) * blend + Math.cos(time) * effect.noiseAmount;
  return [x * effect.scale[0] * 0.001, y * effect.scale[1] * 0.001];
}

export function evaluateScrollUv(
  effect: Extract<BuiltinEffectIR, { kind: "scroll" }>,
  timeSeconds: number,
  userPropertyValues: Readonly<Record<string, unknown>> = {},
) {
  if (!isBuiltinEffectEnabled(effect, userPropertyValues)) return { offset: [0, 0] as [number, number], repeat: [1, 1] as [number, number] };
  const time = Math.max(0, Number.isFinite(timeSeconds) ? timeSeconds : 0);
  const speedX = Math.min(10, Math.max(-10, finite(evaluateProperty(effect.speedX, time, userPropertyValues), 0)));
  const speedY = Math.min(10, Math.max(-10, finite(evaluateProperty(effect.speedY, time, userPropertyValues), 0)));
  const wrap = (value: number) => ((value % 1) + 1) % 1;
  const signedSquare = (value: number) => Math.sign(value) * value * value;
  // effects/scroll computes frac((uv + sign(speed) * speed^2 * time) * repeat).
  // Three's texture transform is uv * repeat + offset, so the phase must also
  // be multiplied by repeat here; applying a linear speed or flipping Y is a
  // different animation and drifts from the authored loop.
  return {
    offset: [
      wrap(time * signedSquare(speedX) * effect.repeat[0]),
      wrap(time * signedSquare(speedY) * effect.repeat[1]),
    ] as [number, number],
    repeat: effect.repeat,
  };
}

function spriteSequence(object: JsonRecord): SpriteSequenceIR | undefined {
  const source = isRecord(object.sequence) ? object.sequence : isRecord(object.animation) ? object.animation : undefined;
  if (!source) return undefined;
  const columns = Math.max(1, Math.floor(finite(source.columns ?? source.cols, 1)));
  const rows = Math.max(1, Math.floor(finite(source.rows, 1)));
  const frameCount = Math.min(4096, Math.max(1, Math.floor(finite(source.frameCount ?? source.frames, columns * rows))));
  if (frameCount <= 1) return undefined;
  return { columns, rows, frameCount: Math.min(frameCount, columns * rows), fps: Math.min(240, Math.max(0.1, finite(source.fps ?? source.rate, 30))), loop: source.loop !== false };
}

function particleSpriteSequence(
  animationMode: string,
  textureId: string | undefined,
  textureWidth: number,
  textureHeight: number,
  textureChannelLayout: string | undefined,
  textureAlphaGrid: SceneTextureDescriptor["alphaGrid"] | undefined,
  textureAnimation: SceneTextureDescriptor["animation"] | undefined,
  sequenceMultiplier: unknown,
): { sequence?: ParticleNodeIR["sequence"]; metadataMapped?: boolean; inferredFromAspect: boolean; inferredAlphaGrid: boolean; inferredStaticAlphaGrid?: boolean; inferredImplicitGrid: boolean; paddedStaticSprite?: boolean; unsafeAtlas: boolean } {
  const declaresFrames = animationMode === "sequence" || animationMode === "randomframe";
  // TEXS and `<texture>.tex-json` sprite metadata describes the authored
  // cells, whereas alpha coverage can only guess a regular partition.  In
  // particular, a 30-frame 6x5 sheet can have coverage in all 36 candidate
  // cells.  Prefer the declared contract before considering any heuristic.
  if (textureAnimation && textureAnimation.frames.length > 1) {
    // TEX sidecars preserve fractional frame bounds (for example 512 / 6 =
    // 85.333...), while their compatibility `frameWidth` field is integral.
    // Use the first authored rectangle for grid validation so rounding that
    // compatibility field cannot turn a valid 6x5/30 sheet into a guessed
    // 6x6/36 alpha atlas.
    const authoredFrame = textureAnimation.frames[0];
    const authoredWidth = Math.max(1, authoredFrame?.width ?? textureAnimation.frameWidth);
    const authoredHeight = Math.max(1, authoredFrame?.height ?? textureAnimation.frameHeight);
    let columns = Math.round(textureWidth / authoredWidth);
    let rows = Math.round(textureHeight / authoredHeight);
    const frameCount = textureAnimation.frames.length;
    const regular = columns >= 1
      && rows >= 1
      && frameCount <= columns * rows
      && Math.abs(columns * authoredWidth - textureWidth) <= 1
      && Math.abs(rows * authoredHeight - textureHeight) <= 1;
    // A regular row-major sheet can occupy just the top left of a padded
    // texture. Verify the actual frame origins before inferring its stride.
    if (!regular) {
      columns = Math.round(Math.max(...textureAnimation.frames.map(frame => frame.x)) / authoredWidth) + 1;
      rows = Math.ceil(frameCount / columns);
    }
    const padded = !regular && columns >= 1 && rows >= 1
      && columns * authoredWidth <= textureWidth + 0.01 && rows * authoredHeight <= textureHeight + 0.01
      && textureAnimation.frames.every((frame, i) => frame.imageIndex === 0
        && Math.abs(frame.x - (i % columns) * authoredWidth) < 0.01
        && Math.abs(frame.y - Math.floor(i / columns) * authoredHeight) < 0.01
        && Math.abs(frame.width - authoredWidth) < 0.01 && Math.abs(frame.height - authoredHeight) < 0.01);
    if (regular || padded) {
      return {
        sequence: {
          frameCount,
          columns,
          rows,
          ...(padded ? { cellUv: [authoredWidth / textureWidth, authoredHeight / textureHeight] as [number, number] } : {}),
          fps: Math.min(60, Math.max(0.1, frameCount / Math.max(0.001, textureAnimation.totalDuration))),
          // Static particle presets still select a shape at birth. Only an
          // explicit `sequence` playback declaration advances that selection.
          mode: animationMode === "sequence" ? "sequence" : "random-frame",
        },
        metadataMapped: true,
        inferredFromAspect: false,
        inferredAlphaGrid: false,
        inferredImplicitGrid: false,
        unsafeAtlas: false,
      };
    }
  }
  if (!declaresFrames) {
    // A transparent, regular grid can also be a static shape library rather
    // than a playback animation. Wallpaper Engine chooses one cell for each
    // particle at birth. Without this mapping every sprite samples the whole
    // sheet and becomes a visible image matrix.
    if (textureAlphaGrid
      && textureAlphaGrid.frameCount > 1
      && textureAlphaGrid.frameCount <= 64
      && textureAlphaGrid.columns * textureAlphaGrid.rows === textureAlphaGrid.frameCount) {
      return {
        sequence: {
          frameCount: textureAlphaGrid.frameCount,
          columns: textureAlphaGrid.columns,
          rows: textureAlphaGrid.rows,
          fps: Math.min(60, Math.max(0.1, finite(sequenceMultiplier, 10))),
          mode: "random-frame",
        },
        inferredFromAspect: false,
        inferredAlphaGrid: false,
        inferredStaticAlphaGrid: true,
        inferredImplicitGrid: false,
        unsafeAtlas: false,
      };
    }
    // Some first-party particle textures are packed, single-channel alpha
    // atlases although their preset deliberately has no playback mode.  The
    // engine chooses one shape at particle birth rather than animating the
    // entire sheet.  Admit only the regular 8×8 R8 contract: it is a real
    // texture interface (not a path/name exception), and avoids rendering all
    // 64 cells inside each sprite as a visible matrix.
    const implicitEightByEight = textureChannelLayout === "r"
      && textureWidth === textureHeight
      && textureWidth >= 512
      && textureWidth <= 4096
      && textureWidth % 8 === 0
      && textureWidth / 8 >= 64;
    return implicitEightByEight
      ? {
        sequence: { frameCount: 64, columns: 8, rows: 8, fps: 1, mode: "random-frame" },
        inferredFromAspect: false,
        inferredAlphaGrid: false,
        inferredImplicitGrid: true,
        unsafeAtlas: false,
      }
      : { inferredFromAspect: false, inferredAlphaGrid: false, inferredImplicitGrid: false, unsafeAtlas: false };
  }
  // A declared frame animation with no exact texture grid must never degrade
  // to sampling the complete atlas as one sprite. That creates moving
  // square/icon matrices instead of a particle animation.
  if (textureWidth <= 0 || textureHeight <= 0) return { inferredFromAspect: false, inferredAlphaGrid: false, inferredImplicitGrid: false, unsafeAtlas: true };
  const taggedCount = Math.floor(finite(textureId?.match(/(?:spritesheet|sheet)[-_]?(\d+)/i)?.[1], 0));
  const suffixCount = Math.floor(finite(textureId?.match(/[-_](\d+)[a-z]*\.tex$/i)?.[1], 0));
  // A numeric asset suffix can identify a variant of a single sprite.
  // Accept it as a frame count only when the decoded dimensions fit a strip.
  const shortSide = Math.min(textureWidth, textureHeight);
  const longSide = Math.max(textureWidth, textureHeight);
  const suffixMatchesStrip = suffixCount > 1 && Math.abs(longSide - suffixCount * shortSide) <= 1;
  const explicitCount = taggedCount > 1 ? taggedCount : suffixMatchesStrip ? suffixCount : 0;
  let frameCount = explicitCount;
  let columns = textureWidth >= textureHeight ? frameCount : 1;
  let rows = textureWidth >= textureHeight ? 1 : frameCount;
  let inferredFromAspect = false;
  if (frameCount <= 1) {
    // Some PNG-backed Workshop atlases carry a few trailing padding pixels.
    // The native decoder exposes a grid only after checking transparent
    // coverage in every cell, so this is stronger evidence than a name or
    // an approximate aspect ratio.
    if (textureAlphaGrid
      && textureAlphaGrid.frameCount > 1
      && textureAlphaGrid.frameCount <= 64
      && textureAlphaGrid.columns * textureAlphaGrid.rows === textureAlphaGrid.frameCount) {
      return {
        sequence: {
          frameCount: textureAlphaGrid.frameCount,
          columns: textureAlphaGrid.columns,
          rows: textureAlphaGrid.rows,
          fps: Math.min(60, Math.max(0.1, finite(sequenceMultiplier, 10))),
          mode: animationMode === "randomframe" ? "random-frame" : "sequence",
        },
        inferredFromAspect: false,
        inferredAlphaGrid: true,
        inferredImplicitGrid: false,
        unsafeAtlas: false,
      };
    }
    // Wallpaper Engine particle presets only record the playback mode. For a
    // regular strip atlas the grid is carried by the decoded TEX dimensions,
    // not necessarily by a "spritesheet-N" filename. Infer only an exact
    // integral strip so arbitrary rectangular textures remain isolated.
    const rawAspect = Math.max(textureWidth, textureHeight) / Math.min(textureWidth, textureHeight);
    const integralAspect = Math.round(rawAspect);
    // `randomframe` is also valid for a single-frame sprite.  In that case
    // there is no atlas selection to perform, but sampling the whole square
    // texture is exactly the authored result (unlike an unverified multi-cell
    // sheet).  Treat the 1×1 contract as a static sprite rather than
    // isolating an otherwise valid event-spawn child.
    if (integralAspect === 1 && Math.abs(rawAspect - 1) <= 0.001) {
      return { inferredFromAspect: false, inferredAlphaGrid: false, inferredImplicitGrid: false, unsafeAtlas: false };
    }
    // Decoded RGBA/R/RG textures occasionally retain a few transparent
    // border pixels around one authored particle (for example 59x57).  When
    // there is no TEXS or alpha-grid multi-frame evidence, a <=5% near-square
    // difference is padding, not a safe basis for inventing an atlas grid.
    const paddingRatio = Math.abs(textureWidth - textureHeight) / Math.max(textureWidth, textureHeight);
    if (textureChannelLayout && paddingRatio <= 0.05) {
      return {
        inferredFromAspect: false,
        inferredAlphaGrid: false,
        inferredImplicitGrid: false,
        paddedStaticSprite: true,
        unsafeAtlas: false,
      };
    }
    if (integralAspect > 128 || Math.abs(rawAspect - integralAspect) > 0.001) {
      return { inferredFromAspect: false, inferredAlphaGrid: false, inferredImplicitGrid: false, unsafeAtlas: true };
    }
    frameCount = integralAspect;
    columns = textureWidth > textureHeight ? frameCount : 1;
    rows = textureHeight > textureWidth ? frameCount : 1;
    inferredFromAspect = true;
  }
  frameCount = Math.min(128, frameCount);
  return {
    sequence: {
      frameCount,
      columns,
      rows,
      fps: Math.min(60, Math.max(0.1, finite(sequenceMultiplier, 10))),
      mode: animationMode === "randomframe" ? "random-frame" : "sequence",
    },
    inferredFromAspect,
    inferredAlphaGrid: false,
    inferredImplicitGrid: false,
    unsafeAtlas: false,
  };
}

function inferredMaterialSpriteSequence(
  nodeId: string,
  nodeName: string | undefined,
  size: [number, number],
  textureWidth: number,
  textureHeight: number,
  diagnostics: SceneDiagnostic[],
): SpriteSequenceIR | undefined {
  const rawColumns = textureWidth / size[0];
  const rawRows = textureHeight / size[1];
  const columns = Math.round(rawColumns);
  const rows = Math.round(rawRows);
  const exactGrid = columns >= 1
    && rows >= 1
    && Math.abs(rawColumns - columns) < 0.001
    && Math.abs(rawRows - rows) < 0.001;
  const frameCount = columns * rows;
  if (!exactGrid || frameCount <= 1 || frameCount > 4_096) {
    diagnostics.push({
      code: "SpriteSheetGridUnsupported",
      severity: "warning",
      nodeId,
      message: `节点 ${nodeName ?? nodeId} 声明了 SpriteSheet，但纹理 ${textureWidth}×${textureHeight} 无法按节点 ${size[0]}×${size[1]} 安全推导规则网格，已隔离该节点。`,
    });
    return undefined;
  }
  diagnostics.push({
    code: "SpriteSheetGridInferred",
    severity: "warning",
    nodeId,
    message: `节点 ${nodeName ?? nodeId} 的 SpriteSheet 已按 ${columns}×${rows}、${frameCount} 帧安全映射；MDLV 网格变形仍保持隔离。`,
  });
  return { columns, rows, frameCount, fps: 30, loop: true };
}

function textureAnimationSequence(
  nodeId: string,
  nodeName: string | undefined,
  texture: SceneTextureDescriptor,
  diagnostics: SceneDiagnostic[],
): SpriteSequenceIR | undefined {
  const animation = texture.animation;
  if (!animation || animation.frames.length <= 1 || animation.frames.length > 4_096) return undefined;
  if (animation.frames.some((frame) => frame.imageIndex !== 0)) {
    diagnostics.push({
      code: "SpriteSheetMultiImageUnsupported",
      severity: "warning",
      nodeId,
      message: `节点 ${nodeName ?? nodeId} 的 ${animation.version} 引用了多个 TEX 图像，当前仅支持单图集帧序列。`,
    });
    return undefined;
  }
  const frames = animation.frames.flatMap((frame): SpriteSequenceFrameIR[] => {
    const values = [frame.duration, frame.x, frame.y, frame.width, frame.height];
    if (values.some((value) => !Number.isFinite(value)) || frame.duration <= 0 || frame.width <= 0 || frame.height <= 0) return [];
    if (frame.x < 0 || frame.y < 0 || frame.x + frame.width > texture.width + 0.5 || frame.y + frame.height > texture.height + 0.5) return [];
    return [{ ...frame }];
  });
  if (frames.length !== animation.frames.length) return undefined;
  const totalDuration = frames.reduce((total, frame) => total + frame.duration, 0);
  if (!Number.isFinite(totalDuration) || totalDuration <= 0 || totalDuration > 3_600) return undefined;
  const columns = Math.max(1, Math.round(texture.width / Math.max(1, animation.frameWidth)));
  const rows = Math.max(1, Math.round(texture.height / Math.max(1, animation.frameHeight)));
  diagnostics.push({
    code: "SpriteSheetMetadataMapped",
    severity: "warning",
    nodeId,
    message: `节点 ${nodeName ?? nodeId} 已按 ${animation.version} 的 ${frames.length} 帧、${totalDuration.toFixed(3)} 秒真实时序映射。`,
  });
  return {
    columns,
    rows,
    frameCount: frames.length,
    fps: frames.length / totalDuration,
    loop: true,
    textureSize: [texture.width, texture.height],
    totalDuration,
    frames,
  };
}

export function evaluateSpriteSequenceFrame(sequence: SpriteSequenceIR, timeSeconds: number) {
  const safeTime = Math.max(0, Number.isFinite(timeSeconds) ? timeSeconds : 0);
  if (sequence.frames?.length === sequence.frameCount && sequence.frames.length > 0) {
    const totalDuration = sequence.totalDuration ?? sequence.frames.reduce((total, frame) => total + frame.duration, 0);
    if (Number.isFinite(totalDuration) && totalDuration > 0) {
      const localTime = sequence.loop
        ? ((safeTime % totalDuration) + totalDuration) % totalDuration
        : Math.min(safeTime, totalDuration);
      if (!sequence.loop && localTime >= totalDuration) {
        const index = sequence.frames.length - 1;
        return { index, frame: sequence.frames[index] };
      }
      let cursor = 0;
      for (let index = 0; index < sequence.frames.length; index += 1) {
        cursor += sequence.frames[index].duration;
        if (localTime < cursor || index === sequence.frames.length - 1) return { index, frame: sequence.frames[index] };
      }
    }
  }
  const rawFrame = Math.floor(safeTime * sequence.fps);
  const index = sequence.loop ? rawFrame % sequence.frameCount : Math.min(rawFrame, sequence.frameCount - 1);
  return { index, frame: undefined };
}

function namedRecord(source: unknown, name: string) {
  return (Array.isArray(source) ? source : []).find((value) => isRecord(value) && String(value.name ?? "").toLowerCase() === name) as JsonRecord | undefined;
}

function namedRecords(source: unknown, name: string) {
  return (Array.isArray(source) ? source : []).filter((value): value is JsonRecord => isRecord(value) && String(value.name ?? "").toLowerCase() === name);
}

function boundedPair(minimum: unknown, maximum: unknown, fallback: [number, number], lower: number, upper: number): [number, number] {
  const left = Math.min(upper, Math.max(lower, finite(minimum, fallback[0])));
  const right = Math.min(upper, Math.max(lower, finite(maximum, fallback[1])));
  return [left, right];
}

function boundedVec3(value: unknown, fallback: [number, number, number], limit: number): [number, number, number] {
  const result = vec3(value, fallback);
  return result.map((item) => Math.min(limit, Math.max(-limit, item))) as [number, number, number];
}

// Bound both work per sprite and the product of high-gain color curves.
const MAX_PARTICLE_CURVES = 8;

function particleCurveWindow(change: JsonRecord) {
  return {
    startTime: Math.min(1, Math.max(0, finite(change.starttime, 0))),
    endTime: Math.min(1, Math.max(0, finite(change.endtime, 1))),
  };
}

function particleOscillation(source: JsonRecord, kind: "position" | "alpha" | "size"): ParticleOscillationIR {
  const position = kind === "position";
  const size = kind === "size";
  const wave: ParticleOscillationIR = {
    frequency: boundedPair(source.frequencymin, source.frequencymax, position ? [1, 5] : [1, 2], 0, 200),
    scale: boundedPair(source.scalemin, source.scalemax, position ? [0, 10] : size ? [0.8, 1.2] : [0, 1], 0, position ? 2000 : size ? 4 : 2),
    phase: boundedPair(source.phasemin, source.phasemax, [0, Math.PI * 2], -200, 200),
  };
  if (source.blendinstart !== undefined || source.blendinend !== undefined) {
    wave.blendIn = boundedPair(source.blendinstart, source.blendinend, [0, 0], 0, 1);
  }
  if (source.blendoutstart !== undefined || source.blendoutend !== undefined) {
    wave.blendOut = boundedPair(source.blendoutstart, source.blendoutend, [1, 1], 0, 1);
  }
  if (position && source.onlywhenmoving === true) wave.onlyWhenMoving = true;
  return wave;
}

function particlePreset(source: unknown): ParticlePresetIR | undefined {
  if (!isRecord(source)) return undefined;
  const spriteRenderer = namedRecord(source.renderer, "sprite");
  const ropeRenderer = namedRecord(source.renderer, "rope");
  const ropeTrailRenderer = namedRecord(source.renderer, "ropetrail");
  // RopeTrail owns a connected trajectory ribbon, distinct from the
  // velocity-stretched SpriteTrail. Static rope remains a bounded adapter.
  const trailRenderer = namedRecord(source.renderer, "spritetrail") ?? ropeTrailRenderer ?? ropeRenderer;
  const renderer = spriteRenderer ?? trailRenderer;
  const sphereEmitter = namedRecord(source.emitter, "sphererandom");
  const boxEmitter = namedRecord(source.emitter, "boxrandom");
  const emitter = sphereEmitter ?? boxEmitter;
  // Wallpaper Engine defaults a structurally complete preset with no renderer
  // declaration to a regular sprite.  Do not apply that default to an
  // explicitly authored-but-unknown renderer: that would silently turn an
  // unsupported ribbon/mesh renderer into a wrong quad system.
  const rendererEntries = Array.isArray(source.renderer) ? source.renderer.filter(isRecord) : [];
  const childEntries = Array.isArray(source.children) ? source.children.filter(isRecord) : [];
  const rendererSource = renderer
    ? "authored" as const
    : rendererEntries.length === 0 && childEntries.length > 0
      ? "controller-only" as const
      : rendererEntries.length === 0 ? "engine-default" as const : undefined;
  if (!rendererSource || !emitter) return undefined;
  const lifetime = namedRecord(source.initializer, "lifetimerandom");
  const size = namedRecord(source.initializer, "sizerandom");
  const velocity = namedRecord(source.initializer, "velocityrandom");
  const colorInitializers = namedRecords(source.initializer, "colorrandom");
  const alpha = namedRecord(source.initializer, "alpharandom");
  const hsvColor = namedRecord(source.initializer, "hsvcolorrandom");
  const rotations = namedRecords(source.initializer, "rotationrandom");
  const rotation = rotations.find((item) => item.min !== undefined || item.max !== undefined) ?? rotations[0];
  const angularVelocity = namedRecord(source.initializer, "angularvelocityrandom");
  const turbulence = namedRecord(source.initializer, "turbulentvelocityrandom");
  const mapSequenceAroundControlPoint = namedRecord(source.initializer, "mapsequencearoundcontrolpoint");
  const mapSequenceBetweenControlPoints = namedRecord(source.initializer, "mapsequencebetweencontrolpoints");
  const movement = namedRecord(source.operator, "movement");
  const operators = Array.isArray(source.operator) ? source.operator : [];
  const movementIndex = operators.indexOf(movement);
  const afterMovement = (op: JsonRecord) => movementIndex >= 0 && operators.indexOf(op) > movementIndex;
  const positionWaves = namedRecords(source.operator, "oscillateposition");
  const alphaWaves = namedRecords(source.operator, "oscillatealpha");
  const sizeWaves = namedRecords(source.operator, "oscillatesize");
  const oscillations = positionWaves.slice(0, MAX_PARTICLE_CURVES).map(op => ({
    ...particleOscillation(op, "position"),
    mask: boundedVec3(op.mask, [1, 1, 0], 2),
  }));
  const alphaOscillations = alphaWaves.slice(0, MAX_PARTICLE_CURVES).map(op => particleOscillation(op, "alpha"));
  const sizeOscillations = sizeWaves.slice(0, MAX_PARTICLE_CURVES).map(op => particleOscillation(op, "size"));
  const sizeOperators = namedRecords(source.operator, "sizechange");
  const sizeChanges = sizeOperators.slice(0, 32).map((change) => ({
    ...particleCurveWindow(change),
    startValue: Math.min(100, Math.max(0, finite(change.startvalue, 1))),
    endValue: Math.min(100, Math.max(0, finite(change.endvalue, 0))),
  }));
  const sizeChange = sizeChanges[0];
  const attractionOperators = namedRecords(source.operator, "controlpointattract");
  const attractors = attractionOperators.slice(0, 32).map((attractor) => ({
    ...(afterMovement(attractor) ? { afterMovement: true } : {}),
    controlPoint: Math.min(7, Math.max(0, Math.floor(finite(attractor.controlpoint, 0)))),
    origin: boundedVec3(attractor.origin, [0, 0, 0], 20_000),
    scale: Math.min(20_000, Math.max(-20_000, finite(attractor.scale, 0))),
    threshold: Math.min(20_000, Math.max(0, finite(attractor.threshold, 0))),
  }));
  const attractor = attractors[0];
  const controlPoints = (Array.isArray(source.controlpoint) ? source.controlpoint : [])
    .filter(isRecord)
    .slice(0, 8)
    .map((controlPoint) => {
      const flags = Math.max(0, Math.floor(finite(controlPoint.flags, 0)));
      return {
        offset: boundedVec3(controlPoint.offset, [0, 0, 0], 20_000),
        linkMouse: (flags & 1) !== 0,
        worldSpace: (flags & 2) !== 0,
      };
    });
  const remappedVelocity = namedRecords(source.operator, "remapvalue").find((item) => String(item.output ?? "").toLowerCase() === "velocity"
    && String(item.operation ?? "remap").toLowerCase() === "remap");
  const fadeOperators = namedRecords(source.operator, "alphafade");
  const fades = fadeOperators.slice(0, MAX_PARTICLE_CURVES).map(fade => ({
    fadeInTime: Math.min(10, Math.max(0, finite(fade.fadeintime, 0.5))),
    fadeOutTime: Math.min(10, Math.max(0, finite(fade.fadeouttime, 0.5))),
  }));
  const angularMotion = namedRecord(source.operator, "angularmovement");
  const velocityTurbulence = namedRecord(source.operator, "turbulence");
  const vortices = namedRecords(source.operator, "vortex");
  const alternateVortices = namedRecords(source.operator, "vortex_v2");
  const vortex = vortices[0] ?? alternateVortices[0];
  const axis = boundedVec3(vortex?.axis, [0, 0, 1], 1);
  const calibratedPlanar = vortices.length === 1 && !alternateVortices.length && finite(vortex.flags, 0) === 0
    && finite(vortex.audioprocessingmode, 0) === 0 && axis[0] === 0 && axis[1] === 0 && Math.abs(axis[2]) === 1
    && finite(vortex.distanceouter, 650) > finite(vortex.distanceinner, 500);
  const alphaOperators = namedRecords(source.operator, "alphachange");
  const colorOperators = namedRecords(source.operator, "colorchange");
  const alphaChanges = alphaOperators.slice(0, MAX_PARTICLE_CURVES).map(change => ({
    ...particleCurveWindow(change),
    startValue: Math.min(255, Math.max(-255, finite(change.startvalue, 1))),
    endValue: Math.min(255, Math.max(-255, finite(change.endvalue, 0))),
  }));
  const colorChanges = colorOperators.slice(0, MAX_PARTICLE_CURVES).map(change => ({
    ...particleCurveWindow(change),
    startValue: boundedVec3(change.startvalue, [1, 1, 1], 255).map(value => Math.max(0, value)) as [number, number, number],
    endValue: boundedVec3(change.endvalue, [0, 0, 0], 255).map(value => Math.max(0, value)) as [number, number, number],
  }));
  const names = (modules: unknown) => (Array.isArray(modules) ? modules : [])
    .flatMap((module) => isRecord(module) && typeof module.name === "string" ? [module.name.toLowerCase()] : []);
  const initializerNames = names(source.initializer);
  const operatorNames = names(source.operator);
  const supportedInitializers = new Set([
    "lifetimerandom", "sizerandom", "velocityrandom", "colorrandom", "alpharandom", "hsvcolorrandom",
    "rotationrandom", "angularvelocityrandom", "turbulentvelocityrandom", "mapsequencearoundcontrolpoint",
    "mapsequencebetweencontrolpoints",
  ]);
  const supportedOperators = new Set([
    "movement", "oscillateposition", "oscillatealpha", "oscillatesize", "sizechange", "controlpointattract",
    "remapvalue", "alphafade", "angularmovement", "turbulence", "vortex", "vortex_v2", "alphachange", "colorchange",
  ]);
  const unsupportedModules = [
    ...initializerNames.filter((name) => !supportedInitializers.has(name)).map((name) => `initializer:${name}`),
    ...operatorNames.filter((name) => !supportedOperators.has(name)).map((name) => `operator:${name}`),
  ];
  const approximatedOperators = [
    ...(ropeRenderer ? ["renderer:rope"] : []),
    ...(ropeTrailRenderer ? ["renderer:ropetrail-tessellation"] : []),
    ...(remappedVelocity ? ["remapvalue:velocity"] : []),
    ...(velocityTurbulence ? ["turbulence:curl-noise-kernel"] : []),
    ...(turbulence ? ["initializer:turbulentvelocityrandom-noise", ...(turbulence.speedmin === undefined || turbulence.speedmax === undefined ? ["initializer:turbulentvelocityrandom-default-speed"] : [])] : []),
    ...(positionWaves.length > MAX_PARTICLE_CURVES ? ["oscillateposition-chain"] : []),
    ...(alphaWaves.length > MAX_PARTICLE_CURVES ? ["oscillatealpha-chain"] : []),
    ...(sizeWaves.length > MAX_PARTICLE_CURVES ? ["oscillatesize-chain"] : []),
    ...(fadeOperators.length > MAX_PARTICLE_CURVES ? ["alphafade-chain"] : []),
    ...(alphaOperators.length > MAX_PARTICLE_CURVES ? ["alphachange-chain"] : []),
    ...(colorOperators.length > MAX_PARTICLE_CURVES ? ["colorchange-chain"] : []),
    // The calibrated fixtures cover paired ramps and two opposing fields.
    ...(sizeOperators.length > 2 ? ["sizechange-chain"] : []),
    ...(attractionOperators.length > 2 ? ["controlpointattract-chain"] : []),
    ...(vortex && !calibratedPlanar ? ["vortex"] : []),
  ];
  const emitterDistance = boundedPair(emitter.distancemin, emitter.distancemax, [0, 100], 0, 20_000);
  const audioMode = Math.floor(finite(emitter.audioprocessingmode, 0));
  const audioBounds = vec2(emitter.audioprocessingbounds, [0, 1]);
  const audioFrequency: [number, number] = [
    Math.min(1, Math.max(0, finite(emitter.audioprocessingfrequencystart, 0))),
    Math.min(1, Math.max(0, finite(emitter.audioprocessingfrequencyend, 1))),
  ];
  const flags = Math.max(0, Math.floor(finite(source.flags, 0)));
  const perspectiveTrails = !!trailRenderer && !ropeTrailRenderer && (flags & 4) !== 0;
  const trailLimit = SCENE_PARTICLE_BUDGET * MAX_TRAIL_SAMPLES;
  const rate = Math.min(perspectiveTrails ? trailLimit : 1_000, Math.max(0, finite(emitter.rate, 10)));
  const instantaneous = Math.max(0, Math.floor(finite(emitter.instantaneous, 0)));
  // World-space perspective sprite bursts can describe an entire persistent
  // starfield. Let one use the existing shared scene budget without raising it.
  const persistentBurst = !!spriteRenderer && (flags & 5) === 5 && rate === 0 && instantaneous > 0;
  const particleLimit = persistentBurst || perspectiveTrails ? SCENE_PARTICLE_BUDGET : 2_048;
  const color = persistentBurst ? colorInitializers.at(-1) : colorInitializers[0];
  const lifetimeRange = boundedPair(lifetime?.min, lifetime?.max, [4, 8], 0.1, persistentBurst ? 10_000 : 120);
  const sizeRange = boundedPair(size?.min, size?.max, [4, 12], 0.25, 512);
  const velocityMin = velocity?.min ?? remappedVelocity?.outputrangemin;
  const velocityMax = velocity?.max ?? remappedVelocity?.outputrangemax;
  const boxDistance = boundedVec3(boxEmitter?.distancemax, [100, 100, 0], 20_000);
  const distanceBox = boxEmitter?.distancemax != null;
  const boxInner = boundedVec3(boxEmitter?.distancemin, [0, 0, 0], 20_000);
  // ObjectParser defaults used when spritetrail serializes only its name.
  // The former 1/1 clamp disabled velocity stretching for these common
  // presets and turned Native's long rays into square sparks.
  const trailMinimum = Math.min(64, Math.max(0, finite(trailRenderer?.minlength, 0)));
  const trailMaximum = Math.min(64, Math.max(trailMinimum, finite(trailRenderer?.maxlength, 10)));
  return {
    renderer: trailRenderer ? {
      kind: ropeTrailRenderer ? "rope-trail" : "sprite-trail",
      length: Math.min(10, Math.max(0.0001, finite(trailRenderer.length, 0.05))),
      minLength: trailMinimum,
      maxLength: trailMaximum,
    } : { kind: "sprite" },
    rendererSource,
    orientation: {
      mode: renderer?.orientation === "upright" || renderer?.orientation === "fixed" ? renderer.orientation : "screen",
      axis: boundedVec3(renderer?.axis, [0, 1, 0], 1),
      worldSpace: (Math.max(0, Math.floor(finite(renderer?.flags, 0))) & 1) !== 0,
    },
    // The General component serializes Worldspace as bit 0. Perspective and
    // shell/3D flags occupy separate bits and are not implied here.
    worldSpace: (flags & 1) !== 0,
    rate,
    instantaneous: Math.min(particleLimit, instantaneous),
    ...(persistentBurst ? { persistentPerspectiveBurst: true } : {}),
    maxCount: Math.min(particleLimit, Math.max(1, Math.floor(finite(source.maxcount, 256)))),
    ...(perspectiveTrails && finite(source.maxcount, 0) > particleLimit
      ? { trailRenderCount: Math.min(trailLimit, Math.floor(finite(source.maxcount, 0))) } : {}),
    lifetime: lifetimeRange,
    lifetimeExponent: finite(lifetime?.exponent, 1),
    size: sizeRange,
    sizeExponent: finite(size?.exponent, 1),
    // Native initializes velocity at zero. Emitter radial speed and explicit
    // velocity initializers add to it independently at spawn time.
    velocity: [boundedVec3(velocityMin, [0, 0, 0], 10_000), boundedVec3(velocityMax, [0, 0, 0], 10_000)],
    color: [boundedVec3(color?.min, [255, 255, 255], 255), boundedVec3(color?.max, [255, 255, 255], 255)],
    ...(color ? { hasColorRandom: true } : {}),
    alpha: boundedPair(alpha?.min, alpha?.max, alpha ? [0.05, 1] : [1, 1], 0, 1),
    alphaExponent: finite(alpha?.exponent, 1),
    hsvColor: hsvColor ? {
      hue: boundedPair(hsvColor.huemin, hsvColor.huemax, [0, 1], 0, 1),
      saturation: boundedPair(hsvColor.saturationmin, hsvColor.saturationmax, [1, 1], 0, 1),
      value: boundedPair(hsvColor.valuemin, hsvColor.valuemax, [1, 1], 0, 2),
    } : undefined,
    emitterOrigin: boundedVec3(emitter.origin, [0, 0, 0], 20_000),
    // A standalone burst without an authored control-point selector emits
    // around its node. An unrelated world-space CP0 must not relocate it.
    emitterControlPoint: Math.min(7, Math.max(-1, Math.floor(finite(emitter.controlpoint, persistentBurst ? -1 : 0)))),
    emitterDistance,
    emitterSpeed: boundedPair(emitter.speedmin, emitter.speedmax, [0, 0], -10_000, 10_000),
    // `directions` is the authored axis scale of SphereRandom's ellipsoid.
    // A zero component intentionally flattens an emission dimension (fog is
    // commonly a 2D ellipse), while explicit negative values cannot mirror a
    // symmetric random domain and are normalized to their magnitude.
    emitterDirections: boundedVec3(emitter.directions, [1, 1, 1], 4).map((value) => Math.abs(value)) as [number, number, number],
    emitterSign: boundedVec3(emitter.sign, [0, 0, 0], 1),
    emitterShape: boxEmitter ? "box" : "sphere",
    ...(audioMode === 3 ? {
      audioEmission: {
        mode: 3 as const,
        bounds: [Math.min(1, Math.max(0, audioBounds[0])), Math.min(1, Math.max(0, audioBounds[1]))] as [number, number],
        frequency: audioFrequency,
      },
    } : {}),
    ...(distanceBox ? { emitterBoxInner: boxInner } : {}),
    emitterBox: [
      boundedVec3(distanceBox ? undefined : boxEmitter?.min ?? boxEmitter?.boxmin, boxDistance.map((value) => value === 0 ? 0 : -Math.abs(value)) as [number, number, number], 20_000),
      boundedVec3(distanceBox ? undefined : boxEmitter?.max ?? boxEmitter?.boxmax, [Math.abs(boxDistance[0]), Math.abs(boxDistance[1]), Math.abs(boxDistance[2])], 20_000),
    ],
    gravity: boundedVec3(movement?.gravity, [0, 0, 0], 10_000),
    drag: Math.min(100, Math.max(0, finite(movement?.drag, 0))),
    oscillation: oscillations[0],
    alphaOscillation: alphaOscillations[0],
    sizeOscillation: sizeOscillations[0],
    ...(oscillations.length > 1 ? { additionalOscillations: oscillations.slice(1) } : {}),
    ...(alphaOscillations.length > 1 ? { additionalAlphaOscillations: alphaOscillations.slice(1) } : {}),
    ...(sizeOscillations.length > 1 ? { additionalSizeOscillations: sizeOscillations.slice(1) } : {}),
    angularMotion: angularMotion ? {
      force: boundedVec3(angularMotion.force, [0, 0, 0], Math.PI * 200)[2],
      force3D: boundedVec3(angularMotion.force, [0, 0, 0], Math.PI * 200),
      drag: Math.min(100, Math.max(0, finite(angularMotion.drag, 0))),
    } : undefined,
    velocityTurbulence: velocityTurbulence ? {
      speed: boundedPair(velocityTurbulence.speedmin, velocityTurbulence.speedmax, [0, 0], 0, 1_000),
      scale: Math.min(10, Math.max(0, finite(velocityTurbulence.scale, 0))),
      timeScale: Math.min(100, Math.max(-100, finite(velocityTurbulence.timescale, 1))),
      mask: boundedVec3(velocityTurbulence.mask, [1, 1, 1], 1),
      phase: boundedPair(velocityTurbulence.phasemin, velocityTurbulence.phasemax, [0, 0], -Math.PI * 200, Math.PI * 200),
    } : undefined,
    vortex: vortex ? {
      ...(calibratedPlanar ? { calibratedPlanar: true, afterMovement: afterMovement(vortex) } : {}),
      controlPoint: Math.min(7, Math.max(0, Math.floor(finite(vortex.controlpoint, 0)))),
      flags: Math.min(7, Math.max(0, Math.floor(finite(vortex.flags, 0)))),
      axis,
      offset: boundedVec3(vortex.offset, [0, 0, 0], 20_000),
      distanceInner: Math.min(20_000, Math.max(0, finite(vortex.distanceinner, 500))),
      distanceOuter: Math.min(20_000, Math.max(0, finite(vortex.distanceouter, 650))),
      speedInner: Math.min(20_000, Math.max(-20_000, finite(vortex.speedinner, 2_500))),
      speedOuter: Math.min(20_000, Math.max(-20_000, finite(vortex.speedouter, 0))),
      centerForce: Math.min(20_000, Math.max(-20_000, finite(vortex.centerforce, 1))),
      ringRadius: Math.min(20_000, Math.max(0, finite(vortex.ringradius, 300))),
      ringWidth: Math.min(20_000, Math.max(0.001, finite(vortex.ringwidth, 50))),
      ringPullDistance: Math.min(20_000, Math.max(0.001, finite(vortex.ringpulldistance, 50))),
      ringPullForce: Math.min(20_000, Math.max(-20_000, finite(vortex.ringpullforce, 10))),
      ...(Math.floor(finite(vortex.audioprocessingmode, 0)) === 3 ? {
        audio: {
          mode: 3 as const,
          bounds: vec2(vortex.audioprocessingbounds, [0, 1]).map((value) => Math.min(1, Math.max(0, value))) as [number, number],
          frequency: [
            Math.min(1, Math.max(0, finite(vortex.audioprocessingfrequencystart, 0))),
            Math.min(1, Math.max(0, finite(vortex.audioprocessingfrequencyend, 1))),
          ] as [number, number],
        },
      } : {}),
    } : undefined,
    alphaChange: alphaChanges[0],
    colorChange: colorChanges[0],
    ...(alphaChanges.length > 1 ? { additionalAlphaChanges: alphaChanges.slice(1) } : {}),
    ...(colorChanges.length > 1 ? { additionalColorChanges: colorChanges.slice(1) } : {}),
    turbulence: turbulence ? {
      // Compatibility defaults from the independently implemented parser;
      // missing values remain explicitly classified as unverified defaults.
      speed: boundedPair(turbulence.speedmin, turbulence.speedmax, [100, 250], 0, 1_000),
      scale: Math.min(100, Math.max(0, finite(turbulence.scale, 1))),
      offset: Math.min(100, Math.max(-100, finite(turbulence.offset, 0))),
      phase: boundedPair(turbulence.phasemin, turbulence.phasemax, [0, 0.1], -100, 100),
      timeScale: Math.min(100, Math.max(-100, finite(turbulence.timescale, 0.1))),
      forward: boundedVec3(turbulence.forward, [0, 1, 0], 100),
      normal: boundedVec3(turbulence.right, [0, 0, 1], 100),
    } : undefined,
    controlPoints: controlPoints.length > 0 ? controlPoints : undefined,
    mapSequenceAroundControlPoint: mapSequenceAroundControlPoint ? {
      controlPoint: Math.min(7, Math.max(0, Math.floor(finite(mapSequenceAroundControlPoint.controlpoint, 0)))),
      count: Math.min(2_048, Math.max(1, finite(mapSequenceAroundControlPoint.count, 1))),
      bounds: vec2(mapSequenceAroundControlPoint.bounds, [0, 1]).map((value) => Math.min(16, Math.max(-16, value))) as [number, number],
      axis: boundedVec3(mapSequenceAroundControlPoint.axis, [0, 0, 1], 1),
      speed: [
        boundedVec3(mapSequenceAroundControlPoint.speedmin, [0, 0, 0], 10_000),
        boundedVec3(mapSequenceAroundControlPoint.speedmax, [0, 0, 0], 10_000),
      ],
    } : undefined,
    mapSequenceBetweenControlPoints: mapSequenceBetweenControlPoints ? {
      controlPointStart: Math.min(7, Math.max(0, Math.floor(finite(mapSequenceBetweenControlPoints.controlpointstart, 0)))),
      controlPointEnd: Math.min(7, Math.max(0, Math.floor(finite(mapSequenceBetweenControlPoints.controlpointend, 1)))),
      count: Math.min(2_048, Math.max(2, Math.floor(finite(mapSequenceBetweenControlPoints.count, 2)))),
      limitBehavior: String(mapSequenceBetweenControlPoints.limitbehavior ?? "repeat").toLowerCase() === "mirror"
        ? "mirror"
        : String(mapSequenceBetweenControlPoints.limitbehavior ?? "repeat").toLowerCase() === "clamp"
          ? "clamp"
          : "repeat",
    } : undefined,
    attractor,
    attractors: attractors.length ? attractors : undefined,
    // The editor serializes the default RotationRandom module without its
    // UI-default bounds.  Omitting the initializer means no random rotation;
    // declaring it without bounds means a full turn, not a fixed zero angle.
    // This distinction is especially visible for asymmetric leaves, feathers
    // and sparks, which otherwise collapse into identically aligned stacks.
    rotation: rotation && rotation.min === undefined && rotation.max === undefined
      ? [-Math.PI, Math.PI]
      : boundedPair(vec3(rotation?.min, [0, 0, 0])[2], vec3(rotation?.max, [0, 0, 0])[2], [0, 0], -Math.PI * 20, Math.PI * 20),
    angularVelocity: boundedPair(vec3(angularVelocity?.min, [0, 0, 0])[2], vec3(angularVelocity?.max, [0, 0, 0])[2], [0, 0], -Math.PI * 20, Math.PI * 20),
    rotation3D: [
      boundedVec3(rotation?.min, [0, 0, 0], Math.PI * 20),
      boundedVec3(rotation?.max, rotation ? [0, 0, Math.PI * 2] : [0, 0, 0], Math.PI * 20),
    ],
    angularVelocity3D: [boundedVec3(angularVelocity?.min, [0, 0, 0], Math.PI * 20), boundedVec3(angularVelocity?.max, [0, 0, 0], Math.PI * 20)],
    sizeOverLife: sizeChange !== undefined,
    sizeChange,
    sizeChanges: sizeChanges.length ? sizeChanges : undefined,
    fadeInTime: fades[0]?.fadeInTime ?? 0,
    fadeOutTime: fades[0]?.fadeOutTime ?? 1,
    ...(fades.length > 1 ? { additionalFades: fades.slice(1) } : {}),
    prewarmSeconds: Math.min(60, Math.max(0, finite(source.starttime, 0))),
    movementEnabled: movement !== undefined,
    perspectiveRendering: (Math.floor(finite(source.flags, 0)) & 4) !== 0,
    capability: {
      initializers: initializerNames.filter((name) => supportedInitializers.has(name)),
      operators: operatorNames.filter((name) => supportedOperators.has(name)),
      approximatedOperators,
      unsupportedModules,
    },
  };
}

function particleFallbackShape(textureId: string | undefined, preset: ParticlePresetIR): ParticleNodeIR["fallbackShape"] {
  if (preset.renderer.kind !== "sprite") return "soft-trail";
  const normalized = textureId?.toLowerCase() ?? "";
  // `materials/util/white.tex` is an engine-owned 1x1 particle primitive and
  // is intentionally absent from workshop packages.  Retain a bounded soft
  // primitive instead of dropping the whole emitter as a missing resource.
  // This engine-owned texture is a one-pixel opaque white primitive. Native
  // WPE expands it as the authored quad, so a soft radial fallback changes
  // squares into circles and is visibly wrong in sparse star emitters.
  if (/(?:^|\/)materials\/util\/white(?:\.tex)?$/.test(normalized)) return "solid-square";
  if (/(?:^|[/_\-])star(?:[/_\-.]|$)/.test(normalized)) return "skip";
  // These are Wallpaper Engine's global default particle masks.  They are
  // referenced by many workshop packages but are not embedded in a scene
  // package, so a texture lookup can never succeed in a self-contained
  // capture.  Their semantics are sufficiently specific to retain a bounded
  // procedural primitive: smoke is a soft blob; lightning is a soft streak.
  // This is deliberately a narrow allow-list, not a fallback for arbitrary
  // missing particle artwork.
  if (/(?:^|[/_\-])smoke(?:\d+)?(?:light)?(?:[/_\-.]|$)/.test(normalized)) return "soft-circle";
  if (/(?:^|[/_\-])lightning(?:\d+)?(?:[/_\-.]|$)/.test(normalized)) return "soft-trail";
  if (/(?:halo|glow|chromaticdot|softdot|spark)/.test(normalized)) return "soft-circle";
  return "skip";
}

function particleMaterialInterface(
  material: SceneManifest["dependencies"]["materials"][number] | undefined,
  textureAssetByPath: ReadonlyMap<string, NonNullable<SceneManifest["assets"]>[number]>,
): ParticleNodeIR["material"] {
  if (!material || material.passes?.length !== 1) return undefined;
  const pass = material.passes[0];
  return {
    path: material.path,
    shader: pass.shader,
    combos: pass.combos,
    constants: pass.constants ?? {},
    textures: pass.textures.map((texture) => {
      const descriptor = textureAssetByPath.get(texture.path.toLocaleLowerCase())?.texture;
      return {
        textureId: texture.path,
        slot: texture.slot,
        colorSpace: descriptor?.colorSpace ?? "srgb",
        alphaMode: descriptor?.alphaMode ?? "straight",
      };
    }),
  };
}

function nodeType(object: JsonRecord) {
  if (typeof object.image === "string") return "image";
  if (object.text !== undefined) return "text";
  if (typeof object.particle === "string") return "particle";
  if (typeof object.sound === "string" || Array.isArray(object.sound)) return "audio";
  if (typeof object.light === "string") return "light";
  return String(object.type ?? "unknown").toLowerCase();
}

function lightNode(object: JsonRecord, index: number): LightNodeIR | undefined {
  const authoredKind = String(object.light ?? "").trim().toLocaleLowerCase();
  // Projects authored by different Wallpaper Engine revisions use both the
  // engine class spelling (lpoint / ldirectional) and the compact serialized
  // spelling (point / directional).  They carry the same Scene light ABI;
  // rejecting the latter here makes a valid light silently disappear before
  // either renderer has a chance to consume it.
  const kind = authoredKind === "lpoint" || authoredKind === "point"
    ? "point"
    : authoredKind === "ldirectional" || authoredKind === "ldir" || authoredKind === "directional"
      ? "directional"
      : undefined;
  if (!kind) return undefined;
  const id = String(object.id ?? `light-${index}`);
  const parentId = object.parent === undefined || object.parent === null ? undefined : String(object.parent);
  const name = typeof object.name === "string" ? object.name : undefined;
  const cascade = [object.cascadedistance0, object.cascadedistance1, object.cascadedistance2]
    .map((value) => Math.max(0, finite(value, 0))) as [number, number, number];
  return {
    kind,
    id,
    ...(name === undefined ? {} : { name }),
    parentId,
    visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
    position: runtimeProperty(object.position ?? object.origin, [0, 0, 0], vec3),
    rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
    color: runtimeProperty(object.color, [1, 1, 1], vec3),
    intensity: runtimeProperty(object.intensity, 1, (value, fallback) => Math.max(0, finite(value, fallback))),
    ...(kind === "point" ? { radius: runtimeProperty(object.radius, 1_000, (value, fallback) => Math.max(0, finite(value, fallback))) } : {}),
    castShadow: object.castshadow === true,
    ...(cascade.some((value) => value > 0) ? { cascadeDistances: cascade } : {}),
  };
}

function isEffectMaterialPath(path: string) {
  const normalized = path.replaceAll("\\", "/").replace(/^\/+/, "").toLocaleLowerCase();
  return normalized.startsWith("effects/") || normalized.includes("/effects/");
}

function materialComboNames(value: Record<string, unknown> | string[] | undefined) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return Object.entries(value)
    .filter(([, candidate]) => candidate !== false && candidate !== 0 && candidate !== "0" && candidate !== null && candidate !== undefined)
    .map(([name]) => name);
}

function baseTexturePath(material: SceneManifest["dependencies"]["materials"][number] | undefined) {
  if (!material) return undefined;
  const visibleTextures = material.textures.filter((texture) => !texture.slot.startsWith("node:"));
  return visibleTextures.find((texture) => texture.slot.toLocaleLowerCase() === "pass0[0]")?.path
    ?? visibleTextures.find((texture) => /(?:albedo|diffuse|base|color|image|texture)/i.test(texture.slot)
      && !/(?:mask|normal|flow|phase|depth|noise|lut)/i.test(texture.slot))?.path
    ?? visibleTextures[0]?.path;
}

/**
 * `genericimage4` can opt into Wallpaper Engine's lighting/reflection
 * permutation while still describing a single, ordinary color image.  We do
 * not implement that shading permutation yet, but it is safe to preserve an
 * unlit base preview when (and only when) the material has no non-zero PBR
 * controls or extra constants.  This is deliberately narrower than accepting
 * arbitrary genericimage combos: variants such as VERSION may change the UV
 * addressing and therefore must remain isolated.
 */
function isUnlitGenericLightingReflectionPreview(pass: NonNullable<SceneManifest["dependencies"]["materials"][number]["passes"]>[number] | undefined) {
  if (!pass || !/^genericimage4$/i.test(pass.shader ?? "")) return false;
  const combos = materialComboNames(pass.combos).map((combo) => combo.trim().toLocaleLowerCase());
  const nonSpriteCombos = combos.filter((combo) => combo !== "spritesheet");
  if (nonSpriteCombos.length === 0 || !nonSpriteCombos.every((combo) => combo === "lighting" || combo === "reflection")) return false;
  const constants = pass.constants ?? {};
  if (!Object.keys(constants).every((key) => key === "metallic" || key === "roughness")) return false;
  return Object.values(constants).every((value) => typeof value === "number" && Number.isFinite(value) && value === 0);
}

/**
 * Older Wallpaper Engine projects commonly serialize the ordinary
 * single-texture image pass as `genericimage2` with `VERSION=2`.  VERSION is
 * a shader-revision selector, not an extra texture contract.  Keep this gate
 * deliberately exact: a numeric VERSION 2, optional SpriteSheet UV selection,
 * no other active combo, and no material constants.  Lighting variants still
 * fail earlier at the multi-sampler gate and unknown revisions stay isolated.
 */
function isVerifiedGenericImage2Version2Base(pass: NonNullable<SceneManifest["dependencies"]["materials"][number]["passes"]>[number] | undefined) {
  if (!pass || !/^genericimage2$/i.test(pass.shader ?? "") || Array.isArray(pass.combos)) return false;
  const combos = pass.combos ?? {};
  const version = Object.entries(combos).find(([name]) => name.trim().toLocaleLowerCase() === "version")?.[1];
  if (Number(version) !== 2) return false;
  const active = Object.entries(combos)
    .filter(([, value]) => value !== false && value !== 0 && value !== "0" && value !== null && value !== undefined)
    .map(([name]) => name.trim().toLocaleLowerCase());
  if (!active.every((name) => name === "version" || name === "spritesheet")) return false;
  return Object.keys(pass.constants ?? {}).length === 0;
}

/**
 * A common MDLV0013 Puppet base material uses genericimage2 VERSION=2 with
 * the declared three-sampler Lighting profile: albedo plus two auxiliary
 * textures.  This declaration alone is not proof that Wallpaper Engine chose
 * a lit/PBR runtime permutation; native shader reflection is required before
 * the runtime may enable that path.
 * The Runtime can already render the albedo through the authored MDL mesh,
 * which is materially safer than dropping the whole animated character or
 * drawing the raw atlas as a screen rectangle. This admits only that exact
 * profile and is used only for Puppet meshes; the runtime binds its normal
 * sampler through the bounded genericimage2 material adapter.
 */
function isVerifiedGenericImage2Version2PuppetLightingBase(pass: NonNullable<SceneManifest["dependencies"]["materials"][number]["passes"]>[number] | undefined) {
  if (!pass || !/^genericimage2$/i.test(pass.shader ?? "") || Array.isArray(pass.combos)) return false;
  if (pass.textures.length !== 3 || Object.keys(pass.constants ?? {}).length !== 0) return false;
  const textureSlots = pass.textures.map((texture) => texture.slot.trim().toLocaleLowerCase());
  if (textureSlots[0] !== "pass0[0]" || textureSlots[1] !== "pass0[1]" || textureSlots[2] !== "pass0[2]") return false;
  const combos = pass.combos ?? {};
  const version = Object.entries(combos).find(([name]) => name.trim().toLocaleLowerCase() === "version")?.[1];
  const lighting = Object.entries(combos).find(([name]) => name.trim().toLocaleLowerCase() === "lighting")?.[1];
  if (Number(version) !== 2 || Number(lighting) !== 1) return false;
  return Object.entries(combos)
    .filter(([, value]) => value !== false && value !== 0 && value !== "0" && value !== null && value !== undefined)
    .map(([name]) => name.trim().toLocaleLowerCase())
    .every((name) => name === "version" || name === "lighting");
}

/**
 * The installation resolver classifies stock Wallpaper Engine shader files as
 * `external`: they live in the Engine asset directory, not in the workshop
 * package.  That provenance must not turn the canonical, one-texture
 * generic-image surface into an arbitrary custom material.  The pass and the
 * logical shader filename are both checked here; this is deliberately not a
 * blanket allow-list for external shaders.
 */
function isCanonicalGenericImageBaseMaterial(
  material: SceneManifest["dependencies"]["materials"][number] | undefined,
  pass: NonNullable<SceneManifest["dependencies"]["materials"][number]["passes"]>[number] | undefined,
) {
  if (!material || !pass || !/^genericimage[24]$/i.test(pass.shader ?? "")) return false;
  const canonicalShader = /(?:^|[\\/_.-])genericimage[24]\.(?:vert|frag)$/i;
  return material.shaders.length > 0 && material.shaders.every((shader) => canonicalShader.test(shader.path));
}

/** Stock genericimage4 can use slot 2 as a packed PBR map without a normal
 * map in slot 1. Admit only the bounded emissive, matte plate profile. */
function genericImage4EmissiveBase(material: SceneManifest["dependencies"]["materials"][number] | undefined, hdr: boolean): ImageNodeIR["emissiveBase"] {
  const pass = material?.passes?.[0];
  if (!material || material.passes?.length !== 1 || !pass || pass.shader?.toLowerCase() !== "genericimage4"
    || pass.input || pass.target || pass.clear || pass.blendMode !== "translucent" || pass.userTextures?.length
    || !isCanonicalGenericImageBaseMaterial(material, pass) || material.shaders.some(shader => shader.source === "package")
    || pass.textures.length !== 2 || pass.textures[0]?.slot !== "pass0[0]" || pass.textures[1]?.slot !== "pass0[2]") return undefined;
  const combos = Object.entries(pass.combos ?? {});
  if (combos.length !== 1 || combos[0]?.[0].toLowerCase() !== "lighting" || Number(combos[0][1]) !== 1) return undefined;
  const constants = pass.constants ?? {};
  if (constants.roughness !== 1 || Object.keys(constants).length !== 3) return undefined;
  const color = vec3(constants.emissivecolor, [NaN, NaN, NaN]);
  const rawBrightness = constants.emissivebrightness;
  const initialBrightness = isRecord(rawBrightness) ? rawBrightness.value : rawBrightness;
  if (!color.every(Number.isFinite) || typeof initialBrightness !== "number" || !Number.isFinite(initialBrightness)
    || (isRecord(rawBrightness) && (typeof rawBrightness.user !== "string" || "script" in rawBrightness))) return undefined;
  return { color, brightness: runtimeProperty(rawBrightness, initialBrightness, finite), hdr };
}

/** A self-contained, single-sampler material can run through the generic WPE
 * compiler as a node-local base pass. This is a topology/ABI gate, not a
 * Workshop or shader-name allow-list. */
function isGraphExecutableSinglePassBaseMaterial(
  material: SceneManifest["dependencies"]["materials"][number] | undefined,
) {
  if (!material || material.passes?.length !== 1) return false;
  const pass = material.passes[0];
  if (pass.target || pass.input || pass.textures.length !== 1) return false;
  if (pass.textures[0]?.slot.toLocaleLowerCase() !== "pass0[0]") return false;
  const executable = (shader: SceneManifest["dependencies"]["materials"][number]["shaders"][number]) => shader.source === "package"
    || (shader.source === "external" && typeof shader.resolvedPath === "string" && shader.resolvedPath.length > 0);
  return (material.shaders?.some((shader) => executable(shader) && /\.vert$/i.test(shader.path)) ?? false)
    && (material.shaders?.some((shader) => executable(shader) && /\.frag$/i.test(shader.path)) ?? false);
}

// Multi-texture image programs can consume the layer's own UVs, positions
// and color as shader inputs. Only accept a complete, file-backed program
// with no subsequent image effects or intermediate render targets.
function isDirectImageMaterial(material: SceneManifest["dependencies"]["materials"][number] | undefined) {
  const pass = material?.passes?.[0];
  if (!material || material.passes?.length !== 1 || !pass?.shader || material.spriteSheet
    || pass.target || pass.input || pass.clear || pass.blendMode !== "translucent"
    || pass.userTextures?.length || Object.keys(pass.combos ?? {}).length
    || /^genericimage/i.test(pass.shader) || pass.textures.length < 2 || pass.textures.length > 3
    || !pass.textures.every((texture, i) => texture.slot === `pass0[${i}]` && !/^materials\/_rt_/i.test(texture.path))) return false;
  return material.shaders.length === 2 && ["vert", "frag"].every(ext => material.shaders.some(stage =>
    stage.source === "package" && stage.path.toLowerCase() === `shaders/${pass.shader}.${ext}`.toLowerCase()));
}

/**
 * Effect materials use the same generic WPE program executor as custom base
 * materials, but their samplers and temporary targets are supplied by the
 * effect definition rather than by the material's own texture list.  Do not
 * apply the single-sampler base-material topology gate to them.  Requiring a
 * complete executable stage pair keeps unresolved Engine shaders isolated and
 * mirrors the render-graph compiler's packageShaderPaths admission contract.
 */
function isGraphExecutableEffectMaterial(
  material: SceneManifest["dependencies"]["materials"][number] | undefined,
) {
  if (!material || !material.passes?.length) return false;
  const executable = (shader: SceneManifest["dependencies"]["materials"][number]["shaders"][number]) => shader.source === "package"
    || (shader.source === "external" && typeof shader.resolvedPath === "string" && shader.resolvedPath.length > 0);
  return (material.shaders?.some((shader) => executable(shader) && /\.vert$/i.test(shader.path)) ?? false)
    && (material.shaders?.some((shader) => executable(shader) && /\.frag$/i.test(shader.path)) ?? false);
}

/**
 * The static runtime is allowed to flatten only a genuine one-texture raster
 * material.  A pass's first sampler is often an R8/RG mask, a normal map, or
 * a previous render target; showing it as an opaque image is worse than
 * isolating the node and retaining the project preview.
 */
function directRasterFailure(
  material: SceneManifest["dependencies"]["materials"][number] | undefined,
  texture: SceneTextureDescriptor | undefined,
  hasDecodedDisplay: boolean,
  allowPuppetLightingBase = false,
  allowEmissiveBase = false,
) {
  if (!material) return "缺少材质依赖";
  const passes = material.passes;
  if (passes && passes.length !== 1) return `材质包含 ${passes.length} 个 Pass，需要渲染图`;
  const pass = passes?.[0];
  const executableGraphBase = isGraphExecutableSinglePassBaseMaterial(material);
  if (pass?.target) return `材质 Pass 输出到 ${pass.target}，需要临时渲染目标`;
  const verifiedPuppetLightingBase = allowPuppetLightingBase && isVerifiedGenericImage2Version2PuppetLightingBase(pass);
  if (pass && pass.textures.length !== 1 && !verifiedPuppetLightingBase && !allowEmissiveBase) return `材质 Pass 绑定了 ${pass.textures.length} 张纹理，不能安全降级为单图层`;
  // A combo changes a base shader variant.  Until that variant has an
  // explicit executor adapter, preserving only the first sampler can expose
  // an atlas or data texture as a visible layer (for example GENERICIMAGE2's
  // VERSION variant).  SpriteSheet is the sole direct-raster exception: its
  // UV selection is represented in ImageNodeIR and applied by the executor.
  const verifiedGenericImage2Version2 = isVerifiedGenericImage2Version2Base(pass);
  const unmappedCombos = materialComboNames(pass?.combos).filter((combo) => {
    const normalized = combo.toLocaleLowerCase();
    if (normalized === "spritesheet") return false;
    if (verifiedPuppetLightingBase && (normalized === "version" || normalized === "lighting")) return false;
    if (allowEmissiveBase && normalized === "lighting") return false;
    return !(verifiedGenericImage2Version2 && normalized === "version");
  });
  if (isUnlitGenericLightingReflectionPreview(pass)) unmappedCombos.length = 0;
  if (unmappedCombos.length > 0 && !executableGraphBase) return `材质 Pass 声明未映射 combo ${unmappedCombos.join(", ")}，不能安全降级为普通图片`;
  // Engine-owned genericimage2/4 is a known direct raster surface even when
  // the manifest records it as `external`. Other package/external shaders
  // still require the material graph and cannot reach this fallback.
  if (passes && !executableGraphBase && !isCanonicalGenericImageBaseMaterial(material, pass)
    && material.shaders.some((shader) => shader.source === "package" || shader.source === "external")) {
    return "材质依赖自定义 Shader，需要原始 Pass 管线";
  }
  const unsupportedBuiltin = material.shaders.find((shader) => shader.source === "builtin"
    && !/(?:^|[\\/_.-])(generic(?:image)?\d*|basetexture|base_texture|copy|tint|opacity|default)(?:[\\/_.-]|$)/i.test(shader.path));
  if (unsupportedBuiltin) return `内置基础 Shader ${unsupportedBuiltin.path} 尚未映射到 Material Pass Executor`;
  // Old cache manifests did not retain per-pass data. Keep those readable;
  // newly generated manifests always provide this metadata and take the safe
  // path below.
  if (!texture) return passes ? "基础纹理缺少格式元数据" : undefined;
  const channelLayout = texture.channelLayout ?? "rgba";
  // TEX files whose original payload is embedded PNG/JPEG are tagged encoded
  // until the Rust decoder writes a verified RGBA display preview. That preview
  // is safe only for the already-proven single base sampler; it does not relax
  // the multi-sampler/mask/custom-shader gate above.
  if (channelLayout === "encoded" && (hasDecodedDisplay || texture.embeddedMime === "video/mp4")) return undefined;
  if (channelLayout !== "rgba") return `基础纹理为 ${channelLayout.toUpperCase()} 数据纹理，不能作为可见颜色层`;
  return undefined;
}

/**
 * A node may have a safe generic base material followed by a Workshop material
 * that is still marked layer-required.  Flattening only the first material in
 * that case is not a base-material fallback: it exposes the pre-effect atlas
 * as an opaque rectangle.  Keep such nodes out of the direct raster path
 * until every required material has a RenderPass adapter.  Materials marked
 * `ignorable-effect` remain eligible for explicit optional-effect isolation.
 */
function requiredNodeShaderFailure(
  dependency: SceneManifest["dependencies"]["nodes"][number] | undefined,
  materialByPath: ReadonlyMap<string, SceneManifest["dependencies"]["materials"][number]>,
  effectDefinitions: readonly NonNullable<SceneManifest["dependencies"]["effects"]>[number][] = [],
  _mappedEffects: readonly BuiltinEffectIR[] = [],
) {
  const normalizePath = (value: string) => value.replaceAll("\\", "/").replace(/^\/+/, "").toLocaleLowerCase();
  const effectMaterialSafety = new Map<string, boolean[]>();
  const executableEffectMaterials = new Set<string>();
  for (const instance of dependency?.effects ?? []) {
    const definition = effectDefinitions.find((candidate) => normalizePath(candidate.path) === normalizePath(instance.file));
    if (!definition) continue;
    for (const effectPass of definition.passes) {
      const materialPath = effectPass.material;
      if (!materialPath) continue;
      const normalizedMaterial = normalizePath(materialPath);
      const material = materialByPath.get(normalizedMaterial);
      if (isGraphExecutableEffectMaterial(material)) executableEffectMaterials.add(normalizedMaterial);
      // R1 permits bypassing an unknown effect only after proving that it is an
      // optional, single-input transform.  This topology has no named target,
      // framebuffer bind, SceneColor compose, or copy command: dropping it
      // therefore preserves the last verified node-local image.  It never
      // authorizes drawing one of the effect material's samplers.
      const safeSingleInputBypass = definition.passes.length === 1
        && Boolean(material)
        && material!.passes?.length === 1
        && !effectPass.target
        && !effectPass.compose
        && !effectPass.command
        && effectPass.binds.length === 0;
      const safety = effectMaterialSafety.get(normalizedMaterial) ?? [];
      safety.push(safeSingleInputBypass);
      effectMaterialSafety.set(normalizedMaterial, safety);
    }
  }
  for (const materialPath of dependency?.materials ?? []) {
    const material = materialByPath.get(materialPath.toLocaleLowerCase());
    const shader = material?.shaders.find((candidate) => candidate.role === "layer-required" && candidate.source !== "builtin");
    // Canonical genericimage2/4 is a standard Engine base surface. Its
    // external provenance merely says where the Engine installed it; it does
    // not make the node depend on an unimplemented arbitrary shader.
    if (shader && (isCanonicalGenericImageBaseMaterial(material, material?.passes?.[0])
      || isGraphExecutableSinglePassBaseMaterial(material))) continue;
    // Material paths are not a reliable effect discriminator: Workshop
    // packages commonly store effect materials below materials/workshop/...
    // while the corresponding effect program lives below effects/workshop/....
    // The exact manifest edge is authoritative and prevents those materials
    // from being mistaken for additional required base surfaces.
    if (shader && executableEffectMaterials.has(normalizePath(materialPath))) continue;
    const safety = effectMaterialSafety.get(normalizePath(materialPath));
    if (shader && safety?.length && safety.every(Boolean)) continue;
    if (shader) return `节点依赖必需自定义 Shader ${shader.path}，需要完整 Material Pass Graph`;
  }
  return undefined;
}

// Blackhole SP's controller fades two overlay layers and destroys them at
// the end of the intro. Translate just that presentation into node timelines.
function applyBlackholeIntro(nodes: SceneNodeIR[], userProperties: Readonly<Record<string, unknown>>) {
  const controller = nodes.find(node => node.kind === "solid-layer" && node.visible.kind === "script"
    && node.visible.scriptRef?.includes("thisScene.destroyLayer(layer)")
    && node.visible.scriptRef.includes("state.elapsed += engine.frametime"));
  if (controller?.kind !== "solid-layer" || controller.visible.kind !== "script") return;
  const props = controller.visible.scriptProperties;
  const split = (value: unknown) => typeof value === "string" ? value.split(/[,，]/).map(part => part.trim()).filter(Boolean) : [];
  const names = split(props?.layerNames);
  if (names.length !== 2 || !controller.name || !names.includes(controller.name)) return;
  const targets = names.map(name => nodes.filter(node => node.name === name));
  if (targets.some(matches => matches.length !== 1 || !["image", "solid-layer"].includes(matches[0].kind))) return;
  const enabled = typeof props?.property !== "string"
    || !Object.hasOwn(userProperties, props.property)
    || Boolean(userProperties[props.property]);
  const fadesIn = split(props?.fadeInSeconds);
  const holds = split(props?.staySeconds);
  const fadesOut = split(props?.fadeOutSeconds);
  const seconds = (value: string | undefined, fallback: number) => Math.min(60, Math.max(0, finite(Number(value), fallback)));
  function introTimeline<T>(keyframes: TimelineKeyframe<T>[], duration: number): RuntimeProperty<T> {
    return { kind: "timeline", defaultValue: keyframes[0].value, tracks: [{ keyframes, duration, loop: false, pingPong: false }] };
  }

  for (const [index, [node]] of targets.entries()) {
    if (node.kind !== "image" && node.kind !== "solid-layer") continue;
    const fadeIn = seconds(fadesIn[index], 1);
    const fadeOut = seconds(fadesOut[index], 1);
    const fadeOutAt = fadeIn + seconds(holds[index], 0);
    const end = fadeOutAt + fadeOut;
    if (!enabled || end === 0) {
      node.visible = { kind: "constant", value: false };
      continue;
    }
    const alpha: TimelineKeyframe<number>[] = [{ time: 0, value: fadeIn > 0 ? 0 : 1, easing: "linear" }];
    if (fadeIn > 0) alpha.push({ time: fadeIn, value: 1, easing: "linear" });
    if (fadeOutAt > fadeIn) alpha.push({ time: fadeOutAt, value: 1, easing: "linear" });
    if (fadeOut > 0) alpha.push({ time: end, value: 0, easing: "linear" });
    node.opacity = introTimeline(alpha, end);
    node.visible = introTimeline([
      { time: 0, value: true, easing: "step" },
      { time: end, value: false, easing: "step" },
    ], end);
  }
}

// Some packages publish a clock and a repeating sunlight cue from a single
// controller. Map only the matching readers, without running the controller's
// audio, input or bone-editing code.
function sharedLayerBindings(objects: unknown[], properties: Record<string, unknown>) {
  for (const object of objects) {
    if (!isRecord(object) || !isRecord(object.visible) || typeof object.visible.script !== "string") continue;
    const script = object.visible.script;
    if (!script.includes("info.time=timeText;info.date=dateText;info.half=half;")
      || !script.includes("two(o.hour24?h:(h%12||12))+':'+two(t.getMinutes())")
      || !script.includes("[t.getDay()]+'   ·   '+two(t.getMonth()+1)+' / '+two(t.getDate())")) continue;
    const slot = /let info=shared\.(\w+);/.exec(script)?.[1];
    if (!slot) continue;
    const readsSlot = (source: unknown): source is string =>
      typeof source === "string" && source.includes(`const n=shared.${slot};`);
    const use24Hour = properties.hour24 !== false;
    const showClock = properties.showclock !== false && [0, 1].includes(Number(properties.layout ?? 0));
    const hasCue = script.includes("const gap=[24,29,26]") && script.includes("cueLight=bound(s,0,14)/32")
      && script.includes("n.silk=new Vec3(cueLight,sun,state)") && script.includes("n.field=new Vec3(cueLight,sun,");
    return {
      text(source: unknown): DynamicTextBindingIR | undefined {
        if (!readsSlot(source)) return;
        if (source.includes("return n.time;")) return {
          kind: "clock", use24Hour, showSeconds: false, delimiter: ":", layout: "inline",
          leadingZero: true, prefix: "", suffixBeforeSeconds: "", refreshMs: 60_000,
        };
        if (source.includes("return n.date;")) return { kind: "weekday-month-day", refreshMs: 60_000 };
        if (source.includes("return n.half;") && !use24Hour) return { kind: "meridiem", letterSeparator: "", refreshMs: 60_000 };
      },
      visibility(value: unknown) {
        return isRecord(value) && readsSlot(value.script) && value.script.includes("return n.clock>.001;") ? showClock : value;
      },
      color(value: unknown): RuntimeProperty<[number, number, number]> | undefined {
        if (!hasCue || !isRecord(value) || !readsSlot(value.script)) return;
        const channel = /return n && n\.(field|silk) \? n\.\1 : v;/.exec(value.script)?.[1];
        if (!channel) return;
        const rate = Math.max(0, finite(properties.tempo, 100)) / 100;
        const light = properties.trees === false ? 0 : Math.min(1, Math.max(0, finite(properties.light, 78) / 120));
        const petal = properties.pagepetal !== false && finite(properties.wind, 88) > 0;
        const keyframes: TimelineKeyframe<[number, number, number]>[] = [];
        let start = 0;
        for (const duration of [24, 29, 26]) {
          const story = petal && start === 0;
          const key = (t: number, page: number, easing: "step" | "linear" = "linear") => {
            const cue = Math.min(14, t) / 32 + (story ? 0.5 : 0);
            keyframes.push({ time: (start + t) / (rate || 1), value: [cue, light, channel === "silk" ? page : 0], easing });
          };
          // The blue channel packs distinct states for a flying petal
          // (0.5..1) and a resting one (0.21). Keep transitions discrete.
          key(0, petal && !story ? 0.21 : 0);
          if (story) {
            key(6.839, 0, "step");
            key(6.84, 0.5);
            key(10.189, 1, "step");
            key(10.19, 0.21);
          }
          key(14, petal ? 0.21 : 0, "step");
          start += duration;
        }
        if (!rate) return { kind: "constant", value: keyframes[0].value };
        return { kind: "timeline", defaultValue: keyframes[0].value, tracks: [{ keyframes, duration: start / rate, loop: true, pingPong: false }] };
      },
    };
  }
}

export function parseSceneIr(
  source: unknown,
  manifest?: SceneManifest,
  particlePresets: Record<string, unknown> = {},
  userProperties: Record<string, SceneUserPropertyDefinition> = {},
  options: { desktopParticleBindings?: boolean; standaloneModels?: boolean } = {},
): SceneIR {
  const diagnostics: SceneDiagnostic[] = [];
  let scriptInventory = scanSceneScriptInventory(source);
  const userPropertyValues = Object.fromEntries(Object.entries(userProperties).map(([name, definition]) => [name, definition.value]));
  if (!isRecord(source)) {
    return {
      designSize: [1920, 1080], clearColor: [0, 0, 0, 1], ambientColor: [0, 0, 0],
      particleEnvironment: {
        gravityDirection: { kind: "constant", value: [0, -1, 0] }, gravityStrength: { kind: "constant", value: 0 },
        windEnabled: { kind: "constant", value: false }, windDirection: { kind: "constant", value: [0, 0, 0] }, windStrength: { kind: "constant", value: 0 },
      },
      cameraParallax: {
        enabled: { kind: "constant", value: false }, amount: { kind: "constant", value: 0 },
        delay: { kind: "constant", value: 0 }, mouseInfluence: { kind: "constant", value: 0 },
      },
      cameraShake: {
        enabled: { kind: "constant", value: false }, amplitude: { kind: "constant", value: 0.5 },
        roughness: { kind: "constant", value: 1 }, speed: { kind: "constant", value: 1 },
      },
      nodes: [], lights: [], diagnostics: [{ code: "SceneRootInvalid", severity: "error", message: "Scene root is not an object." }], scriptInventory, userProperties, userPropertyValues,
    };
  }
  if (scriptInventory.summary.total > 0) {
    diagnostics.push({
      code: "SceneScriptInventory",
      severity: "warning",
      message: `已清点 ${scriptInventory.summary.total} 个 SceneScript 绑定：${scriptInventory.summary.translated} 个声明式映射、${scriptInventory.summary.coreCandidates} 个 Core 候选、${scriptInventory.summary.deferred} 个待适配、${scriptInventory.summary.rejected} 个拒绝；脚本源码未执行。`,
    });
  }
  if (scriptInventory.truncated) {
    diagnostics.push({ code: "SceneScriptInventoryTruncated", severity: "warning", message: "SceneScript 清点达到数量或源码总量上限，超出部分已忽略。" });
  }
  const general = isRecord(source.general) ? source.general : {};
  if (general.orthogonalprojection === null && isRecord(source.camera) && finite(general.fov, 0) > 0) {
    diagnostics.push({ code: "ScenePerspectiveCameraUnsupported", severity: "warning",
      message: "场景使用世界坐标及透视相机；当前二维资源图未实现该相机、3D 网格／深度和物理脚本，不能以默认正交画幅还原。" });
  }
  const projection = isRecord(general.orthogonalprojection) ? general.orthogonalprojection : {};
  const designSize: [number, number] = [
    Math.max(1, finite(projection.width, 1920)),
    Math.max(1, finite(projection.height, 1080)),
  ];
  const perspectiveNear = Math.max(0.001, finite(general.nearz, 0.01));
  const particleFov = Math.min(170, Math.max(5, finite(general.perspectiveoverridefov, finite(general.fov, 50))));
  const particlePerspective = {
    fov: particleFov,
    near: perspectiveNear, far: Math.max(perspectiveNear + 1, finite(general.farz, 10000)),
    // At z=0 the perspective and orthographic design planes coincide.
    distance: designSize[1] / (2 * Math.tan(particleFov * Math.PI / 360)),
  };
  const clear = evaluateProperty(runtimeProperty(general.clearcolor, [0, 0, 0], vec3), 0, userPropertyValues);
  const clearColor: [number, number, number, number] = [clear[0], clear[1], clear[2], general.clearenabled === false ? 0 : 1];
  // Wallpaper Engine's genericimage lighting shaders multiply this value into
  // the albedo as ambient illumination. It is semantically unrelated to the
  // framebuffer clear colour, even when both happen to use the same triplet.
  const ambientColor = evaluateProperty(runtimeProperty(general.ambientcolor, [0, 0, 0], vec3), 0, userPropertyValues);
  const particleEnvironment: SceneParticleEnvironmentIR = {
    gravityDirection: runtimeProperty(general.gravitydirection, [0, -1, 0], vec3),
    gravityStrength: runtimeProperty(general.gravitystrength, 0, (value, fallback) => Math.max(-10_000, Math.min(10_000, finite(value, fallback)))),
    windEnabled: runtimeProperty(general.windenabled, false, (value, fallback) => typeof value === "boolean" ? value : fallback),
    windDirection: runtimeProperty(general.winddirection, [0, 0, 0], vec3),
    windStrength: runtimeProperty(general.windstrength, 0, (value, fallback) => Math.max(-10_000, Math.min(10_000, finite(value, fallback)))),
  };
  const cameraParallax: SceneCameraParallaxIR = {
    enabled: runtimeProperty(general.cameraparallax, false, (value, fallback) => typeof value === "boolean" ? value : fallback),
    amount: runtimeProperty(general.cameraparallaxamount, 0, finite),
    delay: runtimeProperty(general.cameraparallaxdelay, 0, finite),
    mouseInfluence: runtimeProperty(general.cameraparallaxmouseinfluence, 0, finite),
  };
  const cameraShake: SceneCameraShakeIR = {
    enabled: runtimeProperty(general.camerashake, false, (value, fallback) => typeof value === "boolean" ? value : fallback),
    amplitude: runtimeProperty(general.camerashakeamplitude, 0.5, (value, fallback) => Math.max(0, Math.min(100, finite(value, fallback)))),
    roughness: runtimeProperty(general.camerashakeroughness, 1, (value, fallback) => Math.max(0, Math.min(8, finite(value, fallback)))),
    speed: runtimeProperty(general.camerashakespeed, 1, (value, fallback) => Math.max(-100, Math.min(100, finite(value, fallback)))),
  };
  const dependencyByNode = new Map(manifest?.dependencies.nodes.map((node) => [node.id, node]) ?? []);
  const materialByPath = new Map(manifest?.dependencies.materials.map((material) => [material.path.toLocaleLowerCase(), material]) ?? []);
  const textureAssetByPath = new Map((manifest?.assets ?? []).filter((asset) => asset.texture).map((asset) => [asset.path.toLocaleLowerCase(), asset]));
  const particlePresetByPath = new Map(Object.entries(particlePresets).map(([path, preset]) => [path.replaceAll("\\", "/").toLowerCase(), preset]));
  const rawObjects = Array.isArray(source.objects) ? source.objects : [];
  const sharedLayers = sharedLayerBindings(rawObjects, userPropertyValues);
  const puppetSeeks = sharedPuppetSeeks(rawObjects);
  const lights = rawObjects.flatMap((raw, index) => {
    const object = isRecord(raw) ? raw : {};
    if (nodeType(object) !== "light") return [];
    const light = lightNode(object, index);
    if (light) return [light];
    const id = String(object.id ?? `light-${index}`);
    diagnostics.push({ code: "LightTypeUnsupported", severity: "warning", nodeId: id, message: `光源 ${String(object.light ?? "unknown")} 尚未映射，已保留在源场景但不参与图资源。` });
    return [];
  });
  const referencedParentIds = new Set(rawObjects.flatMap((raw) => {
    const object = isRecord(raw) ? raw : {};
    return object.parent === undefined || object.parent === null ? [] : [String(object.parent)];
  }));
  const nodes = rawObjects.map((raw, index): SceneNodeIR => {
    let object = isRecord(raw) ? raw : {};
    // Some scripted dials create their digits dynamically, with only the
    // decorative frame present in the static layer list.
    const dialScript = isRecord(object.angles) ? object.angles.script : undefined;
    const dial = !object.image && typeof dialScript === "string"
      && dialScript.includes("caption(clockDigits,") && dialScript.includes("dialText")
      && dialScript.includes(".getHours()") && dialScript.includes(".getMinutes()");
    if (dial) {
      object = { ...object, angles: "0 0 0", text: "00:00", size: "510 160", pointsize: 30,
        visible: { user: "dial", value: true }, horizontalalign: "center", verticalalign: "center" };
    }
    // This controller uses an initially hidden layer for each font and cover
    // variant. Compile the layers up front so a track change needs no reload.
    const displayScript = isRecord(object.visible) ? object.visible.script : undefined;
    let mediaCard: ImageNodeIR["mediaCard"];
    let cardText: DynamicTextBindingIR | undefined;
    if (typeof displayScript === "string" && displayScript.includes("const s=shared.mw6;")
      && displayScript.includes("s.a>0")) {
      const label = /s\.(title|artist)\.length/.exec(displayScript)?.[1];
      if (label === "title" || label === "artist") {
        mediaCard = displayScript.includes("!/") ? "latin" : "cjk";
        cardText = { kind: "media-field", field: label, refreshMs: 1_000 };
      } else if (displayScript.includes("s.p>=0")) {
        mediaCard = "progress";
        cardText = { kind: "media-progress", field: displayScript.includes("s.percent") ? "percent" : "time", refreshMs: 1_000 };
      } else if (object.image) {
        mediaCard = displayScript.includes("!s.art") ? "sleeve" : displayScript.includes("s.art") ? "cover" : "face";
      }
      if (mediaCard) object = { ...object, alpha: 1, visible: { user: "show_media", value: true } };
    }
    const visibility = sharedLayers?.visibility(object.visible) ?? object.visible;
    const sourceType = nodeType(object);
    const id = String(object.id ?? object.name ?? `node-${index}`);
    const name = typeof object.name === "string" ? object.name : undefined;
    const parentId = object.parent === undefined || object.parent === null ? undefined : String(object.parent);
    const imageOriginFallback: [number, number, number] = parentId ? [0, 0, 0] : [designSize[0] / 2, designSize[1] / 2, 0];
    if (options.standaloneModels && typeof object.model === "string") {
      const dependency = dependencyByNode.get(id);
      return {
        kind: "model", id, name, parentId, modelPath: object.model,
        materials: (dependency?.materials ?? []).flatMap(path => materialByPath.get(path.toLowerCase()) ?? []),
        visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
        position: runtimeProperty(object.origin ?? object.position, [0, 0, 0], vec3), scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
        rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
        opacity: runtimeProperty(object.alpha, 1, finite), color: runtimeProperty(object.color, [1, 1, 1], vec3),
        brightness: runtimeProperty(object.brightness, 1, finite), zIndex: index,
        perspective: object.perspective === true || !isRecord(general.orthogonalprojection), castShadow: object.castshadow !== false,
      };
    }
    const conflictingProperties = Object.entries(object).slice(0, 128).flatMap(([propertyName, value]) => componentTimelineWithScript(value) ? [propertyName] : []);
    if (conflictingProperties.length > 0) {
      diagnostics.push({
        code: "TimelineScriptCompositionMapped",
        severity: "warning",
        nodeId: id,
        message: `节点 ${name ?? id} 的 ${conflictingProperties.join(", ")} 已保留 Timeline → SceneScript 逐帧组合；脚本未映射或故障时回退到当前 Timeline 帧。`,
      });
    }
    // Lights are scene inputs, not drawable layers. They were collected into
    // SceneIR.lights above so they cannot become a misleading unsupported
    // node or accidentally advance SceneColor.
    if (sourceType === "light") return { kind: "unsupported", id, name, sourceType: "light-input", reason: "Light is represented by SceneIR.lights." };
    if (sourceType === "particle") {
      const presetPath = String(object.particle ?? "").replaceAll("\\", "/");
      const presetSource = particlePresetByPath.get(presetPath.toLowerCase());
      const preset = particlePreset(presetSource);
      if (!preset) {
        const record = isRecord(presetSource) ? presetSource : undefined;
        const modules = (value: unknown) => (Array.isArray(value) ? value : []).filter(isRecord).map((item) => String(item.name ?? "unknown")).join(", ") || "none";
        const reason = record
          ? `renderer=${modules(record.renderer)}, emitter=${modules(record.emitter)}；当前只支持 Sprite／SpriteTrail／RopeTrail 和 SphereRandom／BoxRandom，尚无对应网格或发射器适配。`
          : `未找到或未解析粒子描述 ${presetPath}；不是 GPU shader 编译失败。`;
        diagnostics.push({ code: "ParticlePresetUnsupported", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id}：${reason}` });
        return { kind: "unsupported", id, name, sourceType, reason };
      }
      diagnostics.push({
        code: preset.renderer.kind === "rope-trail" ? "ParticleRopeTrailMapped" : preset.renderer.kind === "sprite-trail" ? "ParticleSpriteTrailMapped" : "ParticlePresetMapped",
        severity: "warning",
        nodeId: id,
        message: `粒子节点 ${name ?? id} 已映射为受限 ${preset.renderer.kind === "rope-trail" ? "RopeTrail" : preset.renderer.kind === "sprite-trail" ? "SpriteTrail" : "Sprite"} 粒子。`,
      });
      if (preset.rendererSource === "engine-default") {
        diagnostics.push({ code: "ParticleDefaultSpriteRendererMapped", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 未声明 renderer，已按 Wallpaper Engine 默认 Sprite 语义映射。` });
      } else if (preset.rendererSource === "controller-only") {
        diagnostics.push({ code: "ParticleControllerOnlyMapped", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 显式省略父级 renderer，仅保留变换和生命周期以驱动子系统。` });
      }
      if (preset.capability.approximatedOperators.length) {
        diagnostics.push({ code: "ParticleOperatorApproximated", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 的算子采用有界近似：${preset.capability.approximatedOperators.join(", ")}。` });
      }
      if (preset.capability.unsupportedModules.length) {
        diagnostics.push({ code: "ParticleModuleUnsupported", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 保留基础系统，但未执行模块：${preset.capability.unsupportedModules.join(", ")}。` });
      }
      const presetRecord = isRecord(presetSource) ? presetSource : {};
      if ((Math.floor(finite(presetRecord.flags, 0)) & 4) !== 0) {
        diagnostics.push({ code: "ParticlePerspectiveProjectionApproximated", severity: "warning", nodeId: id,
          message: `粒子节点 ${name ?? id} 请求透视深度；已启用独立透视投影及 Z 深度；相机按设计平面和垂直视角定位，粒子透明排序与场景深度交互仍未还原。` });
      }
      if (preset.renderer.kind !== "sprite" && namedRecords(presetRecord.operator, "remapvalue").some((item) => String(item.output ?? "").toLowerCase() === "velocity")) {
        diagnostics.push({ code: "ParticleVelocityRemapApproximated", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 的显式速度 Remap 已按有界随机初速度近似。` });
      }
      const materialPath = typeof presetRecord.material === "string" ? presetRecord.material.replaceAll("\\", "/").replace(/^\/+/, "") : undefined;
      const particleMaterial = materialPath ? materialByPath.get(materialPath.toLocaleLowerCase()) : undefined;
      const textureId = particleMaterial?.textures.find((texture) => !texture.slot.startsWith("node:"))?.path;
      const textureAsset = textureId ? textureAssetByPath.get(textureId.toLocaleLowerCase()) : undefined;
      const animationMode = String(presetRecord.animationmode ?? "").toLowerCase();
      const textureWidth = textureAsset?.texture?.width ?? 0;
      const textureHeight = textureAsset?.texture?.height ?? 0;
      const particleSequence = particleSpriteSequence(
        animationMode,
        textureId,
        textureWidth,
        textureHeight,
        textureAsset?.texture?.channelLayout,
        textureAsset?.texture?.alphaGrid,
        textureAsset?.texture?.animation,
        presetRecord.sequencemultiplier,
      );
      const sequence = particleSequence.sequence;
      if (particleSequence.unsafeAtlas) {
        diagnostics.push({
          code: "ParticleSequenceAtlasUnsupported",
          severity: "warning",
          nodeId: id,
          message: `粒子节点 ${name ?? id} 声明 ${animationMode} 图集，但 TEX ${textureWidth}×${textureHeight} 没有可验证的帧网格；已隔离，避免把整张图集绘制为移动方块。`,
        });
        return { kind: "unsupported", id, name, sourceType, reason: "Declared particle frame atlas has no verified grid metadata." };
      }
      if (particleSequence.inferredFromAspect && sequence) {
        diagnostics.push({
          code: "ParticleSequenceGridInferred",
          severity: "warning",
          nodeId: id,
          message: `粒子节点 ${name ?? id} 的 ${animationMode} 图集已按 TEX ${textureWidth}×${textureHeight} 推导为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 帧。`,
        });
      }
      if (particleSequence.inferredAlphaGrid && sequence) {
        diagnostics.push({
          code: "ParticleSequenceAlphaGridMapped",
          severity: "warning",
          nodeId: id,
          message: `粒子节点 ${name ?? id} 的透明 PNG 图集已按解码覆盖度验证为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 帧。`,
        });
      }
      if (particleSequence.inferredStaticAlphaGrid && sequence) {
        diagnostics.push({
          code: "ParticleStaticAlphaGridMapped",
          severity: "warning",
          nodeId: id,
          message: `静态粒子节点 ${name ?? id} 的透明 PNG 图集已按解码覆盖度验证为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 个形状；每个粒子出生时选择一个单元。`,
        });
      }
      if (particleSequence.metadataMapped && sequence) {
        diagnostics.push({
          code: "ParticleTextureAnimationMetadataMapped",
          severity: "warning",
          nodeId: id,
          message: `粒子节点 ${name ?? id} 已按 ${textureAsset?.texture?.animation?.version ?? "TEX"} 元数据映射为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 个已声明形状。`,
        });
      }
      if (particleSequence.inferredImplicitGrid && sequence) {
        diagnostics.push({
          code: "ParticleImplicitR8AtlasMapped",
          severity: "warning",
          nodeId: id,
          message: `粒子节点 ${name ?? id} 的 R8 TEX ${textureWidth}×${textureHeight} 已按已验证的 8×8 静态随机帧 Atlas 映射；每个粒子出生时选择一个雾形。`,
        });
      }
      if (particleSequence.paddedStaticSprite) {
        diagnostics.push({
          code: "ParticlePaddedStaticSpriteMapped",
          severity: "warning",
          nodeId: id,
          message: `粒子节点 ${name ?? id} 的已解码 TEX ${textureWidth}×${textureHeight} 仅含近方形透明 padding，已按单个静态 Sprite 映射。`,
        });
      }
      if (!textureId) diagnostics.push({ code: "ParticleTextureUnresolved", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 未解析到 Sprite TEX，将使用软圆点降级。` });
      const instanceOverride = isRecord(object.instanceoverride) ? object.instanceoverride : {};
      // Capacity and spawn parameters are fixed when building a particle
      // system. Resolve serialized { user, value } sliders before allocation.
      const instanceMultiplier = (raw: unknown) => {
        const property = runtimeProperty(raw, 1, finite);
        return Math.min(100, Math.max(0, evaluateProperty(property, 0, userPropertyValues)));
      };
      const instanceAlphaProperty = runtimeProperty(instanceOverride.alpha, 1,
        (value, fallback) => Math.min(8, Math.max(0, finite(value, fallback))));
      const instanceRateProperty = runtimeProperty(
        instanceOverride.rate,
        1,
        (value, fallback) => Math.min(100, Math.max(0, finite(value, fallback))),
      );
      return {
        kind: "particle",
        id,
        name,
        parentId,
        visible: runtimeProperty(options.desktopParticleBindings && isRecord(object.visible) && typeof object.visible.script === "string" && typeof object.visible.user === "string" && Object.hasOwn(userPropertyValues, object.visible.user)
          ? { ...object.visible, value: userPropertyValues[object.visible.user] } : object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
        position: runtimeProperty(object.position ?? object.origin, vec3(object.origin ?? object.position, parentId ? [0, 0, 0] : [designSize[0] / 2, designSize[1], 0]), vec3),
        scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
        rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
        parallaxDepth: vec2(object.parallaxDepth, [0, 0]),
        zIndex: index,
        presetPath,
        textureId,
        fallbackShape: particleFallbackShape(textureId, preset),
        blendMode: particleMaterial?.blendMode === "additive" ? "additive" : particleMaterial?.blendMode === "translucent" ? "translucent" : "normal",
        spawnMode: "independent",
        instanceOverride: {
          alpha: evaluateProperty(instanceAlphaProperty, 0, userPropertyValues),
          ...(instanceAlphaProperty.kind !== "constant" ? { alphaProperty: instanceAlphaProperty } : {}),
          color: boundedVec3(instanceOverride.colorn ?? instanceOverride.color, [1, 1, 1], 8),
          ...(instanceOverride.colorn != null ? { replaceColor: true } : {}),
          ...(options.desktopParticleBindings ? { colorProperty: runtimeProperty(instanceOverride.colorn ?? instanceOverride.color, [1, 1, 1] as [number, number, number], (value, fallback) => boundedVec3(value, fallback, 8)) } : {}),
          count: instanceMultiplier(instanceOverride.count),
          size: instanceMultiplier(instanceOverride.size),
          lifetime: instanceMultiplier(instanceOverride.lifetime),
          rate: evaluateProperty(instanceRateProperty, 0, userPropertyValues),
          ...(instanceRateProperty.kind !== "constant" ? { rateProperty: instanceRateProperty } : {}),
          speed: instanceMultiplier(instanceOverride.speed),
        },
        sequence,
        sequenceMultiplier: Math.min(100, Math.max(0, finite(presetRecord.sequencemultiplier, 1))),
        frameBlending: presetRecord.noframeblending !== true,
        material: particleMaterialInterface(particleMaterial, textureAssetByPath),
        preset,
      };
    }
    if (sourceType === "text") {
      const textSource = isRecord(object.text) ? object.text : { value: typeof object.text === "string" ? object.text : "" };
      const size = vec2(isRecord(object.size) ? object.size.value : object.size, [512, 128]);
      const origin = vec3(isRecord(object.origin) ? object.origin.value : object.origin ?? object.position, imageOriginFallback);
      const padding = vec2(object.padding, [finite(object.padding, 0), finite(object.padding, 0)]);
      const spacing = vec2(object.spacing, [0, 0]);
      const horizontalAlign = String(object.horizontalalign ?? "left").toLowerCase();
      const verticalAlign = String(object.verticalalign ?? "center").toLowerCase();
      const anchor = String(object.anchor ?? "none").toLowerCase();
      const scripted = typeof textSource.script === "string";
      const sharedText: DynamicTextBindingIR | undefined = dial ? {
        kind: "clock", use24Hour: true, showSeconds: false, delimiter: ":", layout: "inline",
        leadingZero: true, prefix: "", suffixBeforeSeconds: "", refreshMs: 60_000,
      } : cardText ?? sharedLayers?.text(textSource.script);
      const dynamicBinding = sharedText ?? recognizeDynamicTextBinding(textSource.script, textSource.scriptproperties, userPropertyValues);
      const pointSize = Math.min(512, Math.max(1, evaluateProperty(
        runtimeProperty(object.pointsize, 32, (value, fallback) => finite(value, fallback)),
        0,
        userPropertyValues,
      )));
      // These scripts serialize the bounds of a placeholder, not the live
      // text. The mesh anchor keeps the authored left or right edge fixed.
      if (cardText || dynamicBinding?.kind === "month-day-weekday"
        || (dynamicBinding?.kind === "clock" && String(textSource.script).includes("cachedMinute"))) {
        const em = pointSize * 300 / 72;
        const columns = dynamicBinding?.kind === "month-day-weekday" ? 12 : 3;
        size[0] = Math.max(size[0], Math.ceil(cardText ? finite(object.maxwidth, em * 6) : em * columns + padding[0] * 2));
        size[1] = Math.max(size[1], Math.ceil(em * 1.35 + padding[1] * 2));
      }
      // Empty AM/PM layers are exported at 2x2 in 24-hour mode. Allocate
      // space for both glyphs when the user switches to a 12-hour clock.
      if (sharedText?.kind === "meridiem" && size[0] <= 2 && size[1] <= 2) {
        const em = pointSize * 300 / 72;
        size[0] = Math.ceil(2 * em + Math.max(0, spacing[0]));
        size[1] = Math.ceil(1.2 * em);
      }
      diagnostics.push({
        code: dynamicBinding ? "TextDynamicBindingMapped" : scripted ? "TextScriptStaticFallback" : "TextRasterMapped",
        severity: "warning",
        nodeId: id,
        message: dynamicBinding
          ? `文本节点 ${name ?? id} 已映射为受限 ${dynamicBinding.kind} 动态绑定；原 SceneScript 未执行。`
          : scripted
          ? `文本节点 ${name ?? id} 已使用静态值栅格化；SceneScript 保持隔离。`
          : `文本节点 ${name ?? id} 已映射为安全栅格文本。`,
      });
      return {
        kind: "image",
        id,
        name,
        parentId,
        puppetAttachment: typeof object.attachment === "string" && object.attachment.trim().length > 0
          ? object.attachment.trim()
          : undefined,
        visible: runtimeProperty(visibility, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
        position: runtimeProperty(object.position ?? object.origin, origin, vec3),
        scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
        rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
        parallaxDepth: vec2(object.parallaxDepth, [0, 0]),
        opacity: runtimeProperty(object.alpha ?? object.opacity, 1, (value, fallback) => finite(value, fallback)),
        color: runtimeProperty(object.color, [1, 1, 1], vec3),
        brightness: runtimeProperty(object.brightness, 1, (value, fallback) => finite(value, fallback)),
        size: [Math.max(1, size[0]), Math.max(1, size[1])],
        zIndex: index,
        textureId: `runtime-text:${id}`,
        ...(mediaCard ? { mediaCard } : {}),
        blendMode: "translucent",
        colorBlendMode: Math.max(0, Math.floor(finite(object.colorBlendMode, 0))),
        fitMode: "stretch",
        compatibility: scripted ? "supported-with-effect-fallback" : "fully-supported",
        effects: builtinEffects(object, id, diagnostics),
        rasterText: {
          value: String(textSource.value ?? ""),
          valueProperty: runtimeProperty(sharedText ? textSource.value : textSource, String(textSource.value ?? ""), (value, fallback) => typeof value === "string" ? value : fallback),
          fontPath: typeof object.font === "string" ? object.font.replaceAll("\\", "/").replace(/^\/+/, "") : undefined,
          pointSize,
          padding: [Math.max(0, padding[0]), Math.max(0, padding[1])],
          spacing: [Math.max(-256, Math.min(256, spacing[0])), Math.max(-256, Math.min(256, spacing[1]))],
          horizontalAlign: horizontalAlign === "right" ? "right" : horizontalAlign === "center" ? "center" : "left",
          verticalAlign: verticalAlign === "top" ? "top" : verticalAlign === "bottom" ? "bottom" : "center",
          ...(object.limitwidth === true ? {
            limitWidth: true,
            maxWidth: Math.max(1, finite(object.maxwidth, size[0])),
          } : {}),
          ...(object.limitrows === true ? {
            limitRows: true,
            maxRows: Math.max(1, Math.min(256, Math.floor(finite(object.maxrows, 1)))),
            ellipsis: object.limituseellipsis === true,
          } : {}),
          anchor: anchor === "topleft" ? "topleft" : "none",
          scripted,
          dynamicBinding,
        },
      };
    }
    if (sourceType === "audio") {
      const rawSounds = Array.isArray(object.sound) ? object.sound : [object.sound];
      const sourcePaths = rawSounds.flatMap((value) => {
        if (typeof value !== "string") return [];
        const normalized = value.replaceAll("\\", "/").replace(/^\/+/, "");
        if (!normalized || normalized.includes("..") || !/\.(?:mp3|ogg|wav|m4a|aac|flac)$/i.test(normalized)) return [];
        return [normalized];
      }).slice(0, 8);
      if (sourcePaths.length === 0) {
        diagnostics.push({ code: "AudioLayerResourceMissing", severity: "warning", nodeId: id, message: `音频节点 ${name ?? id} 没有可安全解析的资源，已隔离。` });
        return { kind: "unsupported", id, name, sourceType, reason: "Audio layer has no safe resource path." };
      }
      diagnostics.push({ code: "AudioLayerMapped", severity: "warning", nodeId: id, message: `音频节点 ${name ?? id} 已映射为用户手势触发的独立 Scene 音效；不会进入音乐频谱采样。` });
      return {
        kind: "audio",
        id,
        name,
        sourcePaths,
        volume: Math.min(1, Math.max(0, finite(object.volume, 1))),
        startSilent: object.startsilent !== false,
        loop: String(object.playbackmode ?? "single").toLowerCase() === "loop",
      };
    }
    // Wallpaper Engine allows a visual layer to parent other layers. Treating
    // every referenced parent as a transform-only group drops the parent's own
    // image (notably the body layer in character-sheet scenes).
    // Direct radial Light Shafts are generated by their shader, with no
    // raster/model input. Admit only the single-pass, color-only interface.
    const dependency = dependencyByNode.get(id);
    if (sourceType === "unknown" && object.shape === "quad" && object.size === undefined
      && parentId === undefined && !referencedParentIds.has(id) && dependency?.effects?.length === 1) {
      const [instance] = dependency.effects;
      const [override] = instance.passes;
      const definition = manifest?.dependencies.effects?.find((effect) => effect.path === instance.file);
      const authored = definition?.passes[0];
      const material = authored?.material ? materialByPath.get(authored.material.toLowerCase()) : undefined;
      const materialPass = material?.passes?.[0];
      const vertex = "shaders/effects/lightshafts.vert";
      const fragment = "shaders/effects/lightshafts.frag";
      const points = ["point0", "point1", "point2", "point3"]
        .map((name) => vec2(override?.constants[name], [NaN, NaN]));
      const origin = vec3(object.origin, [0, 0, 0]);
      const angles = vec3(object.angles, [0, 0, 0]);
      if (instance.visible === true && instance.passes.length === 1
        && points.every((point) => point.every(Number.isFinite))
        && typeof object.origin === "string" && (object.angles === undefined || typeof object.angles === "string")
        && angles[0] === 0 && angles[1] === 0 && object.scale === undefined
        && (override.visible == null || override.visible === true)
        && override.combos.DIRECTDRAW === 1 && override.combos.RAYMODE === 1
        && Object.entries(override.combos).every(([key, value]) => key === "DIRECTDRAW" || key === "RAYMODE" || value === 0)
        && !override.textures.length && !override.userTextures.length
        && definition?.passes.length === 1 && !definition.framebuffers.length
        && authored && !authored.command && !authored.source && !authored.target && !authored.compose && !authored.binds.length
        && material?.passes?.length === 1 && materialPass?.shader === "effects/lightshafts"
        && materialPass.blendMode === "normal" && !materialPass.textures.length
        && !materialPass.input && !materialPass.target && !materialPass.clear && !Object.keys(materialPass.combos).length
        && [vertex, fragment].every((path) => material.shaders.some((stage) => stage.source === "package" && stage.path === path))
        && textureAssetByPath.has("materials/util/noise.tex")) {
        return {
          kind: "scene-composite", id, name, capture: "project", copyBackground: false,
          directLightShaft: { constants: { ...materialPass.constants, ...override.constants }, points, shaderPaths: { vertex, fragment } },
          visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
          position: runtimeProperty(origin, origin, vec3),
          scale: runtimeProperty([1, 1, 1], [1, 1, 1], vec3),
          rotation: runtimeProperty(angles, angles, vec3),
          opacity: runtimeProperty(1, 1, finite),
          color: runtimeProperty([1, 1, 1], [1, 1, 1], vec3),
          brightness: runtimeProperty(1, 1, finite),
          size: designSize, zIndex: index, blendMode: "normal", effects: [],
        };
      }
    }
    if (referencedParentIds.has(id) && sourceType !== "image") {
      diagnostics.push({ code: "TransformGroupMapped", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 已映射为安全变换组。` });
      return {
        kind: "group",
        id,
        name,
        parentId,
        puppetAttachment: typeof object.attachment === "string" && object.attachment.trim().length > 0
          ? object.attachment.trim()
          : undefined,
        visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
        position: runtimeProperty(object.position ?? object.origin, vec3(object.origin ?? object.position, [0, 0, 0]), vec3),
        scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
        rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
        parallaxDepth: vec2(object.parallaxDepth, [0, 0]),
        zIndex: index,
      };
    }
    // Some Workshop scenes use an otherwise empty `solid` object solely as a
    // SceneScript host for shared audio/media state. It has no model, material
    // or drawable extent, so treating it as an unsupported visual node creates
    // a false missing-layer warning. Script inventory/runtime still sees the
    // property script independently; this node deliberately contributes no
    // render resource.
    const visibleSource = isRecord(object.visible) ? object.visible : undefined;
    if (sourceType === "unknown"
      && object.solid === true
      && object.image === undefined
      && object.size === undefined
      && typeof visibleSource?.script === "string") {
      return { kind: "unsupported", id, name, sourceType: "script-host", reason: "Non-visual SceneScript host; handled by the script runtime." };
    }
    if (sourceType !== "image") {
      diagnostics.push({ code: "NodeTypeUnsupported", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 的 ${sourceType} 类型不在 Static Runtime 范围内。` });
      return { kind: "unsupported", id, name, sourceType, reason: "Static runtime only accepts image nodes." };
    }
    const virtualModel = dependency?.model;
    if (virtualModel?.kind === "solid-layer" || virtualModel?.kind === "scene-composite" || virtualModel?.kind === "project-composite") {
      const fullscreen = virtualModel.fullscreen || virtualModel.kind === "project-composite";
      const authoredOrigin = vec3(isRecord(object.origin) ? object.origin.value : object.origin ?? object.position, imageOriginFallback);
      const authoredSize = vec2(isRecord(object.size) ? object.size.value : object.size, [virtualModel.width ?? designSize[0], virtualModel.height ?? designSize[1]]);
      const size: [number, number] = fullscreen
        ? [designSize[0], designSize[1]]
        : [Math.max(1, authoredSize[0]), Math.max(1, authoredSize[1])];
      const position = fullscreen
        ? runtimeProperty([designSize[0] / 2, designSize[1] / 2, 0], [designSize[0] / 2, designSize[1] / 2, 0], vec3)
        : runtimeProperty(object.position ?? object.origin, authoredOrigin, vec3);
      const colorBlendMode = object.colorBlendMode === undefined
        ? 0
        : Math.max(0, Math.floor(finite(object.colorBlendMode, 0)));
      const common = {
        id,
        name,
        parentId,
        visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
        position,
        parallaxDepth: fullscreen ? [0, 0] as [number, number] : vec2(object.parallaxDepth, [0, 0]),
        scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
        rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
        opacity: runtimeProperty(object.alpha ?? object.opacity, 1, (value, fallback) => finite(value, fallback)),
        color: runtimeProperty(object.color, [1, 1, 1], vec3),
        brightness: runtimeProperty(object.brightness, 1, (value, fallback) => finite(value, fallback)),
        size,
        zIndex: index,
        blendMode: "normal" as const,
        colorBlendMode,
        effects: builtinEffects(object, id, diagnostics),
      };
      if (virtualModel.kind === "solid-layer") {
        if (object.angles == null && object.rotation == null) {
          common.rotation = sharedColorAngles(object.visible, userPropertyValues) ?? common.rotation;
        }
        diagnostics.push({
          code: "SolidLayerMapped",
          severity: "warning",
          nodeId: id,
          message: `节点 ${name ?? id} 已映射为无纹理常量颜色层。`,
        });
        return { kind: "solid-layer", ...common };
      }
      diagnostics.push({
        code: virtualModel.kind === "project-composite" ? "ProjectCompositeMapped" : "SceneCompositeMapped",
        severity: "warning",
        nodeId: id,
        message: `节点 ${name ?? id} 已映射为读取既有 SceneColor 的${virtualModel.kind === "project-composite" ? "全项目" : "局部"}合成层。`,
      });
      return {
        kind: "scene-composite",
        capture: virtualModel.kind === "project-composite" ? "project" : "region",
        copyBackground: object.copybackground !== false && object.copybackground !== "false",
        ...common,
      };
    }
    const baseMaterialPath = dependency?.materials.find((path) => !isEffectMaterialPath(path));
    const baseMaterial = baseMaterialPath ? materialByPath.get(baseMaterialPath.toLocaleLowerCase()) : undefined;
    const textureId = baseTexturePath(baseMaterial);
    if (!textureId) {
      diagnostics.push({ code: "NodeTextureUnresolved", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 无法解析基础纹理，已隔离。` });
      return { kind: "unsupported", id, name, sourceType, reason: "Base texture could not be resolved." };
    }
    const baseTextureAsset = textureAssetByPath.get(textureId.toLocaleLowerCase());
    const baseTexture = baseTextureAsset?.texture;
    // Only real MDL-backed Puppet nodes may preserve the verified three-sampler
    // genericimage2 lighting base. A plane using the same material would expose
    // its albedo atlas rather than its authored mesh geometry.
    const isPuppetMesh = typeof dependency?.puppetPath === "string" && dependency.puppetPath.length > 0;
    const maskAsset = baseMaterial?.passes?.[0]?.textures[1];
    const emissiveBase = options.standaloneModels && !isPuppetMesh && finite(object.colorBlendMode, 0) === 31
      && !dependency?.effects?.length && (!Array.isArray(object.effects) || object.effects.length === 0)
      && maskAsset && textureAssetByPath.get(maskAsset.path.toLowerCase())?.texture?.channelLayout === "rgba"
      ? genericImage4EmissiveBase(baseMaterial, general.hdr === true) : undefined;
    const directImageMaterial = dependency?.materials.length === 1 && !dependency.effects?.length
      && (!Array.isArray(object.effects) || !object.effects.length) && !finite(object.colorBlendMode, 0)
      && isDirectImageMaterial(baseMaterial)
      && baseMaterial?.passes?.[0]?.textures.every(t => {
        const texture = textureAssetByPath.get(t.path.toLowerCase())?.texture;
        return texture?.channelLayout === "rgba" && texture.colorSpace === "srgb" && texture.embeddedMime !== "video/mp4";
      });
    const baseRasterFailure = directImageMaterial ? undefined : directRasterFailure(
      baseMaterial,
      baseTexture,
      Boolean(baseTextureAsset?.debugPreviews?.some((path) => /(?:display\.png|embedded\.(?:png|jpe?g|gif))$/i.test(path))),
      isPuppetMesh,
      emissiveBase !== undefined,
    );
    const mappedBuiltinEffects = builtinEffects(object, id, diagnostics);
    if (baseMaterial?.passes?.some((pass) => isUnlitGenericLightingReflectionPreview(pass))) {
      diagnostics.push({
        code: "UnlitGenericLightingReflectionBasePreview",
        severity: "warning",
        nodeId: id,
        message: `节点 ${name ?? id} 保留单纹理 genericimage4 基础层，并以无光照预览替代未实现的 LIGHTING/REFLECTION 组合。`,
      });
    }
    if (baseMaterial?.passes?.some((pass) => isVerifiedGenericImage2Version2Base(pass))) {
      diagnostics.push({
        code: "GenericImage2Version2BaseMapped",
        severity: "warning",
        nodeId: id,
        message: `节点 ${name ?? id} 的单纹理 genericimage2 VERSION=2 已映射为标准 BaseTexture Pass。`,
      });
    }
    if (isPuppetMesh && baseMaterial?.passes?.some((pass) => isVerifiedGenericImage2Version2PuppetLightingBase(pass))) {
      diagnostics.push({
        code: "PuppetGenericImage2LightingBaseMapped",
        severity: "warning",
        nodeId: id,
        message: `节点 ${name ?? id} 的 genericimage2 VERSION=2/LIGHTING=1 三采样基础材质已保留 Puppet 网格与声明的辅助纹理 ABI；实际光照着色须由原生 shader 反射另行证实。`,
      });
    }
    // A Puppet's base pass is geometry-addressed by MDL UVs, so a verified
    // single RGBA generic base material remains safe to render even when a
    // later, optional effect material has no adapter yet. This does not expose
    // an arbitrary sampler: the same directRasterFailure gate still validates
    // the base pass, and every later material remains represented as an
    // unsupported pass in the graph/inspector. Non-Puppet image nodes retain
    // the stricter all-required-material gate because their raw atlas can be a
    // full-screen data texture rather than an independently bounded mesh.
    // Manifest extractors use `null` for ordinary image nodes with no MDL.
    // Treating that value as a Puppet identity accidentally permitted their
    // pre-effect atlas through the Puppet-only exception.
    const preserveVerifiedPuppetBase = isPuppetMesh && baseRasterFailure === undefined;
    const requiredShaderFailure = directImageMaterial ? undefined : requiredNodeShaderFailure(dependency, materialByPath, manifest?.dependencies.effects, mappedBuiltinEffects);
    const rasterFailure = (preserveVerifiedPuppetBase ? undefined : requiredShaderFailure)
      ?? baseRasterFailure;
    if (rasterFailure) {
      diagnostics.push({
        code: "NodeMaterialGraphRequired",
        severity: "warning",
        nodeId: id,
        message: `节点 ${name ?? id} 未将 ${textureId} 直接绘制为基础图层：${rasterFailure}。`,
      });
      return { kind: "unsupported", id, name, sourceType, reason: rasterFailure };
    }
    if (preserveVerifiedPuppetBase && requiredShaderFailure) {
      diagnostics.push({ code: "PuppetOptionalEffectPassIsolated", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 保留已验证的 Puppet 基础材质；后续自定义效果 Pass 已单独隔离。` });
    }
    const origin = vec3(isRecord(object.origin) ? object.origin.value : object.origin ?? object.position, imageOriginFallback);
    const size = vec2(isRecord(object.size) ? object.size.value : object.size, designSize).map((value) => Math.max(1, value)) as [number, number];
    let sequence = spriteSequence(object);
    let puppetSequence: SpriteSequenceIR | undefined;
    // A Puppet's MDL mesh owns the geometry/UV addressing, while a
    // SPRITESHEET texture transform selects the current TEXS cell.  Keeping
    // only the first half makes every mesh triangle sample the full atlas.
    if (dependency?.puppetPath && sequence) {
      puppetSequence = sequence;
      diagnostics.push({
        code: "PuppetSpriteSequenceMapped",
        severity: "warning",
        nodeId: id,
        message: `节点 ${name ?? id} 同时声明 Puppet 与帧序列；已保留 Puppet 网格，并将帧序列映射为图集纹理变换。`,
      });
      sequence = undefined;
    }
    if (dependency?.puppetPath && !puppetSequence && baseMaterial?.spriteSheet) {
      const texture = baseTexture;
      if (texture?.animationDiagnostic) {
        diagnostics.push({
          code: "PuppetSpriteSheetMetadataInvalid",
          severity: "warning",
          nodeId: id,
          message: `Puppet 节点 ${name ?? id} 的 TEXS 元数据已隔离：${texture.animationDiagnostic}`,
        });
      }
      if (texture?.animation) puppetSequence = textureAnimationSequence(id, name, texture, diagnostics);
      if (!puppetSequence) diagnostics.push({
        code: "PuppetSpriteSheetFrameUnavailable",
        severity: "warning",
        nodeId: id,
        message: `Puppet 节点 ${name ?? id} 声明了 SPRITESHEET，但没有可验证的 TEXS 帧数据；保持静态图集采样。`,
      });
    }
    if (!dependency?.puppetPath && !sequence && baseMaterial?.spriteSheet) {
      const texture = baseTexture;
      if (texture?.animationDiagnostic) {
        diagnostics.push({
          code: "SpriteSheetMetadataInvalid",
          severity: "warning",
          nodeId: id,
          message: `节点 ${name ?? id} 的 TEXS 元数据已隔离：${texture.animationDiagnostic}`,
        });
      }
      sequence = texture
        ? texture.animation
          ? textureAnimationSequence(id, name, texture, diagnostics)
          : inferredMaterialSpriteSequence(id, name, size, texture.width, texture.height, diagnostics)
        : undefined;
      if (!sequence) {
        return { kind: "unsupported", id, name, sourceType, reason: "SpriteSheet grid could not be inferred safely." };
      }
    }
    const parsedPuppetLayers = puppetAnimationLayers(object.animationlayers, puppetSeeks);
    if (dependency?.compatibility === "unsupported") {
      diagnostics.push({ code: "NodeCompositionBaseFallback", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 的 Composition/全屏 Shader 已隔离，改为渲染高清基础纹理。` });
    }
    const blend = baseMaterial?.blendMode ?? "normal";
    const colorBlendMode = object.colorBlendMode === undefined
      ? 0
      : Math.max(0, Math.floor(finite(object.colorBlendMode, 0)));
    // `colorBlendMode` is a shader-level SceneColor operation implemented by
    // effectpassthrough. It must never replace the material's low-level blend
    // factors: doing so loses the previous-frame input and changes alpha
    // semantics. The graph compiler/executor owns that independent pass.
    const blendMode = blend === "additive"
      ? "additive"
      : blend === "translucent"
        ? "translucent"
        : "normal";
    const declaredCompatibility = dependency?.compatibility;
    const compatibility = declaredCompatibility === "unsupported" || declaredCompatibility === "base-layer-only"
      ? "base-layer-only"
      : declaredCompatibility === "supported-with-effect-fallback"
        ? "supported-with-effect-fallback"
        : "fully-supported";
    const hasAuthoredEffects = (dependency?.effects?.length ?? 0) > 0;
    if (compatibility !== "fully-supported" && (hasAuthoredEffects || declaredCompatibility === "unsupported")) {
      diagnostics.push({ code: "NodeEffectFallback", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 将仅渲染基础图片层。` });
    }
    const fit = String(object.fit ?? object.fillmode ?? "stretch").toLowerCase();
    const alignmentValue = String(object.alignment ?? "center").toLowerCase();
    const alignment = ([
      "center", "left", "right", "top", "bottom",
      "topleft", "topright", "bottomleft", "bottomright",
    ] as const).find((candidate) => candidate === alignmentValue) ?? "center";
    const audioBarInstances = recognizeAudioBarInstances(object.visible);
    if (audioBarInstances) diagnostics.push({
      code: "SceneScriptAudioBarInstancesMapped",
      severity: "warning",
      nodeId: id,
      message: `节点 ${name ?? id} 的 ${audioBarInstances.count} 路动态建层音频条已映射为有界 GPU 实例；脚本源码未执行。`,
    });
    return {
      kind: "image",
      id,
      name,
      parentId,
      visible: runtimeProperty(visibility, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
      position: runtimeProperty(object.position ?? object.origin, origin, vec3),
      scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
      rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
      parallaxDepth: vec2(object.parallaxDepth, [0, 0]),
      opacity: runtimeProperty(object.alpha ?? object.opacity, 1, (value, fallback) => finite(value, fallback)),
      color: (directImageMaterial && sharedLayers?.color(object.color)) || runtimeProperty(object.color, [1, 1, 1], vec3),
      brightness: runtimeProperty(object.brightness, 1, (value, fallback) => finite(value, fallback)),
      size,
      alignment,
      audioBarInstances,
      ...(mediaCard ? { mediaCard } : {}),
      zIndex: index,
      textureId,
      blendMode,
      colorBlendMode,
      ...(emissiveBase ? { emissiveBase } : {}),
      ...(directImageMaterial ? { directImageMaterial } : {}),
      fitMode: fit === "cover" ? "cover" : fit === "contain" ? "contain" : "stretch",
      compatibility,
      effects: mappedBuiltinEffects,
      sequence,
      puppetSequence,
      puppetPath: dependency?.puppetPath,
      puppetAttachment: typeof object.attachment === "string" && object.attachment.length > 0 ? object.attachment : undefined,
      modelCropOffset: dependency?.cropOffset,
      modelAutosize: dependency?.model?.autosize === true,
      puppetCropOffset: dependency?.puppetPath ? dependency.cropOffset : undefined,
      puppetAnimationLayers: parsedPuppetLayers,
    };
  });
  const expandedNodes = nodes.flatMap((node, index): SceneNodeIR[] => {
    if (node.kind !== "unsupported") return [node];
    if (node.sourceType === "light-input") return [];
    const raw = rawObjects[index];
    if (isRecord(raw) && isRecord(raw.angles) && typeof raw.angles.script === "string") {
      const layers = embeddedSpineLayers(raw.angles.script, node.id, vec3(raw.origin, [0, 0, 0]), index, textureAssetByPath);
      if (layers.length) {
        const warning = diagnostics.find(d => d.nodeId === node.id && d.code === "NodeTypeUnsupported");
        if (warning) {
          warning.code = "EmbeddedSpineMapped";
          warning.message = "已读取脚本内嵌的骨骼、图集和动作数据。未执行自定义交互和物理约束。";
        }
        return layers;
      }
    }
    return [node];
  });
  if (manifest?.source?.projectId === "3849018998") applyBlackholeIntro(expandedNodes, userPropertyValues);
  const maximumParticleChildDepth = 4;
  // Large authored emitters (Matrix columns are a common example) can use 32
  // static children plus one trail child per column, then duplicate that root
  // for the opposite half of the canvas. Keep the hierarchy bounded, but do
  // not truncate the second half before the runtime's global instance budget
  // gets a chance to scale all systems proportionally.
  const maximumParticleChildSystems = 128;
  let particleChildSystems = 0;
  let particleChildLimitReported = false;
  const appendParticleChildren = (parent: ParticleNodeIR, presetRecord: JsonRecord, depth: number, ancestry: ReadonlySet<string>) => {
    const children = Array.isArray(presetRecord.children) ? presetRecord.children.filter(isRecord) : [];
    if (children.length === 0) return;
    if (depth > maximumParticleChildDepth) {
      diagnostics.push({ code: "ParticleChildDepthLimit", severity: "warning", nodeId: parent.id, message: `粒子节点 ${parent.name ?? parent.id} 的子系统超过 ${maximumParticleChildDepth} 层，剩余层级已忽略。` });
      return;
    }
    children.forEach((childRecord, childIndex) => {
      if (particleChildSystems >= maximumParticleChildSystems) {
        if (!particleChildLimitReported) {
          diagnostics.push({ code: "ParticleChildSystemLimit", severity: "warning", nodeId: parent.id, message: `粒子子系统达到全场 ${maximumParticleChildSystems} 个上限，超出部分已忽略。` });
          particleChildLimitReported = true;
        }
        return;
      }
      const childPath = typeof childRecord.name === "string" ? childRecord.name.replaceAll("\\", "/").replace(/^\/+/, "") : "";
      const relation = String(childRecord.type ?? "static").toLowerCase();
      if (!childPath || (relation !== "static" && relation !== "eventfollow" && relation !== "eventspawn" && relation !== "eventdeath")) {
        diagnostics.push({ code: "ParticleChildRelationUnsupported", severity: "warning", nodeId: parent.id, message: `粒子节点 ${parent.name ?? parent.id} 包含无法安全映射的子系统关系 ${relation || "unknown"}。` });
        return;
      }
      const normalizedPath = childPath.toLowerCase();
      if (ancestry.has(normalizedPath)) {
        diagnostics.push({ code: "ParticleChildCycle", severity: "warning", nodeId: parent.id, message: `粒子子系统 ${childPath} 形成循环引用，已停止展开。` });
        return;
      }
      const childPresetSource = particlePresetByPath.get(normalizedPath);
      const childPresetRecord = isRecord(childPresetSource) ? childPresetSource : undefined;
      const childPreset = particlePreset(childPresetRecord);
      if (!childPresetRecord || !childPreset) {
        diagnostics.push({ code: "ParticleChildPresetUnsupported", severity: "warning", nodeId: parent.id, message: `粒子子系统 ${childPath} 缺失或不属于受限 Sprite/SpriteTrail 适配范围。` });
        return;
      }
      const materialPath = typeof childPresetRecord.material === "string" ? childPresetRecord.material.replaceAll("\\", "/").replace(/^\/+/, "") : undefined;
      const particleMaterial = materialPath ? materialByPath.get(materialPath.toLocaleLowerCase()) : undefined;
      const textureId = particleMaterial?.textures.find((texture) => !texture.slot.startsWith("node:"))?.path;
      const textureAsset = textureId ? textureAssetByPath.get(textureId.toLocaleLowerCase()) : undefined;
      const animationMode = String(childPresetRecord.animationmode ?? "").toLowerCase();
      const textureWidth = textureAsset?.texture?.width ?? 0;
      const textureHeight = textureAsset?.texture?.height ?? 0;
      const particleSequence = particleSpriteSequence(
        animationMode,
        textureId,
        textureWidth,
        textureHeight,
        textureAsset?.texture?.channelLayout,
        textureAsset?.texture?.alphaGrid,
        textureAsset?.texture?.animation,
        childPresetRecord.sequencemultiplier,
      );
      const sequence = particleSequence.sequence;
      const childId = `${parent.id}:particle-child:${depth}:${childIndex}`;
      const childName = childPath.split("/").at(-1)?.replace(/\.json$/i, "") ?? childId;
      if (particleSequence.unsafeAtlas) {
        diagnostics.push({
          code: "ParticleSequenceAtlasUnsupported",
          severity: "warning",
          nodeId: childId,
          message: `粒子子系统 ${childPath} 声明 ${animationMode} 图集，但 TEX ${textureWidth}×${textureHeight} 没有可验证的帧网格；已隔离，避免把整张图集绘制为移动方块。`,
        });
        return;
      }
      if (particleSequence.inferredFromAspect && sequence) {
        diagnostics.push({
          code: "ParticleSequenceGridInferred",
          severity: "warning",
          nodeId: childId,
          message: `粒子子系统 ${childPath} 的 ${animationMode} 图集已按 TEX ${textureWidth}×${textureHeight} 推导为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 帧。`,
        });
      }
      if (particleSequence.inferredAlphaGrid && sequence) {
        diagnostics.push({
          code: "ParticleSequenceAlphaGridMapped",
          severity: "warning",
          nodeId: childId,
          message: `粒子子系统 ${childPath} 的透明 PNG 图集已按解码覆盖度验证为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 帧。`,
        });
      }
      if (particleSequence.inferredStaticAlphaGrid && sequence) {
        diagnostics.push({
          code: "ParticleStaticAlphaGridMapped",
          severity: "warning",
          nodeId: childId,
          message: `静态粒子子系统 ${childPath} 的透明 PNG 图集已按解码覆盖度验证为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 个形状；每个粒子出生时选择一个单元。`,
        });
      }
      if (particleSequence.metadataMapped && sequence) {
        diagnostics.push({
          code: "ParticleTextureAnimationMetadataMapped",
          severity: "warning",
          nodeId: childId,
          message: `粒子子系统 ${childPath} 已按 ${textureAsset?.texture?.animation?.version ?? "TEX"} 元数据映射为 ${sequence.columns}×${sequence.rows}、${sequence.frameCount} 个已声明形状。`,
        });
      }
      if (particleSequence.inferredImplicitGrid && sequence) {
        diagnostics.push({
          code: "ParticleImplicitR8AtlasMapped",
          severity: "warning",
          nodeId: childId,
          message: `粒子子系统 ${childPath} 的 R8 TEX ${textureWidth}×${textureHeight} 已按已验证的 8×8 静态随机帧 Atlas 映射。`,
        });
      }
      const eventSpawnScale = relation === "eventspawn" || relation === "eventdeath"
        ? boundedVec3(childRecord.scale, [1, 1, 1], 100)
        : undefined;
      // Sprite particle size is two-dimensional.  Preserve the authored XY
      // area for a non-uniform child system instead of silently choosing an
      // arbitrary axis; Z remains part of the preset's emitted motion.
      const eventSpawnSizeScale = eventSpawnScale
        ? Math.sqrt(Math.abs(eventSpawnScale[0] * eventSpawnScale[1]))
        : 1;
      const child: ParticleNodeIR = {
        kind: "particle",
        id: childId,
        name: `${parent.name ?? parent.id} / ${childName}`,
        parentId: parent.id,
        visible: parent.visible,
        position: { kind: "constant", value: boundedVec3(childRecord.origin, [0, 0, 0], 100_000) },
        scale: { kind: "constant", value: [1, 1, 1] },
        rotation: { kind: "constant", value: [0, 0, 0] },
        parallaxDepth: [0, 0],
        zIndex: parent.zIndex + (childIndex + 1) / 1_000,
        presetPath: childPath,
        textureId,
        fallbackShape: particleFallbackShape(textureId, childPreset),
        blendMode: particleMaterial?.blendMode === "additive" ? "additive" : particleMaterial?.blendMode === "translucent" ? "translucent" : "normal",
        spawnMode: relation === "eventfollow"
          ? "event-follow"
          : relation === "eventspawn"
            ? "event-spawn"
            : relation === "eventdeath"
              ? "event-death"
              : "independent",
        ...(relation === "eventspawn" || relation === "eventdeath" ? {
          eventSpawn: {
            probability: Math.min(1, Math.max(0, finite(childRecord.probability, 1))),
            sizeScale: eventSpawnSizeScale,
          },
        } : {}),
        // Instance overrides belong to the authored particle-system instance,
        // not only to its root preset. Wallpaper Engine propagates them into
        // static/event child systems; dropping them makes children reach the
        // unscaled maxcount and render at the preset's full size. EventSpawn's
        // relation scale is an additional child-local size multiplier.
        instanceOverride: {
          alpha: parent.instanceOverride.alpha,
          ...(parent.instanceOverride.alphaProperty ? { alphaProperty: parent.instanceOverride.alphaProperty } : {}),
          color: [...parent.instanceOverride.color],
          ...(parent.instanceOverride.replaceColor ? { replaceColor: true } : {}),
          ...(parent.instanceOverride.colorProperty ? { colorProperty: parent.instanceOverride.colorProperty } : {}),
          count: parent.instanceOverride.count,
          size: parent.instanceOverride.size * eventSpawnSizeScale,
          lifetime: parent.instanceOverride.lifetime,
          rate: parent.instanceOverride.rate,
          speed: parent.instanceOverride.speed,
        },
        sequence,
        sequenceMultiplier: Math.min(100, Math.max(0, finite(childPresetRecord.sequencemultiplier, 1))),
        frameBlending: childPresetRecord.noframeblending !== true,
        material: particleMaterialInterface(particleMaterial, textureAssetByPath),
        preset: childPreset,
      };
      particleChildSystems += 1;
      expandedNodes.push(child);
      const childMapping = child.spawnMode === "event-follow"
        ? "EventFollow 逐父粒子发射"
        : child.spawnMode === "event-spawn"
          ? "EventSpawn 出生事件"
          : child.spawnMode === "event-death"
            ? "EventDeath 死亡事件"
            : "静态继承";
      diagnostics.push({ code: "ParticleChildSystemMapped", severity: "warning", nodeId: child.id, message: `粒子子系统 ${childPath} 已按 ${childMapping} 映射。` });
      if (child.spawnMode === "event-spawn") {
        diagnostics.push({ code: "ParticleEventSpawnMapped", severity: "warning", nodeId: child.id, message: `粒子子系统 ${childPath} 将在父粒子出生时按概率 ${child.eventSpawn?.probability ?? 1} 触发；Sprite 尺寸缩放为 ${child.eventSpawn?.sizeScale ?? 1}。` });
      }
      if (child.spawnMode === "event-death") {
        diagnostics.push({ code: "ParticleEventDeathMapped", severity: "warning", nodeId: child.id, message: `粒子子系统 ${childPath} 将在父粒子寿命结束时按概率 ${child.eventSpawn?.probability ?? 1} 触发；Sprite 尺寸缩放为 ${child.eventSpawn?.sizeScale ?? 1}。` });
      }
      const nextAncestry = new Set(ancestry);
      nextAncestry.add(normalizedPath);
      appendParticleChildren(child, childPresetRecord, depth + 1, nextAncestry);
    });
  };
  for (const node of nodes) {
    if (node.kind !== "particle") continue;
    const presetRecord = particlePresetByPath.get(node.presetPath.toLowerCase());
    if (isRecord(presetRecord)) appendParticleChildren(node, presetRecord, 1, new Set([node.presetPath.toLowerCase()]));
  }
  // A caption or clock can be the whole composition over the scene clear
  // color. In mixed scenes text must not mask a missing background asset.
  const textComposition = expandedNodes.every(node => node.kind === "solid-layer" || node.kind === "group"
    || node.kind === "audio" || (node.kind === "image" && node.rasterText !== undefined));
  const primaryLayerId = expandedNodes.reduce<{ id: string; area: number } | undefined>((best, node) => {
    if (node.kind !== "image" || (node.rasterText && !textComposition) || !evaluateProperty(node.visible, 0, userPropertyValues)) return best;
    const area = Math.max(0, node.size[0]) * Math.max(0, node.size[1]);
    return !best || area > best.area ? { id: node.id, area } : best;
  }, undefined)?.id;
  let modelScene: ModelSceneIR | undefined;
  if (options.standaloneModels && expandedNodes.some(node => node.kind === "model")) {
    // Retain the actual external material script source in the same bounded
    // inventory as layer scripts. The source scene itself is never mutated.
    const modelScriptObjects = rawObjects.map(object => {
      if (!isRecord(object)) return object;
      const node = expandedNodes.find(node => node.id === String(object.id) && node.kind === "model");
      return node?.kind === "model" ? { ...object, modelmaterials: node.materials.map(material => ({ passes: material.passes?.map(pass => ({ constants: pass.constants })) })) } : object;
    }).filter(isRecord);
    scriptInventory = scanSceneScriptInventory({ ...source, objects: modelScriptObjects });
    const camera = isRecord(source.camera) ? source.camera : {};
    const identity = (object: JsonRecord, index: number) => ({
      id: String(object.id ?? `model-input-${index}`), name: typeof object.name === "string" ? object.name : undefined,
      parentId: object.parent === undefined ? undefined : String(object.parent),
      visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
      position: runtimeProperty(object.origin ?? object.position, [0, 0, 0], vec3), rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
    });
    modelScene = {
      hdr: general.hdr === true, skylightColor: vec3(general.skylightcolor, [0, 0, 0]),
      full3D: !isRecord(general.orthogonalprojection), eye: vec3(camera.eye, [0, 0, 10]), center: vec3(camera.center, [0, 0, 0]), up: vec3(camera.up, [0, 1, 0]),
      fov: finite(general.perspectiveoverridefov, finite(general.fov, 50)), near: perspectiveNear, far: particlePerspective.far,
      scriptObjects: modelScriptObjects,
      cameras: rawObjects.flatMap((object, index) => isRecord(object) && typeof object.camera === "string" ? [{ ...identity(object, index),
        fov: runtimeProperty(object.fov, 50, finite), zoom: runtimeProperty(object.zoom, 1, finite), path: typeof object.path === "string" ? object.path : undefined,
      }] : []),
      lights: rawObjects.flatMap((object, index): ModelLightIR[] => {
        if (!isRecord(object) || typeof object.light !== "string") return [];
        const type = object.light.toLowerCase(); const kind = /^(?:lpoint|point)$/.test(type) ? "point" : /^(?:ldirectional|ldir|directional)$/.test(type) ? "directional" : /^(?:lspot|spot)$/.test(type) ? "spot" : undefined;
        if (!kind) return [];
        return [{ ...identity(object, index), kind, color: runtimeProperty(object.color, [1, 1, 1], vec3), intensity: runtimeProperty(object.intensity, 1, finite),
          radius: runtimeProperty(object.radius, 1000, finite), exponent: runtimeProperty(object.exponent, 2, finite),
          innerCone: runtimeProperty(object.innercone, 30, finite), outerCone: runtimeProperty(object.outercone, 45, finite), castShadow: object.castshadow === true,
        }];
      }),
    };
  }
  return { version: typeof source.version === "number" ? source.version : undefined, designSize, ...(modelScene ? { modelScene } : {}), particlePerspective, clearColor, ambientColor, particleEnvironment, cameraParallax, cameraShake, primaryLayerId, nodes: expandedNodes, lights, diagnostics, scriptInventory, userProperties, userPropertyValues };
}

export function isBuiltinEffectEnabled(effect: BuiltinEffectIR, userPropertyValues: Readonly<Record<string, unknown>>) {
  if (!effect.gate) return true;
  const value = Object.prototype.hasOwnProperty.call(userPropertyValues, effect.gate.propertyName)
    ? userPropertyValues[effect.gate.propertyName]
    : effect.gate.defaultValue;
  return typeof value === "boolean" ? value : effect.gate.defaultValue;
}

export function evaluateProperty<T>(property: RuntimeProperty<T>, timeSeconds = 0, userPropertyValues: Readonly<Record<string, unknown>> = {}): T {
  if (property.kind === "constant") return property.value;
  if (property.kind === "user-property") {
    return Object.prototype.hasOwnProperty.call(userPropertyValues, property.propertyName)
      ? decodeUserPropertyValue(userPropertyValues[property.propertyName], property.defaultValue)
      : property.defaultValue;
  }
  if (property.kind === "user-condition") {
    if (!Object.prototype.hasOwnProperty.call(userPropertyValues, property.propertyName)) return property.defaultValue;
    const actual = userPropertyValues[property.propertyName];
    const matches = String(actual) === property.condition
      || (property.condition === "1" && actual === true)
      || (property.condition === "0" && actual === false);
    // A serialized false can reflect the default selection of a different
    // preset. When a condition is supplied it controls the active value.
    return matches ? true as T : property.inactiveValue;
  }
  if (property.kind === "script") {
    if (property.scriptMapped) return property.defaultValue;
    const base = evaluateScriptTimelineBase(property, timeSeconds);
    const origin = property.canvasOrigin;
    if (origin && Array.isArray(base)) {
      const result = [...base];
      origin.keys.forEach((key, axis) => {
        const link = property.scriptPropertyLinks?.[key];
        const fallback = finite(property.scriptProperties?.[key], base[axis] / origin.size[axis]);
        const fraction = link ? finite(userPropertyValues[link], fallback) : fallback;
        const coordinate = fraction * origin.size[axis];
        if (Number.isFinite(coordinate) && Math.abs(coordinate) <= 1_000_000) result[axis] = coordinate;
      });
      return result as T;
    }
    const keys = property.originOffsetKeys;
    if (!keys || !Array.isArray(base)) return base;
    return base.map((component, axis) => {
      const key = keys[axis];
      const user = property.scriptPropertyLinks?.[key];
      const offset = finite(property.scriptProperties?.[key], 0);
      return component + (user ? finite(userPropertyValues[user], offset) : offset);
    }) as T;
  }
  return evaluateTimelineTracks(property.defaultValue, property.tracks, timeSeconds);
}

export function evaluateScriptTimelineBase<T>(property: Extract<RuntimeProperty<T>, { kind: "script" }>, timeSeconds = 0): T {
  return property.timeline
    ? evaluateTimelineTracks(property.timeline.defaultValue, property.timeline.tracks, timeSeconds)
    : property.defaultValue;
}

function evaluateTimelineTracks<T>(defaultValue: T, tracks: TimelineTrack<T>[], timeSeconds: number): T {
  if (tracks.length === 0) return defaultValue;
  const track = tracks[0];
  if (track.keyframes.length === 1 || track.duration <= 0) return track.keyframes[0]?.value ?? defaultValue;
  let localTime = Math.max(0, timeSeconds);
  if (track.loop) {
    const period = track.pingPong ? track.duration * 2 : track.duration;
    localTime %= period;
    if (track.pingPong && localTime > track.duration) localTime = period - localTime;
  } else {
    localTime = Math.min(localTime, track.duration);
  }
  const nextIndex = track.keyframes.findIndex((frame) => frame.time >= localTime);
  if (nextIndex < 0) return track.keyframes.at(-1)?.value ?? defaultValue;
  if (nextIndex === 0) return track.keyframes[0]?.value ?? defaultValue;
  const previous = track.keyframes[nextIndex - 1];
  const next = track.keyframes[nextIndex];
  const span = Math.max(Number.EPSILON, next.time - previous.time);
  let amount = Math.min(1, Math.max(0, (localTime - previous.time) / span));
  if (previous.easing === "step") amount = localTime < next.time ? 0 : 1;
  else if (previous.easing === "smooth") amount = amount * amount * (3 - 2 * amount);
  else if (previous.easing === "ease-in") amount *= amount;
  else if (previous.easing === "ease-out") amount = 1 - (1 - amount) * (1 - amount);
  return interpolate(previous.value, next.value, amount);
}

function interpolate<T>(from: T, to: T, amount: number): T {
  if (typeof from === "number" && typeof to === "number") return (from + (to - from) * amount) as T;
  if (Array.isArray(from) && Array.isArray(to) && from.length === to.length) {
    return from.map((value, index) => typeof value === "number" && typeof to[index] === "number" ? value + (to[index] - value) * amount : amount < 1 ? value : to[index]) as T;
  }
  return amount < 1 ? from : to;
}
