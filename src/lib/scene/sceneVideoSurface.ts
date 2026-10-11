import * as THREE from "three";

/** Video time belongs to the evaluated Scene frame, never to the music clock. */
export function sceneVideoTime(seconds: number, duration: number): number {
  if (!Number.isFinite(seconds) || !Number.isFinite(duration) || duration <= 0) return 0;
  return ((Math.max(0, seconds) % duration) + duration) % duration;
}

/** One muted decoder and GPU surface per extracted TEX movie. */
export class SceneVideoSurface {
  readonly video = document.createElement("video");
  readonly texture: THREE.VideoTexture;
  private readonly lifetime = new AbortController();
  private desiredPlaying = false;
  private disposed = false;
  private seekQueue: Promise<void> = Promise.resolve();
  readonly ready: Promise<void>;
  readonly url: string;

  constructor(url: string) {
    this.url = url;
    const video = this.video;
    video.muted = true;
    video.defaultMuted = true;
    video.volume = 0;
    video.playsInline = true;
    video.loop = true;
    video.preload = "auto";
    video.crossOrigin = "anonymous";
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
    const target = sceneVideoTime(seconds, this.video.duration);
    // Correct discontinuities/clock drift, without starting a decoder seek on
    // every animation frame. Fixed captures use seek() and await completion.
    const drift = Math.abs(this.video.currentTime - target);
    if (!this.video.seeking && drift > 0.15 && drift < this.video.duration - 0.15) this.video.currentTime = target;
    if (this.desiredPlaying === playing) return;
    this.desiredPlaying = playing;
    if (playing) void this.video.play().catch(() => { this.desiredPlaying = false; });
    else this.video.pause();
  }

  /** Serialize exact seeks; never upload the frame preceding `seeked`. */
  seek(seconds: number): Promise<void> {
    const operation = this.seekQueue.then(async () => {
      if (this.disposed) throw new Error("Scene video disposed");
      await this.ready;
      this.desiredPlaying = false;
      this.video.pause();
      const target = sceneVideoTime(seconds, this.video.duration);
      if (this.video.seeking || Math.abs(this.video.currentTime - target) > 1e-7) {
        // Register before assigning currentTime (cached seeks can finish fast).
        const ready = this.waitFor("seeked", () => !this.video.seeking && Math.abs(this.video.currentTime - target) < 1e-5);
        this.video.currentTime = target;
        await ready;
      }
      this.texture.needsUpdate = true;
    });
    this.seekQueue = operation.catch(() => undefined);
    return operation;
  }

  evidence() {
    return { url: this.url, duration: this.video.duration, time: this.video.currentTime,
      width: this.video.videoWidth, height: this.video.videoHeight, muted: this.video.muted,
      paused: this.video.paused, seeking: this.video.seeking, readyState: this.video.readyState };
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
