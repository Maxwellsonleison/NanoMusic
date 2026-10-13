import { getMacVisualPolicy, setMacVisualPolicy, startVisualAnimation } from "../macVisualPolicy.ts";
import type { AnalysisFrame } from "../../types.ts";
import { SceneAudioBridge } from "./sceneAudioBridge.ts";
import type { SceneRuntime } from "./sceneRuntime.ts";

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Opt-in real decoder/analyser comparison. No per-frame GPU readback. */
export async function probeSceneMusicPlayback(runtime: SceneRuntime, musicUrl: string, seconds: number, profile = false) {
  const previous = getMacVisualPolicy();
  runtime.setLivePerformanceProbe(profile);
  const gl = runtime.getPerformanceProbeContext();
  const counters: Record<string, number> = {};
  const originals = new Map<string, (...args: unknown[]) => unknown>();
  // Diagnostic-only WebGL call counts; no getError/readback/finish.
  if (profile) for (const name of ["texImage2D", "texSubImage2D", "copyTexSubImage2D", "blitFramebuffer", "bufferData", "bufferSubData", "drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "createTexture", "deleteTexture", "createFramebuffer", "deleteFramebuffer"]) {
    const object = gl as unknown as Record<string, (...args: unknown[]) => unknown>;
    const original = object[name];
    originals.set(name, original);
    object[name] = function (...args: unknown[]) {
      counters[name] = (counters[name] ?? 0) + 1;
      if ((name === "texImage2D" || name === "texSubImage2D") && args.some(arg => arg instanceof HTMLVideoElement)) counters.videoUploads = (counters.videoUploads ?? 0) + 1;
      if (name === "texImage2D" && args.length === 9 && args[8] === null) {
        counters.estimatedStorageBytes = (counters.estimatedStorageBytes ?? 0) + Number(args[3]) * Number(args[4]) * (args[7] === (gl as WebGL2RenderingContext).HALF_FLOAT ? 8 : 4);
      }
      return original.apply(gl, args);
    };
  }
  const context = new AudioContext();
  const music = new Audio();
  music.crossOrigin = "anonymous";
  music.src = musicUrl;
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = .82;
  const gain = context.createGain();
  gain.gain.value = .64;
  context.createMediaElementSource(music).connect(analyser);
  analyser.connect(gain).connect(context.destination);
  const frame: AnalysisFrame = { frequency: new Uint8Array(analyser.frequencyBinCount), timeDomain: new Uint8Array(analyser.frequencyBinCount), bass: 0, mid: 0, treble: 0, beat: 0, energy: 0, source: "nanomusic-current-media", sourceActive: false };
  const bridge = new SceneAudioBridge();
  const phases = [];
  let stop: (() => void) | undefined;
  try {
    runtime.setPlaying(true);
    runtime.setAudioProvider(delta => bridge.update(frame, delta, !music.paused));
    runtime.resize(1280, 820);
    for (const phase of [
      { name: "paused-15", playing: false, fps: 15 },
      { name: "silent-60", playing: false, fps: 60 },
      { name: "music-60", playing: true, fps: 60 },
      { name: "music-15", playing: true, fps: 15 },
    ]) {
      setMacVisualPolicy({ active: true, fps: phase.fps, pixelRatio: 1.5, analysisFps: phase.playing ? 60 : 5, reducedMotion: false });
      if (phase.playing) { await context.resume(); await music.play(); }
      else { music.pause(); bridge.reset(); }
      let lastUi = 0, analysisCalls = 0, analysisMs = 0, mediaUpdates = 0, peakFrequency = 0;
      stop = startVisualAnimation(now => {
        const started = performance.now();
        frame.sourceActive = !music.paused;
        if (frame.sourceActive) {
          analyser.getByteFrequencyData(frame.frequency);
          analyser.getByteTimeDomainData(frame.timeDomain);
          peakFrequency = Math.max(peakFrequency, ...frame.frequency);
        } else { frame.frequency.fill(0); frame.timeDomain.fill(128); }
        analysisMs += performance.now() - started;
        analysisCalls++;
        if (now - lastUi > 100) {
          lastUi = now;
          runtime.setMediaSnapshot({ title: "Playback probe", artist: "NanoMusic", playing: phase.playing, positionSeconds: music.currentTime, durationSeconds: music.duration });
          mediaUpdates++;
        }
      }, "analysis");
      // Warm each budget without including the transition/target allocation.
      await sleep(2000);
      runtime.resetLiveFramePacingEvidence();
      if (profile) { runtime.resetGraphPerformanceEvidence(); for (const key of Object.keys(counters)) delete counters[key]; }
      const before = runtime.graphBackendStatus()?.frameTiming;
      const started = performance.now(), musicStart = music.currentTime;
      const samples = [];
      while (performance.now() - started < seconds * 1000) {
        samples.push({ milliseconds: performance.now() - started, musicTime: music.currentTime, videos: runtime.getVideoSurfaceEvidence() });
        await sleep(100);
      }
      const status = runtime.graphBackendStatus();
      phases.push({ ...phase, wallSeconds: (performance.now() - started) / 1000, musicStart, musicEnd: music.currentTime, analysisCalls, analysisMs, peakFrequency, mediaUpdates, before, frameTiming: status?.frameTiming, framePacing: status?.framePacing, liveSubmissionBudget: status?.liveSubmissionBudget, coalescedMediaUpdates: status?.coalescedMediaUpdates, ...(profile ? { webglCalls: { ...counters } } : {}), gpuTiming: status?.gpuTiming, gpuMemory: status?.gpuMemory, samples });
      stop(); stop = undefined;
    }
    return { logicalSize: [1280, 820], pixelRatio: 1.5, phases };
  } finally {
    runtime.setLivePerformanceProbe(false);
    for (const [name, original] of originals) (gl as unknown as Record<string, unknown>)[name] = original;
    stop?.(); music.pause(); music.removeAttribute("src"); music.load();
    runtime.setAudioProvider(undefined);
    await context.close();
    setMacVisualPolicy(previous);
    runtime.resize(1280, 720);
  }
}
