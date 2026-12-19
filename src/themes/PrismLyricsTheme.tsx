import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { AnalysisFrame, LyricLine } from "../types";
import { useCanvasAnimation } from "./canvas";
import { arrange, cadence, clamp, direct, Dynamics, fingerprint, mix, phraseAt, smooth, type Phrase } from "./prism/direction";
import { expose, interpolate, lensAt, reflect, type Lens } from "./prism/light";
import { compose, fonts } from "./prism/score";
import { letter, locate, type Plate } from "./prism/lettering";
import { CutMemory, due, selectWorld, sequence, type Atmosphere, type Sequence, type World } from "./prism/sequence";
import { environmentAt, type Environment } from "./prism/imagery";
import { drizzle, paint, reveal } from "./prism/scenery";

type Props = {
  analysisRef: RefObject<AnalysisFrame>;
  lyrics: LyricLine[];
  lyricIndex: number;
  title: string;
  artist?: string;
  trackId?: string;
  coverUrl?: string;
  duration?: number;
  time: number;
  running: boolean;
};

function coverHue(image: HTMLImageElement) {
  const sample = document.createElement("canvas");
  sample.width = sample.height = 16;
  const ctx = sample.getContext("2d")!;
  ctx.drawImage(image, 0, 0, 16, 16);
  const pixels = ctx.getImageData(0, 0, 16, 16).data;
  let x = 0, y = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    x += (2 * r - g - b) * chroma;
    y += Math.sqrt(3) * (g - b) * chroma;
  }
  return Math.hypot(x, y) > 50000 ? Math.atan2(y, x) * 180 / Math.PI : undefined;
}

