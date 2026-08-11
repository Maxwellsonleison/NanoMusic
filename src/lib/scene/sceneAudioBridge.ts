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

/** Return the recognised audio contract, without evaluating package code. */
export function wpeAudioConstantKind(value: unknown): WpeAudioConstantKind | undefined {
  if (!value || typeof value !== "object") return undefined;
  const script = (value as RawWpeAudioConstant).script;
  if (typeof script !== "string" || !/\bregisterAudioBuffers\s*\(/.test(script)) return undefined;
  if (/\boldState\b/.test(script) && /\bmaxOpacity\b/.test(script) && /\b(?:fadeInDur|fadeOutDur)\b/.test(script)) return "gate";
  if (/\bsmoothValue\b/.test(script) && /\b(?:minvalue|maxvalue)\b/.test(script) && /\baudioBuffer\.average\b/.test(script)) return "response";
  return undefined;
}

/**
 * Downsample the player-owned 64 bands into the exact WPE spectrum ABI.  The
 * input is already a post-gate, smoothed linear amplitude, so no byte-domain
 * conversion belongs at this boundary.
 */
export function wpeAudioSpectrum(frame: SceneAudioFrame, channel: "left" | "right", count: number): Float32Array {
  const source = channel === "left" ? frame.left : frame.right;
  const length = Math.max(1, Math.floor(count));
  const output = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const start = Math.min(source.length - 1, Math.floor(index * source.length / length));
    const end = Math.min(source.length, Math.max(start + 1, Math.floor((index + 1) * source.length / length)));
    let sum = 0;
    for (let sample = start; sample < end; sample += 1) sum += source[sample] ?? 0;
    output[index] = clamp01(sum / Math.max(1, end - start));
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
  const constant = raw as RawWpeAudioConstant;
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
    const frequency = Math.max(0, Math.min(63, Math.floor(propertyNumber(properties, "frequency", userProperties, 0))));
    const smoothing = Math.max(0, propertyNumber(properties, "smoothing", userProperties, 0));
    const minimum = propertyNumber(properties, "minvalue", userProperties, 1);
    const maximum = propertyNumber(properties, "maxvalue", userProperties, 1);
    const sample = frame.left[frequency * 4 + 2] ?? frame.left[frequency] ?? 0;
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
