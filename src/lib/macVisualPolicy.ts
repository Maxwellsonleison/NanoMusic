import { normalizeSceneRenderScale, type SceneRenderScale } from "./scene/sceneResolution.ts";
export type MacRenderMode = "auto" | "quality" | "energy";
export type MacSystemVisualState = {
  visible: boolean;
  reduceMotion: boolean;
  lowPower: boolean;
  scaleFactor: number;
};
export type MacVisualPolicy = {
  active: boolean;
  fps: number;
  /** Optional Android wallpaper clock, independent of native music pause. */
  sceneFps?: number;
  pixelRatio: number;
  analysisFps: number;
  reducedMotion: boolean;
  /** Scene-only opt-in; other renderers continue using pixelRatio. */
  sceneRenderScale?: SceneRenderScale;
};

export function resolveMacVisualPolicy(system: MacSystemVisualState, options: {
  mode: MacRenderMode; player: boolean; playing: boolean; reduceMotion: boolean; documentVisible: boolean; sceneRenderScale?: SceneRenderScale;
}): MacVisualPolicy {
  const reducedMotion = system.reduceMotion || options.reduceMotion;
  const active = system.visible && options.documentVisible && options.player;
  const energy = options.mode === "energy" || (options.mode === "auto" && system.lowPower);
  const scale = Number.isFinite(system.scaleFactor) ? Math.max(1, Math.min(system.scaleFactor, 3)) : 1;
  return {
    active: active && !reducedMotion,
    fps: !options.playing ? 15 : energy ? 30 : 60,
    pixelRatio: Math.min(scale, energy ? 1 : options.mode === "quality" ? 2 : 1.5),
    analysisFps: !active || reducedMotion ? 1 : !options.playing ? 5 : energy ? 30 : 60,
    reducedMotion,
    sceneRenderScale: normalizeSceneRenderScale(options.sceneRenderScale),
  };
}

// Undefined keeps every non-Mac renderer on its original timing and resolution.
let policy: MacVisualPolicy | undefined;
const subscribers = new Set<() => void>();
// Read-only internal diagnostics, used by development acceptance harnesses.
export function visualSchedulerDiagnostics() { return Object.freeze({subscribers:subscribers.size}); }
export function getMacVisualPolicy() { return policy; }
export function setMacVisualPolicy(next: MacVisualPolicy | undefined) {
  if (JSON.stringify(next) === JSON.stringify(policy)) return;
  policy = next;
  subscribers.forEach(update => update());
}
export function subscribeMacVisualPolicy(update: () => void) {
  subscribers.add(update);
  return () => { subscribers.delete(update); };
}
export function visualPixelRatio(original: number) { return policy?.pixelRatio ?? original; }
export function applyMacVisualPixelRatio(renderer: { setPixelRatio: (ratio: number) => void }, original: number) {
  if (policy) renderer.setPixelRatio(policy.pixelRatio ?? original);
}
export function observeVisualPixelRatio(resize: () => void) {
  let previous = policy?.pixelRatio;
  return subscribeMacVisualPolicy(() => {
    const next = policy?.pixelRatio;
    if (next === previous) return;
    previous = next;
    resize();
  });
}

export function observeSceneResolution(resize: () => void) {
  let previousRatio = policy?.pixelRatio;
  let previousScale = policy?.sceneRenderScale ?? 0;
  return subscribeMacVisualPolicy(() => {
    const ratio = policy?.pixelRatio;
    const scale = policy?.sceneRenderScale ?? 0;
    if (ratio === previousRatio && scale === previousScale) return;
    previousRatio = ratio;
    previousScale = scale;
    resize();
  });
}

export type AnimationClock = {
  request: (callback: FrameRequestCallback) => number;
  cancel: (handle: number) => void;
  later: (callback: () => void, delay: number) => number;
  clear: (handle: number) => void;
  now: () => number;
};
const browserClock: AnimationClock = {
  request: callback => requestAnimationFrame(callback),
  cancel: handle => cancelAnimationFrame(handle),
  later: (callback, delay) => window.setTimeout(callback, delay),
  clear: handle => window.clearTimeout(handle),
  now: () => performance.now(),
};

// Sleep between capped frames; hidden visuals have no animation or timer wakeups.
// Audio position/analysis uses its own small budget and never controls playback.
export function startVisualAnimation(draw: FrameRequestCallback, kind: "visual" | "analysis" | "scene" = "visual", clock = browserClock, localFps?: () => number) {
  let frame: number | undefined;
  let timer: number | undefined;
  let previous: number | undefined;
  let disposed = false;
  const fps = () => !policy ? undefined : kind === "analysis" ? policy.analysisFps : policy.active ? Math.min(kind === "scene" ? policy.sceneFps ?? policy.fps : policy.fps, localFps?.() ?? Infinity) : 0;
  const cancel = () => {
    if (frame !== undefined) clock.cancel(frame);
    if (timer !== undefined) clock.clear(timer);
    frame = timer = undefined;
  };
  const schedule = () => {
    if (disposed || fps() === 0) return;
    const limit = fps();
    // Wake one display interval before the deadline: the following rAF is
    // itself a wait. Waking only 2ms early often missed the intended vblank,
    // adding another display interval to capped scene frames in WKWebView.
    const delay = limit && limit < 60 && previous !== undefined ? Math.max(0, 1000 / limit - (clock.now() - previous) - 1000 / 60) : 0;
    if (policy && kind === "analysis" && limit && limit <= 5) timer = clock.later(() => { timer = undefined; tick(clock.now()); }, previous === undefined ? 0 : 1000 / limit);
    else if (delay > 4) timer = clock.later(() => { timer = undefined; frame = clock.request(tick); }, delay);
    else frame = clock.request(tick);
  };
  const tick = (now: number) => {
    frame = undefined;
    if (disposed || fps() === 0) return;
    const limit = fps();
    // At 60Hz use the display clock directly, avoiding a second timer wakeup.
    // ProMotion displays still submit no more than the chosen frame budget.
    // WKWebView rounds some frame timestamps to integer milliseconds. A
    // 66ms sample is the expected 15fps boundary, not a whole frame early.
    const tolerance = limit && limit < 60 ? 2 : .5;
    if (limit && previous !== undefined && now - previous < 1000 / limit - tolerance) { schedule(); return; }
    // Android panels can switch between 60/90/120 Hz. Resetting the
    // deadline to every accepted rAF locks a 60 fps budget to 45 fps at
    // 90 Hz (every second callback). Retain only the fractional phase;
    // advance across missed deadlines without catch-up draws. Simulation
    // still receives the actual display timestamp. Desktop keeps its clock.
    if (kind === "scene" && policy?.sceneFps !== undefined && limit && previous !== undefined) {
      const interval = 1000 / limit;
      previous += Math.max(1, Math.floor((now - previous + tolerance) / interval)) * interval;
    } else previous = now;
    draw(now);
    schedule();
  };
  const stopObserving = subscribeMacVisualPolicy(() => { cancel(); previous = undefined; schedule(); });
  schedule();
  return () => { disposed = true; cancel(); stopObserving(); };
}
