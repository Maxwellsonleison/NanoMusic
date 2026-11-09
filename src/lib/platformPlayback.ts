import { invoke } from "@tauri-apps/api/core";
import { runtimePlatform } from "./platform.ts";
import type { NativePcmFrame } from "./nativeAnalysis.ts";
import { NativeRequestAccounting } from "./nativeRequestAccounting.ts";

export type NativePlaybackState = {
  backend: "media3"; mediaId: string | null; queue: string[]; index: number;
  playing: boolean; playWhenReady: boolean; positionMs: number; durationMs: number;
  bufferedMs: number; playbackState: number; repeatMode: number; shuffle: boolean;
  volume: number; error: string | null; sampledAtMs: number; sleepRemainingMs: number;
  queueRevision?: number;
  analysis?: NativePcmFrame;
  bridgeTiming?: Record<string, number>;
  analysisStats?: Record<string, number | boolean>;
};
export type NativeQueueTrack = { path: string; title: string; artist: string; album?: string; coverPath?: string };

/** One outstanding request, with transport time included in the 10 Hz budget. */
export function nativePlaybackPollDelay(analysis: boolean, playing: boolean, hasMedia: boolean, elapsedMs: number) {
  const period = analysis && playing ? 100 : hasMedia ? 250 : 1000;
  return Math.max(16, period - Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0));
}

/** Native playback is authoritative. No HTMLAudioElement is started by this adapter. */
class AndroidPlayback {
  private listeners = new Set<(state: NativePlaybackState) => void>();
  private errors = new Set<(error: unknown) => void>();
  private timer?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private lastError?: string;
  state?: NativePlaybackState;
  private analysisEnabled = false;
  private sequence = 0;
  private readonly recentCommands: Array<Record<string, unknown>> = [];
  private readonly requests = new NativeRequestAccounting();

  diagnostics() { return { sequence: this.sequence, recent: this.recentCommands.slice(), requestAccounting: this.requests.snapshot(performance.now()) }; }

  setAnalysisEnabled(enabled: boolean) { this.analysisEnabled = enabled; }

  private publish(state: NativePlaybackState) {
    if (this.state && state.sampledAtMs < this.state.sampledAtMs) return this.state;
    const started = state.playing && (!this.state?.playing || this.state.mediaId !== state.mediaId);
    state.queue ??= this.state?.queue ?? [];
    this.state = state;
    this.lastError = undefined;
    for (const listener of this.listeners) listener(state);
    if (started) window.dispatchEvent(new Event("nanomusic:native-playback-started"));
    return state;
  }
  async command(action: string, args: Record<string, unknown> = {}) {
    const sent = performance.now();
    const requestId = this.requests.begin(action, sent);
    let state: NativePlaybackState;
    try {
      state = await invoke<NativePlaybackState>("android_media", { request: { op: "playback", action,
        includeAnalysis: this.analysisEnabled && !document.hidden, knownQueueRevision: this.state?.queueRevision ?? -1, ...args } });
    } catch (error) {
      this.requests.settle(requestId, "rejected", performance.now(), error);
      throw error;
    }
    const received = performance.now();
    this.requests.settle(requestId, "resolved", received);
    const rawReason = state.analysis?.reason;
    if (state.analysis && received - sent > 500) state.analysis = { ...state.analysis, available: false, reason: "bridge-delay" };
    this.recentCommands.push({ sequence: ++this.sequence, requestId, action, sent, received, rttMs: received - sent,
      playing: state.playing, mediaId: state.mediaId, positionMs: state.positionMs, sampledAtMs: state.sampledAtMs,
      available: state.analysis?.available, reason: state.analysis?.reason, rawReason, ageMs: state.analysis?.ageMs,
      offsetMs: state.analysis?.offsetMs, presentationMs: state.analysis?.presentationMs,
      pcmSequence: state.analysis?.sequence, generation: state.analysis?.generation, rms: state.analysis?.rms,
      peakBin: state.analysis?.frequency.length ? state.analysis.frequency.indexOf(Math.max(...state.analysis.frequency)) : -1,
      bridgeTiming: state.bridgeTiming, analysisStats: state.analysisStats });
    if (this.recentCommands.length > 240) this.recentCommands.shift();
    return this.publish(state);
  }
  load(tracks: NativeQueueTrack[], index: number) { return this.command("load", { tracks, index }); }
  toggle() { return this.command(this.state?.playWhenReady ? "pause" : "play"); }
  seek(positionMs: number) { return this.command("seek", { positionMs: Math.round(Math.max(0, positionMs)) }); }

  subscribe(listener: (state: NativePlaybackState) => void, error: (error: unknown) => void) {
    this.listeners.add(listener); this.errors.add(error);
    if (this.state) listener(this.state);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener); this.errors.delete(error);
      if (!this.listeners.size) { ++this.generation; clearTimeout(this.timer); document.removeEventListener("visibilitychange", this.visibility); }
    };
  }
  private visibility = () => { clearTimeout(this.timer); this.startPolling(); };
  private start() { document.addEventListener("visibilitychange", this.visibility); this.startPolling(); }
  private startPolling() {
    const generation = ++this.generation;
    const poll = async () => {
      if (generation !== this.generation || !this.listeners.size || document.hidden) return;
      const started = performance.now();
      try { await this.command("state"); }
      catch (error) {
        if (String(error) !== this.lastError) for (const handler of this.errors) handler(error);
        this.lastError = String(error);
      }
      if (generation === this.generation) this.timer = setTimeout(poll, nativePlaybackPollDelay(
        this.analysisEnabled, Boolean(this.state?.playing), Boolean(this.state?.mediaId), performance.now() - started));
    };
    void poll();
  }
}

export function platformPlaybackAdapter() {
  return runtimePlatform() === "android" && "__TAURI_INTERNALS__" in window ? new AndroidPlayback() : undefined;
}
