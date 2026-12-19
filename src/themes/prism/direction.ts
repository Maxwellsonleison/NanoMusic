import type { AnalysisFrame, LyricLine } from "../../types";
import { structure, vocalLines, weight } from "./phrases.ts";

export const clamp = (x: number) => Math.max(0, Math.min(1, x));
export const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

export function fingerprint(text: string) {
  let value = 2166136261;
  for (const c of text) value = Math.imul(value ^ c.codePointAt(0)!, 16777619);
  return value >>> 0;
}

export type Phrase = {
  text: string; start: number; span: number; refrain: boolean; lift: boolean;
  fast: boolean; entrance: boolean; occurrence: number; section: number; ordinal: number; seed: number;
};

export function arrange(lines: LyricLine[], seed: number, duration = 0, title = ""): Phrase[] {
  const timeline = vocalLines(lines, title);
  const map = structure(timeline);
  const phrases: Phrase[] = [];
  let section = 0, ordinal = 0, since = timeline[0]?.time ?? 0;
  for (const [i, line] of timeline.entries()) {
    const { key, refrain, anchor } = map[i], start = line.time;
    const next = timeline[i + 1]?.time ?? (duration > start ? duration : start + 5);
    const span = Math.max(.01, next - start);
    const occurrence = map[anchor].occurrence;
    const lift = map[i].lift && span < 6;
    const previous = phrases.at(-1);
    const syllables = weight(key);
    const fast = !!key && (span < 1.24 || syllables / span > 6.3);
    // A long continuous verse still needs breathing points. Prefer natural
    // punctuation or a longer hold, with a time cap for unpunctuated LRCs.
    if (previous && (!previous.text || previous.refrain !== refrain || lift || (refrain && anchor === i) ||
      previous.fast !== fast || (!refrain && !fast && (start - since > 12 ||
      start - since > 6 && (previous.span > 3.8 || /[.!?。？！]$/u.test(previous.text)))))) {
      section++;
      ordinal = 0;
      since = start;
    }
    const hold = key && span > 10 ? Math.min(span - 4, Math.max(5.5, 3 + syllables * .38)) : span;
    const phrase = {
      start, text: line.text.trim(), span: hold, fast, refrain, lift, section, occurrence, ordinal: ordinal++,
      entrance: refrain && anchor === i, seed: fingerprint(seed + "|" + key),
    };
    phrases.push(phrase);
    if (hold < span) phrases.push({ ...phrase, text: "", start: start + hold, span: span - hold, refrain: false, entrance: false });
  }
  return phrases;
}

