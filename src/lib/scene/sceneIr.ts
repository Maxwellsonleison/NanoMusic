import type { SceneManifest } from "../visualLibrary";

export type RuntimeProperty<T> =
  | { kind: "constant"; value: T }
  | { kind: "timeline"; defaultValue: T; tracks: TimelineTrack<T>[] }
  | { kind: "script"; defaultValue: T; scriptRef?: string }
  | { kind: "user-property"; defaultValue: T; propertyName: string };

export type SceneDiagnostic = { code: string; severity: "warning" | "error"; message: string; nodeId?: string };

export type TimelineKeyframe<T> = { time: number; value: T; easing: "linear" | "step" | "smooth" | "ease-in" | "ease-out" };
export type TimelineTrack<T> = { keyframes: TimelineKeyframe<T>[]; duration: number; loop: boolean; pingPong: boolean };
export type BuiltinEffectIR =
  | { kind: "shake"; speed: number; strength: number }
  | { kind: "pulse"; speed: number; amount: number }
  | { kind: "sway"; speed: number; amount: number }
  | { kind: "luminance"; speed: number; amount: number };
export type SpriteSequenceIR = { columns: number; rows: number; frameCount: number; fps: number; loop: boolean };
export type ParticlePresetIR = {
  rate: number;
  maxCount: number;
  lifetime: [number, number];
  size: [number, number];
  velocity: [[number, number, number], [number, number, number]];
  color: [[number, number, number], [number, number, number]];
  emitterOrigin: [number, number, number];
  emitterDistance: [number, number];
  oscillation?: { frequency: [number, number]; scale: [number, number]; mask: [number, number, number] };
  fadeInTime: number;
  prewarmSeconds: number;
};

export type ImageNodeIR = {
  kind: "image";
  id: string;
  name?: string;
  parentId?: string;
  visible: RuntimeProperty<boolean>;
  position: RuntimeProperty<[number, number, number]>;
  scale: RuntimeProperty<[number, number, number]>;
  rotation: RuntimeProperty<[number, number, number]>;
  opacity: RuntimeProperty<number>;
  color: RuntimeProperty<[number, number, number]>;
  brightness: RuntimeProperty<number>;
  size: [number, number];
  zIndex: number;
  textureId: string;
  blendMode: "normal" | "translucent" | "additive" | "screen";
  fitMode: "cover" | "contain" | "stretch";
  compatibility: "fully-supported" | "supported-with-effect-fallback" | "base-layer-only";
  effects: BuiltinEffectIR[];
  sequence?: SpriteSequenceIR;
};

export type UnsupportedNodeIR = { kind: "unsupported"; id: string; name?: string; sourceType: string; reason: string };
export type ParticleNodeIR = {
  kind: "particle";
  id: string;
  name?: string;
  parentId?: string;
  position: [number, number, number];
  zIndex: number;
  presetPath: string;
  preset: ParticlePresetIR;
};
export type SceneNodeIR = ImageNodeIR | ParticleNodeIR | UnsupportedNodeIR;
export type SceneIR = {
  version?: number;
  designSize: [number, number];
  clearColor: [number, number, number, number];
  primaryLayerId?: string;
  nodes: SceneNodeIR[];
  diagnostics: SceneDiagnostic[];
};

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord => typeof value === "object" && value !== null && !Array.isArray(value);

