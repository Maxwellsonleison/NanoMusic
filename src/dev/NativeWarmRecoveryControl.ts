// Explicit two-arm QA only. Product renderer/backend unchanged; weak/scalar diagnostics.
import { createSerializationReplay } from "./nativeSerializationReplay";
import { invoke } from "@tauri-apps/api/core";
import { getIdentifier } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo } from "@tauri-apps/api/event";
import { writePreference, readPreference } from "../lib/preferences";
import { themeManager as manager } from "../extensions/manager/themeManager";
import { visualSchedulerDiagnostics, getMacVisualPolicy } from "../lib/macVisualPolicy";
import { SCENE_RUNTIME_DIAGNOSTIC_HOOKS } from "../lib/scene/sceneDiagnosticHooks";
import { nativeCommandObservations } from "./nativeWarmObservedCore";
import { ThemeSession } from "../extensions/runtime/themeSession";
import { emptyPluginSelection, type PluginSelectionV2 } from "../extensions/manager/selection";
import { WeakControlWitness } from "./nativeControlWitness";
declare const __NATIVE_WARM_RECOVERY_CONFIG__: {
  identifier: string; fixtureRoot: string; arm: "A" | "B";
  serialization?: { mode: "S" | "P"; records: unknown[]; hashes: string[] };
  plan: { baselineMs: number; cycles: number; activeMs: number; recoveryMs: number; sampleEveryMs: number; checkpointGuardMs: number; fixedWaveDiagnostic: boolean; posthocDiagnosticHold?: boolean };
};
const config = __NATIVE_WARM_RECOVERY_CONFIG__;
const serialization = config.serialization ? createSerializationReplay(config.serialization.records, config.serialization.hashes) : undefined;
const replayWrites: Array<{ index: number; sha256: string; bytes: number; at: number; completed: boolean }> = [];
let pendingReplayWrites = 0;
if (!import.meta.env.PROD || import.meta.env.DEV || !config.identifier.startsWith("com.nanomusic.p4warm."))
  throw Error("Explicit production QA identity required");
const witness = new WeakControlWitness(), later = window.setTimeout.bind(window);
let phase = "startup", phaseAt = Date.now(), visualMode = "wave", baseline: any, slotsActive = false;
const report: any = { version: 1, arm: config.arm, plan: config.plan, startedAt: Date.now(), phases: [], samples: [], errors: [], thresholdsChanged: false, windows: "pending", p5Started: false };
const packageId = "dev.nanomusic.examples.coexistence-minimal";
const selected = (enabled: boolean): PluginSelectionV2 => ({ ...emptyPluginSelection(),
  skin: { packageId, kind: "skin", id: "controls" }, effect: { packageId, kind: "effect", id: "glow" }, lyrics: { packageId, kind: "lyrics", id: "fade" },
  enabled: { skin: enabled, effect: enabled, lyrics: enabled } });
