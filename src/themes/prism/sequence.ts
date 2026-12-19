import { phraseAt, type Dynamics, type Phrase } from "./direction.ts";
import { environmentAt, story, type Story } from "./imagery.ts";

export type World = "wash" | "streets" | "silk" | "prism" | "aurora" | "passage";
type Style = "lyrical" | "kinetic" | "nocturne" | "dramatic" | "instrumental";
type Arc = { start: number; world: World; alternative: World; landmark: boolean; flexible: boolean; phrase: number };
export type Atmosphere = "moon" | "rain" | "clear";
export type Sequence = { style: Style; atmosphere: Atmosphere; route: World[]; arcs: Arc[]; story: Story; duration: number };

// A song has a home setting, a contrasting space and a destination. A reprise
// takes a different route through those spaces. Timings come from the LRC.
const routes: Record<Style, World[]> = {
  lyrical: ["wash", "aurora", "silk", "prism"],
  kinetic: ["silk", "streets", "passage", "prism"],
  nocturne: ["streets", "prism", "passage", "aurora"],
  dramatic: ["passage", "aurora", "prism", "streets"],
  instrumental: ["aurora", "passage", "wash", "streets"],
};

function styleOf(song: Phrase[], seed: number, title: string): Style {
  const vocals = song.filter(p => p.text);
  if (vocals.length === 0) return "instrumental";
  const spans = vocals.map(p => p.span).sort((a, b) => a - b);
  const median = spans[spans.length >> 1];
  const text = title + " " + vocals.map(p => p.text).join(" ");
  const nature = text.match(/[雨雪山水江河花春秋风雾烟舟竹海霞]/gu)?.length ?? 0;
  const city = text.match(/[街駅灯車夜窓路]|neon|city|night/giu)?.length ?? 0;
  const action = text.match(/[战斗火破燃伤暗逃醒冲撞]|fight|break|burn/giu)?.length ?? 0;
  const dance = text.match(/[舞跳转唱鼓拍]|dance|beat/giu)?.length ?? 0;
  if (median > 4.25 || (nature > 6 && median >= 3.5)) return "lyrical";
  if (action > 6 && action > dance) return "dramatic";
  if (dance > 4 || median < 1.95) return "kinetic";
  if (city > 3 || /[ぁ-んァ-ヶ]/u.test(text)) return "nocturne";
  return (["dramatic", "nocturne", "kinetic", "lyrical"] as const)[seed % (median < 3 ? 3 : 4)];
}

export function sequence(song: Phrase[], seed: number, title: string, duration: number): Sequence {
  const style = styleOf(song, seed, title);
  // Two slow songs need not share an opening, colour progression or first chorus.
  const imagery = title + " " + song.filter(p => p.text).map(p => p.text).join(" ");
  const moon = /月|\bmoon(?:light)?\b/iu, rain = /雨|\brain(?:ing|y)?\b/iu;
  const atmosphere = moon.test(title) ? "moon" : rain.test(title) ? "rain"
    : (imagery.match(/月|\bmoon(?:light)?\b/giu)?.length ?? 0) >= 3 ? "moon"
    : (imagery.match(/雨|\brain(?:ing|y)?\b/giu)?.length ?? 0) >= 3 ? "rain" : "clear";
  const route: World[] = style === "lyrical" && atmosphere === "moon" ? ["aurora","prism","wash","silk"]
    : style === "lyrical" && atmosphere === "rain" ? ["wash","silk","aurora","prism"]
    : routes[style];
  const arcs: Arc[] = [];
  function add(start: number, desired: number, alternate: number, landmark = false, flexible = false) {
    const last = arcs.at(-1);
    if (last && start - last.start < 7) {
      if (!landmark || last.landmark || last.start === 0) return;
      arcs.pop();
    }
    const world = route[desired % route.length];
    const alternative = route[alternate % route.length];
    arcs.push({ start, world, alternative, landmark, flexible, phrase: phraseAt(song, start + 2) });
  }
  add(0, 0, 0);
  // Instrumental passages get their own shots, even without a single LRC row.
  function interlude(start: number, end: number) {
    let t = start;
    for (let i = 0; ; i++) {
      t += 13 + ((seed >>> ((i * 3) % 27)) & 7);
      if (t >= end - 5) break;
      add(t, arcs.length, arcs.length + 1, false, true);
    }
  }
  interlude(0, song[0]?.start ?? (Number.isFinite(duration) && duration > 0 ? duration : 600));
  let verses = 0;
  for (const [i, p] of song.entries()) {
    const last = arcs.at(-1)!;
    const elapsed = p.start - last.start;
    const prev = song[i - 1];
    if (i === 0 && p.start > 16 && !p.refrain) {
      add(p.start, 0, 0, true);
    } else if (!p.text) {
      if (p.span >= 5) add(p.start, 1, 3);
      interlude(p.start, p.start + p.span);
    } else if (p.entrance) {
      add(p.start, 2 + p.occurrence, 2 + p.occurrence, true);
    } else if (p.refrain && elapsed >= 12 && p.ordinal >= 2 && p.span >= 1.5) {
      add(p.start, p.occurrence + 3, p.occurrence + 1);
    } else if (!p.refrain && !p.lift && !song[i + 1]?.lift && (elapsed >= 19 || prev?.refrain ||
      (elapsed >= 10 && (p.ordinal === 0 || prev?.text === "")))) {
      add(p.start, verses++ % 2 ? 0 : 1, 2);
    }
  }
  return { style, atmosphere, route, arcs, story: story(song, title), duration };
}

