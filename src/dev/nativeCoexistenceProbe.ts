// Test-only full-App production probe. No clocks, playback, API responses or
// application state are mocked. Never imported by the ordinary product entry.
import { nativeCommandObservations } from "./nativeObservedCore";
import { ThemeSession } from "../extensions/runtime/themeSession";
declare const __NATIVE_FRAME_OWNER_DIAGNOSTICS__: boolean;
export function installNativeCoexistenceProbe() {
  const later = window.setTimeout.bind(window),
    clear = window.clearTimeout.bind(window);
  const request = window.requestAnimationFrame.bind(window),
    cancel = window.cancelAnimationFrame.bind(window);
  const timers = new Set<number>(),
    intervals = new Set<number>(),
    frames = new Set<number>(),
    urls = new Set<string>();
  const frameOwnerDiagnostics = typeof __NATIVE_FRAME_OWNER_DIAGNOSTICS__ !== "undefined" && __NATIVE_FRAME_OWNER_DIAGNOSTICS__;
  // Separate diagnostic build only: weak callback keys and scalar stack strings.
  // No callback, DOM node or runtime is retained by the ownership records.
  const callbackOwners = new WeakMap<FrameRequestCallback, { id: number; stack: string }>();
  const pendingFrameOwners = new Map<number, { id: number; stack: string }>();
  let nextCallbackOwner = 0;
  const errors: string[] = [],
    ipc: Record<string, { calls: number; completed: number; failed: number }> =
      nativeCommandObservations;
  const ids = new WeakMap<object, number>();
  let nextId = 0;
  const id = (value: object) => {
    let n = ids.get(value);
    if (!n) {
      n = ++nextId;
      ids.set(value, n);
    }
    return n;
  };
  const sources = new Map<string, number>();
  const sourceId = (src: string) => {
    if (!sources.has(src)) sources.set(src, sources.size + 1);
    return sources.get(src);
  };
  const media = new Map<
    number,
    { weak: WeakRef<HTMLMediaElement>; events: Record<string, number> }
  >();
  const canvases = new Map<number, WeakRef<HTMLCanvasElement>>(),
    removedEffects: { id: number; width: number; height: number }[] = [];
  const sessions = new Map<number, WeakRef<ThemeSession>>();
  const frameStates = new Map<
    number,
    {
      weak: WeakRef<HTMLIFrameElement>;
      loads: number;
      ready: number;
      receipt?: {
        audio: number;
        media: number;
        validAudio: boolean;
        playing: boolean;
        position: number;
        properties: boolean;
      };
    }
  >();
  const ports = new Map<
    number,
    {
      weak: WeakRef<MessagePort>;
      audio: number;
      media: number;
      closed: boolean;
    }
  >();
  const registerFrame = (frame: HTMLIFrameElement) => {
    const n = id(frame);
    if (frameStates.has(n)) return;
    const state = { weak: new WeakRef(frame), loads: 0, ready: 0 };
    frameStates.set(n, state);
    frame.addEventListener("load", () => state.loads++);
  };
  window.addEventListener("message", (event) => {
    if (event.data?.type !== "nano-visual-ready" || event.data?.version !== 1)
      return;
    for (const frame of document.querySelectorAll("iframe")) {
      if (event.source === frame.contentWindow) {
        registerFrame(frame);
        frameStates.get(id(frame))!.ready++;
      }
    }
  });
  // Owned QA fixture receipts only: no command dispatch, state change or reply.
  // A parent-side post counter alone cannot prove the legacy page received data.
  window.addEventListener("message", (event) => {
    const value = event.data;
    if (
      value?.type !== "nano-coexistence-received" ||
      value.version !== 1 ||
      !Number.isSafeInteger(value.audio) ||
      value.audio < 0 ||
      !Number.isSafeInteger(value.media) ||
      value.media < 0 ||
      !Number.isFinite(value.position) ||
      value.position < 0
    )
      return;
    for (const frame of document.querySelectorAll("iframe")) {
      if (event.source !== frame.contentWindow) continue;
      registerFrame(frame);
      frameStates.get(id(frame))!.receipt = {
        audio: value.audio,
        media: value.media,
        position: value.position,
        validAudio: value.validAudio === true,
        playing: value.playing === true,
        properties: value.properties === true,
      };
    }
  });
  const post = MessagePort.prototype.postMessage,
    closePort = MessagePort.prototype.close;
  MessagePort.prototype.postMessage = function (
    this: MessagePort,
    ...args: unknown[]
  ) {
    const value = args[0] as { version?: number; type?: string } | null;
    if (
      value?.version === 1 &&
      (value.type === "audio" || value.type === "media")
    ) {
      const n = id(this);
      const state = ports.get(n) ?? {
        weak: new WeakRef(this),
        audio: 0,
        media: 0,
        closed: false,
      };
      state[value.type]++;
      ports.set(n, state);
    }
    return (post as (...a: unknown[]) => void).apply(this, args);
  } as typeof post;
  MessagePort.prototype.close = function () {
    const state = ports.get(id(this));
    if (state) state.closed = true;
    return closePort.call(this);
  };

  const effectCanvasIds = new Set<number>();
  const contextRequests = new Map<number, number>();
  let faultCanvas: HTMLCanvasElement | null = null;
  let fault: false | "null" | "throw" = false,
    faults = 0;
  window.addEventListener("error", (e) => errors.push(e.message));
  window.addEventListener("unhandledrejection", (e) =>
    errors.push(String(e.reason)),
  );
  window.setTimeout = ((
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    if (typeof handler !== "function") return later(handler, delay, ...args);
    const token = later(() => {
      timers.delete(token);
      handler(...args);
    }, delay);
    timers.add(token);
    return token;
  }) as typeof setTimeout;
  window.clearTimeout = (token) => {
    if (token !== undefined) timers.delete(token);
    clear(token);
  };
  const interval = window.setInterval.bind(window),
    clearInterval = window.clearInterval.bind(window);
  window.setInterval = ((
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    const token = interval(handler, delay, ...args);
    intervals.add(token);
    return token;
  }) as typeof setInterval;
  window.clearInterval = (token) => {
    if (token !== undefined) intervals.delete(token);
    clearInterval(token);
  };
  window.requestAnimationFrame = (fn) => {
    const token = request((time) => {
      frames.delete(token);
      if (frameOwnerDiagnostics) pendingFrameOwners.delete(token);
      fn(time);
    });
    frames.add(token);
    if (frameOwnerDiagnostics) {
      let owner = callbackOwners.get(fn);
      if (!owner) {
        owner = { id: ++nextCallbackOwner, stack: new Error("QA frame scheduling owner").stack ?? "unavailable" };
        callbackOwners.set(fn, owner);
      }
      pendingFrameOwners.set(token, owner);
    }
    return token;
  };
  window.cancelAnimationFrame = (token) => {
    frames.delete(token);
    if (frameOwnerDiagnostics) pendingFrameOwners.delete(token);
    cancel(token);
  };
  const create = URL.createObjectURL.bind(URL),
    revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = create(blob);
    urls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    urls.delete(url);
    revoke(url);
  };
  const register = (element: HTMLMediaElement) => {
    const n = id(element);
    if (media.has(n)) return;
    const events: Record<string, number> = {};
    media.set(n, { weak: new WeakRef(element), events });
    for (const name of [
      "loadstart",
      "loadedmetadata",
      "emptied",
      "play",
      "pause",
      "seeking",
      "seeked",
      "ended",
      "error",
    ])
      element.addEventListener(name, () => {
        events[name] = (events[name] ?? 0) + 1;
      });
  };
  const AudioConstructor = window.Audio;
  window.Audio = new Proxy(AudioConstructor, {
    construct(Target, args, newTarget) {
      const audio = Reflect.construct(
        Target,
        args,
        newTarget,
      ) as HTMLAudioElement;
      register(audio);
      return audio;
    },
  });
  const load = HTMLMediaElement.prototype.load;
  HTMLMediaElement.prototype.load = function () {
    register(this);
    const entry = media.get(id(this))!;
    entry.events.explicitLoad = (entry.events.explicitLoad ?? 0) + 1;
    return load.call(this);
  };
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (
    this: HTMLCanvasElement,
    ...args: unknown[]
  ) {
    canvases.set(id(this), new WeakRef(this));
    contextRequests.set(id(this), (contextRequests.get(id(this)) ?? 0) + 1);
    if (this.closest("[data-plugin-effect]")) effectCanvasIds.add(id(this));
    if (fault && this.closest("[data-plugin-effect]")) {
      const mode = fault;
      fault = false;
      faults++;
      faultCanvas = this;
      if (mode === "throw")
        throw Error("QA additive context acquisition failure");
      return null;
    }
    return (getContext as (...args: unknown[]) => unknown).apply(this, args);
  } as typeof getContext;
  const restore = ThemeSession.prototype.restoreSettings;
  ThemeSession.prototype.restoreSettings = function (values) {
    const result = restore.call(this, values);
    sessions.set(id(this), new WeakRef(this));
    return result;
  };
  new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.removedNodes) {
        if (!(node instanceof Element)) continue;
        const list = [
          ...(node.matches("canvas") ? [node] : []),
          ...node.querySelectorAll("canvas"),
        ];
        for (const el of list)
          if (
            el instanceof HTMLCanvasElement &&
            el.closest("[data-plugin-effect]")
          )
            removedEffects.push({
              id: id(el),
              width: el.width,
              height: el.height,
            });
      }
    for (const frame of document.querySelectorAll("iframe"))
      registerFrame(frame);
    for (const element of document.querySelectorAll("video,audio"))
      register(element as HTMLMediaElement);
  }).observe(document, { childList: true, subtree: true });
  const mediaInfo = (element: HTMLMediaElement) => {
    register(element);
    return {
      id: id(element),
      source: sourceId(element.currentSrc || element.src),
      time: element.currentTime,
      duration: Number.isFinite(element.duration) ? element.duration : null,
      volume: element.volume,
      muted: element.muted,
      paused: element.paused,
      readyState: element.readyState,
      connected: element.isConnected,
      events: { ...media.get(id(element))!.events },
    };
  };
  return {
    id,
    errors,
    ipc,
    removedEffects,
    delay: (ms: number) => new Promise<void>((resolve) => later(resolve, ms)),
    injectEffectContextFailure(mode: "null" | "throw" = "null") {
      fault = mode;
    },
    faultCanvasStatistics() {
      return faultCanvas
        ? {
            id: id(faultCanvas),
            width: faultCanvas.width,
            height: faultCanvas.height,
          }
        : null;
    },
    releaseFaultObservation() {
      faultCanvas = null;
    },
    contextRequestsFor(nodes: Element[]) {
      return nodes
        .filter((n) => n instanceof HTMLCanvasElement)
        .map((n) => ({ id: id(n), requests: contextRequests.get(id(n)) ?? 0 }));
    },
    get faults() {
      return faults;
    },
    mediaInfo,
    mainMedia() {
      const video = document.querySelector<HTMLVideoElement>(
        ".video-player:not(.is-hidden)",
      );
      return (
        video ??
        [...media.values()]
          .map((x) => x.weak.deref())
          .find(
            (x): x is HTMLMediaElement =>
              !!x && x instanceof HTMLAudioElement && !!x.src && !x.paused,
          )
      );
    },
    resources() {
      const live = [...sessions.values()]
        .map((r) => r.deref())
        .filter((x): x is ThemeSession => !!x);
      const sessionStats = live.map((s) => s.statistics);
      const retiredCanvases = [...canvases].flatMap(([n, r]) => {
        const c = r.deref();
        return c && !c.isConnected
          ? [{ id: n, width: c.width, height: c.height }]
          : [];
      });
      return {
        timers: timers.size,
        intervals: intervals.size,
        raf: frames.size,
        ...(frameOwnerDiagnostics ? { frameOwners: [...pendingFrameOwners.values()].map(owner => ({ ...owner })) } : {}),
        objectUrls: urls.size,
        activeLegacyPorts: [...ports.values()].filter(
          (p) => !p.closed && p.weak.deref(),
        ).length,
        activeSessions: sessionStats.filter((s) => !s.disposed).length,
        pending: sessionStats.reduce((n, s) => n + s.pending, 0),
        assetBytes: sessionStats.reduce((n, s) => n + s.assetBytes, 0),
        sessionObjectUrls: sessionStats.reduce((n, s) => n + s.objectUrls, 0),
        weakLiveDisposedSessions: sessionStats.filter((s) => s.disposed).length,
        sourcedVideos: [...media.values()].flatMap((record) => {
          const v = record.weak.deref();
          return v instanceof HTMLVideoElement && v.getAttribute("src")
            ? [
                {
                  id: id(v),
                  connected: v.isConnected,
                  paused: v.paused,
                  source: sourceId(v.src),
                },
              ]
            : [];
        }),
        videosWithSource: [...media.values()]
          .map((x) => x.weak.deref())
          .filter(
            (v) => v instanceof HTMLVideoElement && !!v.getAttribute("src"),
          ).length,
        detachedPlayingVideos: [...media.values()]
          .map((x) => x.weak.deref())
          .filter(
            (v) => v instanceof HTMLVideoElement && !v.isConnected && !v.paused,
          ).length,
        retiredCanvases,
        retiredEffectCanvases: retiredCanvases.filter((c) =>
          effectCanvasIds.has(c.id),
        ),
        removedEffects: removedEffects.slice(),
      };
    },
    identity() {
      const root = document.querySelector(".visual-layer"),
        songVideo = document.querySelector<HTMLVideoElement>(
          ".video-player:not(.is-hidden)",
        );
      const nodes = root
        ? [root, ...root.querySelectorAll("canvas,video,iframe")]
        : songVideo
          ? [songVideo]
          : [];
      return {
        root: root ?? songVideo,
        nodes,
        ids: nodes.map(id),
        main: this.mainMedia(),
      };
    },
    frameStatistics() {
      return [...frameStates].flatMap(([n, state]) => {
        const frame = state.weak.deref();
        return frame?.isConnected
          ? [
              {
                id: n,
                source: sourceId(frame.src),
                loads: state.loads,
                ready: state.ready,
              },
            ]
          : [];
      });
    },
    receiptStatistics() {
      return [...frameStates].flatMap(([n, state]) =>
        state.weak.deref()?.isConnected && state.receipt
          ? [{ id: n, ...state.receipt }]
          : [],
      );
    },
    portStatistics() {
      return [...ports].map(([n, state]) => ({
        id: n,
        audio: state.audio,
        media: state.media,
        closed: state.closed,
        alive: !!state.weak.deref(),
      }));
    },
    sourceId,
  };
}
export type NativeCoexistenceProbe = ReturnType<
  typeof installNativeCoexistenceProbe
>;
