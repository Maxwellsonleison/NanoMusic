export type LoopMode = "order" | "all" | "single" | "shuffle";
export type PlaybackStep = { kind: "ignore" | "restart" | "boundary" } | { kind: "play"; index: number };

/** Queue policy only; the player remains the owner of media and file access. */
export function resolvePlaybackStep(input: {
  currentIndex: number; queueLength: number; direction: -1 | 1;
  naturalEnd: boolean; positionSeconds: number; loopMode: LoopMode;
}, random: () => number = Math.random): PlaybackStep {
  const { currentIndex, queueLength, direction, naturalEnd, positionSeconds, loopMode } = input;
  if (!Number.isInteger(currentIndex) || !Number.isInteger(queueLength)
    || queueLength < 1 || currentIndex < 0 || currentIndex >= queueLength) return { kind: "ignore" };
  if (direction === -1 && !naturalEnd && positionSeconds > 3) return { kind: "restart" };
  if (naturalEnd && loopMode === "single") return { kind: "play", index: currentIndex };
  let index = currentIndex + direction;
  if (loopMode === "shuffle" && queueLength > 1) {
    const sample = random();
    const bounded = Number.isFinite(sample) ? Math.max(0, Math.min(1 - Number.EPSILON, sample)) : 0;
    index = Math.floor(bounded * (queueLength - 1));
    if (index >= currentIndex) index++;
  }
  if (index < 0 || index >= queueLength) {
    if (loopMode !== "all" && loopMode !== "shuffle") return { kind: "boundary" };
    index = index < 0 ? queueLength - 1 : 0;
  }
  return { kind: "play", index };
}
