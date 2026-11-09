// Native-leaks attribution control: same startup checks, no sustained theme workload.
import type { runFollowup } from "./themeAcceptanceFollowup";
import plan from "../../scripts/extensions/acceptance-production-baseline.v1.json";
export async function runProductionBaseline(
  options: Parameters<typeof runFollowup>[0],
) {
  const { core, audio, snapshot, phase, artifact, probe } = options;
  audio.loop = true;
  const source = audio.src;
  await core();
  const result: any = {
    plan,
    scope:
      "Short production core baseline for native malloc scan; not a 30min or performance acceptance run",
    productionRecovery: { startedAt: Date.now(), samples: [] },
  };
  const save = () => artifact("followup.json", result);
  await phase("production-recovery-start");
  await save();
  const started = performance.now();
  try {
    for (const target of plan.checkpointsMs) {
      await probe.delay(Math.max(0, target - (performance.now() - started)));
      const s = await snapshot(`baseline-core-${target / 1000}s`);
      if (
        s.documentHidden ||
        audio.paused ||
        audio.src !== source ||
        s.performanceMeasureCount !== 0
      )
        throw Error("Baseline playback/runtime interrupted");
      for (const key of [
        "nativeInstances",
        "themeSessions",
        "themeObjectUrls",
        "themePendingReads",
        "themeAssetBytes",
        "videosWithSource",
        "detachedPlayingVideos",
        "timers",
        "raf",
        "subscriptions",
      ])
        if (s[key] !== 0) throw Error("Baseline resource drift: " + key);
      result.productionRecovery.samples.push(s);
      await phase(`production-recovery-${target / 1000}s`);
      await save();
    }
    result.complete = true;
  } catch (error) {
    result.failure = String(error);
    result.complete = false;
    throw error;
  } finally {
    await save();
  }
  return result;
}
