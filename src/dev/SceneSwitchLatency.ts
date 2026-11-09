// Explicit, isolated native regression entry. Not imported by the product.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { writePreference } from "../lib/preferences";
import { getMacVisualPolicy } from "../lib/macVisualPolicy";
import { SceneRuntime } from "../lib/scene/sceneRuntime";
import { ResourceGraphBackend } from "../lib/scene/sceneGraphBackend";

declare const __SCENE_SWITCH_PROBE__: { rounds: number; dwellMs: number; diagnostic: boolean; interrupt: boolean };
const config = __SCENE_SWITCH_PROBE__;
const diagnostic = window as unknown as Record<string, unknown>;
const report = { startedAt: Date.now(), phases: [] as Record<string, unknown>[], errors: [] as string[], status: "starting" };
const audioElements: HTMLAudioElement[] = [];
// Observe actual product-created native media elements; do not replace playback.
window.Audio = new Proxy(window.Audio, {
  construct(target, args, newTarget) {
    const audio = Reflect.construct(target, args, newTarget) as HTMLAudioElement;
    audioElements.push(audio);
    return audio;
  },
});
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
let phase = "startup";
const timerGaps: number[] = [], rafGaps: number[] = [];
let previousTimer = performance.now(), previousFrame: number | undefined;
let beats = 0;
setInterval(() => { const now = performance.now(); timerGaps.push(now - previousTimer); previousTimer = now; beats++; }, 20);
const raf = (now: number) => { if (previousFrame !== undefined) rafGaps.push(now - previousFrame); previousFrame = now; requestAnimationFrame(raf); };
requestAnimationFrame(raf);
const inputEvents: Record<string, unknown>[] = [];
const glCalls: Record<string, unknown>[] = [];
const loadCalls: Record<string, unknown>[] = [];
let pendingWarmups = 0;
const warmupResults: Record<string, unknown>[] = [];
if (config.interrupt) {
  const prepare = ResourceGraphBackend.prototype.prepareGpuPrograms;
  ResourceGraphBackend.prototype.prepareGpuPrograms = async function (...args: Parameters<ResourceGraphBackend["prepareGpuPrograms"]>) {
    pendingWarmups++;
    try { await prepare.apply(this, args); warmupResults.push({ phase, result: "ready", at: Date.now() }); }
    catch (error) { warmupResults.push({ phase, result: error instanceof DOMException ? error.name : String(error), at: Date.now() }); throw error; }
    finally { pendingWarmups--; }
  };
}
if (config.diagnostic) {
  for (const constructor of [WebGLRenderingContext, WebGL2RenderingContext]) {
    const prototype = constructor.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of Object.getOwnPropertyNames(prototype).filter(name => name !== "constructor" && typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === "function")) {
      const original = prototype[name]!;
      prototype[name] = function (...args: unknown[]) {
        const start = performance.now(); const result = original.apply(this, args); const ms = performance.now() - start;
        if (ms > 5 || name === "getExtension" && args[0] === "KHR_parallel_shader_compile") {
          if (glCalls.length < 500) glCalls.push({ phase, name, ms, argument: name === "getExtension" ? args[0] : typeof args[1] === "number" ? args[1] : undefined, extensionPresent: name === "getExtension" ? Boolean(result) : undefined });
        }
        return result;
      };
    }
  }
  const load = SceneRuntime.prototype.load;
  SceneRuntime.prototype.load = async function (...args: Parameters<SceneRuntime["load"]>) {
    const start = performance.now(); const result = await load.apply(this, args);
    loadCalls.push({ phase, ms: performance.now() - start, lifecycle: [...(this as unknown as { lifecycle: unknown[] }).lifecycle] });
    return result;
  };
  for (const [constructor, methods] of [[SceneRuntime, ["resize", "render", "applyFrame"]], [ResourceGraphBackend, ["prepare", "prepareSamplers", "prepareWpePrograms"]]] as const) {
    const prototype = constructor.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const name of methods) {
      const original = prototype[name]!;
      prototype[name] = function (...args: unknown[]) {
        const start = performance.now(); const result = original.apply(this, args);
        const record = () => { const ms = performance.now() - start; if (ms > 20 && loadCalls.length < 150) loadCalls.push({ phase, name: `${constructor.name}.${name}`, ms }); };
        if (result instanceof Promise) return result.then(value => { record(); return value; });
        record(); return result;
      };
    }
  }
}
for (const type of ["pointerdown", "keydown", "wheel"]) document.addEventListener(type, event => {
  if (event.isTrusted) inputEvents.push({ type, phase, at: Date.now(), dispatchDelayMs: performance.now() - event.timeStamp });
}, true);
window.addEventListener("error", event => report.errors.push(event.message));
window.addEventListener("unhandledrejection", event => report.errors.push(String(event.reason)));
document.addEventListener("visibilitychange", () => {
  if (document.hidden && report.status === "running") {
    report.status = "invalid";
    report.errors.push("Native measurement lost its visible window; hidden/locked rAF throttling is not application latency.");
    void save();
  }
});

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: values.length, meanMs: values.reduce((a, b) => a + b, 0) / Math.max(1, values.length),
    p95Ms: sorted[Math.max(0, Math.ceil(sorted.length * .95) - 1)] ?? 0, maxMs: sorted.at(-1) ?? 0,
    over100ms: values.filter(v => v > 100).length, over500ms: values.filter(v => v > 500).length,
    over1000ms: values.filter(v => v > 1000).length };
}
function audioState() {
  const audio = audioElements.find(a => a.src && !a.paused) ?? audioElements.find(a => a.src);
  return audio ? { playing: !audio.paused, currentTime: audio.currentTime, readyState: audio.readyState, error: audio.error?.message } : undefined;
}
async function save() {
  await invoke("write_acceptance_artifact", { sceneId: "switch-latency", fileName: "state.json",
    contents: Array.from(new TextEncoder().encode(JSON.stringify({ ...report, phase, beats, at: Date.now(), visibility: document.visibilityState,
      visualPolicy: getMacVisualPolicy(), audio: audioState(), inputEvents, glCalls, loadCalls, pendingWarmups, warmupResults }))) });
}
async function waitFor<T>(read: () => T | undefined | false | null, label: string, timeout = 45000): Promise<T> {
  const start = performance.now();
  for (;;) { const value = read(); if (value) return value; if (performance.now() - start > timeout) throw Error(`Timeout: ${label}`); await delay(25); }
}
function resetPhase(name: string) { phase = name; timerGaps.length = rafGaps.length = 0; previousTimer = performance.now(); previousFrame = undefined; }
async function capture(name: string, extra: Record<string, unknown> = {}) {
  const status = diagnostic.__nanomusicGraphBackendStatus as (() => Record<string, unknown>) | undefined;
  const graph = status?.();
  report.phases.push({ name, at: Date.now(), eventLoop: summary(timerGaps), raf: summary(rafGaps),
    audio: audioState(), images: document.images.length, videos: document.querySelectorAll("video").length,
    policy: getMacVisualPolicy(), graph: graph ? { framePacing: graph.framePacing, liveSubmissionBudget: graph.liveSubmissionBudget,
      frameTiming: graph.frameTiming, gpuMemory: graph.gpuMemory, resolution: graph.resolution, effectFailures: graph.effectFailures } : undefined, ...extra });
  await save();
}
async function browse(label: string) {
  (document.querySelector(".effect-control") as HTMLButtonElement).click();
  const grid = await waitFor(() => document.querySelector<HTMLElement>(".effect-picker-scroll"), "picker open");
  await frame();
  resetPhase(`${label}:picker`);
  // No readbacks or per-pass diagnostics. The product's compact backend status is read only at phase end.
  const steps: { ms: number; top: number }[] = [];
  const started = performance.now();
  for (const direction of [1, -1]) {
    const height = grid.scrollHeight - grid.clientHeight;
    for (let offset = 0; offset < height + 500; offset += 500) {
      const at = performance.now();
      grid.scrollTop = direction === 1 ? Math.min(offset, height) : Math.max(0, height - offset);
      await frame();
      await delay(80);
      steps.push({ ms: performance.now() - at, top: grid.scrollTop });
    }
  }
  await delay(config.dwellMs);
  await capture(`${label}:picker`, { durationMs: performance.now() - started, steps, cards: document.querySelectorAll(".effect-choice").length });
  (document.querySelector(".effect-picker-close") as HTMLButtonElement).click();
  await waitFor(() => !document.querySelector(".effect-picker:not(.is-closing)"), "picker closed");
  await delay(300);
}
async function select(label: string) {
  (document.querySelector(".effect-control") as HTMLButtonElement).click();
  await waitFor(() => document.querySelector(".effect-choice"), "picker choices");
  const button = [...document.querySelectorAll<HTMLButtonElement>(".effect-choice")].find(b => b.getAttribute("aria-label")?.includes(label));
  if (!button) throw Error(`Missing choice: ${label}`);
  button.scrollIntoView({ block: "nearest" });
  await frame();
  resetPhase(`${label}:switch`);
  await save();
  const began = performance.now();
  button.click();
  await waitFor(() => !document.querySelector(".effect-picker:not(.is-closing)"), "selection committed");
  const committedMs = performance.now() - began;
  if (label !== "波形") await waitFor(() => {
    const visual = document.querySelector<HTMLElement>(".external-visual-theme");
    if (visual?.dataset.visualState === "failed") throw Error(visual.dataset.visualError ?? "Scene failed");
    return visual?.dataset.visualState === "ready" || visual?.dataset.visualState === "limited";
  }, `${label} first composite`);
  await frame();
  const readyMs = performance.now() - began;
  await capture(`${label}:switch`, { committedMs, readyMs });
  resetPhase(`${label}:closed`);
  await delay(config.dwellMs);
  await capture(`${label}:closed`);
  await browse(label);
}
async function interruptWarmup(label: string) {
  resetPhase(`${label}:cancel-warmup`);
  (document.querySelector(".effect-control") as HTMLButtonElement).click();
  await waitFor(() => document.querySelector(".effect-choice"), "cancel choices");
  const find = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".effect-choice")].find(b => b.getAttribute("aria-label")?.includes(text));
  find(label)!.click();
  await waitFor(() => pendingWarmups > 0, "pending shader compilation");
  (document.querySelector(".effect-control") as HTMLButtonElement).click();
  await waitFor(() => document.querySelector(".effect-choice"), "return choices");
  find("波形")!.click();
  await waitFor(() => pendingWarmups === 0 && !document.querySelector(".external-visual-theme"), "cancelled Scene released");
  await delay(500);
  if (diagnostic.__nanomusicGraphBackendStatus) throw Error("Cancelled Scene retained diagnostic ownership");
  await capture(`${label}:cancel-warmup`, { released: true });
}
async function run() {
  await Promise.all(Object.entries({ artistImageOnline: false, externalDisclaimerAccepted: true, loopMode: "single", volume: .18,
    hideDelay: null, language: "zh-CN", reduceMotion: false, sceneAudioIntensity: "balanced", macRenderMode: "auto", macSceneRenderScale: 0 })
    .map(([key, value]) => writePreference(key, value)));
  await import("../main");
  const play = await waitFor(() => [...document.querySelectorAll<HTMLButtonElement>("button")]
    .find(b => b.textContent?.includes("尽头") && b.textContent?.includes("赵方婧")), "restored local track");
  play.click();
  await waitFor(() => document.querySelector(".mini-player"), "music loaded");
  (document.querySelector(".mini-player") as HTMLElement).click();
  await waitFor(() => document.querySelector(".effect-control"), "player page");
  await waitFor(() => audioState()?.playing, "real music playback");
  report.status = "running";
  if (document.hidden) throw Error("Native measurement requires an unlocked, visible window");
  const heartbeat = setInterval(() => { void save(); }, 1000);
  if (config.interrupt) for (const label of ["EVE / Stellar", "東京喰种"]) await interruptWarmup(label);
  for (let round = 0; round < config.rounds; round++) {
    for (const label of ["波形", "EVE / Stellar", "東京喰种", "Reze dance", "Nissan Silvia", "Yor Forger"]) await select(label);
  }
  clearInterval(heartbeat);
  report.status = "complete";
  await save();
}
void run().catch(async error => { report.status = "failed"; report.errors.push(String(error)); await save(); })
  .finally(() => setTimeout(() => { audioElements.forEach(a => a.pause()); void getCurrentWindow().close(); }, 1500));
