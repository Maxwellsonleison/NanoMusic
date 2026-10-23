/** Slider keyboard semantics, independent of DOM/media and plugin appearance. */
export function playbackSeekPosition(key: string, position: number, duration: number): number | undefined {
  if (!Number.isFinite(duration) || duration <= 0) return undefined;
  const current = Number.isFinite(position) ? Math.max(0, Math.min(duration, position)) : 0;
  const page = duration * .1;
  const requested = key === "Home" ? 0 : key === "End" ? duration
    : key === "ArrowRight" || key === "ArrowUp" ? current + 5
    : key === "ArrowLeft" || key === "ArrowDown" ? current - 5
    : key === "PageUp" ? current + page : key === "PageDown" ? current - page : undefined;
  return requested === undefined ? undefined : Math.max(0, Math.min(duration, requested));
}
