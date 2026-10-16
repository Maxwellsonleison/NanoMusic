// Standalone diagnostic only. Never called by the frozen 30min soak or App.tsx.
import type { runFollowup } from "./themeAcceptanceFollowup";
import plan from "../../scripts/extensions/memory-control-plan.v1.json";
const ensure = (value: unknown, why: string) => {
  if (!value) throw Error(why);
};
export async function runMemoryControl(
  options: Parameters<typeof runFollowup>[0],
) {
  const { probe, audio, core, select, snapshot, phase, artifact, video } =
    options;
  const result: any = { plan, records: [], startedAt: Date.now() };
  const save = () => artifact("memory-control.json", result);
  const originalSource = audio.src;
  audio.loop = true;
  const observe = async (label: string) => {
    const record: any = await snapshot(label),
      entries = performance.getEntriesByType("measure"),
      names: Record<string, number> = {};
    for (const entry of entries) {
      const name = entry.name.slice(0, 120);
      names[name] = (names[name] ?? 0) + 1;
    }
    Object.assign(record, {
      measureCount: entries.length,
      topMeasureNames: Object.entries(names)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10),
      audioSameSource: audio.src === originalSource,
      audioPaused: audio.paused,
    });
    ensure(
      record.playingVideos === 1 &&
        record.nativeInstances === 1 &&
        record.themePendingReads === 0,
      "control active resources invalid",
    );
    ensure(
      record.audioSameSource && !record.audioPaused && !record.documentHidden,
      "control playback/visibility interrupted",
    );
    result.records.push(record);
    await save();
    return record;
  };
  try {
    await core();
    await select(video.ref);
    const deadline = performance.now() + 10000;
    for (;;) {
      const active = document.querySelector("video");
      if (active && active.readyState >= 2 && !active.paused) break;
      ensure(performance.now() < deadline, "control video not playing");
      await probe.delay(30);
    }
    const start = performance.now();
    await observe("control-start");
    await phase("memory-control-growing");
    for (let i = 1; i <= 3; i++) {
      await probe.delay(
        Math.max(0, (plan.growMs * i) / 3 - (performance.now() - start)),
      );
      await observe(`control-grow-${i}`);
    }
    await phase("memory-control-before-clear");
    await probe.delay(plan.inspectionHoldMs);
    result.beforeClearCount = performance.getEntriesByType("measure").length;
    ensure(result.beforeClearCount > 0, "control no timing entries to test");
    result.clearedAt = Date.now();
    performance.clearMeasures();
    result.immediateAfterClearCount =
      performance.getEntriesByType("measure").length;
    ensure(
      result.immediateAfterClearCount === 0,
      "control clearMeasures did not clear existing entries",
    );
    await phase("memory-control-after-clear");
    await observe("control-after-clear");
    await probe.delay(plan.inspectionHoldMs);
    const after = performance.now();
    for (let i = 1; i <= 2; i++) {
      await probe.delay(
        Math.max(
          0,
          (plan.observeAfterClearMs * i) / 2 - (performance.now() - after),
        ),
      );
      await observe(`control-natural-${i}`);
    }
    await phase("memory-control-after-natural");
    await probe.delay(plan.inspectionHoldMs);
    await core();
    result.afterCore = await snapshot("control-after-core");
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
      ensure(result.afterCore[key] === 0, `control release ${key}`);
    ensure(probe.errors.length === 0, "control page errors");
    result.elapsedMs = performance.now() - start;
    result.complete = true;
  } catch (error) {
    result.complete = false;
    result.failure = String(error);
    throw error;
  } finally {
    await save();
  }
  return result;
}
