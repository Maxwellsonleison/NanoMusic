import type { LyricLine } from "../types";

// A newly loaded/replaced LRC can keep the same index (especially while paused).
// Refresh its textures without replaying a transition from the previous song.
export function spatialLyricsUpdate(mac: boolean, previous: readonly LyricLine[], previousIndex: number, next: readonly LyricLine[], nextIndex: number): "replace" | "advance" | undefined {
  if (mac && previous !== next) return "replace";
  if (previousIndex !== nextIndex) return "advance";
}

// Some local LRC files contain escaped punctuation. Decode text only; never
// interpret markup, and preserve unknown or invalid entities verbatim.
export function normalizeMacLyrics(lines: LyricLine[]): LyricLine[] {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
  return lines.map(line => ({ ...line, text: line.text.replace(/&(#(?:x[\da-f]+|\d+)|amp|lt|gt|quot|apos|nbsp);/gi, (entity, value: string) => {
    if (!value.startsWith("#")) return named[value.toLowerCase()] ?? entity;
    const hex = value[1]?.toLowerCase() === "x";
    const code = Number.parseInt(value.slice(hex ? 2 : 1), hex ? 16 : 10);
    if (!Number.isInteger(code) || code < 0x20 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return entity;
    return String.fromCodePoint(code);
  }) }));
}