export function createPrismRenderer() {
  let key = "", seed = 0, hue = 0, lastTime = -1;
  let source: LyricLine[] | undefined, length = 0, phrases: Phrase[] = [];
  let music = new Dynamics();
  let current: Plate | undefined, previous: Plate | undefined;
  let lens: Lens | undefined, origin: Lens | undefined;
  let lastIndex = -1, hold = false;
  let width = 0, height = 0;
  let plan: Sequence;
  let stage: ReturnType<typeof selectWorld> | undefined;
  let history: World[] = [];
  const memory = new CutMemory();
  let prior: World[] = [], played: World[] = [];
  const refrainWorlds = new Map<number, World[]>();
  let atmosphere: Atmosphere = "clear";
  let environment: Environment | undefined;
  let outgoing: { env: Environment; sound: Dynamics; world: World; hue: number; seed: number; clockOffset: number; lens?: Lens; atmosphere: Atmosphere } | undefined;
  let transition = 0, cutDuration = 0, cutEnvironment: Environment;
  return (ctx: CanvasRenderingContext2D, w: number, h: number, props: Props, time: number, color?: number) => {
    const identity = JSON.stringify([props.trackId, props.title, props.artist]);
    const changed = key !== identity;
    const replaced = changed || source !== props.lyrics || length !== (props.duration ?? 0);
    const resized = width !== w || height !== h;
    const dt = time - lastTime;
    const seek = !changed && (dt < -.2 || dt > .65);
    const oldMusic = music, oldColor = hue, oldSeed = seed, oldLens = lens, oldTravel = music.travel;
    if (changed) {
      // The unloaded demo also renders a frame while the desktop opens its
      // first file. It must not count as a song in the playlist.
      prior = length > 0 ? played : [];
      played = [];
      key = identity;
      seed = fingerprint(JSON.stringify([props.title, props.artist]));
      hue = color ?? [12, 38, 164, 199, 229, 268, 329][seed % 7];
    }
    if (replaced) {
      source = props.lyrics;
      length = props.duration ?? 0;
      phrases = arrange(source, seed, length, props.title);
      plan = sequence(phrases, seed, props.title, length);
    }
    if (changed || seek) {
      // Seeking ahead resets the sound envelope, but the listener has
      // still seen earlier refrains. Rewinding starts a new viewing pass.
      if (changed || dt < 0) refrainWorlds.clear();
      music = new Dynamics();
      lens = origin = undefined;
    }
    if (!props.running || changed || seek || resized || replaced) previous = undefined;
    const delta = changed || seek ? 1 / 60 : clamp(dt);
    if (props.running) music.sample(props.analysisRef.current, delta);
    const index = phraseAt(phrases, time);
    const p = phrases[index] ?? { start: 0, span: phrases[0]?.start || length || 6, text: "", seed,
      section: 0, ordinal: 0, occurrence: 0, fast: false, lift: false, refrain: false, entrance: false };
    if (!stage || replaced || seek || due(plan.arcs[stage.index + 1], time, music) || time < stage.start) {
      // The player may reset the clock, receive the duration and finish its
      // lyric lookup on separate frames. Keep the original outgoing backdrop.
      const loading = !changed && !seek && replaced && time - transition < .86 ? outgoing : undefined;
      if (seek || replaced) history = loading ? [loading.world] : changed && stage ? [stage.world] : [];
      const lastSong = p.entrance ? prior[1 + p.occurrence] : time < 7 ? prior[0] : undefined;
      const changedMood = (loading?.atmosphere ?? atmosphere) !== plan.atmosphere && plan.atmosphere !== "clear";
      const freshOpening = changedMood && time < 7 && (changed || loading);
      const reprises = p.entrance ? refrainWorlds.get(p.seed) : undefined;
      const target = selectWorld(plan, time, music, freshOpening ? [] : history, lastSong, reprises, memory);
      if (target.index === 0) played[0] = target.world;
      if (p.entrance) {
        played[1 + p.occurrence] ??= target.world;
        refrainWorlds.set(p.seed, [...(reprises ?? []).slice(-4), target.world]);
      }
      if (!seek && !replaced) memory.record(history, target.world);
      history = [...(seek || replaced ? [] : history.slice(-9)), target.world];
      if (!loading) {
        outgoing = stage && environment && (changed || stage.world !== target.world || freshOpening) && !seek && (props.running || changed && time <= .1)
          ? { env: environment, sound: oldMusic, world: stage.world, hue: oldColor, seed: oldSeed, clockOffset: changed ? lastTime + oldTravel - time : 0, lens: oldLens, atmosphere } : undefined;
        transition = time;
        cutDuration = 0;
      }
      stage = target;
      atmosphere = plan.atmosphere;
    }
    // A late cover must not sweep through unrelated hues while the title is
    // visible. Pick it up under the opening mask or at the next scene cut.
    if (color !== undefined && (!props.running || time - transition < .14)) hue = color;
    const world = stage.world;
    const env = environment = environmentAt(plan.story, index, time, length, music);
    const lyrical = plan.style === "lyrical";
    const cue = cadence(p, phrases[index + 1], time, music, lyrical);
    const advance = !replaced && !seek && !resized && index === lastIndex + 1;
    if (!current || index !== lastIndex || replaced || seek || resized) {
      const shot = resized && current && !replaced && !seek && index === lastIndex
        ? current.shot : direct(p, seed, music, advance ? current?.shot : undefined);
      previous = advance && props.running && !cue.attack && shot.motion !== "cut" ? current : undefined;
      origin = lens;
      const page = compose(p.text || props.title, shot, w, h, (s, face) => {
        ctx.font = fonts[face];
        return ctx.measureText(s).width / 100;
      }, props.title, world, lyrical);
      current = { shot, page, start: p.start, span: p.span, artist: props.artist ?? "" };
      lastIndex = index;
      hold = seek;
      width = w;
      height = h;
    }
    const { shot } = current;
    const age = Math.max(0, time - p.start);
    if (!props.running) hold = true;
    const settled = hold;
    const progress = clamp(age / p.span);
    const pass = settled || shot.motion === "cut" ? 1 : smooth(age / (cue.attack ? cue.landing : shot.duration));
    const next = lensAt(shot, progress, p.seed % 13);
    // On a returning line the light originates at the sung image. Retain
    // the previous bearing through the cut, then drift to the new word.
    const focus = current.page.words[current.page.focus];
    if (focus && !p.fast && p.text) {
      const center = locate(current.page, shot, w, h);
      const aim = Math.max(env.memory, env.moon, env.tide, env.rain) * (shot.eclipse ? .86 : .48);
      next.x = mix(next.x, (center.x + focus.x) / w, aim);
      next.y = mix(next.y, (center.y + focus.y) / h, aim);
      next.rx *= 1 - aim * .37;
      next.ry *= 1 - aim * .37;
    }
    if (cue.accent > 0) {
      next.rx *= 1 + cue.accent * .24;
      next.ry *= 1 + cue.accent * .24;
    }
    const transit = settled || shot.scene === "rush" ? 1 : cue.attack ? pass : smooth(age / Math.min(shot.duration * 1.55, .83));
    lens = origin ? interpolate(origin, next, transit) : next;
    if (!origin && props.running && time >= 0 && time < .85) {
      lens = { ...lens, rx: lens.rx * mix(.025, 1, smooth(time / .85)) };
    }
    const plate = current, apertureState = lens;
    const motionTime = time + music.travel;
    const draw = (setting: World, tint: number, id: number, space: Environment, sound: Dynamics,
      clock = motionTime, optics = apertureState) => {
      let aperture: Path2D | undefined;
      const view = { ctx, w, h, t: clock, hue: tint, music: sound, seed: id, env: space, accent: cue.accent };
      if (setting === "prism") {
        aperture = expose(view, optics);
        drizzle(view, false);
      } else paint(setting, view);
      // The reveal may cross a glyph. Only the ink contrast follows the mask.
      ctx.save();
      letter(ctx, w, h, plate, previous, time, pass, hue, music, setting === "wash" && !space.instrumental, settled, world, cue, env);
      if (aperture) {
        ctx.clip(aperture);
        letter(ctx, w, h, plate, previous, time, pass, hue, music, true, settled, world, cue, env);
      }
      ctx.restore();
    };
    // A beat arriving mid-wipe must not change the duration retroactively.
    if (!cutDuration) {
      cutDuration = cue.attack ? cue.landing * 1.18 : Math.min(.86, music.beatLength * 1.36, p.span * .48);
      cutEnvironment = env;
    }
    const cut = smooth((time - transition) / cutDuration);
    if (outgoing && cut < 1) {
      draw(outgoing.world, outgoing.hue, outgoing.seed, outgoing.env, outgoing.sound, motionTime + outgoing.clockOffset, outgoing.lens);
      ctx.save();
      reveal(ctx, world, w, h, cut, shot.side, cutEnvironment);
      draw(world, hue, seed, env, music);
      ctx.restore();
    } else {
      outgoing = undefined;
      draw(world, hue, seed, env, music);
      if (world === "prism") reflect(ctx, w, h, time, lens.water ?? 0, music.pulse);
    }
    if (pass >= 1) previous = undefined;
    lastTime = time;
    return world + "/" + shot.scene;
  };
}

