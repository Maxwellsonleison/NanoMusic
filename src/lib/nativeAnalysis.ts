import type { AnalysisFrame } from "../types.ts";

export type NativePcmFrame = {
  available: boolean; reason: string; frequency: number[]; timeDomain: number[];
  sampleRate: number; fftSize: number; presentationMs: number; offsetMs: number;
  ageMs: number; sequence: number; generation: number; rms: number;
};

export function clearNativeAnalysis(target: AnalysisFrame) {
  target.source = "none"; target.sourceActive = false;
  target.frequency.fill(0); target.timeDomain.fill(128);
  target.energy = target.bass = target.mid = target.treble = target.beat = 0;
}

/** Reuses the shared consumer contract with data decoded by our native player. */
export function applyNativeAnalysis(target: AnalysisFrame, state: { playing: boolean; mediaId?: string | null; analysis?: NativePcmFrame }) {
  const frame = state.analysis;
  if (!state.playing || !state.mediaId || !frame?.available || frame.ageMs > 1000 || Math.abs(frame.offsetMs) > 250
    || frame.fftSize !== 2048 || frame.frequency.length !== 1024 || frame.timeDomain.length !== 1024 || !(frame.sampleRate > 0)) {
    clearNativeAnalysis(target); return;
  }
  if (target.frequency.length !== 1024) target.frequency = new Uint8Array(1024);
  if (target.timeDomain.length !== 1024) target.timeDomain = new Uint8Array(1024);
  const byte = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(255, Math.round(value))) : 0;
  for (let index = 0; index < 1024; index++) { target.frequency[index] = byte(frame.frequency[index]); target.timeDomain[index] = byte(frame.timeDomain[index]); }
  const band = (low: number, high: number) => {
    const start = Math.max(1, Math.floor(low * frame.fftSize / frame.sampleRate));
    const end = Math.min(1024, Math.ceil(high * frame.fftSize / frame.sampleRate));
    let sum = 0;
    for (let index = start; index < end; index++) sum += target.frequency[index];
    return end > start ? sum / (end - start) / 255 : 0;
  };
  const bass = band(20, 250);
  const transient = Math.max(0, bass - target.bass);
  target.source = "nanomusic-current-media"; target.sourceActive = true;
  target.backend = "media3"; target.sampleRate = frame.sampleRate; target.fftSize = frame.fftSize;
  target.presentationMs = frame.presentationMs;
  target.bass += (bass - target.bass) * .65;
  target.mid += (band(250, 2000) - target.mid) * .6;
  target.treble += (band(2000, 12000) - target.treble) * .55;
  target.energy = Math.min(1, Math.max(0, Number.isFinite(frame.rms) ? frame.rms * 4 : 0));
  target.beat = Math.max(target.beat * .3, Math.min(1, transient * 3.8));
}
