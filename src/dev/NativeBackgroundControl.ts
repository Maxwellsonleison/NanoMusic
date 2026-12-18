import { hostLayers, matchesLayers } from "./hostLayerProbe";
// Complete unchanged App; fresh isolated store, no package installation/selection.
import { invoke } from "@tauri-apps/api/core";
import { getIdentifier } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo } from "@tauri-apps/api/event";
import { writePreference, readPreference } from "../lib/preferences";
import { themeManager as manager } from "../extensions/manager/themeManager";
import { visualSchedulerDiagnostics, getMacVisualPolicy } from "../lib/macVisualPolicy";
import { SCENE_RUNTIME_DIAGNOSTIC_HOOKS } from "../lib/scene/sceneDiagnosticHooks";
import { nativeCommandObservations } from "./nativeObservedCore";
import { WeakControlWitness } from "./nativeControlWitness";
import type { ExternalVisualResource } from "../lib/visualLibrary";
declare const __NATIVE_BACKGROUND_CONTROL_CONFIG__: {
  identifier: string; fixtureRoot: string; arm: "earth" | "scene" | "wave";
  plan: { baselineMs: number; cycles: number; activeMs: number; recoveryMs: number; finalRecoveryMs: number; sampleEveryMs: number; diagnosticHoldMaximumMs: number; fixedWaveDiagnostic?: boolean };
};
const config = __NATIVE_BACKGROUND_CONTROL_CONFIG__;
if (!import.meta.env.PROD || import.meta.env.DEV || !config.identifier.startsWith("com.nanomusic.p4control."))
  throw Error("Explicit production QA identity required");
