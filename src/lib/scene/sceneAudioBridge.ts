import type { AnalysisFrame } from "../../types";

export type SceneAudioFrame = {
  left: Float32Array;
  right: Float32Array;
  bass: number;
  lowMid: number;
  mid: number;
  highMid: number;
  treble: number;
  energy: number;
  beat: number;
};

/**
 * The two audio property forms shipped by Wallpaper Engine effects that are
 * safe to interpret without executing a package's arbitrary SceneScript.
 * They are deliberately structural contracts, not effect-name exceptions:
 * both forms are driven by `engine.registerAudioBuffers()` and occur in
 * material constants across Workshop packages.
 */
export type WpeAudioConstantKind = "gate" | "response";

export type WpeAudioConstantState = {
  initialized?: boolean;
  value?: number;
  smoothed?: number;
  wasActive?: boolean;
  lastSignalAt?: number;
  lastTime?: number;
};

type RawWpeAudioConstant = {
  kind?: unknown;
  defaultValue?: unknown;
  scriptRef?: unknown;
  scriptProperties?: unknown;
  scriptPropertyLinks?: unknown;
  script?: unknown;
  scriptproperties?: unknown;
  value?: unknown;
};

const BIN_COUNT = 64;
const clamp01 = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));

export class SceneAudioBridge {
  private readonly left = new Float32Array(BIN_COUNT);
  private readonly right = new Float32Array(BIN_COUNT);
  private readonly targets = new Float32Array(BIN_COUNT);
  private readonly output: SceneAudioFrame = {
    left: this.left,
    right: this.right,
    bass: 0,
    lowMid: 0,
    mid: 0,
    highMid: 0,
    treble: 0,
    energy: 0,
    beat: 0,
  };
  private autoGain = 1;
  private bassBaseline = 0.04;
  private beatCooldown = 0;

  update(source: AnalysisFrame | undefined, deltaSeconds: number, active = true): SceneAudioFrame {
    const delta = Math.min(0.1, Math.max(1 / 240, Number.isFinite(deltaSeconds) ? deltaSeconds : 1 / 60));
    this.targets.fill(0);
    let peak = 0;
    if (active && source?.source === "nanomusic-current-media" && source.sourceActive && source.frequency.length) {
      const usable = Math.max(1, Math.min(source.frequency.length, 512));
      for (let band = 0; band < BIN_COUNT; band += 1) {
        const start = Math.min(usable - 1, Math.floor((band / BIN_COUNT) ** 1.7 * usable));
        const end = Math.min(usable, Math.max(start + 1, Math.floor(((band + 1) / BIN_COUNT) ** 1.7 * usable)));
        let sumSquares = 0;
        for (let index = start; index < end; index += 1) {
          const value = (source.frequency[index] ?? 0) / 255;
          sumSquares += value * value;
        }
        const raw = Math.sqrt(sumSquares / Math.max(1, end - start));
        const gated = raw <= 0.025 ? 0 : (raw - 0.025) / 0.975;
        this.targets[band] = gated;
        peak = Math.max(peak, gated);
      }
    }

    const desiredGain = peak > 0.015 ? Math.min(4, Math.max(0.7, 0.78 / peak)) : 1;
    const gainRate = desiredGain < this.autoGain ? 0.18 : 0.025;
    this.autoGain += (desiredGain - this.autoGain) * frameRateAdjusted(gainRate, delta);
    const attack = frameRateAdjusted(0.36, delta);
    const release = frameRateAdjusted(0.085, delta);
    for (let index = 0; index < BIN_COUNT; index += 1) {
      const target = clamp01(this.targets[index] * this.autoGain);
      const rate = target > this.left[index] ? attack : release;
      const value = clamp01(this.left[index] + (target - this.left[index]) * rate);
      this.left[index] = value;
      this.right[index] = value;
    }

    const bass = average(this.left, 0, 9);
    const lowMid = average(this.left, 9, 20);
    const mid = average(this.left, 20, 36);
    const highMid = average(this.left, 36, 52);
    const treble = average(this.left, 52, 64);
    const energy = clamp01(bass * 0.34 + lowMid * 0.24 + mid * 0.2 + highMid * 0.13 + treble * 0.09);

    this.beatCooldown = Math.max(0, this.beatCooldown - delta);
    const transient = Math.max(0, bass - this.bassBaseline);
    const beatCandidate = this.beatCooldown <= 0 && bass > 0.08 && transient > Math.max(0.035, this.bassBaseline * 0.32)
      ? clamp01(transient * 4.5)
      : 0;
    if (beatCandidate > 0) this.beatCooldown = 0.18;
    this.bassBaseline += (bass - this.bassBaseline) * frameRateAdjusted(bass > this.bassBaseline ? 0.035 : 0.012, delta);
    this.output.beat = Math.max(beatCandidate, this.output.beat * Math.exp(-delta * 8.5));
    this.output.bass = bass;
    this.output.lowMid = lowMid;
    this.output.mid = mid;
    this.output.highMid = highMid;
    this.output.treble = treble;
    this.output.energy = energy;
    return this.output;
  }

