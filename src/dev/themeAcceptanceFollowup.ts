// Explicit DEV-only acceptance extension. No product timers, visuals or grants change.
import { invoke } from "@tauri-apps/api/core";
import { themeManager as manager } from "../extensions/manager/themeManager";
import type { ThemeRef } from "../extensions/manager/selection";
import type { AcceptanceProbe } from "./themeAcceptanceProbe";
import followupPlan from "../../scripts/extensions/acceptance-followup.v1.json";
import soakPlan from "../../scripts/extensions/acceptance-soak.v1.json";
import productionPlan from "../../scripts/extensions/acceptance-production.v1.json";
const plan =
  import.meta.env.VITE_THEME_P4_FOLLOWUP === "soak" ? soakPlan : followupPlan;
import policy from "../../scripts/extensions/acceptance-policy.v1.json";
const ensure = (value: unknown, why: string) => {
  if (!value) throw Error(why);
};
type Mode = "host" | "legacy";
export async function runFollowup(options: {
  probe: AcceptanceProbe;
  audio: HTMLAudioElement;
  configure: (value: { mode: Mode; theme: "earth" }) => void;
  core: () => Promise<void>;
  select: (ref: ThemeRef) => Promise<void>;
  snapshot: (label: string) => Promise<any>;
  phase: (name: string) => Promise<void>;
  artifact: (name: string, value: unknown) => Promise<void>;
  effect: ThemeRef;
}) {
  if (import.meta.env.VITE_THEME_P4_FOLLOWUP === "production-baseline") {
    const { runProductionBaseline } = await import("./themeProductionBaseline");
    return runProductionBaseline(options);
  }
  if (import.meta.env.VITE_THEME_P4_FOLLOWUP === "memory-control") {
    const { runMemoryControl } = await import("./themeMemoryControl");
    return runMemoryControl(options);
  }
  const {
    probe,
    audio,
    configure,
    core,
    select,
    snapshot,
    phase,
    artifact,
    effect,
  } = options;
  const result: any = {
    plan,
    startedAt: Date.now(),
    earth: [],
    longRun: { workload: "host-effect", samples: [] },
  };
  const save = () => artifact("followup.json", result);
  ensure(
    innerWidth === policy.viewport.width &&
      innerHeight === policy.viewport.height,
    "followup viewport mismatch",
  );
  result.viewport = {
    width: innerWidth,
    height: innerHeight,
    devicePixelRatio,
  };
  // Measure clock resolution directly without altering it or wrapping the renderer clock.
  const ticks: number[] = [];
  let previous = performance.now();
  while (ticks.length < 100) {
    const now = performance.now();
    if (now > previous) {
      ticks.push(now - previous);
      previous = now;
    }
  }
  result.clockPositiveStepsMs = ticks;
  audio.loop = true; // Fixture only; never touches the application's player.
  try {
    result.earthSkipped = ["long-only", "soak"].includes(
      import.meta.env.VITE_THEME_P4_FOLLOWUP,
    );
    for (
      let batch = 0;
      batch < (result.earthSkipped ? 0 : plan.earth.batches);
      batch++
    ) {
      const comparisons = plan.earth.comparisons;
      for (let group = 0; group < comparisons.length; group++) {
        const comparison = comparisons[(group + batch) % comparisons.length];
        const modes = comparison.split("-") as [Mode, Mode];
        for (let round = 0; round < plan.earth.roundsPerBatch; round++) {
          for (const side of round % 2 ? [1, 0] : [0, 1]) {
            const mode = modes[side];
            await phase(
              `earth-control-${batch}-${comparison}-${round}-${side}`,
            );
            const originalRandom = Math.random;
            let seed = plan.earth.randomSeed,
              randomCalls = 0;
            Math.random = () => {
              randomCalls++;
              seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
              return seed / 4294967296;
            };
            try {
              ensure(!document.hidden, "earth diagnostic window hidden");
              configure({ mode, theme: "earth" });
              await probe.delay(plan.earth.warmupMs);
              probe.start();
              await probe.delay(plan.earth.sampleMs);
              const samples = probe.stop();

              ensure(
                innerWidth === policy.viewport.width &&
                  innerHeight === policy.viewport.height,
                "earth trial viewport mismatch",
              );
              result.earth.push({
                batch,
                comparison,
                round,
                side,
                mode,
                randomCalls,
                randomFinalState: seed,
                samples,
                documentHidden: document.hidden,
              });
              ensure(
                samples.length >= policy.performance.minimumFrames &&
                  !document.hidden,
                "earth diagnostic hidden or insufficient frames",
              );
              await core();
            } finally {
              probe.stop();
              Math.random = originalRandom;
            }
          }
        }
        await save();
      }
    }
    await core();
    const started = performance.now(), wall = Date.now();
    const originalSource = audio.src;
    await select(effect);
    result.longRun.startedAt = wall;
    const first = await snapshot("long-start");
    result.longRun.samples.push(first);
    for (let target = plan.longRun.sampleEveryMs; ; target += plan.longRun.sampleEveryMs) {
      await phase(`long-run-${Math.floor((performance.now() - started) / 1000)}s`);
      const due = Math.min(target, plan.longRun.durationMs);
      await probe.delay(Math.max(0, due - (performance.now() - started)));
      const elapsedMs = performance.now() - started;
      const s = await snapshot(`long-${Math.round(elapsedMs / 1000)}s`);
      if (import.meta.env.VITE_THEME_P4_PRODUCTION === "1")
        ensure(s.performanceMeasureCount === 0, "Unexpected production User Timing records");
      ensure(s.playbackOpens === first.playbackOpens && s.nativeInstances === 1 &&
        s.playbackLayers === 1 && s.effectCanvas && s.videosWithSource === 0 &&
        s.detachedPlayingVideos === 0, "unexpected playback restart or resource accumulation");
      ensure(audio.src === originalSource && !audio.paused && !audio.ended, "long-run playback interrupted");
      ensure(probe.errors.length === 0, "long-run page error");
      result.longRun.samples.push({ ...s, elapsedMs, playing: !audio.paused, position: audio.currentTime });
      await save();
      if (due === plan.longRun.durationMs) break;
    }
    result.longRun.elapsedMs = performance.now() - started;
    result.longRun.wallElapsedMs = Date.now() - wall;
    await core();
    result.longRun.afterCore = await snapshot("long-after-core");
    for (const key of [
      "nativeInstances",
      "playbackLayers",
      "videosWithSource",
      "detachedPlayingVideos",
      "timers",
      "raf",
      "subscriptions",
    ])
      ensure(result.longRun.afterCore[key] === 0, `long cleanup ${key}`);
    if (import.meta.env.VITE_THEME_P4_PRODUCTION === "1") {
      result.productionRecovery = {
        plan: productionPlan,
        startedAt: Date.now(),
        samples: [],
      };
      await phase("production-recovery-start");
      await save();
      const recoveryStart = performance.now();
      for (const target of productionPlan.afterCoreCheckpointsMs) {
        await probe.delay(
          Math.max(0, target - (performance.now() - recoveryStart)),
        );
        const s = await snapshot(`production-core-${target / 1000}s`);
        ensure(
          s.performanceMeasureCount === 0 &&
            s.nativeInstances === 0 &&
            s.playbackLayers === 0 &&
            !s.effectCanvas &&
            s.videosWithSource === 0 &&
            s.timers === 0 &&
            s.raf === 0 &&
            s.subscriptions === 0,
          "Production recovery resource drift",
        );
        ensure(
          !s.documentHidden && !audio.paused && audio.src === originalSource,
          "Production recovery playback/visibility interrupted",
        );
        result.productionRecovery.samples.push(s);
        await phase(`production-recovery-${target / 1000}s`);
        await save();
      }
    }
    result.complete = true;
  } catch (error) {
    result.failureContext = {
      documentHidden: document.hidden,
      visibility: document.visibilityState,
      probe: probe.snapshot(),
      packages: manager.snapshot.state.packages.map((p) => ({
        id: p.id,
        failures: p.failures,
        quarantined: p.quarantined,
      })),
    };
    result.failure = String(error);
    result.complete = false;
    throw error;
  } finally {
    await save();
  }
  return result;
}
