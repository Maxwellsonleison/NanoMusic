// Actual native Tauri commands, production hosts and public format. No test API is
// exported by App.tsx; this entry exists only in an explicitly launched dev page.
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { themeManager as manager } from "../extensions/manager/themeManager";
import { InstalledThemeHost } from "../extensions/host/InstalledThemeHost";
import VisualThemeHost from "../extensions/host/VisualThemeHost";
import LegacyVisualBaseline from "../../tests/extensions/fixtures/LegacyVisualBaseline";
import { createVisualRegistry } from "../extensions/registry/visualRegistry";
import { resolveVisualSelection } from "../extensions/registry/visualSelection";
import { BUILT_IN_THEMES } from "../extensions/registry/builtInThemes";
import { coreVisual } from "../extensions/manager/selection";
import {
  resolveMacVisualPolicy,
  setMacVisualPolicy,
  visualSchedulerDiagnostics,
} from "../lib/macVisualPolicy";
import type { ThemeSession } from "../extensions/runtime/themeSession";
import type { AnalysisFrame, ThemeId } from "../types";
import type { ThemeRef } from "../extensions/manager/selection";
import { runFollowup, type SessionEvent } from "./themeAcceptanceFollowup";
import type { AcceptanceProbe } from "./themeAcceptanceProbe";
import policy from "../../scripts/extensions/acceptance-policy.v1.json";
import controls from "../../scripts/extensions/acceptance-controls.v1.json";
import "../styles.css";
const ensure = (condition: unknown, message: string) => {
  if (!condition) throw Error(message);
};
type Config = {
  mode: "core" | "legacy" | "host" | "package";
  theme: ThemeId;
  reference?: ThemeRef;
  reduced: boolean;
  lyricsCount: number;
  playing: boolean;
  language: string;
};
let configure: (value: Partial<Config>) => void,
  ready = false;
