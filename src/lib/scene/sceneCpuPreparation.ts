import { puppetAtlasFrameUv } from "./scenePuppetAtlas.ts";
import { evaluateProperty, evaluateScrollUv, evaluateSpriteSequenceFrame, type ImageNodeIR, type LightNodeIR, type RuntimeProperty, type BuiltinEffectIR } from "./sceneIr.ts";
import { wpeAudioSpectrum, type SceneAudioFrame } from "./sceneAudioBridge.ts";
import { evaluateDynamicText } from "./sceneDynamicText.ts";
import type { SceneFrameSnapshot } from "./sceneScriptCompatibility.ts";

type Vector3 = [number, number, number];
type TransformSource = { visible: RuntimeProperty<boolean>; position: RuntimeProperty<Vector3>; scale: RuntimeProperty<Vector3>; rotation: RuntimeProperty<Vector3> };
type SurfaceSource = { color: RuntimeProperty<Vector3>; brightness: RuntimeProperty<number>; opacity: RuntimeProperty<number> };
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const property = <T>(value: RuntimeProperty<T>, frame: SceneFrameSnapshot): T => evaluateProperty(value, frame.runtimeSeconds, frame.userProperties);

/** CPU-only preparation: explicit frame/policy/previous values in, owned
 * numeric/text values out. No renderer, DOM, live clock or ambient RNG. Stateful
 * script, Puppet and particle simulation are separate callers, not hidden here. */
export function prepareSceneTransform(node: TransformSource, frame: SceneFrameSnapshot, visibleOverride?: boolean) {
  return { visible: visibleOverride ?? property(node.visible, frame), position: [...property(node.position, frame)] as Vector3,
    scale: [...property(node.scale, frame)] as Vector3, rotation: wallpaperSceneEulerRadians(property(node.rotation, frame)) };
}

export function prepareSceneSurface(node: SurfaceSource, frame: SceneFrameSnapshot, opacityMultiplier = 1) {
  return { color: [...property(node.color, frame)] as Vector3, brightness: Math.max(0, property(node.brightness, frame)),
    opacity: clamp(property(node.opacity, frame) * opacityMultiplier, 0, 1) };
}

export function prepareSceneLight(node: LightNodeIR, frame: SceneFrameSnapshot) {
  return { visible: property(node.visible, frame), position: [...property(node.position, frame)] as Vector3,
    rotation: wallpaperSceneEulerRadians(property(node.rotation, frame)), color: [...property(node.color, frame)] as Vector3,
    intensity: Math.max(0, property(node.intensity, frame)), radius: node.radius ? Math.max(0, property(node.radius, frame)) : undefined };
}

export function prepareSceneImage(node: ImageNodeIR, frame: SceneFrameSnapshot, policy: {
  audioPrimary: boolean; mappedShakePassCount: number; localAnchor: boolean; suppress: boolean; visibleOverride?: boolean;
}) {
  const transform = prepareSceneTransform(node, frame, policy.visibleOverride);
  const { audio, audioIntensity: gain, runtimeSeconds: time } = frame;
  let offsetX = 0, offsetY = 0, rotationOffsetZ = 0, effectBrightness = 1;
  const scaleMultiplier = policy.audioPrimary ? 1 + gain * (audio.bass * 0.008 + audio.beat * 0.006) : 1;
  for (const effect of node.effects) {
    if (effect.kind === "shake" && shouldApplyRootShake(policy.mappedShakePassCount)) {
      const amplitude = Math.min(node.size[0], node.size[1]) * Math.min(effect.strength, 2) * 0.01 * (0.55 + gain * (audio.energy * 0.8 + audio.beat * 0.35));
      const phase = time * effect.speed * Math.PI * 2 + hashPhase(node.id);
      offsetX += Math.sin(phase * 1.73) * amplitude;
      offsetY += Math.cos(phase * 2.17) * amplitude;
    } else if (effect.kind === "sway") {
      const phase = time * Math.min(effect.speed, 12) * Math.PI * 0.2 + hashPhase(node.id);
      rotationOffsetZ += Math.sin(phase) * Math.min(effect.amount, 1) * 1.5 * (0.65 + gain * (audio.mid * 0.55 + audio.highMid * 0.25));
    } else if (effect.kind === "luminance") {
      const phase = time * Math.min(effect.speed, 8) * Math.PI * 2 + hashPhase(node.id);
      effectBrightness *= 1 + Math.sin(phase) * Math.min(effect.amount, 0.25) * (0.6 + gain * (audio.highMid * 0.55 + audio.beat * 0.35));
    }
  }
  const anchor = imageAnchorPlacement(node, node.size, policy.localAnchor).rootOffset;
  transform.visible = !policy.suppress && transform.visible;
  transform.position[0] = transform.position[0] + anchor[0] + offsetX;
  transform.position[1] = transform.position[1] + anchor[1] + offsetY;
  transform.scale[0] *= scaleMultiplier; transform.scale[1] *= scaleMultiplier;
  transform.rotation[2] += rotationOffsetZ * (Math.PI / 180);
  // Clamp after the audio multiplier, as in the authored compatibility path.
  const additiveAudio = node.blendMode === "additive" ? 1 + gain * (-0.28 + audio.highMid * 0.28 + audio.beat * 0.12) : 1;
  const surface = prepareSceneSurface(node, frame, additiveAudio);
  const audioBrightness = policy.audioPrimary ? 1 + gain * (audio.energy * 0.08 + audio.beat * 0.025) : 1;
  surface.brightness = surface.brightness * audioBrightness * effectBrightness;
  return { transform, surface };
}