function finite(value: unknown, fallback: number) {
  const parsed = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function vector(value: unknown, length: number, fallback: number[]) {
  const source = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.trim().split(/[\s,]+/)
      : [];
  return Array.from({ length }, (_, index) => finite(source[index], fallback[index] ?? 0));
}

function vec3(value: unknown, fallback: [number, number, number]): [number, number, number] {
  return vector(value, 3, fallback) as [number, number, number];
}

function vec2(value: unknown, fallback: [number, number]): [number, number] {
  return vector(value, 2, fallback) as [number, number];
}

function runtimeProperty<T>(value: unknown, fallback: T, decode: (value: unknown, fallback: T) => T): RuntimeProperty<T> {
  if (!isRecord(value)) return { kind: "constant", value: decode(value, fallback) };
  const defaultValue = decode(value.value, fallback);
  const tracks = parseTimeline(value.timeline ?? value.animation, defaultValue, decode);
  if (tracks.length > 0) return { kind: "timeline", defaultValue, tracks };
  if (typeof value.script === "string") return { kind: "script", defaultValue, scriptRef: value.script };
  if (typeof value.property === "string") return { kind: "user-property", defaultValue, propertyName: value.property };
  return { kind: "constant", value: defaultValue };
}

function parseTimeline<T>(source: unknown, fallback: T, decode: (value: unknown, fallback: T) => T): TimelineTrack<T>[] {
  if (source === undefined || source === null) return [];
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

function builtinEffects(object: JsonRecord, nodeId: string, diagnostics: SceneDiagnostic[]): BuiltinEffectIR[] {
  const result: BuiltinEffectIR[] = [];
  for (const rawEffect of Array.isArray(object.effects) ? object.effects : []) {
    if (!isRecord(rawEffect) || rawEffect.visible === false) continue;
    const file = String(rawEffect.file ?? "").replaceAll("\\", "/").toLowerCase();
    const firstPass = Array.isArray(rawEffect.passes) && isRecord(rawEffect.passes[0]) ? rawEffect.passes[0] : {};
    const constants = isRecord(firstPass.constantshadervalues) ? firstPass.constantshadervalues : {};
    if (/(?:^|\/)shake(?:\/|$)/.test(file)) {
      result.push({ kind: "shake", speed: Math.max(0.01, finite(constants.speed, 1)), strength: Math.max(0, finite(constants.strength, 0.05)) });
    } else if (/(?:pulse|pulsate|breath)/.test(file)) {
      result.push({ kind: "pulse", speed: Math.max(0.01, finite(constants.speed, 1)), amount: Math.max(0, finite(constants.strength ?? constants.amount, 0.03)) });
    } else if (/(?:^|\/)foliagesway(?:\/|$)/.test(file)) {
      result.push({ kind: "sway", speed: Math.max(0.01, finite(constants.speed ?? constants.speeduv, 1)), amount: Math.max(0, finite(constants.strength, 0.2)) });
    } else if (/(?:^|\/)(?:glitter|godrays)(?:\/|$)/.test(file)) {
      const sourceAmount = /glitter/.test(file) ? finite(constants.density, 0.2) * 0.12 : finite(constants.noiseamount, 0.5) * 0.06;
      result.push({ kind: "luminance", speed: Math.max(0.01, finite(constants.speed ?? constants.noisespeed, 0.5)), amount: Math.max(0, sourceAmount) });
    }
  }
  if (result.length > 0) {
    const kinds = [...new Set(result.map((effect) => effect.kind))].join(", ");
    diagnostics.push({ code: "BuiltinEffectMapped", severity: "warning", nodeId, message: `节点 ${nodeId} 已映射 ${result.length} 个安全内置效果：${kinds}。` });
  }
  return result;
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

function namedRecord(source: unknown, name: string) {
  return (Array.isArray(source) ? source : []).find((value) => isRecord(value) && String(value.name ?? "").toLowerCase() === name) as JsonRecord | undefined;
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

function particlePreset(source: unknown): ParticlePresetIR | undefined {
  if (!isRecord(source)) return undefined;
  const renderer = namedRecord(source.renderer, "sprite");
  const emitter = namedRecord(source.emitter, "sphererandom");
  if (!renderer || !emitter) return undefined;
  const lifetime = namedRecord(source.initializer, "lifetimerandom");
  const size = namedRecord(source.initializer, "sizerandom");
  const velocity = namedRecord(source.initializer, "velocityrandom");
  const color = namedRecord(source.initializer, "colorrandom");
  const oscillation = namedRecord(source.operator, "oscillateposition");
  const alphaFade = namedRecord(source.operator, "alphafade");
  const emitterDistance = boundedPair(emitter.distancemin, emitter.distancemax, [0, 100], 0, 20_000);
  const lifetimeRange = boundedPair(lifetime?.min, lifetime?.max, [4, 8], 0.1, 120);
  const sizeRange = boundedPair(size?.min, size?.max, [4, 12], 0.25, 512);
  return {
    rate: Math.min(1_000, Math.max(0.01, finite(emitter.rate, 10))),
    maxCount: Math.min(2_048, Math.max(1, Math.floor(finite(source.maxcount, 256)))),
    lifetime: lifetimeRange,
    size: sizeRange,
    velocity: [boundedVec3(velocity?.min, [0, -20, 0], 10_000), boundedVec3(velocity?.max, [0, -40, 0], 10_000)],
    color: [boundedVec3(color?.min, [255, 255, 255], 255), boundedVec3(color?.max, [255, 255, 255], 255)],
    emitterOrigin: boundedVec3(emitter.origin, [0, 0, 0], 20_000),
    emitterDistance,
    oscillation: oscillation ? {
      frequency: boundedPair(oscillation.frequencymin, oscillation.frequencymax, [0.5, 1], 0, 30),
      scale: boundedPair(oscillation.scalemin, oscillation.scalemax, [0, 0], 0, 2_000),
      mask: boundedVec3(oscillation.mask, [1, 1, 0], 2),
    } : undefined,
    fadeInTime: Math.min(10, Math.max(0, finite(alphaFade?.fadeintime, 0.1))),
    prewarmSeconds: Math.min(60, Math.max(0, finite(source.starttime, 0))),
  };
}

function nodeType(object: JsonRecord) {
  if (typeof object.image === "string") return "image";
  if (object.text !== undefined) return "text";
  if (typeof object.particle === "string") return "particle";
  if (typeof object.sound === "string") return "audio";
  return String(object.type ?? "unknown").toLowerCase();
}

export function parseSceneIr(source: unknown, manifest?: SceneManifest, particlePresets: Record<string, unknown> = {}): SceneIR {
  const diagnostics: SceneDiagnostic[] = [];
  if (!isRecord(source)) {
    return { designSize: [1920, 1080], clearColor: [0, 0, 0, 1], nodes: [], diagnostics: [{ code: "SceneRootInvalid", severity: "error", message: "Scene root is not an object." }] };
  }
  const general = isRecord(source.general) ? source.general : {};
  const projection = isRecord(general.orthogonalprojection) ? general.orthogonalprojection : {};
  const designSize: [number, number] = [
    Math.max(1, finite(projection.width, 1920)),
    Math.max(1, finite(projection.height, 1080)),
  ];
  const clear = vec3(general.clearcolor, [0, 0, 0]);
  const clearColor: [number, number, number, number] = [clear[0], clear[1], clear[2], general.clearenabled === false ? 0 : 1];
  const dependencyByNode = new Map(manifest?.dependencies.nodes.map((node) => [node.id, node]) ?? []);
  const materialByPath = new Map(manifest?.dependencies.materials.map((material) => [material.path.toLocaleLowerCase(), material]) ?? []);
  const rawObjects = Array.isArray(source.objects) ? source.objects : [];
  const primaryLayerId = rawObjects.reduce<{ id: string; area: number } | undefined>((best, raw, index) => {
    const object = isRecord(raw) ? raw : {};
    if (nodeType(object) !== "image") return best;
    const size = vec2(isRecord(object.size) ? object.size.value : object.size, [0, 0]);
    const area = Math.max(0, size[0]) * Math.max(0, size[1]);
    return !best || area > best.area ? { id: String(object.id ?? object.name ?? `node-${index}`), area } : best;
  }, undefined)?.id;
  const nodes = rawObjects.map((raw, index): SceneNodeIR => {
    const object = isRecord(raw) ? raw : {};
    const sourceType = nodeType(object);
    const id = String(object.id ?? object.name ?? `node-${index}`);
    const name = typeof object.name === "string" ? object.name : undefined;
    if (sourceType === "particle") {
      const presetPath = String(object.particle ?? "").replaceAll("\\", "/");
      const presetSource = Object.entries(particlePresets).find(([path]) => path.replaceAll("\\", "/").toLowerCase() === presetPath.toLowerCase())?.[1];
      const preset = particlePreset(presetSource);
      if (!preset) {
        diagnostics.push({ code: "ParticlePresetUnsupported", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 不属于受限 Sprite 粒子适配范围。` });
        return { kind: "unsupported", id, name, sourceType, reason: "Particle preset is unavailable or unsupported." };
      }
      diagnostics.push({ code: "ParticlePresetMapped", severity: "warning", nodeId: id, message: `粒子节点 ${name ?? id} 已映射为受限 Sprite 粒子。` });
      return {
        kind: "particle",
        id,
        name,
        parentId: object.parent === undefined || object.parent === null ? undefined : String(object.parent),
        position: vec3(object.origin ?? object.position, [designSize[0] / 2, designSize[1], 0]),
        zIndex: index,
        presetPath,
        preset,
      };
    }
    if (sourceType !== "image") {
      diagnostics.push({ code: "NodeTypeUnsupported", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 的 ${sourceType} 类型不在 Static Runtime 范围内。` });
      return { kind: "unsupported", id, name, sourceType, reason: "Static runtime only accepts image nodes." };
    }
    const dependency = dependencyByNode.get(id);
    const baseMaterialPath = dependency?.materials.find((path) => !path.toLocaleLowerCase().startsWith("materials/effects/"));
    const baseMaterial = baseMaterialPath ? materialByPath.get(baseMaterialPath.toLocaleLowerCase()) : undefined;
    const textureId = baseMaterial?.textures.find((texture) => !texture.slot.startsWith("node:"))?.path;
    if (!textureId) {
      diagnostics.push({ code: "NodeTextureUnresolved", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 无法解析基础纹理，已隔离。` });
      return { kind: "unsupported", id, name, sourceType, reason: "Base texture could not be resolved." };
    }
    if (dependency?.compatibility === "unsupported") {
      diagnostics.push({ code: "NodeCompositionBaseFallback", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 的 Composition/全屏 Shader 已隔离，改为渲染高清基础纹理。` });
    }
    const blend = baseMaterial?.blendMode ?? "normal";
    const colorBlendMode = Math.floor(finite(object.colorBlendMode, -1));
    const blendMode = colorBlendMode === 7
      ? "additive"
      : colorBlendMode === 6
        ? "screen"
        : blend === "additive"
          ? "additive"
          : blend === "translucent"
            ? "translucent"
            : "normal";
    const compatibility = dependency?.compatibility === "unsupported" || dependency?.compatibility === "base-layer-only"
      ? "base-layer-only"
      : dependency?.compatibility === "supported-with-effect-fallback"
        ? "supported-with-effect-fallback"
        : "fully-supported";
    if (compatibility !== "fully-supported") {
      diagnostics.push({ code: "NodeEffectFallback", severity: "warning", nodeId: id, message: `节点 ${name ?? id} 将仅渲染基础图片层。` });
    }
    const origin = vec3(isRecord(object.origin) ? object.origin.value : object.origin ?? object.position, [designSize[0] / 2, designSize[1] / 2, 0]);
    const size = vec2(isRecord(object.size) ? object.size.value : object.size, designSize);
    const fit = String(object.fit ?? object.fillmode ?? "stretch").toLowerCase();
    return {
      kind: "image",
      id,
      name,
      parentId: object.parent === undefined || object.parent === null ? undefined : String(object.parent),
      visible: runtimeProperty(object.visible, true, (value, fallback) => typeof value === "boolean" ? value : fallback),
      position: runtimeProperty(object.position ?? object.origin, origin, vec3),
      scale: runtimeProperty(object.scale, [1, 1, 1], vec3),
      rotation: runtimeProperty(object.angles ?? object.rotation, [0, 0, 0], vec3),
      opacity: runtimeProperty(object.alpha ?? object.opacity, 1, (value, fallback) => finite(value, fallback)),
      color: runtimeProperty(object.color, [1, 1, 1], vec3),
      brightness: runtimeProperty(object.brightness, 1, (value, fallback) => finite(value, fallback)),
      size: [Math.max(1, size[0]), Math.max(1, size[1])],
      zIndex: index,
      textureId,
      blendMode,
      fitMode: fit === "cover" ? "cover" : fit === "contain" ? "contain" : "stretch",
      compatibility,
      effects: builtinEffects(object, id, diagnostics),
      sequence: spriteSequence(object),
    };
  });
  return { version: typeof source.version === "number" ? source.version : undefined, designSize, clearColor, primaryLayerId, nodes, diagnostics };
}

export function evaluateProperty<T>(property: RuntimeProperty<T>, timeSeconds = 0): T {
  if (property.kind === "constant") return property.value;
  if (property.kind !== "timeline" || property.tracks.length === 0) return property.defaultValue;
  const track = property.tracks[0];
  if (track.keyframes.length === 1 || track.duration <= 0) return track.keyframes[0]?.value ?? property.defaultValue;
  let localTime = Math.max(0, timeSeconds);
  if (track.loop) {
    const period = track.pingPong ? track.duration * 2 : track.duration;
    localTime %= period;
    if (track.pingPong && localTime > track.duration) localTime = period - localTime;
  } else {
    localTime = Math.min(localTime, track.duration);
  }
  const nextIndex = track.keyframes.findIndex((frame) => frame.time >= localTime);
  if (nextIndex <= 0) return track.keyframes[0]?.value ?? property.defaultValue;
  if (nextIndex < 0) return track.keyframes.at(-1)?.value ?? property.defaultValue;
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