const frameData: AnalysisFrame = {
  source: "nanomusic-current-media",
  sourceActive: true,
  frequency: new Uint8Array(1024),
  timeDomain: new Uint8Array(1024).fill(128),
  energy: 0.3,
  bass: 0.4,
  mid: 0.2,
  treble: 0.1,
  beat: 0,
};
let audio: HTMLAudioElement;
function View() {
  const [config, setConfig] = useState<Config>({
      mode: "core",
      theme: "wave",
      reduced: false,
      lyricsCount: 2,
      playing: true,
      language: "zh-CN",
    }),
    analysisRef = useRef(frameData);
  configure = (value) =>
    flushSync(() => setConfig((old) => ({ ...old, ...value })));
  const frame = {
    analysisRef,
    lyrics: Array.from({ length: config.lyricsCount }, (_, i) => ({
      time: i,
      text: `验收歌词 ${i}`,
    })),
    lyricIndex: 0,
    text: "音乐与主题 · Theme acceptance",
    track: { title: "固定 220Hz 验收曲目", artist: "NanoMusic fixture" },
    playing: config.playing,
    position: audio?.currentTime ?? 0,
    duration: 180,
    sceneAudioIntensity: "balanced" as const,
    macVideoPlayback: true,
  };
  const selection = resolveVisualSelection(createVisualRegistry([]), {
    theme: config.theme,
    reduceMotion: config.reduced,
    macReducedMotion: config.reduced,
    viewportVersion: 0,
  });
  return (
    <main className="player-shell" lang={config.language}>
      <div
        data-core-fallback
        style={{ position: "absolute", inset: 0, background: "#101018" }}
      />
      {config.mode === "legacy" ? (
        <LegacyVisualBaseline
          frame={frame}
          theme={config.theme}
          reduceMotion={config.reduced}
          macReducedMotion={config.reduced}
        />
      ) : config.mode === "host" ? (
        <VisualThemeHost selection={selection} frame={frame} />
      ) : config.mode === "package" && config.reference ? (
        <InstalledThemeHost
          reference={config.reference}
          frame={frame}
          reducedMotion={config.reduced}
          onReady={(value) => {
            ready = value;
          }}
        />
      ) : null}
      <div
        style={{
          position: "absolute",
          zIndex: 50,
          bottom: 4,
          left: 8,
          fontSize: 12,
        }}
      >
        {config.language === "en"
          ? "Acceptance fixture · playback stays independent"
          : "验收程序 · 播放独立运行"}
      </div>
    </main>
  );
}
const results: Record<string, unknown> = {
  policyVersion: policy.policyVersion,
  controls,
  platform: navigator.platform,
  userAgent: navigator.userAgent,
  checks: [],
  performance: [],
  timingSampleVersion: 2,
  resources: [],
};
async function artifact(name: string, value: unknown) {
  await invoke("write_acceptance_artifact", {
    sceneId: "theme-p4",
    fileName: name,
    contents: Array.from(
      new TextEncoder().encode(JSON.stringify(value, null, 2)),
    ),
  });
}
async function phase(name: string) {
  await artifact("phase.json", { name, at: Date.now() });
}
function tone() {
  const rate = 8000,
    n = rate * 180,
    b = new ArrayBuffer(44 + n * 2),
    v = new DataView(b);
  const text = (at: number, s: string) =>
    [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++)
    v.setInt16(
      44 + i * 2,
      Math.round(Math.sin((i * 2 * Math.PI * 220) / rate) * 2000),
      true,
    );
  return new Blob([b], { type: "audio/wav" });
}
// Shared timing protocol: the historical full harness and the explicit component
// runner use the same frozen seed, windows, order and numeric policy.
async function runTimingTrials(probe: AcceptanceProbe, core: () => Promise<void>) {
  // Timing threshold is read from the policy committed BEFORE this run.
  for (const theme of policy.performance.themes) {
    for (let round = 0; round < policy.performance.rounds; round++) {
      for (const mode of (round % 2
        ? ["host", "legacy"]
        : ["legacy", "host"]) as ("host" | "legacy")[]) {
        ensure(!document.hidden, "timing window became hidden");
        ensure(
          innerWidth === policy.viewport.width &&
            innerHeight === policy.viewport.height,
          "timing trial viewport mismatch",
        );
        await phase(`performance-${theme}-${round}-${mode}`);
        const previousRandom = Math.random;
        let seed = controls.randomSeed;
        Math.random = () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed / 4294967296;
        };
        try {
          configure({ mode, theme: theme as ThemeId });
          await probe.delay(policy.performance.warmupMs);
          probe.start();
          await probe.delay(policy.performance.sampleMs);
          const samples = probe.stop();
          ensure(
            new Set(samples.map(sample => sample.frameTimeMs)).size >= policy.performance.minimumFrames,
            `insufficient frames for ${theme}/${mode}`,
          );
          (results.performance as unknown[]).push({
            theme,
            round,
            mode,
            viewport: { width: innerWidth, height: innerHeight },
            samples,
          });
          await core();
        } finally {
          Math.random = previousRandom;
        }
      }
    }
  }
}