export type SceneEffectScalarPatch = { index: number; kind: BuiltinEffectIR["kind"]; property: "direction" | "strength" | "alpha" | "distortion"; value: number };
/** Return patches without mutating the IR shared with material adapters. */
export function prepareSceneEffectPatches(effects: readonly BuiltinEffectIR[], frame: SceneFrameSnapshot): SceneEffectScalarPatch[] {
  const patches: SceneEffectScalarPatch[] = [];
  effects.forEach((effect, index) => {
    for (const binding of effect.scriptBindings ?? []) {
      const value = property(binding.value, frame);
      if (!Number.isFinite(value)) continue;
      if (effect.kind === "water-wave" && binding.targetProperty === "direction") patches.push({ index, kind: effect.kind, property: "direction", value: Math.atan2(Math.sin(value), Math.cos(value)) });
      else if (effect.kind === "water-wave" && binding.targetProperty === "strength") patches.push({ index, kind: effect.kind, property: "strength", value: clamp(value, 0, 1) });
      else if (effect.kind === "opacity-mask" && binding.targetProperty === "alpha") patches.push({ index, kind: effect.kind, property: "alpha", value: clamp(value, 0, 1) });
      else if (effect.kind === "fisheye" && binding.targetProperty === "distortion") patches.push({ index, kind: effect.kind, property: "distortion", value: clamp(value, 0, 2.5) });
    }
  });
  return patches;
}

export function prepareSceneTextStyle(node: Pick<ImageNodeIR, "color" | "opacity">, frame: SceneFrameSnapshot) {
  const color = property(node.color, frame);
  return { color: color.map(value => clamp(value, 0, 1)) as Vector3, opacity: clamp(property(node.opacity, frame), 0, 1) };
}

export function prepareSceneDynamicText(binding: NonNullable<ImageNodeIR["rasterText"]>["dynamicBinding"], frame: SceneFrameSnapshot, nextCheckAt: number) {
  if (!binding || frame.wallClockEpochMs < nextCheckAt) return undefined;
  return { value: evaluateDynamicText(binding, new Date(frame.wallClockEpochMs), { media: frame.media }),
    nextCheckAt: frame.wallClockEpochMs + Math.min(1_000, binding.refreshMs) };
}

/** Column-major affine matrices; adapter owns the destination GPU attribute. */
export function prepareSceneAudioBars(profile: NonNullable<ImageNodeIR["audioBarInstances"]>, frame: SceneFrameSnapshot): Float32Array {
  const width = Math.max(0, property(profile.barWidth, frame)), amplitude = Math.max(0, property(profile.amplitude, frame)), spacing = Math.max(0, property(profile.spacing, frame));
  const left = wpeAudioSpectrum(frame.audio as SceneAudioFrame, "left", profile.count), right = wpeAudioSpectrum(frame.audio as SceneAudioFrame, "right", profile.count);
  const matrices = new Float32Array(profile.count * 16);
  for (let index = 0; index < profile.count; index++) {
    const offset = index * 16, signal = clamp(((left[index] ?? 0) + (right[index] ?? 0)) * 0.5, 0, 1);
    matrices[offset] = profile.scaleAxis === "x" ? signal * amplitude : width;
    matrices[offset + 5] = profile.scaleAxis === "y" ? signal * amplitude : width;
    matrices[offset + 10] = 1; matrices[offset + 15] = 1;
    matrices[offset + 12] = profile.direction[0] * spacing * (index + 1);
    matrices[offset + 13] = profile.direction[1] * spacing * (index + 1);
  }
  return matrices;
}

