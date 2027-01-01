import type { NativePlaybackState } from "../platformPlayback.ts";
import type { LoadGate, LoadRequest, LoopMode, Outcome, PlaybackBackend, ServiceSnapshot, Transport } from "./backend.ts";

type Bridge = {
  state?: NativePlaybackState;
  command(action: string, args?: Record<string, unknown>): Promise<NativePlaybackState>;
};

export function serviceSnapshot(state: NativePlaybackState): ServiceSnapshot {
  return {
    epoch: state.serviceEpoch ?? "legacy",
    mediaId: state.mediaId ?? undefined,
    index: state.mediaId ? state.index : -1,
    queue: state.queue,
    phase: state.error ? "failed" : !state.mediaId ? "idle" : state.playing ? "playing" :
      state.playbackState === 4 ? "ended" : state.playWhenReady && state.playbackState === 2 ? "buffering" : "paused",
    playWhenReady: state.playWhenReady,
    positionMs: state.positionMs,
    durationMs: state.durationMs || null,
    bufferedMs: state.bufferedMs,
    sampledAt: state.sampledAtMs,
    loopMode: state.shuffle ? "shuffle" : state.repeatMode === 1 ? "single" : state.repeatMode === 2 ? "all" : "order",
    sleepTimerMinutes: Math.ceil(state.sleepRemainingMs / 60000),
  };
}

export class Media3Backend implements PlaybackBackend {
  readonly owner = "service";
  readonly capabilities = { engine: "media3", clock: "elapsedRealtime", video: false, analysis: "native-frames", effects: "unavailable", backgroundQueue: true } as const;
  private readonly bridge: Bridge;
  constructor(bridge: Bridge) { this.bridge = bridge; }

  observe() { return this.bridge.state && serviceSnapshot(this.bridge.state); }

  async load(request: LoadRequest, gate: LoadGate): Promise<Outcome> {
    const { track, tracks, source, context, positionMs } = request;
    const index = tracks.findIndex(item => item.id === track.id);
    if (index < 0 || !track.nativePath) return "unavailable";
    const items = tracks.map(item => ({
      path: item.nativePath, title: item.title, artist: item.artist, album: item.album, source,
    }));
    const action = context === "preview" ? "preview" : context === "ordinary" ? "load" :
      gate.autoplay() ? "restorePlaying" : "restorePaused";
    const result = await this.bridge.command(action, { tracks: items, index, positionMs: Math.round(positionMs) });
    if (!gate.current()) return "superseded";
    if (result.error) return "failed";
    gate.selected();
    // Preparing a queue is not evidence that sound is already playing.
    if (result.mediaId !== track.nativePath) return "accepted";
    return result.playing === gate.autoplay() ? "completed" : "accepted";
  }

  async transport(action: Transport, positionMs = 0): Promise<Outcome> {
    const state = await this.bridge.command(action, action === "seek" ? { positionMs: Math.max(0, Math.round(positionMs)) } : {});
    if (state.error) return "failed";
    if (action === "play" && state.playing || action === "pause" && !state.playWhenReady ||
        action === "clear" && !state.mediaId || action === "stop" && !state.playWhenReady && state.positionMs === 0) return "completed";
    return "accepted";
  }

  async volume(value: number, muted: boolean, gain: number) {
    await this.bridge.command(gain === 1 ? "volume" : "fadeVolume", { volume: muted ? 0 : value * gain });
  }
  async mode(repeatMode: LoopMode) { await this.bridge.command("repeat", { repeatMode }); }
  async sleep(minutes: number) { await this.bridge.command("sleep", { milliseconds: Math.round(minutes * 60000) }); }
  // The service outlives the view. Its subscriber owns the bridge polling lifetime.
  release() {}
}
