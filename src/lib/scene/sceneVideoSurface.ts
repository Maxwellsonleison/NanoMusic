import * as THREE from "three";

/** Explicit video samples use scene time, never the music playback position. */
export function sceneVideoTime(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || !Number.isFinite(duration) || duration <= 0) return 0;
  return ((Math.max(0, seconds) % duration) + duration) % duration;
}

/** Bring equal-duration layers back into phase without flushing the decoder. */
export function sceneVideoSyncRate(time: number, referenceTime: number, duration: number): number {
  if (!Number.isFinite(time) || !Number.isFinite(referenceTime) || !Number.isFinite(duration) || duration <= 0) return 1;
  const half = duration / 2;
  const drift = ((referenceTime - time + half) % duration + duration) % duration - half;
  if (Math.abs(drift) <= 1 / 30) return 1;
  return Math.min(1.1, Math.max(0.9, 1 + drift / 2));
}

/** One muted decoder and GPU surface per extracted TEX movie. */
export class SceneVideoSurface {
  readonly video = document.createElement("video");
  readonly texture: THREE.VideoTexture;
  private readonly lifetime = new AbortController();
  private desiredPlaying = false;
  private disposed = false;
  private seekQueue: Promise<void> = Promise.resolve();
  private liveSeekCount = 0;
  private exactSeekCount = 0;
  private seekingEvents = 0;
  private waitingEvents = 0;
  readonly ready: Promise<void>;
  readonly url: string;
  private readonly options: { continuousPlayback?: boolean };

  constructor(url: string, options: { continuousPlayback?: boolean } = {}) {
    this.url = url;
    this.options = options;
    const video = this.video;
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.playsInline = true;
    video.loop = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
    video.addEventListener("seeking", () => { this.seekingEvents++; }, { signal: this.lifetime.signal });
    video.addEventListener("waiting", () => { this.waitingEvents++; }, { signal: this.lifetime.signal });
    this.texture = new THREE.VideoTexture(video);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.ready = this.waitFor("loadeddata", () => video.readyState >= 2).then(() => {
      if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight) {
        throw new Error("Embedded movie has no decodable video track");
      }
      // The common sampler/UV ABI reads image.width/height, not videoWidth.
      video.width = video.videoWidth;
      video.height = video.videoHeight;
      this.texture.needsUpdate = true;
    });
    video.src = url;
    video.load();
  }

  private waitFor(event: string, complete: () => boolean): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("Scene video disposed"));
    if (complete()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const done = (error?: Error) => {
        clearTimeout(timer);
        this.video.removeEventListener(event, onEvent);
        this.video.removeEventListener("error", onError);
        this.lifetime.signal.removeEventListener("abort", onAbort);
        error ? reject(error) : resolve();
      };
      const onEvent = () => { if (complete()) done(); };
      const onError = () => done(new Error(`Embedded video decode failed: ${this.video.error?.code ?? "unknown"}`));
      const onAbort = () => done(new Error("Scene video disposed"));
      const timer = setTimeout(() => done(new Error(`Embedded video ${event} timed out`)), 20_000);
      this.video.addEventListener(event, onEvent);
      this.video.addEventListener("error", onError);
      this.lifetime.signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  setPlaying(playing: boolean, seconds: number) {
    if (this.disposed) return;
    // Continuous playback keeps the decoder running through slow graph
    // frames. Explicit frame captures use seek() to sample an exact time.
    if (!this.options.continuousPlayback && !this.video.seeking) {
      const target = sceneVideoTime(seconds, this.video.duration);
      const drift = Math.abs(this.video.currentTime - target);
      if (drift > 0.15 && drift < this.video.duration - 0.15) {
        this.liveSeekCount++;
        this.video.currentTime = target;
      }
    }
    if (this.desiredPlaying === playing) return;
    this.desiredPlaying = playing;
    if (playing) void this.video.play().catch(() => { this.desiredPlaying = false; });
    else {
      this.video.pause();
      this.video.playbackRate = 1;
    }
  }

  /** Serialize exact seeks; never upload the frame preceding `seeked`. */
  seek(seconds: number): Promise<void> {
    const operation = this.seekQueue.then(async () => {
      if (this.disposed) throw new Error("Scene video disposed");
      await this.ready;
      this.desiredPlaying = false;
      this.video.pause();
      this.video.playbackRate = 1;
      const target = sceneVideoTime(seconds, this.video.duration);
      if (this.video.seeking || Math.abs(this.video.currentTime - target) > 1e-7) {
        // Register before assigning currentTime (cached seeks can finish fast).
        const ready = this.waitFor("seeked", () => !this.video.seeking && Math.abs(this.video.currentTime - target) < 1e-5);
        this.exactSeekCount++;
        this.video.currentTime = target;
        await ready;
      }
      this.texture.needsUpdate = true;
    });
    this.seekQueue = operation.catch(() => undefined);
    return operation;
  }

  evidence() {
    const quality = this.video.getVideoPlaybackQuality?.();
    return { url: this.url, duration: this.video.duration, time: this.video.currentTime,
      width: this.video.videoWidth, height: this.video.videoHeight, muted: this.video.muted,
      paused: this.video.paused, seeking: this.video.seeking, readyState: this.video.readyState,
      liveSeekCount: this.liveSeekCount, exactSeekCount: this.exactSeekCount,
      clockMode: this.options.continuousPlayback ? "decoder-continuous" : "scene-corrected",
      seekingEvents: this.seekingEvents, waitingEvents: this.waitingEvents,
      totalVideoFrames: quality?.totalVideoFrames, droppedVideoFrames: quality?.droppedVideoFrames };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetime.abort();
    this.video.pause();
    this.video.removeAttribute("src");
    this.video.load();
    this.texture.dispose();
  }
}
