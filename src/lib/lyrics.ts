import type { LyricLine } from "../types";

const zhCNLyrics = [
  "把音量交给夜晚", "让节奏穿过房间", "长条在空间里旋转", "歌词悬浮在光上",
  "低音推动着空气", "我们随着节拍摇晃", "下一秒会有新的画面", "旋律没有形状",
  "却能填满整个现场", "把耳朵交给此刻", "让音乐继续播放", "灯光暗下来的时候",
  "情绪刚好被点亮", "这首歌还没有唱完",
];

const enLyrics = [
  "Turn the volume over to the night", "Let the rhythm cut through the room",
  "Bars spin across the open space", "Lyrics float on light",
  "The bass pushes the air", "We sway along with the beat",
  "A new frame waits in the next second", "The melody has no shape",
  "Yet it fills the whole scene", "Lend your ears to this moment",
  "Let the music keep playing", "When the lights go down",
  "The mood lights up just right", "This song is not over yet",
];

export function getDemoLyrics(language: string): LyricLine[] {
  const lines = language === "en" ? enLyrics : zhCNLyrics;
  return lines.map((text, index) => ({ time: index * 3.8, text }));
}

/** @deprecated Use {@link getDemoLyrics} for locale-aware demo lyrics. */
export const demoLyrics: LyricLine[] = getDemoLyrics("zh-CN");

export function parseLrc(input: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const row of input.split(/\r?\n/)) {
    const tags = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const text = row.replace(/\[[^\]]*\]/g, "").trim();
    for (const match of tags) {
      lines.push({ time: Number(match[1]) * 60 + Number(match[2]), text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

export function lyricIndexAt(lines: LyricLine[], position: number): number {
  let result = 0;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].time > position) break;
    result = index;
  }
  return result;
}
