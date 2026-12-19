import type { LyricLine } from "../../types";

const credit = /^(?:词|曲|作词|作曲|词曲|填词|编曲|编写|监制|发行|出品|策划|统筹|制作|制作人|企划|音乐|录音|人声|混音|母带|配唱|和声|弦乐|录制|演唱|吉他|贝斯|鼓|键盘|演奏|翻唱|原唱|lyric(?:s|ist)?|compos(?:er|ed)|producer|arrang(?:er|ed)|written by)[^：:\n]{0,32}[：:]/iu;
const speaker = /^(?:男|女|合|合唱|男声|女声|齐唱|rap|chorus|verse)\s*[:：]\s*/iu;
const publisher = /^(?:封面|海报|版权|OP|SP|ISRC)\s*[:：]/iu;
const rights = /^[（(]?(?:未经.{0,18}许可|禁止翻唱|未经授权)/u;
const keyOf = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const weight = (s: string) => Array.from(s).reduce((n, c) => n + (/[a-z0-9]/i.test(c) ? .45 : 1), 0);

export function vocalLines(lines: LyricLine[], title: string) {
  const timeline: LyricLine[] = [];
  let opening = true;
  let notice = false;
  const song = keyOf(title);
  const hasCredits = lines.slice(1, 5).some(l => credit.test(l.text.trim()));
  for (const line of lines) {
    const raw = line.text.trim();
    if (rights.test(raw)) { notice = true; continue; }
    if (notice && /^(?:或|及)?(?:使用|翻录|翻唱)[）)。]?$/u.test(raw)) continue;
    notice = false;
    if (opening) {
      // LRC headers use both artist-title and title-artist, sometimes without spaces.
      if (line.time < 6 && /[-–—]/u.test(raw)) {
        const heading = keyOf(raw);
        if ((song && (heading.startsWith(song) || heading.endsWith(song))) || (hasCredits && raw.includes(" - "))) continue;
      }
      if (credit.test(raw) || publisher.test(raw)) continue;
    }
    if (/^(此歌曲为没有填词的纯音乐|纯音乐，请欣赏)/u.test(raw)) continue;
    const text = raw.replace(speaker, "");
    if (raw && !text) continue;
    if (!text && !timeline.length) continue;
    const last = timeline.at(-1);
    if (last && line.time === last.time) {
      if (text && text !== last.text) last.text = (last.text + "  " + text).trim();
    } else if (text || last?.text) timeline.push({ text, time: line.time });
    if (text) opening = false;
  }
  // Short empty tags are breaths. The previous words remain readable.
  return timeline.filter((line, i) => line.text || !timeline[i + 1] || timeline[i + 1].time - line.time > 2);
}

// Group repeated neighbours. A short prefix shared by two verses is weaker
// evidence than a longer refrain which also returns independently at the end.
function locateReturns(lines: LyricLine[], keys: string[]) {
  const pairs = new Map<string, number>();
  const positions = new Map<string, number[]>();
  const repeated = new Set<number>();
  for (let i = 0; i < keys.length; i++) {
    const b = keys[i], a = keys[i - 1];
    if (!b) continue;
    const seen = positions.get(b) ?? [];
    seen.push(i);
    positions.set(b, seen);
    if (!a || a === b || lines[i].time - lines[i - 1].time > 8) continue;
    const pair = a + "/" + b;
    const first = pairs.get(pair);
    if (first == null) pairs.set(pair, i);
    else if (i - first >= 2) {
      for (const at of [first - 1, first, i - 1, i]) repeated.add(at);
    }
  }
  const starts = new Map<string, number>();
  const hooks = new Map<number, number>();
  const repeats = (i: number) => positions.get(keys[i])?.length ?? 0;
  // When the verses also repeat, look for a more frequent opening that
  // returns back-to-back. A uniform chant provides no such contrast.
  if (repeated.size >= keys.filter(Boolean).length * .85) {
    const counts = Array.from(positions.values(), group => group.length).sort((a,b) => a-b);
    const peak = counts.at(-1) ?? 0;
    if (peak < 3 || peak === counts[(counts.length - 1) >> 1]) return hooks;
    for (const group of positions.values()) {
      if (group.length !== peak) continue;
      let span = Infinity;
      for (let j = 1; j < group.length; j++) {
        const from = group[j - 1], to = group[j];
        if (to - from >= 3 && lines[to].time - lines[from].time <= 30 &&
            keys.slice(from, to).every(Boolean)) span = Math.min(span, to - from);
      }
      if (!Number.isFinite(span)) continue;
      for (const i of group) {
        if (!repeated.has(i) || hooks.has(i)) continue;
        for (let j = i; j < i + span && repeated.has(j); j++) hooks.set(j, i);
      }
    }
    return hooks;
  }
  for (let i = 0; i < keys.length;) {
    if (!repeated.has(i)) { i++; continue; }
    let end = i + 1;
    while (repeated.has(end) && lines[end].time - lines[end - 1].time <= 8) end++;
    let start = i;
    for (let k = i + 1; k <= end - 3; k++) {
      if (repeats(k) > repeats(i) && repeats(k + 1) > repeats(i) && repeats(k + 2) > repeats(i)) {
        start = k;
        break;
      }
    }
    let anchor = start;
    for (let k = start; k < end; k++) {
      if (k === start || (k - anchor >= 3 && (keys[k] === keys[start] || starts.has(keys[k])))) {
        starts.set(keys[k], k - start || end - start);
        anchor = k;
      }
      hooks.set(k, anchor);
    }
    i = end;
  }

  // A rewritten final refrain can share just its first line. Require the
  // original cadence and comparable phrase lengths before extending the match.
  for (const [anchor, count] of starts) {
    if (count < 4) continue;
    const occurrences = positions.get(anchor)!;
    const model = occurrences.find(i => hooks.has(i));
    if (model === undefined) continue;
    for (const at of occurrences) {
      if (hooks.has(at) || at < model || at + count > keys.length) continue;
      let matches = 0;
      for (let j = 1; j < count; j++) {
        const a = at + j, b = model + j;
        if (!keys[a] || !keys[b] || hooks.has(a)) break;
        const diff = Math.abs((lines[a].time - lines[a - 1].time) - (lines[b].time - lines[b - 1].time));
        if (diff < .88 && Math.abs(weight(keys[a]) - weight(keys[b])) <= 3) matches++;
      }
      if (matches >= (count - 1) * .75 && keys.slice(at, at + count).every(Boolean)) {
        for (let j = 0; j < count; j++) hooks.set(at + j, at);
      }
    }
  }
  return hooks;
}

export function structure(timeline: LyricLine[]) {
  const keys = timeline.map(l => keyOf(l.text));
  const hooks = locateReturns(timeline, keys);
  const counts = new Map<string, number>();
  return keys.map((key, i) => {
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    const start = hooks.get(i);
    return { key, occurrence, refrain: start !== undefined, anchor: start ?? i,
      lift: start === undefined && hooks.has(i + 1) && !!key };
  });
}
