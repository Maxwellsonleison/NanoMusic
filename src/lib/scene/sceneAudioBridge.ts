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

function average(values: Float32Array, start: number, end: number) {
  let total = 0;
  for (let index = start; index < end; index += 1) total += values[index];
  return clamp01(total / Math.max(1, end - start));
}

function frameRateAdjusted(rateAt60Fps: number, deltaSeconds: number) {
  return 1 - (1 - rateAt60Fps) ** (deltaSeconds * 60);
}
