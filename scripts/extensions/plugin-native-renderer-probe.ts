// Loaded only by plugin-native-renderer.mjs in an isolated acceptance build.
import { invoke } from "@tauri-apps/api/core";
import { themeManager } from "../../src/extensions/manager/themeManager";

const artifacts: Record<string, unknown> = {};
const write = (fileName: string, outcome: Record<string, unknown>) => invoke("write_acceptance_artifact", {
  sceneId: "plugin-renderer", fileName,
  contents: Array.from(new TextEncoder().encode(JSON.stringify({ ...outcome, ...artifacts }, null, 2))),
});
function require(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}
async function waitFor<T>(describe: string, read: () => T | undefined | null | false): Promise<T> {
  const deadline = performance.now() + 9000;
  do {
    const value = read();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 40));
  } while (performance.now() < deadline);
  throw Error(describe);
}
async function click(selector: string) {
  (await waitFor(selector, () => document.querySelector<HTMLElement>(selector))).click();
}

const audio: { media: HTMLAudioElement; loads: number }[] = [];
const draws = new WeakMap<HTMLCanvasElement, number>();
const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
declare const __RENDERER_HOST_LAYERS__: boolean;
const visual = __RENDERER_HOST_LAYERS__ ? "wave" : "spectrum";
const canvasSelector = __RENDERER_HOST_LAYERS__ ? '.visual-layer canvas[aria-label="波形特效"]' : ".spectrum-ring-canvas";
const liveImageUrls = new Set<string>();
let imageUrlsReleased = 0;
const createObjectURL = URL.createObjectURL.bind(URL);
const revokeObjectURL = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = object => {
  const url = createObjectURL(object);
  if (object instanceof Blob && /^image\/(png|webp|jpeg)$/.test(object.type)) liveImageUrls.add(url);
  return url;
};
URL.revokeObjectURL = url => {
  revokeObjectURL(url);
  if (liveImageUrls.delete(url)) imageUrlsReleased += 1;
};
const drawMethod = __RENDERER_HOST_LAYERS__ ? "fillRect" : "clearRect";
const nativeDraw = CanvasRenderingContext2D.prototype[drawMethod];
CanvasRenderingContext2D.prototype[drawMethod] = function (...args) {
  if (this.canvas.matches(canvasSelector)) {
    draws.set(this.canvas, (draws.get(this.canvas) ?? 0) + 1);
    contexts.set(this.canvas, this);
  }
  nativeDraw.apply(this, args);
};
window.Audio = new Proxy(window.Audio, {
  construct(target, args) {
    const media = Reflect.construct(target, args) as HTMLAudioElement;
    const entry = { media, loads: 0 };
    media.addEventListener("loadstart", () => { entry.loads++; });
    audio.push(entry);
    return media;
  },
});