export default function PrismLyricsTheme(props: Props) {
  const latest = useRef(props);
  const sampledAt = useRef(0);
  const renderer = useRef<ReturnType<typeof createPrismRenderer> | null>(null);
  const painted = useRef(false);
  const [palette, setPalette] = useState<{ src: string; hue?: number }>();
  const color = palette?.src === props.coverUrl ? palette?.hue : undefined;
  const tint = useRef(color);
  useLayoutEffect(() => {
    const src = props.coverUrl;
    if (!src) return;
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      try { setPalette({ src, hue: coverHue(image) }); } catch { /* Cross-origin covers keep the track palette. */ }
    };
    image.src = src;
    return () => { image.onload = null; };
  }, [props.coverUrl]);
  useLayoutEffect(() => { latest.current = props; tint.current = color; });
  useLayoutEffect(() => {
    sampledAt.current = performance.now() / 1000;
    painted.current = false;
  }, [props.time, props.running, props.lyrics, props.title, props.artist, props.trackId, props.duration, color]);
  const draw = useCallback((ctx: CanvasRenderingContext2D, w: number, h: number, now: number, _delta: number, resized: boolean) => {
    const frame = latest.current;
    if (!frame.running && painted.current && !resized) return;
    const elapsed = frame.running ? Math.max(0, Math.min(.25, now - sampledAt.current)) : 0;
    renderer.current ??= createPrismRenderer();
    renderer.current(ctx, w, h, frame, frame.time + elapsed, tint.current);
    painted.current = true;
  }, []);
  const canvas = useCanvasAnimation(draw);
  const line = props.lyrics[props.lyricIndex];
  return <canvas className="visual-canvas" ref={canvas} role="img"
    aria-label={line && line.time <= props.time && line.text || props.title} />;
}
