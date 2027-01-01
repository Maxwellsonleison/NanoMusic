import { invoke } from "@tauri-apps/api/core";
import { runtimePlatform } from "./platform.ts";
import type { NativePcmFrame } from "./nativeAnalysis.ts";
import { NativeRequestAccounting } from "./nativeRequestAccounting.ts";

export type NativePlaybackState = {
  backend: "media3"; mediaId: string | null; queue: string[]; index: number;
  playing: boolean; playWhenReady: boolean; positionMs: number; durationMs: number;
  bufferedMs: number; playbackState: number; repeatMode: number; shuffle: boolean;
  volume: number; error: string | null; sampledAtMs: number; sleepRemainingMs: number;
  queueRevision?: number; serviceEpoch?: string; snapshotSequence?: number;
  analysis?: NativePcmFrame;
  bridgeTiming?: Record<string, number>;
  analysisStats?: Record<string, number | boolean>;
};
type SnapshotResponse = Omit<NativePlaybackState, "queue"> & { queue?: string[] };

/** One outstanding request, with transport time included in the 10 Hz budget. */
export function nativePlaybackPollDelay(analysis: boolean, playing: boolean, hasMedia: boolean, elapsedMs: number) {
  const period = analysis && playing ? 100 : hasMedia ? 250 : 1000;
  return Math.max(16, period - Math.max(0, Number.isFinite(elapsedMs) ? elapsedMs : 0));
}

// A sparse response refers to the queue known when its request left the bridge.
// Never pair a late sparse response with a different queue or a restarted service.
export function mergeNativeSnapshot(previous: NativePlaybackState | undefined, incoming: SnapshotResponse, sentQueue?: NativePlaybackState): NativePlaybackState | undefined {
  if (previous) {
    if (incoming.sampledAtMs < previous.sampledAtMs) return previous;
    if (previous.serviceEpoch === incoming.serviceEpoch && incoming.snapshotSequence !== undefined &&
        incoming.snapshotSequence <= (previous.snapshotSequence ?? -1)) return previous;
    if (previous.serviceEpoch && incoming.serviceEpoch && BigInt(incoming.serviceEpoch) < BigInt(previous.serviceEpoch)) return previous;
  }
  if (incoming.queue) return { ...incoming, queue: incoming.queue };
  const base = [sentQueue, previous].find(state => state && state.serviceEpoch === incoming.serviceEpoch &&
    state.queueRevision === incoming.queueRevision);
  return base ? { ...incoming, queue: base.queue } : undefined;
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
    if (state === this.state) return state;
    const started = state.playing && (!this.state?.playing || this.state.mediaId !== state.mediaId);
    this.state = state;
    this.lastError = undefined;
    for (const listener of this.listeners) listener(state);
    if (started) window.dispatchEvent(new Event("nanomusic:native-playback-started"));
    return state;
  }
  private pollPending?: Promise<NativePlaybackState>;
  command(action: string, args: Record<string, unknown> = {}) {
    if (action !== "state") return this.send(action, args);
    return this.pollPending ??= this.send(action, args).finally(() => { this.pollPending = undefined; });
  }
  private async send(action: string, args: Record<string, unknown>, full = false): Promise<NativePlaybackState> {
    const known = full ? undefined : this.state;
    const sent = performance.now();
    const requestId = this.requests.begin(action, sent);
    let state: SnapshotResponse;
    try {
      state = await invoke<SnapshotResponse>("android_media", { request: { op: "playback", action,
        includeAnalysis: this.analysisEnabled && !document.hidden, knownQueueRevision: known?.queueRevision ?? -1, ...args } });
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
    const next = mergeNativeSnapshot(this.state, state, known);
    if (next) return this.publish(next);
    if (full) throw new Error("Missing native playback queue");
    return this.send("state", {}, true);
  }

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