/** Scene object angles are radians. */
export function wallpaperSceneEulerRadians(angles: readonly [number, number, number]): Vector3 {
  return [Number.isFinite(angles[0]) ? angles[0] : 0, Number.isFinite(angles[1]) ? angles[1] : 0, Number.isFinite(angles[2]) ? angles[2] : 0];
}
/** Mapped texture-space shake already owns motion; only unmapped effects
 * retain the compatibility root-transform approximation. */
export function shouldApplyRootShake(mappedShakePassCount: number) { return mappedShakePassCount <= 0; }
export function hashPhase(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0) / 0xffffffff * Math.PI * 2;
}
export function imageAnchorOffset(node: Pick<ImageNodeIR, "alignment" | "rasterText">, size: readonly [number, number]): [number, number] {
  if (node.rasterText?.anchor === "topleft") return [size[0] / 2, -size[1] / 2];
  if (node.rasterText) return [node.rasterText.horizontalAlign === "left" ? size[0] / 2 : node.rasterText.horizontalAlign === "right" ? -size[0] / 2 : 0,
    node.rasterText.verticalAlign === "top" ? -size[1] / 2 : node.rasterText.verticalAlign === "bottom" ? size[1] / 2 : 0];
  const alignment = node.alignment ?? "center";
  return [alignment.includes("left") ? size[0] / 2 : alignment.includes("right") ? -size[0] / 2 : 0,
    alignment.includes("top") ? -size[1] / 2 : alignment.includes("bottom") ? size[1] / 2 : 0];
}
export function imageAnchorPlacement(node: Pick<ImageNodeIR, "alignment" | "rasterText">, size: readonly [number, number], localAnchor = false) {
  const offset = imageAnchorOffset(node, size);
  return localAnchor ? { rootOffset: [0, 0] as [number, number], meshOffset: offset } : { rootOffset: offset, meshOffset: [0, 0] as [number, number] };
}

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
 * Resolves the texture transform owned by the active backend. Legacy applies
 * Scroll through Three's texture transform; Graph restores the immutable
 * source/sequence window because its authored Scroll pass owns the phase.
 * Returning a complete transform also prevents backend switches and fixed
 * seeks from retaining mutable UV state from an earlier Legacy frame.
 */
export function sceneTextureUvForBackend(
  base: SceneTextureUv,
  scrollEffect: Extract<BuiltinEffectIR, { kind: "scroll" }> | undefined,
  backend: "resource-graph" | "legacy-node-pipeline",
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

/** Sprite/Puppet cell selection precedes the source window and the backend's
 * scroll policy. Atlas playback state is an explicit sample from simulation. */
export function prepareSceneTextureUv(node: Pick<ImageNodeIR, "sequence" | "puppetSequence">, frame: SceneFrameSnapshot,
  sourceWindow: SceneTextureUv, scroll: Extract<BuiltinEffectIR, { kind: "scroll" }> | undefined,
  backend: "resource-graph" | "legacy-node-pipeline", atlasSample?: ReturnType<typeof evaluateSpriteSequenceFrame>): SceneTextureUv {
  let cell: SceneTextureUv = { repeat: [1, 1], offset: [0, 0] };
  const sequence = node.sequence ?? node.puppetSequence;
  if (sequence) {
    if (node.puppetSequence && !atlasSample) throw Error("Puppet UV preparation requires a simulation sample");
    const selected = node.puppetSequence ? atlasSample! : evaluateSpriteSequenceFrame(sequence, frame.runtimeSeconds);
    if (selected.frame && sequence.textureSize) {
      if (node.puppetSequence) cell = puppetAtlasFrameUv(selected.frame, sequence.textureSize);
      else {
        const [width, height] = sequence.textureSize;
        cell = { repeat: [selected.frame.width / width, selected.frame.height / height],
          offset: [selected.frame.x / width, 1 - (selected.frame.y + selected.frame.height) / height] };
      }
    } else {
      const column = selected.index % sequence.columns, row = Math.floor(selected.index / sequence.columns);
      cell = { repeat: [1 / sequence.columns, 1 / sequence.rows], offset: [column / sequence.columns, 1 - (row + 1) / sequence.rows] };
    }
  }
  return sceneTextureUvForBackend(composeSceneTextureUv(cell, sourceWindow), scroll, backend, frame.runtimeSeconds, frame.userProperties);
}