const witness = new WeakControlWitness(), later = window.setTimeout.bind(window);
let phase = "startup", phaseAt = Date.now(), visualMode = "wave", baseline: any;
const report: any = { version: 1, arm: config.arm, plan: config.plan, startedAt: Date.now(), phases: [], samples: [], errors: [], thresholdsChanged: false, windows: "pending", p5Started: false };
const delay = (ms: number) => new Promise<void>((r) => later(r, ms));
function assert(value: unknown, name: string): asserts value { if (!value) throw Error(name); }
const save = (fileName: string, value: unknown) => invoke("write_acceptance_artifact", { sceneId: "background-control", fileName, contents: Array.from(new TextEncoder().encode(JSON.stringify(value, null, 2))) });
const stage = async (name: string) => {
  phase = name; phaseAt = Date.now(); document.title = "Background control · " + config.arm + " · " + name;
  report.phases.push({ name, at: phaseAt });
  await save("phase.json", { name, at: phaseAt });
};
const originalGetContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement, kind: string, ...args: unknown[]) {
  const value = Reflect.apply(originalGetContext, this, [kind, ...args]);
  const canvasId = witness.remember(this, { type: "canvas", createdPhase: phase });
  if (value) witness.remember(value, { type: "context", kind, canvasId, createdPhase: phase });
  return value;
} as typeof originalGetContext;
const audioRefs = new Map<number, WeakRef<HTMLMediaElement>>(), mediaEvents: Record<string, number> = {};
const originalPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function(this: HTMLMediaElement) {
  const id = witness.remember(this, { type: "media", createdPhase: phase });
  if (!audioRefs.has(id)) {
    audioRefs.set(id, new WeakRef(this));
    for (const name of ["loadstart", "emptied", "pause", "ended", "seeking", "volumechange"])
      this.addEventListener(name, () => { mediaEvents[name] = (mediaEvents[name] ?? 0) + 1; });
  }
  return Reflect.apply(originalPlay, this, []);
};
window.addEventListener("error", (e) => report.errors.push(e.message));
window.addEventListener("unhandledrejection", (e) => report.errors.push(String(e.reason)));
function mainInfo() {
  for (const [id, weak] of audioRefs) {
    const value = weak.deref();
    if (value instanceof HTMLAudioElement && value.src && !value.paused)
      return { id, source: value.src, time: value.currentTime, volume: value.volume, playing: true };
  }
  return null;
}
function weakSummary() {
  return witness.snapshot((value): Record<string, string | number | boolean | null> => {
    if (value instanceof HTMLCanvasElement) return { connected: value.isConnected, width: value.width, height: value.height };
    if (value instanceof WebGLRenderingContext || value instanceof WebGL2RenderingContext) return { lost: value.isContextLost() };
    return {};
  });
}
const wait = async (condition: () => unknown | Promise<unknown>, label: string) => {
  const start = performance.now();
  while (!(await condition())) { assert(performance.now() - start < 20000, "Timeout: " + label); await delay(25); }
};
function snapshot() {
  const media = mainInfo(); assert(media, "Playing audio missing");
  assert(media.id === baseline.id && media.source === baseline.source && media.volume === baseline.volume && media.time >= baseline.time, "Audio identity/source/volume/progress changed");
  assert(JSON.stringify(mediaEvents) === baseline.events, "Audio lifecycle changed");
  const layers = hostLayers();
  assert(manager.snapshot.state.packages.length === 0 && matchesLayers(layers, false, false), "Plugins must remain absent");
  assert(!manager.selection.skin && !manager.selection.effect && !manager.selection.lyrics, "Plugin choice appeared");
  assert(!document.querySelector("[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]"), "Plugin DOM appeared");
  const queue = [...document.querySelectorAll(".queue-item")].map((n) => n.textContent);
  assert(JSON.stringify(queue) === baseline.queue, "Queue changed");
  const viewport = { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, hidden: document.hidden };
  const renderPolicy = getMacVisualPolicy();
  if (config.plan.fixedWaveDiagnostic) {
    assert(JSON.stringify(viewport) === baseline.viewport && !viewport.hidden, "Fixed-wave viewport/visibility changed");
    assert(JSON.stringify(renderPolicy) === baseline.renderPolicy && renderPolicy?.active, "Fixed-wave quality policy changed");
    assert(visualMode === "wave" && document.querySelector('.visual-layer canvas[aria-label="波形特效"]'), "Fixed-wave background changed");
  }
  const measureEntries = performance.getEntriesByType("measure").length; assert(measureEntries === 0, "Production measure entries grew");
  const hooks = SCENE_RUNTIME_DIAGNOSTIC_HOOKS.filter((key) => typeof (window as any)[key] === "function");
  assert(hooks.length === (visualMode.startsWith("external:") ? 11 : 0), "Scene hook lifetime");
  if (phase.includes("recovery")) assert(visualSchedulerDiagnostics().subscribers === baseline.subscribers, "Wave scheduler did not return to baseline");
  const sample = { at: Date.now(), phase, phaseAt, visualMode, media: { ...media, source: "same-owned-audio" }, events: { ...mediaEvents }, weak: weakSummary(), hooks, native: structuredClone(nativeCommandObservations), subscribers: visualSchedulerDiagnostics().subscribers, pluginPackages: manager.snapshot.state.packages.length, layers, measureEntries, ...(config.plan.fixedWaveDiagnostic ? { viewport, renderPolicy } : {}) };
  report.samples.push(sample); return sample;
}
async function observeFor(name: string, ms: number) {
  await stage(name); const start = performance.now();
  Object.assign(snapshot(), { elapsedMs: performance.now() - start, plannedOffsetMs: 0 }); await save("state.json", report);
  for (let offset = config.plan.sampleEveryMs; offset <= ms; offset += config.plan.sampleEveryMs) {
    while (performance.now() < start + offset) await delay(Math.ceil(start + offset - performance.now()));
    Object.assign(snapshot(), { elapsedMs: performance.now() - start, plannedOffsetMs: offset }); await save("state.json", report);
  }
  report.phases.at(-1).endedAt = Date.now(); report.phases.at(-1).elapsedMs = performance.now() - start;
}
async function choose(mode: string) {
  await stage("transition-" + mode.split(":")[0]);
  await emitTo("main", "nanomusic://settings-command", { action: "preference", key: "visualMode", value: mode });
  await wait(async () => (await readPreference("visualMode")) === mode, "background preference");
  await wait(() => mode.startsWith("external:") ? document.querySelector(".static-scene-host.is-ready .static-scene-canvas") : mode === "earth" ? document.querySelector(".matrix-earth-canvas") : document.querySelector(".wave-theme canvas,.wave-canvas,.visual-layer canvas"), "ready background");
  await delay(500); visualMode = mode;
}
async function run() {
  assert(await getIdentifier() === config.identifier, "Wrong QA app");
  const appWindow = getCurrentWindow(); await appWindow.setAlwaysOnTop(true); await appWindow.show(); await appWindow.setFocus();
  for (const [key, value] of Object.entries({ theme: "wave", visualMode: "wave", reduceMotion: false, hideDelay: null, artistImageOnline: false, language: "en", volume: 0.08, muted: false, loopMode: "all", externalDisclaimerAccepted: true, macRenderMode: "quality" })) await writePreference(key, value);
  const imported = await invoke<{ importedCount: number }>("import_macos_media_paths", { paths: [config.fixtureRoot + "/media/Coex Audio.wav", config.fixtureRoot + "/media/Coex Movie.mp4"] }); assert(imported.importedCount === 2, "Own media import");
  let target = config.arm as string;
  if (config.arm === "scene") {
    const visuals = await invoke<ExternalVisualResource[]>("scan_visual_directory", { directory: config.fixtureRoot + "/visuals", kinds: ["scene"] });
    assert(visuals.length === 1 && visuals[0].kind === "scene", "Owned native Scene missing"); target = "external:" + visuals[0].id;
  }
  await import("../main");
  await wait(() => manager.ready && [...document.querySelectorAll("button")].some((n) => n.textContent?.includes("Coex Audio")), "normal library");
  [...document.querySelectorAll("button")].find((n) => n.textContent?.includes("Coex Audio"))!.click();
  await wait(() => document.querySelector(".mini-player"), "audio selected"); document.querySelector<HTMLElement>(".mini-player")!.click();
  await wait(() => mainInfo() && mainInfo()!.time > 0 && document.querySelector(".visual-layer canvas"), "audio/wave positive control");
  document.querySelector<HTMLButtonElement>('.top-actions button[title*="("]')?.click(); await delay(1000);
  if (config.plan.fixedWaveDiagnostic) await wait(() => getMacVisualPolicy()?.active && document.querySelector('.visual-layer canvas[aria-label="波形特效"]'), "fixed-wave policy and canvas ready");
  baseline = { ...mainInfo()!, events: JSON.stringify(mediaEvents), queue: JSON.stringify([...document.querySelectorAll(".queue-item")].map((n) => n.textContent)), subscribers: visualSchedulerDiagnostics().subscribers,
    viewport: JSON.stringify({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, hidden: document.hidden }), renderPolicy: JSON.stringify(getMacVisualPolicy()) };
  report.runtime = { production: import.meta.env.PROD, development: import.meta.env.DEV, reactVersion: (await import("react")).version, width: innerWidth, height: innerHeight, dpr: devicePixelRatio, probe: "weak references only; context/play forwarding; no timer/RAF/ThemeSession instrumentation or API mocks" };
  await observeFor("control-baseline", config.plan.baselineMs);
  report.naturalStartedAt = Date.now();
  for (let cycle = 1; cycle <= config.plan.cycles; cycle++) {
    await choose(target); await observeFor("control-active-" + cycle, config.plan.activeMs);
    await choose("wave"); await observeFor("control-recovery-" + cycle, config.plan.recoveryMs);
  }
  await observeFor("control-final-recovery", config.plan.finalRecoveryMs);
  report.naturalEndedAt = Date.now(); await save("state.json", report);
  await stage("control-diagnostic-hold"); await appWindow.setAlwaysOnTop(false);
  const button = document.createElement("button"); button.textContent = "Finish background control diagnostics"; button.style.cssText = "position:fixed;right:8px;top:8px;z-index:99999;padding:8px"; document.body.append(button);
  report.finishReason = await new Promise<string>((resolve) => {
    const timeout = later(() => resolve("QA diagnostic timeout"), config.plan.diagnosticHoldMaximumMs);
    button.onclick = () => { clearTimeout(timeout); resolve("explicit QA button"); };
  });
  button.remove(); snapshot(); assert(report.errors.length === 0, "Global page errors"); report.status = "completed diagnostic controls; no residency/performance pass claim";
}
void run().catch((error) => { report.status = "failed"; report.errors.push(String(error)); report.stack = error instanceof Error ? error.stack : null; }).finally(async () => { report.endedAt = Date.now(); await save("result.json", report); await stage("complete"); });