  reset() {
    this.left.fill(0);
    this.right.fill(0);
    this.targets.fill(0);
    this.autoGain = 1;
    this.bassBaseline = 0.04;
    this.beatCooldown = 0;
    this.output.bass = 0;
    this.output.lowMid = 0;
    this.output.mid = 0;
    this.output.highMid = 0;
    this.output.treble = 0;
    this.output.energy = 0;
    this.output.beat = 0;
  }
}

export function silentSceneAudioFrame(): SceneAudioFrame {
  return { left: new Float32Array(BIN_COUNT), right: new Float32Array(BIN_COUNT), bass: 0, lowMid: 0, mid: 0, highMid: 0, treble: 0, energy: 0, beat: 0 };
}

/**
 * Deterministic non-silent input for offscreen acceptance.  It deliberately
 * models a flat spectrum instead of a player or microphone: captures remain
 * reproducible while audio-gated WPE layers (such as circular text and audio
 * bars) can be examined independently of host media playback.
 */
export function constantSceneAudioFrame(level = 0.5): SceneAudioFrame {
  const value = clamp01(level);
  const left = new Float32Array(BIN_COUNT).fill(value);
  const right = new Float32Array(BIN_COUNT).fill(value);
  return {
    left,
    right,
    bass: value,
    lowMid: value,
    mid: value,
    highMid: value,
    treble: value,
    energy: value,
    beat: 0,
  };
}

/**
 * Deterministic, non-flat music-like spectrum for visual acceptance. It is
 * not a substitute for player analysis; it gives shader bars and spectrum
 * effects a repeatable frequency shape so a flat fixture cannot accidentally
 * make a correctly mapped visualizer look unsupported.
 */
export function musicSceneAudioFrame(level = 0.85): SceneAudioFrame {
  const gain = clamp01(level);
  const left = new Float32Array(BIN_COUNT);
  const right = new Float32Array(BIN_COUNT);
  for (let index = 0; index < BIN_COUNT; index += 1) {
    const lowShelf = 0.2 + 0.55 * Math.exp(-index / 18);
    const formants = 0.24 * Math.exp(-(((index - 9) / 5) ** 2))
      + 0.38 * Math.exp(-(((index - 28) / 8) ** 2))
      + 0.3 * Math.exp(-(((index - 48) / 6) ** 2));
    const detail = 0.12 * (0.5 + 0.5 * Math.sin(index * 1.73));
    left[index] = clamp01((lowShelf + formants + detail) * gain);
    right[index] = clamp01((lowShelf + formants * 0.92 + 0.1 * (0.5 + 0.5 * Math.cos(index * 1.37))) * gain);
  }
  const bass = average(left, 0, 9);
  const lowMid = average(left, 9, 20);
  const mid = average(left, 20, 36);
  const highMid = average(left, 36, 52);
  const treble = average(left, 52, 64);
  return {
    left,
    right,
    bass,
    lowMid,
    mid,
    highMid,
    treble,
    energy: clamp01(bass * 0.34 + lowMid * 0.24 + mid * 0.2 + highMid * 0.13 + treble * 0.09),
    beat: gain * 0.35,
  };
}

