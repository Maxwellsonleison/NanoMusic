import type { SceneAudioFrame } from "./sceneAudioBridge.ts";
import type { SceneScriptBindingInventory, SceneScriptInventory } from "./sceneScriptInventory.ts";

export type SceneScriptMediaLine = { timeSeconds: number; text: string };
export type SceneScriptMediaSnapshot = {
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  positionSeconds: number;
  durationSeconds: number;
  currentLyric: string;
  lyrics: readonly SceneScriptMediaLine[];
};

export type SceneScriptHostSnapshot = {
  runtimeSeconds: number;
  frameTimeSeconds: number;
  canvasSize: readonly [number, number];
  cursorScreenPosition: readonly [number, number];
  cursorWorldPosition: readonly [number, number, number];
  audio: Readonly<SceneAudioFrame>;
  media: Readonly<SceneScriptMediaSnapshot>;
  userProperties: Readonly<Record<string, unknown>>;
};

/**
 * Immutable input contract for one Scene frame.
 *
 * Media, user properties and the analyser previously arrived through
 * independent setters.  An owned snapshot prevents a script, particle system
 * or graph pass from seeing a mix of two host frames.  Artwork is deliberately
 * not a URL field here: P4b will expose it as a proper graph texture.
 */
export type SceneFrameSnapshot = Readonly<{
  runtimeSeconds: number;
  /** Civil clock captured once by the host, also under deterministic capture. */
  wallClockEpochMs: number;
  deltaSeconds: number;
  audioIntensity: number;
  canvasSize: readonly [number, number];
  cursorScreenPosition: readonly [number, number];
  cursorWorldPosition: readonly [number, number, number];
  audio: Readonly<SceneAudioFrame>;
  media: Readonly<SceneScriptMediaSnapshot>;
  userProperties: Readonly<Record<string, unknown>>;
}>;

export type SceneScriptMutationCandidate = { bindingId: string; value: unknown };
export type SceneScriptMutation = {
  bindingId: string;
  nodeId: string;
  bindingPath: string;
  targetProperty: string;
  value: number | boolean | string | number[];
};
export type SceneScriptMutationRejection = { index: number; bindingId?: string; reason: string };
export type SceneScriptMutationBatch = {
  accepted: SceneScriptMutation[];
  rejected: SceneScriptMutationRejection[];
  truncated: boolean;
};

const MAX_MUTATIONS_PER_FRAME = 256;
const MAX_TEXT_LENGTH = 8_192;
const MAX_LYRIC_LINES = 512;
const MAX_MEDIA_FIELD_LENGTH = 2_048;
const MAX_ABSOLUTE_NUMBER = 1_000_000;
const VECTOR_PROPERTIES = new Set(["origin", "position", "scale", "angles", "rotation", "color"]);
const NUMBER_PROPERTIES = new Set(["alpha", "opacity", "brightness", "direction", "strength", "speed", "speedy"]);
const BOOLEAN_PROPERTIES = new Set(["visible"]);

/**
 * Scene text can name either an archive-relative font file or an engine
 * system-font alias such as `systemfont_arial`.  Only the former needs an
 * artifact URL and FontFace loading; treating the latter as a missing file
 * turns a valid native fallback into a misleading compatibility warning.
 */
export function isScenePackageFontPath(value: unknown): value is string {
  return typeof value === "string" && /\.(?:ttf|otf|woff2?)$/i.test(value.trim());
}