// Format 1 package activation is intentionally unsupported by the current host.
// This explicit runner measures only builtin component dispatch. Current format 2
// package activation/release belongs to the separate full-App native matrix.
export async function runComponentTiming(probe: AcceptanceProbe) {
  results.scope = "builtin-component-timing-v1";
  results.resourcesScope = "not run; separate current-format full-App matrix";
  let audioUrl: string | undefined;
  let context: AudioContext | undefined;
  let analysisTimer: number | undefined;
  let root: ReturnType<typeof createRoot> | undefined;
  const interval = window.setInterval.bind(window);
  const clearInterval = window.clearInterval.bind(window);
  const core = async () => {
    configure({ mode: "core", reference: undefined });
    await probe.delay(policy.resources.settleMs);
  };
  try {
    const window = getCurrentWindow();
    await window.setAlwaysOnTop(true);
    await window.show();
    await window.setFocus();
    await window.setSize(new LogicalSize(policy.viewport.width, policy.viewport.height));
    const deadline = performance.now() + 12000;
    while (document.hidden || innerWidth !== policy.viewport.width || innerHeight !== policy.viewport.height) {
      ensure(performance.now() < deadline, "visible policy viewport timeout");
      await probe.delay(100);
    }
    root = createRoot(document.getElementById("root")!);
    flushSync(() => root!.render(<View />));
    audio = document.createElement("audio");
    audioUrl = URL.createObjectURL(tone());
    audio.src = audioUrl;
    audio.volume = 0.02;
    document.body.appendChild(audio);
    await audio.play();
    context = new AudioContext();
    await context.resume();
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    context.createMediaElementSource(audio).connect(analyser);
    analyser.connect(context.destination);
    analysisTimer = interval(() => {
      analyser.getByteFrequencyData(frameData.frequency);
      analyser.getByteTimeDomainData(frameData.timeDomain);
    }, 33);
    const originalSource = audio.src;
    const positionBefore = audio.currentTime;
    setMacVisualPolicy(resolveMacVisualPolicy(
      { visible: true, reduceMotion: false, lowPower: false, scaleFactor: 1 },
      { mode: "quality", player: true, playing: true, reduceMotion: false, documentVisible: true },
    ));
    await runTimingTrials(probe, core);
    results.viewport = { width: innerWidth, height: innerHeight, devicePixelRatio };
    results.audio = {
      sameSource: audio.src === originalSource,
      paused: audio.paused,
      positionBefore,
      currentTime: audio.currentTime,
    };
    ensure(audio.src === originalSource && !audio.paused && audio.currentTime > positionBefore, "continuous component timing audio");
    ensure(probe.errors.length === 0, "component timing page errors: " + probe.errors.join("; "));
    results.complete = true;
  } catch (error) {
    results.failure = String(error);
    results.failureContext = { documentHidden: document.hidden, probe: probe.snapshot() };
    results.complete = false;
  } finally {
    probe.stop();
    try {
      if (root) flushSync(() => root!.unmount());
      if (analysisTimer !== undefined) clearInterval(analysisTimer);
      audio?.pause();
      audio?.removeAttribute("src");
      audio?.load();
      audio?.remove();
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      await context?.close();
      setMacVisualPolicy(undefined);
      await probe.delay(policy.resources.settleMs);
      results.final = { ...probe.snapshot(), subscriptions: visualSchedulerDiagnostics().subscribers };
    } catch (error) {
      results.cleanupFailure = String(error);
    }
    results.pageErrors = [...probe.errors];
    await artifact("native-acceptance.json", results);
  }
}