// Only free-running instrumental shots can wait for the next transient.
export function due(arc: Arc | undefined, time: number, sound: Dynamics) {
  return !!arc && time >= arc.start && (!arc.flexible || !sound.active ||
    sound.pulse > .49 || sound.rise > .3 || time - arc.start >= Math.min(.7, sound.beatLength));
}

// Keep a bounded history of complete three-shot runs, without retaining
// track IDs, lyrics or audio. Never join two unrelated runs across a seek.
export class CutMemory {
  private runs: string[] = [];

  record(history: readonly World[], next: World) {
    if (history.length < 2) return;
    this.runs.push(history.slice(-2).concat(next).join("/"));
    if (this.runs.length > 120) this.runs.shift();
  }

  seen(history: readonly World[], next: World) {
    return history.length >= 2 && this.runs.includes(history.slice(-2).concat(next).join("/"));
  }
}

export function selectWorld(plan: Sequence, time: number, sound: Dynamics, history: readonly World[] = [],
  prior?: World, reprises: readonly World[] = [], memory?: CutMemory) {
  let index = plan.arcs.length - 1;
  while (index > 0 && plan.arcs[index].start > time) index--;
  const arc = plan.arcs[index];
  const preferred = sound.active && (sound.drive > .66 || sound.rise > .15) ? arc.alternative : arc.world;
  const last = history.at(-1), older = history.at(-2);
  // The route is a preference. A phrase can lead the camera out of it.
  const e = environmentAt(plan.story, arc.phrase, arc.start + 2, plan.duration, sound);
  const affinity: Record<World, number> = {
    wash: 2 * e.rain + e.memory + e.water * (1 - e.phase),
    aurora: 2 * e.moon + e.lift + e.sunset * e.phase * 2 + e.open,
    silk: 2 * e.lamps + e.water * e.open + e.force + e.spin * 1.6,
    streets: 3 * e.lamps + e.rain - e.lift,
    passage: 2 * e.force + Math.abs(e.lift) * 2 - e.memory,
    prism: e.memory + e.moon + e.force,
  };
  // A brief recollection alone should not cut a nocturne to white paper.
  const familiar = memory?.seen(history, preferred);
  const pool = [...plan.route, ...(Object.keys(affinity) as World[]).filter(w => !plan.route.includes(w) &&
    (affinity[w] >= 1.5 || (familiar && affinity[w] > (w === "wash" ? 1 : .25))))];
  const choices = pool.filter(w => w !== last && w !== reprises.at(-1) && (arc.landmark || w !== older));
  // Penalise repeating a sequence of cuts, even if every individual cut is fresh.
  const score = (w: World) => {
    let value = affinity[w] + (w === preferred ? (arc.landmark ? 2.6 : 1.4) : 0);
    if (memory?.seen(history,w)) value -= 5;
    if (w === prior) value -= 8;
    const used = reprises.lastIndexOf(w);
    if (used >= 0) value -= 12 / (reprises.length - used);
    for (let i = 0; i < history.length; i++) {
      if (history[i] !== w) continue;
      value -= .45;
      if (i >= 1 && history[i - 1] === last) {
        value -= 1.5;
        if (i >= 2 && history[i - 2] === older) value -= 5;
      }
    }
    return value;
  };
  const world = choices.reduce((best, w) => score(w) > score(best) ? w : best);
  return { index, world, start: arc.start };
}