export function phraseAt(phrases: Phrase[], time: number) {
  let lo = 0, hi = phrases.length;
  while (lo < hi) {
    const mid = (hi + lo) >>> 1;
    if (phrases[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// The audio analyser supplies smoothed peaks. Measure contrast against this
// track's own floor; a master volume change must not trigger every frame.
export class Dynamics {
  private trail = new Float32Array(100);
  private head = 0;
  private fraction = 0;
  private contour = 0;
  private bed = 0;
  private recent = 0;
  private threshold = 0;
  private deviation = .085;
  private toneBed = .5;
  private lastBeat = -10;
  private lastRise = -10;
  private elapsed = 0;
  private audible = 0;
  private armed = true;
  pulse = 0;
  drive = 0;
  swell = 0;
  impact = 0;
  bloom = 0;
  rise = 0;
  brightness = .5;
  pace = 1;
  travel = 0;
  beatLength = .52;
  active = false;

  // A moving history of the spectrum. Keep a fixed sampling rate across
  // displays; interpolate the sub-sample offset so a ridge never steps.
  trace(seconds: number) {
    const offset = Math.max(0, Math.min(98, seconds * 12 + 1 - this.fraction));
    const whole = Math.floor(offset);
    const at = (this.head - whole + this.trail.length) % this.trail.length;
    return mix(this.trail[at], this.trail[(at + this.trail.length - 1) % this.trail.length], offset - whole);
  }

  sample(audio: AnalysisFrame, dt: number) {
    if (dt <= 0) return;
    this.elapsed += dt;
    const level = audio.sourceActive ? clamp(.58 * audio.energy + .25 * audio.mid + .17 * audio.bass) : 0;
    const peak = level > .009 ? clamp(audio.beat) : 0;
    const follow = (from: number, to: number, tau: number) => mix(from, to, 1 - Math.exp(-dt / tau));
    if (!this.active && level > .009) {
      this.active = true;
      this.recent = this.bed = level;
    }
    if (level > .009) this.audible += dt;
    // Learn the opening level quickly. An analyser waking from silence would
    // otherwise look like a sustained drop for the first ten seconds.
    this.bed = follow(this.bed, level, this.audible < 1.4 ? .18 : 10);
    this.recent = follow(this.recent, level, .42);
    const contrast = (this.recent - this.bed) / (.09 + this.bed);
    this.drive = follow(this.drive, level > .009 ? clamp(this.recent * .78 + contrast * .92) : 0, .25);
    this.threshold = follow(this.threshold, peak, .4);
    this.pulse *= Math.exp(-dt * 7.8);
    this.rise *= Math.exp(-dt * 2.6);
    const gap = this.elapsed - this.lastBeat;
    if (peak > this.threshold + .12 && gap > .23) {
      if (gap > .28 && gap < .95) this.beatLength = mix(this.beatLength, gap, .36);
      this.pulse = Math.sqrt(peak);
      this.lastBeat = this.elapsed;
    }
    // Compressed masters can sustain nearly the same overall level when
    // the arrangement opens. Track the local dynamic range and treble lift.
    this.deviation = follow(this.deviation, Math.min(.2, Math.abs(contrast)), 7);
    this.toneBed = follow(this.toneBed, this.brightness, 9);
    const threshold = Math.max(.055, this.deviation * 1.75);
    const brighter = this.brightness - this.toneBed;
    const surge = contrast > threshold && (this.drive > this.swell + .042 || contrast > .32);
    const opens = brighter > .19 && this.drive > .54 && contrast > -.02;
    if (contrast < threshold * .35 && brighter < .1) this.armed = true;
    if (this.armed && this.audible > 1.6 && this.elapsed - this.lastRise > 7 &&
        (surge || opens) && this.drive > .48 && (this.pulse > .32 || contrast > .7)) {
      this.armed = false;
      this.rise = 1;
      this.lastRise = this.elapsed;
    }
    // Integrate velocity. Multiplying the absolute track time by a changing
    // speed would teleport the skyline on every transient late in the song.
    const spectrum = audio.treble + audio.bass;
    const tone = level > .055 && spectrum > .1 ? clamp((audio.treble / spectrum - .305) * 7) : .5;
    this.brightness = follow(this.brightness, tone, 1.5);
    // The camera follows a phrase-length envelope. Dense percussion can
    // sharpen the geometry without making the entire frame pump each beat.
    this.swell = follow(this.swell, this.drive, this.drive > this.swell ? 1.35 : 2.4);
    this.impact = follow(this.impact, clamp(this.pulse * 3 + this.rise * .6), 1.6);
    this.bloom = follow(this.bloom, this.rise, this.rise > this.bloom ? .16 : 1.6);
    const relief = level > .009 ? clamp(.54 * level + .34 * tone + .25 * this.pulse) : 0;
    this.contour = follow(this.contour, relief, .11);
    this.fraction += dt * 12;
    while (this.fraction >= 1) {
      this.fraction--;
      this.head = (this.head + 1) % this.trail.length;
      this.trail[this.head] = this.contour;
    }
    const speed = .46 + .65 * this.drive + .49 * this.brightness + .32 * this.pulse;
    this.pace = follow(this.pace, this.active ? speed : 1, .63);
    this.travel += dt * (this.pace - 1);
  }
}

export type Scene = "rest" | "verse" | "build" | "hook" | "rush" | "hit" | "horizon";
export type Shot = {
  scene: Scene; accent: number; side: number; angle: number;
  eclipse: boolean; wide: boolean; echo: boolean;
  motion: "float" | "pivot" | "pull" | "cut" | "unfold";
  strength: number; duration: number;
};

// Only the downbeat of a returning group gets a camera accent. The preceding
// phrase contracts in place so the first word arrives without a double image.
export function cadence(p: Phrase, next: Phrase | undefined, time: number, music: Dynamics, lyrical: boolean) {
  const beat = music.beatLength;
  const lead = Math.min(p.span * .22, beat * (lyrical ? .85 : .54));
  const gather = next?.entrance && p.text ? smooth(1 - (next.start - time) / lead) : 0;
  const age = time - p.start;
  const attack = p.entrance && !p.fast;
  const release = Math.min(p.span * .48, beat * (lyrical ? 1.9 : 1.28));
  const accent = attack ? (1 - smooth(age / release)) * (lyrical ? .46 : 1) *
    (.54 + music.drive * .56 + music.pulse * .26) : 0;
  const landing = Math.min(p.span * .24, Math.max(.13, beat * (lyrical ? .57 : .34)));
  return { gather, accent, attack, landing };
}

// Decide at a phrase boundary. Between boundaries only the lens and light
// respond to sound, so a transient never shuffles words while they are read.
export function direct(p: Phrase, song: number, music: Dynamics, previous?: Shot): Shot {
  const strength = music.active ? music.drive : .34;
  const spacious = p.span > 3.9 || p.ordinal > 0 && strength < .46 && previous?.scene === "verse";
  const dense = weight(p.text) > p.span * 3.8;
  const opens = p.ordinal === 0 && p.section > 0 && (p.span < 2.8 || previous?.scene === "horizon");
  let scene: Scene = "verse";
  if (!p.text) scene = "rest";
  else if (p.fast) scene = "rush";
  else if (p.refrain) scene = "hook";
  else if (p.lift) scene = "build";
  else if ((music.rise > .1 || strength > .69 || (opens && !music.active)) && previous?.scene !== "hit") scene = "hit";
  else if (spacious && previous?.scene !== "horizon") scene = "horizon";
  else if ((strength > .5 || dense || p.ordinal > 1 && previous?.scene === "horizon") && previous?.scene !== "build") scene = "build";
  const side = ((song + p.section + (p.refrain ? p.occurrence : 0)) & 1) ? 1 : -1;
  const eclipse = scene === "hook" && p.occurrence % 2 === 1;
  const echo = scene === "hook" && p.entrance && p.occurrence >= 2;
  const wide = scene === "hook" && (p.ordinal === 0 || weight(p.text) <= 4 || !previous?.wide && strength > .53);
  const moving = scene === "build" || scene === "hit";
  const motion = scene === "rush" ? "cut" : scene === "rest" || scene === "horizon" ? "float" : scene === "hit" ? "pull"
    : scene === "hook" ? (wide ? eclipse ? "unfold" : "pull" : eclipse ? "pivot" : "unfold")
    : moving ? "pivot" : strength < .22 || previous?.motion === "unfold" ? "float" : "unfold";
  const duration = Math.min(p.span * .26, music.beatLength * (motion === "float" ? 1.22 : .82));
  return { scene, side, motion, duration, strength, accent: p.seed, eclipse, wide, echo,
    angle: moving ? side * (.065 + strength * .075) : 0 };
}
