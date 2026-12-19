import { compoundImage, imageWord } from "./imagery.ts";
import type { Shot } from "./direction";
import type { World } from "./sequence";

const segmenter = typeof Intl.Segmenter === "function" && new Intl.Segmenter(undefined, { granularity: "word" });
const letters = typeof Intl.Segmenter === "function" && new Intl.Segmenter(undefined, { granularity: "grapheme" });
const split = (s: string, by: Intl.Segmenter | false) => by ? Array.from(by.segment(s), v => v.segment) : Array.from(s);
const count = (s: string) => split(s, letters).length;

export const fonts = {
  book: '600 100px "Noto Serif SC", "Songti SC", SimSun, Georgia, serif',
  heavy: '900 100px "Arial Black", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
  plain: '600 100px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
};
export type Face = keyof typeof fonts;
export type Word = {
  text: string; x: number; y: number; w: number; size: number; face: Face;
  start: number; end: number; strong: boolean; row: number;
};
export type Page = { words: Word[]; width: number; height: number; focus: number };
type Measure = (text: string, face: Face) => number;

function chunks(text: string, title: string) {
  const parts: { text: string; spaced: boolean }[] = [];
  let spaced = false;
  // Keep compound images intact when the OS splits them into separate
  // words. Only join complete tokens so graphemes stay intact.
  const chunks = split(text.trim(), segmenter);
  for (let i = 0; i < chunks.length; i++) {
    let str = chunks[i];
    if (chunks[i + 1] && /^\p{Script=Han}+$/u.test(str) && compoundImage(str + chunks[i + 1])) str += chunks[++i];
    if (!str.trim()) { spaced = true; continue; }
    const last = parts.at(-1);
    // The WebView can return isolated kana for Japanese verb endings.
    // Attach those to their stem without swallowing the next content word.
    const ending = last && /^(?:\p{Script=Hiragana}|ない|った|なら|から|まで|ます|です|って)$/u.test(str)
      && /[\p{Script=Han}\p{Script=Katakana}]/u.test(last.text) && count(last.text) + count(str) <= 6;
    if (last && !spaced && (/^[\p{Pe}\p{Pf}。，、！？…,.!?:;]+$/u.test(str) ||
      ending ||
      (/^\p{Script=Han}$/u.test(last.text) && /^\p{Script=Han}$/u.test(str)))) last.text += str;
    else parts.push({ text: str, spaced });
    spaced = false;
  }
  // Keep a short title intact when it already spans complete word boundaries.
  if (title.length >= 2 && title.length <= 6 && text.includes(title)) {
    for (let i = 0; i < parts.length; i++) {
      let phrase = parts[i].text;
      for (let j = i + 1; j < parts.length && !parts[j].spaced && title.startsWith(phrase); j++) {
        phrase += parts[j].text;
        if (phrase === title) {
          parts.splice(i, j - i + 1, { text: title, spaced: parts[i].spaced });
          break;
        }
      }
    }
  }
  return parts;
}

