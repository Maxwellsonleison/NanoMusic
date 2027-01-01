import type { LoadGate, LoadRequest, Observation, Outcome, PlaybackBackend, PlaybackTrack, Transport } from "./backend.ts";
import { secondsToMs } from "./backend.ts";
import { macAudioDuration } from "../macAudioDuration.ts";
import { EqualizerStore } from "./equalizerStore.ts";
import { WebEffects } from "./webEffects.ts";
import type { EffectStatus } from "./webEffects.ts";
import type { EqSettings } from "./equalizer.ts";

type Dependencies = {
  video: () => HTMLVideoElement | null;
  mac: () => boolean;
  accessible: (track: PlaybackTrack) => Promise<boolean> | undefined;
  prepareOgg: (track: PlaybackTrack, protectedPath?: string) => Promise<{ path: string; url: string }>;
  graphReady: (bins: number) => void;
};

export class WebMediaBackend implements PlaybackBackend {
  readonly owner = "desktop";
  readonly capabilities = { engine: "web-media", clock: "performance", video: true, analysis: "web-analyser", effects: "web-eq", backgroundQueue: false } as const;
  readonly deps: Dependencies;
  audio?: HTMLAudioElement;
  active?: HTMLMediaElement;
  private effects?: WebEffects;
  externalEffects?: (settings: EqSettings) => EffectStatus;
  readonly equalizer = new EqualizerStore(settings => {
    if (this.externalEffects) return this.externalEffects(settings);
    if (!this.track) return "pending";
    if (this.track?.mediaKind === "video") return "video";
    return this.effects?.apply(settings, this.context?.state === "suspended") ?? "pending";
  });
  get analyser() { return this.effects?.analyser; }
  private context?: AudioContext;
  private track?: PlaybackTrack;
  private preparedPath?: string;
  private removeSeek?: () => void;
  private detach?: () => void;
  private buffering = false;

  constructor(deps: Dependencies) { this.deps = deps; }

  relinquish() {
    this.active?.pause();
    this.removeSeek?.();
    this.removeSeek = undefined;
    this.active = undefined;
    this.track = undefined;
    this.resetEffects();
  }

  private resetEffects() {
    const { settings } = this.equalizer.getSnapshot();
    const video = this.track?.mediaKind === "video";
    const status = this.effects?.apply(video || !this.track ? { ...settings, enabled: false } : settings, true);
    this.equalizer.route(video ? "video" : this.track && status ? status : "pending", this.context?.sampleRate);
  }

  attach(audio: HTMLAudioElement, notify: (event: string, media: HTMLMediaElement) => void) {
    this.audio = audio;
    const events = ["play", "playing", "pause", "waiting", "loadedmetadata", "timeupdate", "ended", "error", "seeking", "seeked"];
    const elements = [audio, this.deps.video()].filter((el): el is HTMLAudioElement | HTMLVideoElement => !!el);
    const listener = (event: Event) => {
      const media = this.active;
      if (!media || event.currentTarget !== media) return;
      // The visible player has a higher resolution analysis clock. Keep a clock
      // anchor while requestAnimationFrame is suspended in the background.
      if (event.type === "timeupdate" && !document.hidden) return;
      if (event.type === "ended" && !media.ended || event.type === "error" && !media.error ||
          event.type === "pause" && !media.paused || event.type === "play" && media.paused) return;
      if (event.type === "waiting") this.buffering = true;
      if (media === this.audio && (event.type === "seeking" || event.type === "pause")) this.resetEffects();
      if (media === this.audio && event.type === "seeked" && this.analyser) this.deps.graphReady(this.analyser.frequencyBinCount);
      if (["playing", "pause", "ended", "error"].includes(event.type)) this.buffering = false;
      notify(event.type, media);
    };
    for (const media of elements) for (const event of events) media.addEventListener(event, listener);
    this.detach = () => {
      for (const media of elements) for (const event of events) media.removeEventListener(event, listener);
    };
  }

  private ensureGraph() {
    const audio = this.audio;
    if (!audio || this.active !== audio) return;
    if (!this.context) {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = .82;
      context.createMediaElementSource(audio).connect(analyser);
      this.effects = new WebEffects(context, analyser);
      this.context = context;
      this.resetEffects();
      this.deps.graphReady(analyser.frequencyBinCount);
    }
    void this.context.resume();
  }

