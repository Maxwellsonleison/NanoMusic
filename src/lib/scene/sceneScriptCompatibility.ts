import type { SceneAudioFrame } from "./sceneAudioBridge.ts";
import type { SceneScriptInventory } from "./sceneScriptInventory.ts";

export type SceneScriptMediaLine = { timeSeconds: number; text: string };
export type SceneScriptMediaSnapshot = {
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  positionSeconds: number;
  durationSeconds: number;
  currentLyric: string;
  lyrics: SceneScriptMediaLine[];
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

type ValidatedBindingValue = { value: number | boolean | string | number[] } | { reason: string };

function validateBindingValue(targetProperty: string, value: unknown): ValidatedBindingValue {
  if (targetProperty === "text") {
    if (typeof value !== "string") return { reason: "text mutation must be a string" } as const;
    if (value.length > MAX_TEXT_LENGTH) return { reason: `text mutation exceeds ${MAX_TEXT_LENGTH} characters` } as const;
    return { value } as const;
  }
  if (BOOLEAN_PROPERTIES.has(targetProperty)) {
    return typeof value === "boolean" ? { value } as const : { reason: `${targetProperty} mutation must be boolean` } as const;
  }
  if (NUMBER_PROPERTIES.has(targetProperty)) {
    return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_ABSOLUTE_NUMBER
      ? { value } as const
      : { reason: `${targetProperty} mutation must be a bounded finite number` } as const;
  }
  if (VECTOR_PROPERTIES.has(targetProperty)) {
    if (!Array.isArray(value) || value.length < 2 || value.length > 4 || !value.every((item) => typeof item === "number" && Number.isFinite(item) && Math.abs(item) <= MAX_ABSOLUTE_NUMBER)) {
      return { reason: `${targetProperty} mutation must be a bounded 2-4 component numeric vector` } as const;
    }
    return { value: [...value] as number[] } as const;
  }
  return { reason: `target property ${targetProperty} is not writable` } as const;
}

export function validateSceneScriptMutations(inventory: SceneScriptInventory, candidates: readonly unknown[]): SceneScriptMutationBatch {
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
    const result = validateBindingValue(binding.targetProperty, candidate.value);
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