async function run() {
  const inputs = await fetch("/renderer-fixtures.json").then(response => response.json()) as {
    identifier: string; music: string; package: string; isWindows?: boolean; cycles: number; control: boolean; hostLayers: boolean; idleMs?: number;
  };
  require(inputs.hostLayers === __RENDERER_HOST_LAYERS__, "Wrong renderer workload");
  const idFromHost = await invoke("plugin:app|identifier");
  require(idFromHost === inputs.identifier, "Unexpected app identifier");
  artifacts.desktop = { id: idFromHost, platform: navigator.platform, userAgent: navigator.userAgent };
  await write("checkpoint.json", { stage: "native-probe-started" });
  await themeManager.initialize();
  require(themeManager.snapshot.state.packages.length === 0, "Expected an empty package repository");
  const tracks = await invoke<{ path: string }[]>("list_library");
  if (tracks.length === 0) {
    const imported = inputs.isWindows
      ? await invoke<unknown[]>("scan_media_directory", { directory: inputs.music })
      : (await invoke<{ tracks: unknown[] }>("import_macos_media_paths", {
          paths: [`${inputs.music}/Renderer Continuity.wav`],
        })).tracks;
    require(imported.length === 1, "Expected one generated track");
    location.reload();
    return false;
  }
  require(tracks.length === 1 && tracks[0].path.split(/[/\\]/).at(-1) === "Renderer Continuity.wav", "Unexpected track fixture");
  const track = await waitFor("QA track on Home", () =>
    Array.from(document.querySelectorAll<HTMLElement>("button"))
      .find(button => button.textContent?.includes("Renderer Continuity")));
  track.click();
  await click(".mini-player");
  // The dock restore and initial preference load can still replace the visual.
  // Select only once the player is active. Never retry a selection mid-run.
  await waitFor("Restored player with advancing audio", () =>
    document.querySelector(".player-page-layer:not(.is-restoring)") &&
    audio.some(entry => !entry.media.paused && entry.media.currentTime > 0.6));
  await click(".effect-control");
  await waitFor("Current effect focused", () =>
    document.activeElement?.matches('.effect-choice[aria-pressed="true"]'));
  const effect = await waitFor(visual + " effect option", () =>
    document.querySelector(".effect-thumbnail." + visual)?.closest<HTMLElement>(".effect-choice"));
  effect.click();
  const readPlayer = () => {
    const canvas = document.querySelector<HTMLCanvasElement>(canvasSelector);
    return {
      shell: document.querySelector(".player-shell")?.className,
      hidden: document.hidden,
      audio: audio.map(({ media, loads }) => ({ time: media.currentTime, paused: media.paused, error: media.error?.message, loads })),
      canvas: Boolean(canvas),
      activeCanvas: document.querySelector(".visual-layer canvas")?.className,
      pickerOpen: !!document.querySelector(".effect-picker"),
      draws: canvas ? draws.get(canvas) ?? 0 : 0,
    };
  };
  await write("checkpoint.json", { stage: "waiting-for-frames", player: readPlayer() });
  let canvas: HTMLCanvasElement;
  let sample: (typeof audio)[number];
  try {
    sample = await waitFor("Playing WAV", () => audio.find(entry => !entry.media.paused && entry.media.currentTime > 0.5));
    let candidate: HTMLCanvasElement | null = null;
    let stableSince = 0;
    canvas = await waitFor("Stable " + visual + " frames", () => {
      const element = document.querySelector<HTMLCanvasElement>(canvasSelector);
      if (candidate !== element) {
        candidate = element;
        stableSince = performance.now();
      }
      // Opening the player schedules a viewport refresh before theme operations.
      return element && (draws.get(element) ?? 0) > 5 && performance.now() - stableSince >= 450 && element;
    });
  } catch (error) {
    artifacts.player = readPlayer();
    if (!inputs.isWindows) artifacts.nativeVisibility = await invoke("macos_visual_system_state");
    throw error;
  }
  const context = contexts.get(canvas);
  const layer = canvas.closest(".visual-layer");
  const source = sample.media.currentSrc;
  const loads = sample.loads;
  const audioCount = audio.length;
  const shell = document.querySelector<HTMLElement>(".player-shell");
  require(context && layer && shell && source, "Incomplete renderer baseline");
  const readTheme = () => ({
    active: shell.hasAttribute("data-interface-theme"),
    hasBackground: shell.style.getPropertyValue("--interface-background").includes("blob:"),
  });
  const id = "com.example.harbor";
  const timeline: Record<string, unknown>[] = [];
  artifacts.timeline = timeline;
  let cycle = 1;
  let previousTime = sample.media.currentTime;
  let previousDraws = draws.get(canvas) ?? 0;
  const baseline = { stage: "baseline", time: previousTime, draws: previousDraws };
  timeline.push(baseline);
  await write("checkpoint.json", baseline);
  async function verify(stage: string, themed: boolean, checkLayers?: () => boolean) {
    await waitFor(stage, () => {
      require(document.querySelector(canvasSelector) === canvas && canvas.closest(".visual-layer") === layer
        && contexts.get(canvas) === context, stage + " replaced the renderer");
      require(!sample.media.paused && sample.media.currentSrc === source
        && sample.loads === loads && audio.length === audioCount, stage + " replaced or restarted audio");
      require(document.querySelectorAll(canvasSelector).length === 1 && canvas.width && canvas.height,
        stage + " duplicated or lost the host canvas");
      if (checkLayers) {
        if (!checkLayers()) return false;
      } else require(!document.querySelector("[data-plugin-effect],[data-plugin-lyrics],[data-theme-control]"),
        stage + " mounted a playback layer for an interface theme");
      const appearance = readTheme();
      // A control skin contributes an accent, but only API 2 can supply an image.
      const hasControls = shell!.hasAttribute("data-plugin-controls-active");
      return (!!checkLayers || !hasControls) && appearance.active === (themed || hasControls) && appearance.hasBackground === themed
        && liveImageUrls.size === (themed ? 1 : 0)
        && sample.media.currentTime > previousTime + 0.12
        && (draws.get(canvas) ?? 0) >= previousDraws + 3;
    });
    previousTime = sample.media.currentTime;
    previousDraws = draws.get(canvas) ?? 0;
    const verified = { stage, time: previousTime, draws: previousDraws, themed };
    if (!checkLayers && cycle === 1 && stage !== "idle") timeline.push(verified);
    await write("checkpoint.json", { ...verified, cycle });
  }
  if (__RENDERER_HOST_LAYERS__) {
    const { exerciseHostLayers } = await import("./renderer-host-layers");
    artifacts.hostLayers = await exerciseHostLayers((stage, ready) => verify(stage, false, ready));
  }
  const started = performance.now();
  for (; cycle <= inputs.cycles; cycle++) {
    if (inputs.control) {
      // Match the duration of a theme round, including its post-unload pause.
      await new Promise(resolve => setTimeout(resolve, 3650));
      await verify("idle", false);
      require(themeManager.snapshot.state.packages.length === 0, "Control unexpectedly installed a package");
      artifacts.completedCycles = cycle;
      continue;
    }
    const { ticket, package: manifest } = await themeManager.inspectExtension({ path: inputs.package });
    require(manifest.id === id, "Unexpected package fixture");
    await themeManager.mutate("install", { ticket });
    await verify("installed", false);
    await themeManager.mutate("toggle", { id, enabled: true });
    await verify("enabled", false);
    await themeManager.chooseInterfaceTheme({ kind: "skin", packageId: id, id: "harbor" });
    await verify("selected", true);
    const digest = themeManager.snapshot.state.packages.find(entry => entry.id === id)?.current;
    require(digest, "Installed digest missing");
    await themeManager.mutate("toggle", { id, enabled: false });
    await verify("disabled", false);
    let denied = false;
    try {
      await themeManager.interfaceImage(id, digest, "harbor");
    } catch (error) {
      denied = typeof error === "object" && error !== null && "code" in error && error.code === "PERMISSION_DENIED";
    }
    require(denied, "Host did not reject a disabled theme background");
    await themeManager.mutate("remove", { id });
    await verify("removed", false);
    const snapshot = themeManager.snapshot;
    require(snapshot.state.packages.length === 0 && !snapshot.reports[digest], "Removed package remains cached by the repository");
    require(snapshot.runtime?.staging === 0 && !snapshot.state.desired?.skin,
      "Removed package still staged or selected");
    require(imageUrlsReleased === cycle && liveImageUrls.size === 0,
      "Removed theme did not release its background");
    artifacts.releasedCycles = cycle;
    if (inputs.cycles > 1) {
      await new Promise(resolve => setTimeout(resolve, 3000));
      await verify("idle", false);
    }
    artifacts.completedCycles = cycle;
  }
  artifacts.end = { at: Date.now(), time: previousTime, draws: previousDraws, elapsedMs: Math.round(performance.now() - started) };
  const expectedImages = inputs.control ? 0 : inputs.cycles;
  require(imageUrlsReleased === expectedImages, "Unexpected number of released theme images");
  artifacts.themeImages = { live: liveImageUrls.size, released: imageUrlsReleased };
  require((await invoke<{ path: string }[]>("list_library"))[0]?.path === tracks[0].path, "Track removed from library");
  return { idleMs: inputs.idleMs };
}