const restoreSettings = ThemeSession.prototype.restoreSettings;
ThemeSession.prototype.restoreSettings = function(values) {
  witness.remember(this, { type: "session", createdPhase: phase });
  return Reflect.apply(restoreSettings, this, [values]);
};
const delay = (ms: number) => new Promise<void>((r) => later(r, ms));
function assert(value: unknown, name: string): asserts value { if (!value) throw Error(name); }
const save = async (fileName: string, value: unknown) => {
  if (serialization && config.serialization && fileName === "state.json") {
    assert(config.arm === "A", "Serialization control must remain plugin-free");
    const index = Math.min(serialization.count - 1, Math.max(0, report.samples.length - 1));
    const contents = serialization.bytes(index, config.serialization.mode);
    const row = { index, sha256: serialization.sha256(index), bytes: contents.length, at: Date.now(), completed: false };
    replayWrites.push(row); pendingReplayWrites++;
    try { await invoke("write_acceptance_artifact", { sceneId: "warm-recovery", fileName: `payload-${String(index).padStart(3, "0")}.json`, contents }); row.completed = true; }
    finally { pendingReplayWrites--; }
    return;
  }
  return invoke("write_acceptance_artifact", { sceneId: "warm-recovery", fileName, contents: Array.from(new TextEncoder().encode(JSON.stringify(value, null, 2))) });
};
const stage = async (name: string) => {
  phase = name; phaseAt = Date.now(); document.title = "Warm recovery · " + config.arm + " · " + name;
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
    if (value instanceof ThemeSession) return { ...value.statistics };
    if (value instanceof HTMLCanvasElement) return { connected: value.isConnected, width: value.width, height: value.height };
    if (value instanceof WebGLRenderingContext || value instanceof WebGL2RenderingContext) return { lost: value.isContextLost() };
    return {};
  });
}
const wait = async (condition: () => unknown | Promise<unknown>, label: string) => {
  const start = performance.now();
  while (!(await condition())) { assert(performance.now() - start < 20000, "Timeout: " + label); await delay(25); }
};
function snapshot(record = true) {
  const media = mainInfo(); assert(media, "Playing audio missing");
  assert(media.id === baseline.id && media.source === baseline.source && media.volume === baseline.volume && media.time >= baseline.time, "Audio identity/source/volume/progress changed");
  assert(JSON.stringify(mediaEvents) === baseline.events, "Audio lifecycle changed");
  assert(manager.snapshot.state.packages.length === (config.arm === "B" ? 1 : 0), "Package count changed");
  assert(manager.snapshot.runtime?.instances === (slotsActive ? 2 : 0) && manager.snapshot.runtime.staging === 0, "Native instance/staging lifetime");
  assert(JSON.stringify(manager.selection) === baseline.selection, "Slot refs/config changed unexpectedly");
  for (const kind of ["skin", "effect", "lyrics"] as const) {
    const ref = manager.selection[kind];
    assert(config.arm === "B" ? ref?.packageId === packageId && ref.kind === kind && ref.id === ({ skin: "controls", effect: "glow", lyrics: "fade" }[kind]) && manager.selection.enabled[kind] === slotsActive : !ref, "Slot identity/enabled changed");
  }
  assert(!!document.querySelector("[data-plugin-effect]") === slotsActive, "Effect ownership");
  assert(document.querySelectorAll("[data-plugin-lyrics]").length === (slotsActive ? 1 : 0), "Lyrics ownership");
  assert(!!document.querySelector('[data-theme-control="pause"]') === slotsActive, "Skin ownership");
  if (slotsActive) assert(!document.querySelector(".lyric-gather"), "Duplicate lyrics");
  assert(controls() === baseline.controls, "Host control identity/hit area/semantics changed");
  const wave = document.querySelector('.visual-layer canvas[aria-label="波形特效"]');
  assert(wave && witness.remember(wave, { type: "canvas", createdPhase: phase }) === baseline.waveId, "Main wave canvas restarted");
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
  const weak = weakSummary() as Array<Record<string, string | number | boolean | null>>;
  assert(weak.filter(x => x.type === "session" && x.alive && !x.disposed).length === (slotsActive ? 2 : 0), "Active JS session lifetime");
  assert(weak.filter(x => x.type === "session" && x.alive && x.disposed).every(x => !x.pending && !x.assetBytes && !x.objectUrls), "Disposed session payload retained");
  const sample = { slotsActive, selection: structuredClone(manager.selection), repository: structuredClone(manager.snapshot.runtime), at: Date.now(), phase, phaseAt, visualMode, media: { ...media, source: "same-owned-audio" }, events: { ...mediaEvents }, weak, hooks, native: structuredClone(nativeCommandObservations), subscribers: visualSchedulerDiagnostics().subscribers, pluginPackages: manager.snapshot.state.packages.length, pluginInstances: manager.snapshot.runtime?.instances ?? -1, measureEntries, ...(config.plan.fixedWaveDiagnostic ? { viewport, renderPolicy } : {}) };
  if (record) report.samples.push(sample); return sample;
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
function controls() {
  return JSON.stringify([...document.querySelectorAll<HTMLElement>(".play-button,.player-control-button,.progress-wrap")].map(n => ({
    id: witness.remember(n, { type: "control", createdPhase: phase }), tag: n.tagName,
    label: n.getAttribute("aria-label"), role: n.getAttribute("role"), tabIndex: n.tabIndex,
    width: n.offsetWidth, height: n.offsetHeight, disabled: n.hasAttribute("disabled") })));
}
async function checkpoint(name: string) {
  await stage(name);
  report.checkpoints ??= []; report.checkpoints.push({ name, at: phaseAt, media: mainInfo()?.time });
  await save("state.json", report);
  // Fixed, equal query guard; the external controller must complete before it ends.
  // This is extra diagnostic time, not part of the frozen 660s load windows.
  await delay(config.plan.checkpointGuardMs);
  report.phases.at(-1).endedAt = Date.now();
}
async function toggle(enabled: boolean) {
  await stage("transition-" + (enabled ? "on" : "off"));
  const started = performance.now();
  if (config.arm === "B") await manager.select(selected(enabled));
  slotsActive = config.arm === "B" && enabled;
  baseline.selection = JSON.stringify(manager.selection);
  await wait(() => manager.snapshot.runtime?.instances === (slotsActive ? 2 : 0) &&
    !!document.querySelector("[data-plugin-effect]") === slotsActive &&
    document.querySelectorAll("[data-plugin-lyrics]").length === (slotsActive ? 1 : 0), "slot transition");
  // Equal minimum transition allowance in A/B; actual completion is recorded.
  while (performance.now() < started + 1000) await delay(Math.ceil(started + 1000 - performance.now()));
  report.phases.at(-1).endedAt = Date.now();
}
function resetAudio() {
  for (const weak of audioRefs.values()) { const media = weak.deref(); if (media instanceof HTMLAudioElement && !media.paused) { media.currentTime = 0; return; } }
  throw Error("No audio to align during preparation");
}
async function run() {
  assert(await getIdentifier() === config.identifier, "Wrong QA app");
  const appWindow = getCurrentWindow(); await appWindow.setAlwaysOnTop(true); await appWindow.show(); await appWindow.setFocus();
  for (const [key, value] of Object.entries({ theme: "wave", visualMode: "wave", reduceMotion: false, hideDelay: null, artistImageOnline: false, language: "en", volume: 0.08, muted: false, loopMode: "all", externalDisclaimerAccepted: true, macRenderMode: "quality" })) await writePreference(key, value);
  const imported = await invoke<{ importedCount: number }>("import_macos_media_paths", { paths: [config.fixtureRoot + "/media/Coex Audio.wav", config.fixtureRoot + "/media/Coex Movie.mp4"] }); assert(imported.importedCount === 2, "Own media import");
  await import("../main");
  await wait(() => manager.ready && [...document.querySelectorAll("button")].some((n) => n.textContent?.includes("Coex Audio")), "normal library");
  if (config.arm === "B") {
    const inspected = await manager.inspect(config.fixtureRoot + "/packages/2.0.0");
    await manager.install(inspected.ticket);
    await manager.configure(packageId, inspected.package.digest, ["lyrics.current", "media.current"], {});
    await manager.activate(packageId, inspected.package.digest);
    await manager.select(selected(false));
    await wait(() => manager.snapshot.runtime?.instances === 0, "pre-timing package disabled");
    report.seed = { digest: inspected.package.digest, grants: ["lyrics.current", "media.current"], beforeTiming: true, selection: structuredClone(manager.selection) };
  }
  [...document.querySelectorAll("button")].find((n) => n.textContent?.includes("Coex Audio"))!.click();
  await wait(() => document.querySelector(".mini-player"), "audio selected"); document.querySelector<HTMLElement>(".mini-player")!.click();
  await wait(() => mainInfo() && mainInfo()!.time > 0 && document.querySelector(".visual-layer canvas"), "audio/wave positive control");
  document.querySelector<HTMLButtonElement>('.top-actions button[title*="("]')?.click(); await delay(1000);
  if (config.plan.fixedWaveDiagnostic) await wait(() => getMacVisualPolicy()?.active && document.querySelector('.visual-layer canvas[aria-label="波形特效"]'), "fixed-wave policy and canvas ready");
  resetAudio();
  await wait(() => mainInfo() && mainInfo()!.time >= 2 && ![...audioRefs.values()].some(r => r.deref()?.seeking), "media time aligned at2s");
  baseline = { selection: JSON.stringify(manager.selection), controls: controls(), waveId: witness.remember(document.querySelector('.visual-layer canvas[aria-label="波形特效"]')!, { type: "canvas", createdPhase: phase }), ...mainInfo()!, events: JSON.stringify(mediaEvents), queue: JSON.stringify([...document.querySelectorAll(".queue-item")].map((n) => n.textContent)), subscribers: visualSchedulerDiagnostics().subscribers,
    viewport: JSON.stringify({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, hidden: document.hidden }), renderPolicy: JSON.stringify(getMacVisualPolicy()) };
  report.runtime = { production: import.meta.env.PROD, development: import.meta.env.DEV, reactVersion: (await import("react")).version, width: innerWidth, height: innerHeight, dpr: devicePixelRatio, probe: "weak/scalar identities; context/play forwarding and ThemeSession.restoreSettings weak registration; no timer/RAF wrappers or API mocks" };
  report.timelineStartedAt = Date.now(); report.mediaStart = mainInfo()?.time;
  await observeFor("warm-baseline", config.plan.baselineMs);
  await checkpoint("warm-checkpoint");
  for (let cycle = 1; cycle <= config.plan.cycles; cycle++) {
    await toggle(true); await observeFor("active-" + cycle, config.plan.activeMs);
    await toggle(false); await observeFor("recovery-" + cycle, config.plan.recoveryMs);
    await checkpoint("recovery-checkpoint-" + cycle);
  }
  report.timelineEndedAt = Date.now(); report.mediaEnd = mainInfo()?.time;
  snapshot(); assert(report.errors.length === 0, "Global page errors");
  if (serialization && config.serialization) {
    assert(pendingReplayWrites === 0 && replayWrites.every(row => row.completed), "Incomplete serialization IPC");
    report.serialization = { mode: config.serialization.mode, payloadCount: serialization.count, writes: replayWrites,
      pending: pendingReplayWrites, scope: "matched bytes; both arms plugin-free with equal preloaded scalar/encoded payload" };
  }
  report.status = "completed bounded two-arm recovery; no global memory/performance pass";

}
void run().catch((error) => { report.status = "failed"; report.errors.push(String(error)); report.stack = error instanceof Error ? error.stack : null; }).finally(async () => { report.endedAt = Date.now(); await save("result.json", report); await stage(config.plan.posthocDiagnosticHold && report.status.startsWith("completed bounded") ? "posthoc-diagnostic-hold" : "complete");
  if (config.plan.posthocDiagnosticHold && report.status.startsWith("completed bounded")) {
    // Added only after result.json is frozen. No natural-window AX/Inspector access.
    // Record scalars on explicit click; no polling, extra object roots or product changes.
    const button = document.createElement("button");
    button.textContent = "Record posthoc invariants";
    Object.assign(button.style, { position: "fixed", bottom: "8px", right: "8px", zIndex: "99999" });
    button.onclick = async () => {
      const diagnostic: any = { at: Date.now(), scope: "Post-natural diagnostic only; Inspector may perturb GC/allocation" };
      try { diagnostic.sample = snapshot(false); diagnostic.status = "same fixed-wave disabled state"; }
      catch (error) { diagnostic.status = "invariant failed"; diagnostic.error = String(error); }
      await save("posthoc-state-" + diagnostic.at + ".json", diagnostic);
    };
    document.body.appendChild(button);
  }
});
