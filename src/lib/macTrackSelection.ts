/** Finder-style selection, independent of the displayed sort/filter order. */
export function selectMacTracks(ids: readonly string[], selected: ReadonlySet<string>, anchor: string | undefined, target: string, extend = false, toggle = false): Set<string> {
  const index = ids.indexOf(target);
  if (index < 0) return new Set(selected);
  if (extend) {
    const start = Math.max(0, ids.indexOf(anchor ?? target));
    const range = ids.slice(Math.min(start, index), Math.max(start, index) + 1);
    return new Set(toggle ? [...selected, ...range] : range);
  }
  if (toggle) {
    const next = new Set(selected);
    if (next.has(target)) next.delete(target); else next.add(target);
    return next;
  }
  return new Set([target]);
}
export function selectedMacTracks<T extends { id: string }>(tracks: readonly T[], selected: ReadonlySet<string>): T[] {
  return tracks.filter(track => selected.has(track.id));
}