export async function run(probe: AcceptanceProbe) {
  const check = (name: string, detail: unknown = true) => {
    (results.checks as unknown[]).push({ name, passed: true, detail });
  };
  const sessions = new Set<ThemeSession>();
  const sessionEvents: SessionEvent[] = [];
  let sessionOrdinal = 0;
  const originalOpen = manager.open.bind(manager);
  manager.open = async (...args) => {
    const value = await originalOpen(...args);
    sessions.add(value.session);
    const ordinal = ++sessionOrdinal;
    sessionEvents.push({ at: Date.now(), action: "open", ordinal });
    const dispose = value.session.dispose.bind(value.session);
    value.session.dispose = async () => {
      try {
        return await dispose();
      } finally {
        sessions.delete(value.session);
        sessionEvents.push({ at: Date.now(), action: "dispose", ordinal });
      }
    };
    return value;
  };
  let audioUrl: string | undefined,
    context: AudioContext | undefined,
    analysisTimer: number | undefined;
  const originalInterval = window.setInterval.bind(window),
    originalClearInterval = window.clearInterval.bind(window);
  const wait = async (test: () => unknown, why: string, ms = 10000) => {
    const end = performance.now() + ms;
    while (!(await test())) {
      if (performance.now() > end) throw Error(`Timeout: ${why}`);
      await probe.delay(30);
    }
  };
  const settle = async () => {
    await manager.run(async () => undefined);
    await probe.delay(policy.resources.settleMs);
    await manager.run(async () => undefined);
  };
  const core = async () => {
    configure({ mode: "core", reference: undefined });
    await settle();
  };
  const snapshot = async (label: string) => {
    await settle();
    const native = await invoke<any>("theme_repository", {
      request: { op: "snapshot" },
    });
    const stats = [...sessions].map((s) => s.statistics);
    return {
      label,
      at: Date.now(),
      performanceMeasureCount: performance.getEntriesByType("measure").length,
      ...probe.snapshot(),
      subscriptions: visualSchedulerDiagnostics().subscribers,
      nativeInstances: native.runtime.instances,
      themeSessions: sessions.size,
      themeObjectUrls: stats.reduce((n, s) => n + s.objectUrls, 0),
      themePendingReads: stats.reduce((n, s) => n + s.pending, 0),
      themeAssetBytes: stats.reduce((n, s) => n + s.assetBytes, 0),
    };
  };
  try {
    const visibleWindow = getCurrentWindow();
    if (import.meta.env.VITE_THEME_P4_FOLLOWUP)
      await visibleWindow.setAlwaysOnTop(true);
    await visibleWindow.show();
    await visibleWindow.setFocus();
    await wait(
      () => !document.hidden,
      "visible desktop before media acceptance",
    );
    createRoot(document.getElementById("root")!).render(<View />);
    await wait(() => configure, "React root");
    await manager.initialize();
    ensure(!manager.error, manager.error);
    await manager.mutate("safe", { enabled: false });
    for (const p of [...manager.snapshot.state.packages])
      await manager.mutate("remove", { id: p.id });
    const packages: Record<
      string,
      { id: string; digest: string; ref: ThemeRef }
    > = {};
    for (const name of [
      "skin-minimal",
      "video-spectrum",
      "integrated-lyrics",
    ]) {
      const stage = await manager.inspect(
        `${import.meta.env.VITE_THEME_P4_PACKAGE_ROOT}/${name}`,
      );
      await manager.install(stage.ticket);
      const pkg = stage.package;
      if (pkg.formatVersion !== 1) throw new Error("Historical fixture must retain format 1");
      await manager.configure(
        pkg.manifest.id,
        pkg.digest,
        [
          ...pkg.manifest.capabilities.required,
          ...pkg.manifest.capabilities.optional,
        ].filter((c) => c !== "artwork.current"),
        pkg.defaults,
      );
      await manager.activate(pkg.manifest.id, pkg.digest);
      packages[name] = {
        id: pkg.manifest.id,
        digest: pkg.digest,
        ref: {
          packageId: pkg.manifest.id,
          kind: pkg.visuals.size ? "visual" : "skin",
          id:
            pkg.manifest.contributions.visuals?.[0]?.id ??
            pkg.manifest.contributions.skins![0].id,
        },
      };
    }
    check(
      "three frozen format/API 1 examples installed, authorized and trial-decoded",
    );
    audio = document.createElement("audio");
    audioUrl = URL.createObjectURL(tone());
    audio.src = audioUrl;
    audio.volume = 0.02;
    document.body.appendChild(audio);
    await audio.play();
    context = new AudioContext();
    await context.resume();
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    const source = context.createMediaElementSource(audio);
    source.connect(analyser);
    analyser.connect(context.destination);
    analysisTimer = originalInterval(() => {
      analyser.getByteFrequencyData(frameData.frequency);
      analyser.getByteTimeDomainData(frameData.timeDomain);
    }, 33);
    await wait(() => audio.currentTime > 0.1, "actual WAV playback");
    const originalSource = audio.src;
    check("real fixed 220Hz WAV playing with native WebView audio analysis", {
      rate: 8000,
      duration: 180,
      volume: audio.volume,
    });
    setMacVisualPolicy(
      resolveMacVisualPolicy(
        { visible: true, reduceMotion: false, lowPower: false, scaleFactor: 1 },
        {
          mode: "quality",
          player: true,
          playing: true,
          reduceMotion: false,
          documentVisible: true,
        },
      ),
    );
    for (const item of BUILT_IN_THEMES) {
      configure({ mode: "host", theme: item.id });
      await probe.delay(160);
      ensure(document.querySelector(".visual-layer"), `builtin ${item.id}`);
    }
    await core();
    check(
      "all eight builtin host contributions mount without changing audio source",
    );
    const video = packages["video-spectrum"];
    async function select(reference: ThemeRef, reduced = false) {
      ready = false;
      configure({ mode: "package", reference, reduced });
      await wait(() => ready, "installed contribution prepared");
    }
    await select(video.ref);
    await wait(
      () => document.querySelector("video")?.readyState! >= 2,
      "native package video decode",
    );
    ensure(document.querySelector("video")!.muted, "package video muted");
    ensure(
      probe.snapshot().videosWithSource >= 1,
      "media probe positive control",
    );
    audio.pause();
    configure({ playing: false });
    await wait(
      () => document.querySelector("video")?.paused,
      "pause forwarded",
    );
    const paused = audio.currentTime;
    await probe.delay(120);
    ensure(Math.abs(audio.currentTime - paused) < 0.01, "pause stable");
    audio.currentTime = 12;
    configure({ playing: false });
    await probe.delay(80);
    ensure(Math.abs(audio.currentTime - 12) < 0.2, "seek preserved");
    await audio.play();
    configure({ playing: true });
    check("pause, seek and resume do not reload source or queue");
    await select(video.ref, true);
    ensure(!document.querySelector("video"), "reduced motion removes video");
    ensure(document.querySelector("[data-fallback] img"), "reduced poster");
    await select(video.ref, false);
    check("native reduced motion uses decoded poster");
    const window = getCurrentWindow();
    await window.setSize(new LogicalSize(960, 640));
    configure({ language: "en" });
    await probe.delay(200);
    await window.setFullscreen(true);
    await probe.delay(300);
    ensure(await window.isFullscreen(), "native fullscreen state");
    await window.setFullscreen(false);
    await wait(async () => !(await window.isFullscreen()), "fullscreen exit");
    // macOS fullscreen animation can restore the former 960x640 AFTER setSize
    // resolves. Verify the content size, rather than assuming command completion.
    const restoreDeadline = performance.now() + 12000;
    do {
      await window.setSize(
        new LogicalSize(policy.viewport.width, policy.viewport.height),
      );
      await probe.delay(400);
      ensure(
        performance.now() < restoreDeadline,
        "policy viewport restore timeout",
      );
    } while (
      innerWidth !== policy.viewport.width ||
      innerHeight !== policy.viewport.height
    );
    await probe.delay(800);
    ensure(
      innerWidth === policy.viewport.width &&
        innerHeight === policy.viewport.height,
      "policy viewport changed after fullscreen restore",
    );
    configure({ language: "zh-CN" });
    check(
      "English/Chinese host fixture, native minimum window and fullscreen round trip",
    );
    await window.hide();
    setMacVisualPolicy({
      active: false,
      fps: 60,
      pixelRatio: 1,
      analysisFps: 1,
      reducedMotion: false,
    });
    await probe.delay(180);
    ensure(!document.querySelector("video"), "hidden video released");
    await window.show();
    await window.setFocus();
    setMacVisualPolicy({
      active: true,
      fps: 60,
      pixelRatio: 1,
      analysisFps: 60,
      reducedMotion: false,
    });
    await wait(() => document.querySelector("video"), "resume after hide");
    check(
      "native hide/show with host policy suspension releases and restores video",
    );
    // Decoder failure must revoke this native generation, preserve playback and allow core recovery.
    const previousFailures = manager.snapshot.state.packages.find(
      (p) => p.id === video.id,
    )!.failures;
    document.querySelector("video")!.dispatchEvent(new Event("error"));
    await wait(
      () =>
        manager.snapshot.state.packages.find((p) => p.id === video.id)!
          .failures > previousFailures,
      "runtime failure recorded",
    );
    await core();
    ensure(
      audio.src === originalSource && !audio.paused,
      "failure cannot change playback",
    );
    check(
      "runtime media error → recorded failure and host fallback, playback source preserved",
    );
    const lyric = packages["integrated-lyrics"];
    await select(lyric.ref);
    configure({ lyricsCount: 4097 });
    await probe.delay(100);
    ensure(
      [...sessions].every((s) => s.readFrame().lyrics === null),
      "oversize lyrics denied",
    );
    configure({ lyricsCount: 2 });
    await core();
    check("oversize lyric snapshot denied without losing host controls");
    if (Boolean(import.meta.env.VITE_THEME_P4_FOLLOWUP)) {
      await window.setAlwaysOnTop(true);
      await window.show();
      await window.setFocus();
      await wait(() => !document.hidden, "visible performance window");
      results.followup = await runFollowup({
        probe,
        audio,
        configure,
        core,
        select,
        snapshot,
        phase,
        artifact,
        sessions,
        events: sessionEvents,
        video,
      });
      check(
        import.meta.env.VITE_THEME_P4_FOLLOWUP === "production-baseline"
          ? "short production core baseline, no sustained workload/performance gates"
          : import.meta.env.VITE_THEME_P4_FOLLOWUP === "memory-control"
            ? "isolated User Timing retention control, playback continuity and cleanup"
            : "real-duration session rotation, expiry and long-run resource cleanup",
      );
    }
    if (import.meta.env.VITE_THEME_P4_FOLLOWUP === "production-baseline") {
      ensure(probe.errors.length === 0, "baseline page errors");
      results.pageErrors = [...probe.errors];
      results.complete = true;
      return;
    }
    // Release probes: cold/core, warm/core, then four rounds of 25 actual native instances.
    const cold = await snapshot("cold-core");
    (results.resources as unknown[]).push(cold);
    for (let i = 0; i < 6; i++) {
      await select(i % 2 ? video.ref : lyric.ref);
      await core();
    }
    const warm = await snapshot("warm-core");
    (results.resources as unknown[]).push(warm);
    for (let round = 0; round < policy.resources.rounds; round++) {
      await phase(`resources-${round}`);
      for (let i = 0; i < policy.resources.switchesPerRound; i++) {
        await select(i % 2 ? video.ref : lyric.ref);
        await core();
      }
      const s = await snapshot(`round-${round}`);
      for (const field of [
        "nativeInstances",
        "themeSessions",
        "themeObjectUrls",
        "themePendingReads",
        "themeAssetBytes",
        "videosWithSource",
        "detachedPlayingVideos",
      ] as const)
        ensure(s[field] === 0, `release ${field}=${s[field]}`);
      ensure(
        s.timers <= warm.timers + policy.resources.timerGrowthAfterWarmup,
        "timer growth",
      );
      ensure(
        s.raf <= warm.raf + policy.resources.rafGrowthAfterWarmup,
        "RAF growth",
      );
      ensure(s.subscriptions <= warm.subscriptions, "subscription growth");
      (results.resources as unknown[]).push(s);
    }
    check(
      "100 native installed-theme switches: handles, object URLs, videos, callbacks, timers and subscriptions return to warm baseline",
    );
    ensure(
      innerWidth === policy.viewport.width &&
        innerHeight === policy.viewport.height,
      "performance viewport mismatch",
    );
    await runTimingTrials(probe, core);
    ensure(
      audio.src === originalSource && !audio.paused,
      "continuous source across acceptance",
    );
    check(
      "all lifecycle and performance phases preserved one playing audio source",
    );
    results.viewport = {
      width: innerWidth,
      height: innerHeight,
      devicePixelRatio,
    };
    results.audio = {
      currentTime: audio.currentTime,
      sameSource: audio.src === originalSource,
      paused: audio.paused,
    };
    results.pageErrors = probe.errors;
    ensure(
      probe.errors.length === 0,
      "Unhandled page errors: " + probe.errors.join("; "),
    );
    results.complete = true;
  } catch (error) {
    results.failureContext = {
      documentHidden: document.hidden,
      probe: probe.snapshot(),
    };
    results.failure = String(error);
    results.complete = false;
  } finally {
    probe.stop();
    try {
      await core();
      for (const session of [...sessions]) await session.dispose();
      for (const p of [...manager.snapshot.state.packages])
        await manager.mutate("remove", { id: p.id });
    } catch (error) {
      results.cleanupFailure = String(error);
    }
    if (analysisTimer !== undefined) originalClearInterval(analysisTimer);
    audio?.pause();
    audio?.removeAttribute("src");
    audio?.load();
    audio?.remove();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    await context?.close();
    setMacVisualPolicy(undefined);
    results.final = probe.snapshot();
    await artifact("native-acceptance.json", results);
  }
}