/** Return the recognised audio contract, without evaluating package code. */
export function wpeAudioConstantKind(value: unknown): WpeAudioConstantKind | undefined {
  const constant = normalizeAudioConstant(value);
  const script = constant?.script;
  if (typeof script !== "string" || !/\bregisterAudioBuffers\s*\(/.test(script)) return undefined;
  if (/\boldState\b/.test(script) && /\bmaxOpacity\b/.test(script) && /\b(?:fadeInDur|fadeOutDur)\b/.test(script)) return "gate";
  const hasPropertyRange = /\b(?:minvalue|maxvalue)\b/i.test(script);
  const hasLocalRange = /\bminimumValue\s*=/.test(script) && /\bmaximumValue\s*=/.test(script);
  if (/\bsmoothValue\b/.test(script) && (hasPropertyRange || hasLocalRange) && /\baudioBuffer\.average\b/.test(script)) return "response";
  return undefined;
}

/**
 * Downsample the player-owned 64 bands into the exact WPE spectrum ABI.  The
 * input is already a post-gate, smoothed linear amplitude, so no byte-domain
 * conversion belongs at this boundary.
 */
export function wpeAudioSpectrum(frame: SceneAudioFrame, channel: "left" | "right", count: number, gain = 1): Float32Array {
  const source = channel === "left" ? frame.left : frame.right;
  const length = Math.max(1, Math.floor(count));
  const output = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = Math.min(source.length - 1, Math.floor(index * source.length / length));
    const end = Math.min(source.length, Math.max(start + 1, Math.floor((index + 1) * source.length / length)));
    let sum = 0;
    for (let sample = start; sample < end; sample += 1) sum += source[sample] ?? 0;
    output[index] = clamp01(gain * sum / Math.max(1, end - start));
  }
  return output;
}

/**
 * Evaluate one recognised WPE audio property.  Unknown scripts return
 * `undefined` and stay on the normal constant path; this is intentionally a
 * tiny ABI adapter, not a general package-script VM.
 */
export function evaluateWpeAudioConstant(
  raw: unknown,
  fallback: unknown,
  frame: SceneAudioFrame,
  userProperties: Readonly<Record<string, unknown>>,
  nowSeconds: number,
  state: WpeAudioConstantState,
): number | undefined {
  const kind = wpeAudioConstantKind(raw);
  if (!kind) return undefined;
  const constant = normalizeAudioConstant(raw);
  if (!constant) return undefined;
  const authored = finiteNumber(constant.value, finiteNumber(fallback, 0));
  const properties = constant.scriptproperties && typeof constant.scriptproperties === "object"
    ? constant.scriptproperties as Record<string, unknown>
    : {};
  const previousTime = state.lastTime;
  const delta = previousTime === undefined
    ? 1 / 60
    : Math.min(0.1, Math.max(0, Number.isFinite(nowSeconds) ? nowSeconds - previousTime : 1 / 60));
  state.lastTime = nowSeconds;

  if (kind === "response") {
    const script = typeof constant.script === "string" ? constant.script : "";
    const resolution = audioResolution(script);
    const frequency = Math.max(0, Math.min(resolution - 1, Math.floor(
      numericDeclaration(script, "sourceFrequency") ?? propertyNumber(properties, "frequency", userProperties, 0),
    )));
    const smoothing = Math.max(0,
      numericDeclaration(script, "smoothingRate") ?? propertyNumber(properties, "smoothing", userProperties, 0));
    const minimum = numericDeclaration(script, "minimumValue") ?? propertyNumber(properties, "minvalue", userProperties, 1);
    const maximum = numericDeclaration(script, "maximumValue") ?? propertyNumber(properties, "maxvalue", userProperties, 1);
    // `registerAudioBuffers(N).average` exposes exactly N scalar bands. Keep
    // this identical to the bounded Script VM instead of applying the old
    // packed-vec4 offset that belongs only to a legacy shader-array ABI.
    const sample = wpeAudioSpectrum(frame, "left", resolution)[frequency] ?? 0;
    const smoothed = Math.min(1, (state.smoothed ?? 0) + (sample - (state.smoothed ?? 0)) * Math.min(1, delta * smoothing));
    state.smoothed = clamp01(smoothed);
    state.initialized = true;
    state.value = authored * (state.smoothed * (maximum - minimum) + minimum);
    return state.value;
  }

  const maxOpacity = clamp01(propertyNumber(properties, "maxOpacity", userProperties, authored));
  const fadeIn = Math.max(1e-4, propertyNumber(properties, "fadeInDur", userProperties, 0.5));
  const fadeOut = Math.max(1e-4, propertyNumber(properties, "fadeOutDur", userProperties, 0.5));
  const hold = Math.max(0, propertyNumber(properties, "timer", userProperties, 0));
  const active = frame.energy > 1e-4 || frame.left.some((sample) => sample > 1e-4);
  if (!state.initialized) {
    state.initialized = true;
    state.value = active ? maxOpacity : 0;
    state.wasActive = active;
    state.lastSignalAt = nowSeconds;
    return state.value;
  }
  if (active) {
    state.lastSignalAt = nowSeconds;
    state.value = mix(state.value ?? 0, maxOpacity, Math.min(1, delta / fadeIn));
  } else if ((nowSeconds - (state.lastSignalAt ?? nowSeconds)) > hold) {
    state.value = mix(state.value ?? 0, 0, Math.min(1, delta / fadeOut));
  }
  state.wasActive = active;
  return clamp01(state.value ?? 0);
}

