/**
 * A virtual civil clock for deterministic acceptance captures.
 *
 * Scene time (g_Time) and civil time are intentionally distinct in Wallpaper
 * Engine: a clock widget can use `new Date()` while an effect uses g_Time.
 * During a repeatable capture we pin the former to a stable epoch and advance
 * it by the requested scene seconds.  Normal playback never enables this.
 */
export const DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS = Date.parse("2024-01-02T12:00:00.000+08:00");

export function captureWallClockEpochForScene(
  sceneId: string,
  epochs?: Readonly<Record<string, string | number>>,
): number {
  const value = epochs?.[sceneId];
  const epoch = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(epoch) ? Math.trunc(epoch) : DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS;
}

export function captureWallClockMilliseconds(epochMilliseconds: number, sceneSeconds: number): number {
  const safeEpoch = Number.isFinite(epochMilliseconds) ? Math.trunc(epochMilliseconds) : DEFAULT_ACCEPTANCE_WALL_CLOCK_EPOCH_MS;
  const safeSeconds = Number.isFinite(sceneSeconds) ? Math.max(0, sceneSeconds) : 0;
  return safeEpoch + Math.round(safeSeconds * 1000);
}

export function captureWallClockDate(epochMilliseconds: number, sceneSeconds: number): Date {
  return new Date(captureWallClockMilliseconds(epochMilliseconds, sceneSeconds));
}
