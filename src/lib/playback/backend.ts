// A playable source does not require a library row, UI component or cover artwork.
export type PlaybackTrack = {
  id: string; url: string; nativePath?: string; mediaKind?: "audio" | "video";
  title: string; artist: string; album?: string; duration?: number;
};

export type LoopMode = "order" | "all" | "single" | "shuffle";
export type Transport = "play" | "pause" | "stop" | "clear" | "seek" | "next" | "previous";
export type Phase = "idle" | "ready" | "buffering" | "playing" | "paused" | "ended" | "failed";
export type Observation = {
  phase: Phase;
  playWhenReady: boolean;
  positionMs: number;
  durationMs: number | null;
  sampledAt: number;
  bufferedMs?: number;
};
export type ServiceSnapshot = Observation & {
  epoch: string;
  queue: readonly string[];
  index: number;
  mediaId?: string;
  loopMode: LoopMode;
  sleepTimerMinutes: number;
};

export type LoadRequest = {
  track: PlaybackTrack;
  tracks: readonly PlaybackTrack[];
  source: string;
  context: "ordinary" | "preview" | "restore";
  positionMs: number;
  autoplay: boolean;
  valid?: () => boolean;
  // Run only after successful preparation and before any events from the new source.
  selected?: (current: () => boolean) => void;
};
export type LoadGate = {
  current: () => boolean;
  autoplay: () => boolean;
  selected: () => void;
};
export type Outcome = "completed" | "accepted" | "superseded" | "unavailable" | "blocked" | "failed" | "no-media" | "conflict" | "boundary" | "busy";

export type PlaybackCapabilities = {
  readonly engine: "web-media" | "media3" | "native";
  readonly clock: "performance" | "elapsedRealtime";
  readonly video: boolean;
  readonly analysis: "web-analyser" | "native-frames";
  readonly effects: "web-eq" | "native-eq" | "unavailable";
  readonly backgroundQueue: boolean;
};

// The controller owns ordering. Only a delegated service can advance a queue itself.
export interface PlaybackBackend {
  readonly capabilities: PlaybackCapabilities;
  readonly owner: "desktop" | "service";
  load(request: LoadRequest, gate: LoadGate): Promise<Outcome>;
  transport(action: Transport, positionMs?: number): Promise<Outcome>;
  observe(): Observation | undefined;
  volume(value: number, muted: boolean, gain: number): Promise<void>;
  mode(mode: LoopMode): Promise<void>;
  sleep(minutes: number): Promise<void>;
  release(): void;
}

export const secondsToMs = (value: number) => Number.isFinite(value) ? Math.max(0, Math.round(value * 1000)) : 0;