function normalizeAudioConstant(value: unknown): RawWpeAudioConstant | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as RawWpeAudioConstant;
  if (typeof source.script === "string") return source;
  if (source.kind !== "script" || typeof source.scriptRef !== "string") return undefined;
  const values = source.scriptProperties && typeof source.scriptProperties === "object" && !Array.isArray(source.scriptProperties)
    ? source.scriptProperties as Record<string, unknown>
    : {};
  const links = source.scriptPropertyLinks && typeof source.scriptPropertyLinks === "object" && !Array.isArray(source.scriptPropertyLinks)
    ? source.scriptPropertyLinks as Record<string, unknown>
    : {};
  const scriptproperties = Object.fromEntries(Object.entries(values).map(([name, propertyValue]) => {
    const user = typeof links[name] === "string" ? links[name] : undefined;
    return [name, user ? { value: propertyValue, user } : propertyValue];
  }));
  return { script: source.scriptRef, scriptproperties, value: source.defaultValue };
}

function numericDeclaration(script: string, name: string) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`\\b(?:let|const|var)\\s+${escaped}\\s*=\\s*(-?(?:\\d+(?:\\.\\d*)?|\\.\\d+))\\s*;`).exec(script);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function audioResolution(script: string): 16 | 32 | 64 {
  const direct = /\bregisterAudioBuffers\s*\(\s*(?:engine\.AUDIO_RESOLUTION_)?(16|32|64)\s*\)/.exec(script)?.[1];
  const declared = numericDeclaration(script, "frequencyResolution");
  const value = Number(direct ?? declared);
  return value === 16 || value === 32 || value === 64 ? value : 64;
}

function propertyNumber(properties: Record<string, unknown>, name: string, userProperties: Readonly<Record<string, unknown>>, fallback: number) {
  const value = properties[name];
  if (value && typeof value === "object") {
    const binding = value as { user?: unknown; value?: unknown };
    if (typeof binding.user === "string" && Object.hasOwn(userProperties, binding.user)) return finiteNumber(userProperties[binding.user], finiteNumber(binding.value, fallback));
    return finiteNumber(binding.value, fallback);
  }
  return finiteNumber(value, fallback);
}

function finiteNumber(value: unknown, fallback: number) {
  const result = Number(value);
  return Number.isFinite(result) ? result : fallback;
}

function mix(left: number, right: number, amount: number) {
  return left + (right - left) * clamp01(amount);
}

function average(values: Float32Array, start: number, end: number) {
  let total = 0;
  for (let index = start; index < end; index += 1) total += values[index];
  return clamp01(total / Math.max(1, end - start));
}

function frameRateAdjusted(rateAt60Fps: number, deltaSeconds: number) {
  return 1 - (1 - rateAt60Fps) ** (deltaSeconds * 60);
}
