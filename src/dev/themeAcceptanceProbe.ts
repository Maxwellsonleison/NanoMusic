// Loaded before React/theme modules. Test-only instrumentation, absent from product entry.
export function installAcceptanceProbe() {
  const later = window.setTimeout.bind(window),
    clear = window.clearTimeout.bind(window),
    request = window.requestAnimationFrame.bind(window),
    cancel = window.cancelAnimationFrame.bind(window);
  const errors: string[] = [];
  window.addEventListener("error", (event) => errors.push(event.message));
  window.addEventListener("unhandledrejection", (event) =>
    errors.push(String(event.reason)),
  );
  const timers = new Set<number>(),
    frames = new Set<number>(),
    urls = new Set<string>(),
    videos: WeakRef<HTMLVideoElement>[] = [];
  const samples: { durationMs: number; gapMs: number | null; frameTimeMs: number }[] = [];
  let recording = false,
    previous: number | undefined;
  window.setTimeout = ((
    fn: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    const id = later(() => {
      timers.delete(id);
      if (typeof fn === "function") fn(...args);
    }, delay);
    timers.add(id);
    return id;
  }) as typeof setTimeout;
  window.clearTimeout = (id) => {
    if (id !== undefined) timers.delete(id);
    clear(id);
  };
  window.requestAnimationFrame = (fn) => {
    const id = request((time) => {
      frames.delete(id);
      const start = performance.now();
      try {
        fn(time);
      } finally {
        if (recording) {
          samples.push({
            durationMs: performance.now() - start,
            // Several independent callbacks can share one display timestamp.
            // Such callbacks are not additional frames or zero-length gaps.
            gapMs: previous === undefined || previous === time ? null : time - previous,
            frameTimeMs: time,
          });
          previous = time;
        }
      }
    });
    frames.add(id);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    frames.delete(id);
    cancel(id);
  };
  const create = URL.createObjectURL.bind(URL),
    revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (object) => {
    const url = create(object);
    urls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    urls.delete(url);
    revoke(url);
  };
  const load = HTMLMediaElement.prototype.load;
  HTMLMediaElement.prototype.load = function () {
    if (
      this instanceof HTMLVideoElement &&
      !videos.some((ref) => ref.deref() === this)
    )
      videos.push(new WeakRef(this));
    return load.call(this);
  };
  return {
    errors,
    delay: (ms: number) => new Promise<void>((resolve) => later(resolve, ms)),
    start() {
      samples.length = 0;
      recording = true;
      previous = undefined;
    },
    stop() {
      recording = false;
      return samples.slice();
    },
    snapshot() {
      // React sets src without calling load(); include live DOM media as a
      // positive control as well as WeakRefs retained during detached cleanup.
      for (const v of document.querySelectorAll("video"))
        if (!videos.some((ref) => ref.deref() === v))
          videos.push(new WeakRef(v));
      return {
        documentHidden: document.hidden,
        connectedVideosWithSource: [
          ...document.querySelectorAll("video"),
        ].filter((v) => v.getAttribute("src")).length,
        playingVideos: [...document.querySelectorAll("video")].filter(
          (v) => !v.paused && v.readyState >= 2,
        ).length,
        timers: timers.size,
        raf: frames.size,
        objectUrls: urls.size,
        videosWithSource: videos.filter((r) => r.deref()?.getAttribute("src"))
          .length,
        detachedPlayingVideos: videos.filter((r) => {
          const v = r.deref();
          return v && !v.isConnected && !v.paused;
        }).length,
        canvases: document.querySelectorAll("canvas").length,
        iframes: document.querySelectorAll("iframe").length,
      };
    },
  };
}
export type AcceptanceProbe = ReturnType<typeof installAcceptanceProbe>;