/** CSS family selected for an authored Scene text font contract. */
export function sceneTextCssFamily(fontPath: unknown, nodeId: string): string {
  const normalized = typeof fontPath === "string" ? fontPath.trim().toLowerCase() : "";
  if (normalized === "systemfont_arial") return "Arial";
  if (normalized === "systemfont_segoeui" || normalized === "systemfont_segoe_ui") return "Segoe UI";
  // Unknown systemfont_* aliases still mean "use a local system family".  A
  // deterministic broadly-available face is more honest than requesting a
  // fictitious package asset and silently falling back later.
  if (normalized.startsWith("systemfont_")) return "Arial";
  return `NanoSceneText${nodeId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const boundedString = (value: unknown, maximum = MAX_MEDIA_FIELD_LENGTH) => typeof value === "string" ? value.slice(0, maximum) : "";
const boundedNumber = (value: unknown, fallback = 0) => typeof value === "number" && Number.isFinite(value)
  ? Math.min(MAX_ABSOLUTE_NUMBER, Math.max(-MAX_ABSOLUTE_NUMBER, value))
  : fallback;

export function createSceneScriptMediaSnapshot(input: {
  title?: unknown;
  artist?: unknown;
  album?: unknown;
  playing?: unknown;
  positionSeconds?: unknown;
  durationSeconds?: unknown;
  currentLyric?: unknown;
  lyrics?: unknown;
}): SceneScriptMediaSnapshot {
  const lyrics = Array.isArray(input.lyrics) ? input.lyrics.slice(0, MAX_LYRIC_LINES).flatMap((line) => {
    if (!isRecord(line) || typeof line.timeSeconds !== "number" || !Number.isFinite(line.timeSeconds) || typeof line.text !== "string") return [];
    return [{ timeSeconds: Math.max(0, Math.min(MAX_ABSOLUTE_NUMBER, line.timeSeconds)), text: line.text.slice(0, MAX_TEXT_LENGTH) }];
  }) : [];
  return {
    title: boundedString(input.title),
    artist: boundedString(input.artist),
    album: boundedString(input.album),
    playing: input.playing === true,
    positionSeconds: Math.max(0, boundedNumber(input.positionSeconds)),
    durationSeconds: Math.max(0, boundedNumber(input.durationSeconds)),
    currentLyric: boundedString(input.currentLyric, MAX_TEXT_LENGTH),
    lyrics,
  };
}

function snapshotValue(value: unknown, depth = 0): unknown {
  if (depth >= 4 || value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (Array.isArray(value)) return Object.freeze(value.slice(0, 64).map((item) => snapshotValue(item, depth + 1)));
  if (!isRecord(value)) return undefined;
  const result: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value).slice(0, 128)) result[name] = snapshotValue(item, depth + 1);
  return Object.freeze(result);
}

const boundedFrameSeconds = (value: unknown) => Math.max(0, boundedNumber(value));
const boundedUnit = (value: unknown) => Math.min(2, Math.max(0, boundedNumber(value)));
const boundedCoordinate = (value: unknown) => boundedNumber(value);
const copyAudioBins = (bins: Float32Array | undefined) => bins ? new Float32Array(bins) : new Float32Array();

export function createSceneFrameSnapshot(input: {
  runtimeSeconds?: unknown;
  wallClockEpochMs?: unknown;
  deltaSeconds?: unknown;
  audioIntensity?: unknown;
  canvasSize?: readonly unknown[];
  cursorScreenPosition?: readonly unknown[];
  cursorWorldPosition?: readonly unknown[];
  audio?: SceneAudioFrame;
  media?: Partial<SceneScriptMediaSnapshot>;
  userProperties?: Readonly<Record<string, unknown>>;
}): SceneFrameSnapshot {
  const audio = input.audio;
  const frameAudio = Object.freeze({
    left: copyAudioBins(audio?.left),
    right: copyAudioBins(audio?.right),
    bass: boundedUnit(audio?.bass),
    lowMid: boundedUnit(audio?.lowMid),
    mid: boundedUnit(audio?.mid),
    highMid: boundedUnit(audio?.highMid),
    treble: boundedUnit(audio?.treble),
    energy: boundedUnit(audio?.energy),
    beat: boundedUnit(audio?.beat),
  }) as Readonly<SceneAudioFrame>;
  const canvas = input.canvasSize ?? [];
  const cursorScreen = input.cursorScreenPosition ?? [];
  const cursorWorld = input.cursorWorldPosition ?? [];
  const properties: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(input.userProperties ?? {}).slice(0, 1_024)) properties[name] = snapshotValue(value);
  const media = createSceneScriptMediaSnapshot(input.media ?? {});
  return Object.freeze({
    runtimeSeconds: boundedFrameSeconds(input.runtimeSeconds),
    wallClockEpochMs: typeof input.wallClockEpochMs === "number" && Number.isFinite(input.wallClockEpochMs) && Math.abs(input.wallClockEpochMs) <= 8.64e15 ? input.wallClockEpochMs : 0,
    deltaSeconds: Math.min(0.1, boundedFrameSeconds(input.deltaSeconds)),
    audioIntensity: boundedUnit(input.audioIntensity),
    canvasSize: Object.freeze([Math.max(1, boundedCoordinate(canvas[0])), Math.max(1, boundedCoordinate(canvas[1]))]) as readonly [number, number],
    cursorScreenPosition: Object.freeze([boundedCoordinate(cursorScreen[0]), boundedCoordinate(cursorScreen[1])]) as readonly [number, number],
    cursorWorldPosition: Object.freeze([boundedCoordinate(cursorWorld[0]), boundedCoordinate(cursorWorld[1]), boundedCoordinate(cursorWorld[2])]) as readonly [number, number, number],
    audio: frameAudio,
    media: Object.freeze({ ...media, lyrics: Object.freeze(media.lyrics.map((line) => Object.freeze({ ...line }))) }),
    userProperties: Object.freeze(properties),
  });
}

type ValidatedBindingValue = { value: number | boolean | string | number[] } | { reason: string };

/**
 * A script attached to a material override owns exactly one scalar uniform
 * source.  This is not a broad "write any layer field" exception: only the
 * serialized `effects[i].passes[j].constantshadervalues.<identifier>` shape
 * may use it, and the value still has to satisfy the same finite bound as
 * ordinary numeric layer properties.
 */
function isEffectPassScalarConstant(binding: Pick<SceneScriptBindingInventory, "bindingPath">, allowLabels = false) {
  return /^effects\[\d+\]\.passes\[\d+\]\.constantshadervalues\.[A-Za-z_$][\w$]*$/.test(binding.bindingPath)
    || (allowLabels && /^effects\[\d+\]\.passes\[\d+\]\.constantshadervalues\.[A-Za-z_$][\w$ ]{0,63}$/.test(binding.bindingPath));
}

/**
 * Particle instance rate is the one instance override currently owned by the
 * runtime as a RuntimeProperty. Keep this path-qualified: accepting every
 * property named `rate` would let unrelated authored data cross the binding
 * mutation boundary without a renderer consumer.
 */
function isParticleInstanceRate(binding: Pick<SceneScriptBindingInventory, "bindingPath" | "targetProperty">) {
  return binding.targetProperty === "rate" && binding.bindingPath.toLowerCase() === "instanceoverride.rate";
}

function validateBindingValue(binding: Pick<SceneScriptBindingInventory, "bindingPath" | "targetProperty">, value: unknown, particleColors = false, effectVectorLength = 0): ValidatedBindingValue {
  const { targetProperty } = binding;
  if (particleColors && /^instanceoverride\.(?:colorn|color)$/.test(binding.bindingPath)) {
    return Array.isArray(value) && value.length === 3 && value.every(component => typeof component === "number" && Number.isFinite(component) && component >= 0 && component <= 8)
      ? { value: [...value] as number[] } as const : { reason: "particle colour requires three finite components in [0,8]" } as const;
  }
  if (targetProperty === "text") {
    if (typeof value !== "string") return { reason: "text mutation must be a string" } as const;
    if (value.length > MAX_TEXT_LENGTH) return { reason: `text mutation exceeds ${MAX_TEXT_LENGTH} characters` } as const;
    return { value } as const;
  }
  if (BOOLEAN_PROPERTIES.has(targetProperty)) {
    return typeof value === "boolean" ? { value } as const : { reason: `${targetProperty} mutation must be boolean` } as const;
  }
  if (NUMBER_PROPERTIES.has(targetProperty) || isParticleInstanceRate(binding)) {
    return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_ABSOLUTE_NUMBER
      ? { value } as const
      : { reason: `${targetProperty} mutation must be a bounded finite number` } as const;
  }
  if (effectVectorLength >= 2 && effectVectorLength <= 4 && isEffectPassScalarConstant(binding, true)) {
    return Array.isArray(value) && value.length === effectVectorLength && value.every(component => typeof component === "number" && Number.isFinite(component) && Math.abs(component) <= MAX_ABSOLUTE_NUMBER)
      ? { value: [...value] as number[] } as const : { reason: "effect vector requires its declared finite bounded components" } as const;
  }
  if (isEffectPassScalarConstant(binding)) {
    return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_ABSOLUTE_NUMBER
      ? { value } as const
      : { reason: `effect constant ${targetProperty} mutation must be a bounded finite number` } as const;
  }
  if (VECTOR_PROPERTIES.has(targetProperty)) {
    if (!Array.isArray(value) || value.length < 2 || value.length > 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item) && Math.abs(item) <= MAX_ABSOLUTE_NUMBER)) {
      return { reason: `${targetProperty} mutation must be a bounded 2-4 component numeric vector` } as const;
    }
    return { value: [...value] as number[] } as const;
  }
  return { reason: `target property ${targetProperty} is not writable` } as const;
}

export function validateSceneScriptMutations(inventory: SceneScriptInventory, candidates: readonly unknown[], options: { particleColors?: boolean; effectVectorLength?: number } = {}): SceneScriptMutationBatch {
  const bindings = new Map(inventory.bindings.map((binding) => [binding.id, binding]));
  const accepted: SceneScriptMutation[] = [];
  const rejected: SceneScriptMutationRejection[] = [];
  const limited = candidates.slice(0, MAX_MUTATIONS_PER_FRAME);
  limited.forEach((candidate, index) => {
    if (!isRecord(candidate) || typeof candidate.bindingId !== "string") {
      rejected.push({ index, reason: "mutation must identify a binding" });
      return;
    }
    const binding = bindings.get(candidate.bindingId);
    if (!binding) {
      rejected.push({ index, bindingId: candidate.bindingId, reason: "binding is not part of this scene inventory" });
      return;
    }
    if (binding.compatibility === "rejected") {
      rejected.push({ index, bindingId: binding.id, reason: "rejected bindings cannot emit mutations" });
      return;
    }
    const result = validateBindingValue(binding, candidate.value, options.particleColors === true, options.effectVectorLength);
    if ("reason" in result) {
      rejected.push({ index, bindingId: binding.id, reason: result.reason });
      return;
    }
    accepted.push({
      bindingId: binding.id,
      nodeId: binding.nodeId,
      bindingPath: binding.bindingPath,
      targetProperty: binding.targetProperty,
      value: result.value,
    });
  });
  return { accepted, rejected, truncated: candidates.length > MAX_MUTATIONS_PER_FRAME };
}
