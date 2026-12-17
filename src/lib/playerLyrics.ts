import type { LyricLine } from "../types.ts";
import limits from "../extensions/contracts/limits.json" with { type: "json" };

export type PlayerLyrics = Readonly<{
  bottom: boolean;
  font: "system" | "sans" | "serif" | "mono";
  size: number;
  weight: number;
  lineHeight: number;
  color: string;
  contextColor: string;
  contextLines: number;
  transition: "none" | "fade" | "slide";
}>;

// The player already resolved seeking and the user's time offset. Only the
// visible lines enter the template, never the track or the full transcript.
export function lyricWindow(lines: readonly LyricLine[], active: number, context: number) {
  if (!Number.isInteger(active) || active < 0 || active >= lines.length ||
      lines.length > limits.lyricLines || !Number.isInteger(context) || context < 0 || context > 2) return;
  const first = Math.max(0, active - context);
  const visible = [];
  for (let index = first; index <= Math.min(lines.length - 1, active + context); index++) {
    const line = lines[index];
    if (!line || !Number.isFinite(line.time) || line.time < 0 ||
        typeof line.text !== "string" || line.text.length > limits.lyricLineLength) return;
    visible.push({ index, text: line.text, offset: index - active });
  }
  return visible;
}