// Plan in relative type sizes; only the final fitted page depends on pixels.
export function compose(text: string, shot: Shot, width: number, height: number, measure: Measure, title = "", world: World = "prism", lyrical = false): Page {
  const { scene, side, accent } = shot;
  const parts = chunks(text, title);
  const quiet = scene === "verse" || scene === "rest" || scene === "horizon";
  const bold = scene === "hook" || scene === "hit";
  const compact = scene === "rush" || scene === "rest";
  const brush = world === "wash" || world === "silk" || lyrical;
  const base: Face = brush ? "book" : world === "streets" || world === "passage" ? (quiet ? "plain" : "heavy")
    : quiet ? "book" : scene === "build" ? "plain" : "heavy";
  const maxWidth = width * (scene === "rest" ? .55 : quiet && width > height ? .62 : .81);
  const target = Math.max(4, Math.min(13, maxWidth / height * (scene === "rest" ? 14 : bold ? 7 : 9)));
  let best = -Infinity, focus = 0;
  const sizes = parts.map(({ text }, i) => {
    const token = text.replace(/[^\p{L}\p{N}]/gu, "");
    const len = count(token);
    const score = Math.min(4, len) + (len >= 2 && title.toLowerCase().includes(token.toLowerCase()) ? 3 : 0)
      + (imageWord(token) ? 1.8 : 0)
      + (shot.eclipse && i === parts.length - 1 && len >= 2 ? 1.6 : 0)
      - (/^([你我他她它们谁这那]们?[的在是把和]|[你我他她它]们|不到|没有|一个|ない)$/u.test(token) ? 3 : 0)
      - (/^(这|那|每|一)(个|些|片|种|点|次|场)$/.test(token) ? 2 : 0)
      - (/^(なら|から|まで|ので|のに|けど|です|ます|だけ|には|では|って|如果|因为|所以|但是|with|that|this|from|your|have|will|when|then)$/iu.test(token) ? 4 : 0)
      - (len <= 3 && /[a-z]/i.test(token) ? 3 : 0) + ((accent >>> (i % 24)) & 7) * .13;
    if (score > best) { best = score; focus = i; }
    return len;
  });
  const runs = parts.flatMap(({text, spaced}, i) => {
    const strong = i === focus && !compact;
    const face = strong && !quiet && !brush ? "heavy" : base;
    const size = strong && parts.length > 1 ? (bold ? shot.wide ? 1.35 : 1.92 : quiet ? 1.16 : 1.5) : 1;
    const width = measure(text, face) * size;
    const lettersPerRun = Math.max(1, Math.floor(count(text) * target / Math.max(.01, width)));
    const pieces: string[] = [];
    if ((width > target * 1.22 && i !== focus) || width > target * 1.6) {
      const chars = split(text, letters);
      for (let k = 0; k < chars.length; k += lettersPerRun) pieces.push(chars.slice(k, k + lettersPerRun).join(""));
    } else pieces.push(text);
    return pieces.map((part, k) => ({
      text: part, face, size, strong, gap: k === 0 && spaced ? .29 : .055,
      advance: measure(part, face) * size,
      beats: (1 + Math.sqrt(sizes[i]) + (/[，。！、,.!?…]$/u.test(text) ? 1 : 0)) / pieces.length,
    }));
  });
  if (!runs.length) return { words: [], width: 0, height: 0, focus: 0 };
  const total = runs.reduce((n, r) => n + r.advance + r.gap, 0);
  const beats = runs.reduce((n, r) => n + r.beats, 0);
  const caesura = brush && total > 7 && runs.some(r => r.gap > .2 || /[，。！？]/u.test(r.text));
  const answer = (shot.eclipse || shot.echo) && runs.length > 1 && total > 5;
  const n = Math.max(Math.ceil(total / target), answer || caesura || (!compact && !quiet && !shot.wide && total > 4.2 && runs.length > 1) ? 2 : 1);
  const rows: { runs: typeof runs; width: number; height: number }[] = [];
  let remaining = total;
  for (const run of runs) {
    let row = rows.at(-1);
    const goal = remaining / Math.max(1, n - rows.length + 1);
    const pause = /[，。！、,.!?…]$/u.test(row?.runs.at(-1)?.text ?? "");
    const breakHere = pause || (caesura && run.gap > .2) || (answer && /^(这|那|每|一)(个|些|片|种|点|次|场)$/u.test(run.text));
    if (!row || (rows.length < n && (row.width + run.advance * .55 > goal || (breakHere && row.width > goal * .58)))) {
      if (row) remaining -= row.width;
      row = { runs: [], width: 0, height: 0 };
      rows.push(row);
    }
    row.width += run.advance + (row.runs.length ? run.gap : 0);
    row.height = Math.max(row.height, run.size);
    row.runs.push(run);
  }
  const leading = quiet ? .29 : .11;
  const blockW = Math.max(...rows.map(r => r.width));
  const blockH = rows.reduce((h, row) => h + row.height + leading, -leading);
  const maxHeight = height * (scene === "rest" ? .13 : scene === "horizon" ? .25 : quiet ? .35 : .47);
  const em = Math.min(maxWidth / blockW, maxHeight / (blockH + blockW * Math.abs(shot.angle)), height * (quiet ? .16 : .32));
  const words: Word[] = [];
  let y = -blockH / 2, clock = 0;
  for (const [i, row] of rows.entries()) {
    const align = compact || shot.echo ? 0 : quiet ? side : side * (i % 2 ? -1 : 1);
    let x = -row.width / 2 + align * (blockW - row.width) * .49;
    for (const [j, r] of row.runs.entries()) {
      if (j) x += r.gap;
      const start = clock / beats;
      clock += r.beats;
      words.push({
        text: r.text, x: (x + r.advance / 2) * em, y: (y + row.height - r.size / 2) * em,
        w: r.advance * em, size: r.size * em, face: r.face, strong: r.strong, row: i, start, end: clock / beats,
      });
      x += r.advance;
    }
    y += row.height + leading;
  }
  return { words, width: blockW * em, height: blockH * em, focus: Math.max(0, words.findIndex(w => w.strong)) };
}