  observe(): Observation | undefined {
    const media = this.active;
    if (!media) return;
    const seconds = this.deps.mac() && media === this.audio ? macAudioDuration(media.duration, this.track) : media.duration;
    return {
      phase: media.error ? "failed" : media.ended ? "ended" : media.paused ? "paused" :
        this.buffering || media.readyState < 3 ? "buffering" : "playing",
      playWhenReady: !media.paused && !media.ended,
      positionMs: media.currentTime * 1000,
      durationMs: seconds > 0 && Number.isFinite(seconds) ? secondsToMs(seconds) : null,
      sampledAt: performance.now(),
    };
  }

  async load(request: LoadRequest, gate: LoadGate): Promise<Outcome> {
    const track = request.track;
    const media = track.mediaKind === "video" ? this.deps.video() : this.audio;
    if (!media) return "no-media";
    const check = request.autoplay || request.context !== "ordinary" ? this.deps.accessible(track) : undefined;
    if (check && !(await check)) return "unavailable";
    if (!gate.current()) return "superseded";
    const prepared = this.deps.mac() && media === this.audio && /\.ogg$/i.test(track.nativePath ?? "")
      ? await this.deps.prepareOgg(track, this.preparedPath) : undefined;
    if (!gate.current()) return "superseded";

    this.removeSeek?.();
    this.removeSeek = undefined;
    this.active?.pause();
    this.preparedPath = prepared?.path;
    this.active = media;
    this.track = track;
    this.resetEffects();
    if (this.analyser) this.deps.graphReady(this.analyser.frequencyBinCount);
    this.buffering = false;
    gate.selected();
    media.src = prepared?.url ?? track.url;
    media.load();
    if (request.positionMs > 0) {
      const seek = () => {
        if (gate.current()) media.currentTime = request.positionMs / 1000;
      };
      if (media.readyState >= 1) seek();
      else {
        media.addEventListener("loadedmetadata", seek, { once: true });
        this.removeSeek = () => media.removeEventListener("loadedmetadata", seek);
      }
    }
    if (!gate.autoplay()) return "completed";
    return this.transport("play");
  }

  async transport(action: Transport, positionMs = 0): Promise<Outcome> {
    const media = this.active;
    if (!media) return action === "clear" ? "completed" : "no-media";
    switch (action) {
      case "play":
        this.ensureGraph();
        try {
          await media.play();
          return media.paused ? "superseded" : media.readyState >= 3 ? "completed" : "accepted";
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") return "superseded";
          return media.error ? "failed" : "blocked";
        }
      case "pause": media.pause(); break;
      case "clear":
        this.removeSeek?.();
        this.active = undefined;
        this.track = undefined;
        this.resetEffects();
        this.preparedPath = undefined;
        media.pause();
        media.removeAttribute("src");
        media.load();
        break;
      case "stop": media.pause(); media.currentTime = 0; break;
      case "seek":
        media.currentTime = Math.max(0, Math.min(positionMs / 1000, (this.observe()?.durationMs ?? positionMs) / 1000));
        return media.seeking ? "accepted" : "completed";
      default: return "failed";
    }
    return "completed";
  }

  async volume(value: number, muted: boolean, gain: number) {
    const silence = this.audio && !this.audio.muted && this.audio.volume > 0 && (muted || value * gain === 0);
    for (const media of [this.audio, this.deps.video()]) {
      if (media) { media.volume = value * gain; media.muted = muted; }
    }
    if (silence && !this.externalEffects) this.resetEffects();
  }
  // Desktop queue policy and timer run in the host.
  async mode() {}
  async sleep() {}

  release() {
    this.detach?.();
    this.removeSeek?.();
    this.active?.pause();
    this.effects?.release();
    this.effects = undefined;
    this.equalizer.route("pending");
    void this.context?.close();
    this.context = undefined;
    this.preparedPath = undefined;
    this.active = undefined;
    this.audio = undefined;
    this.track = undefined;
    this.detach = this.removeSeek = undefined;
  }
}