// Run after the playback probe returns so it cannot hold the detached canvas
// or its drawing context alive. Leave the visible application naturally idle.
async function observeIdle(duration: number) {
  await click(".top-actions > button:first-child");
  await waitFor("Player minimized", () => !document.querySelector(".player-page-layer"));
  const active = audio.find(entry => !entry.media.paused);
  require(active, "Playback stopped before the pause action");
  await click(".mini-play-toggle");
  await waitFor("Playback paused", () => audio.every(entry => entry.media.paused));
  // Count trusted input inside this isolated page only. Never record keys,
  // pointer coordinates or the contents of any other window.
  let inputs = 0, resumes = 0;
  const input = (event: Event) => { if (event.isTrusted) inputs++; };
  window.addEventListener("pointerdown", input, true);
  window.addEventListener("keydown", input, true);
  active.media.addEventListener("play", () => { resumes++; });
  const position = active.media.currentTime;
  const loads = active.loads;
  const start = performance.now();
  const points: Record<string, unknown>[] = [];
  artifacts.idle = points;
  for (let target = 0; target <= duration; target += 60000) {
    while (performance.now() - start < target) {
      await new Promise(resolve => setTimeout(resolve, target - (performance.now() - start)));
    }
    const snapshot = themeManager.snapshot;
    const point = {
      at: Date.now(), elapsedMs: Math.floor(performance.now() - start),
      paused: audio.every(entry => entry.media.paused), time: active.media.currentTime,
      loads: active.loads, hidden: document.hidden, images: liveImageUrls.size, inputs, resumes,
      layers: document.querySelectorAll(".player-page-layer,.visual-layer canvas,.spectrum-ring-canvas").length,
      packages: snapshot.state.packages.length, staging: snapshot.runtime?.staging, skin: snapshot.state.desired?.skin ?? null,
    };
    points.push(point);
    require(inputs === 0, "Test window received input during idle");
    require(!resumes && point.paused && point.time === position && point.loads === loads && !point.hidden &&
      !point.images && !point.layers && !point.packages && point.staging === 0 && point.skin === null,
      "Playback or plugin resource returned during idle");
    await write("checkpoint.json", { stage: "paused", elapsedMs: point.elapsedMs });
  }
}
void run().then(async completed => {
  if (!completed) return;
  if (completed.idleMs) await observeIdle(completed.idleMs);
  await write("result.json", { passed: true });
}).catch(async error => {
  await write("result.json", { passed: false, error: error instanceof Error ? error.message : JSON.stringify(error) });
});
