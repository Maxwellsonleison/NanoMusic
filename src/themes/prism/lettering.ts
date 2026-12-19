import { clamp, mix, smooth, type cadence, type Dynamics, type Shot } from "./direction.ts";
import { fonts, type Page, type Word } from "./score.ts";
import { paletteHue, type Environment } from "./imagery.ts";
import type { World } from "./sequence";

type Context = CanvasRenderingContext2D;
export type Plate = { page: Page; shot: Shot; start: number; span: number; artist: string };

function titleVisibility(plate: Plate, time: number) {
  if (plate.shot.scene !== "rest") return 1;
  if (plate.start > 0) return 0;
  return 1 - smooth((time - plate.start - 6) / 1.5);
}

export function locate(page: Page, shot: Shot, w: number, h: number) {
  const margin = Math.max(0, (w * .83 - page.width) / 2);
  const offset = shot.scene === "verse" ? Math.min(w * .155, margin) * shot.side : 0;
  return { x: w * .5 + offset, y: h * (shot.scene === "rest" ? .45 : shot.scene === "horizon" ? .405 : .475) };
}

// A returning word passes through the cut without being drawn twice.
export function linkWords(old: Page, next: Page) {
  let link: { from: Word; to: Word } | undefined;
  for (const to of next.words) {
    if (to.text.length < 2 || to.text.length <= (link?.to.text.length ?? 0)) continue;
    const from = old.words.find(word => word.text === to.text && word.face === to.face);
    if (from) link = { from, to };
  }
  return link;
}

function ink(ctx: Context, word: Word, x: number, y: number, size: number, angle: number, shear: number,
  alpha: number, lit: boolean, hue: number, hot: number, fill = 1) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(size / 100, size / 100);
  ctx.transform(1, 0, shear, 1, 0, 0);
  ctx.font = fonts[word.face];
  ctx.globalAlpha = clamp(alpha);
  ctx.fillStyle = lit ? (word.strong ? `hsl(${hue - 36} 58% 17%)` : "#12131a")
    : word.strong ? `hsl(${hue + 12} 100% ${79 + hot * 11}%)` : "#fff9ef";
  if (fill < 1) {
    ctx.globalAlpha *= .61;
    ctx.fillText(word.text, 0, 0);
    ctx.globalAlpha = clamp(alpha);
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 1.65;
    ctx.lineJoin = "round";
    ctx.strokeText(word.text, 0, 0);
    const width = word.w / word.size * 100 + 12;
    ctx.beginPath();
    ctx.rect(-width / 2, -75, width * fill, 150);
    ctx.clip();
  }
  ctx.fillText(word.text, 0, 0);
  ctx.restore();
}

export function letter(ctx: Context, w: number, h: number, plate: Plate, old: Plate | undefined,
  time: number, pass: number, hue: number, music: Dynamics, lit: boolean, settled: boolean, world: World,
  cue: ReturnType<typeof cadence>, env: Environment) {
  const { shot, page, start, span } = plate;
  const { motion, side, scene } = shot;
  const center = locate(page, shot, w, h);
  const u = Math.min(w, h);
  const age = time - start;
  const sweep = clamp(age / Math.min(span * .83, 6));
  const quiet = scene === "verse" || scene === "horizon";
  const rapid = scene === "rush";
  const hit = scene === "hit" || scene === "hook";
  const base = world === "wash" ? 41 : world === "silk" ? 27 : world === "streets" ? 171 : world === "passage" ? 164 : hue;
  const tint = paletteHue(base, env);
  const sea = Math.max(env.water,env.rain * .68);
  if (scene !== "rest") center.y -= h * .048 * sea;
  const previous = old && pass < 1 && titleVisibility(old, time) > 0 ? old : undefined;
  const link = previous && linkWords(previous.page, page);
  const anchor = previous && locate(previous.page, previous.shot, w, h);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  if (previous && anchor) {
    const leave = smooth(pass * 1.48);
    for (const word of previous.page.words) {
      if (word === link?.from) continue;
      const axis = motion === "pivot" ? side * .19 * leave : 0;
      ink(ctx, word, anchor.x + word.x * (1 - .07 * leave) - side * u * .11 * leave,
        anchor.y + word.y - u * .15 * leave + axis * word.x, word.size * (1 - .27 * leave),
        previous.shot.angle + axis, 0, (1 - leave) * titleVisibility(previous, time), lit, tint, 0);
    }
  }

  const visibility = titleVisibility(plate, time) * (1 - cue.gather * .77);
  if (visibility <= 0) return;
  const track = page.words[page.focus];
  const pull = motion === "pull" && track && !settled && !cue.attack
    ? (1 - smooth(age / Math.min(span * .46, .89))) * Math.min(.46, (w * .94 / page.width - 1) * .58) : 0;
  const zoom = 1 + pull + (rapid ? 0 : music.pulse * (hit ? .032 : .009)) + (sweep - .5) * (quiet ? .07 : .028)
    + cue.accent * .06 - cue.gather * .12;
  const angle = shot.angle * (1 - .36 * sweep);
  const pan = hit ? (sweep - .5) * Math.min(w * .08, (w - page.width) * .32) : 0;
  const reply = shot.eclipse && !shot.echo && !settled && page.words.at(-1)?.row === 1;
  const handoff = reply ? smooth((sweep - .25) / .46) : 0;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  for (const word of page.words) {
    const phase = (sweep - word.start) / (word.end - word.start);
    const hot = smooth((phase + .45) * 2) * (1 - smooth((phase - .35) * 1.44));
    const reveal = quiet ? .45 : .28;
    const step = settled || rapid ? 1 : cue.attack ? .65 + .35 * pass : smooth((pass - word.start * reveal) / (1 - reveal));
    const rest = 1 - step;
    const pivot = motion === "pivot" ? side * rest * .52 : 0;
    const x = word.x * zoom - pull * track.x - pan;
    const y = word.y * zoom - pull * track.y - word.size * hot * (hit ? .056 : .026);
    let px = center.x + x * cos - y * sin + (motion === "unfold" ? side * rest * u * .17 : 0);
    let py = center.y + x * sin + y * cos + rest * (motion === "float" ? .052 : .132) * u + pivot * x;
    let size = word.size * zoom * (1 + (rapid ? 0 : hot * .034));
    if (word.strong) size *= 1 + .048 * cue.accent;
    let opacity = previous ? smooth((step - .2) / .8) : .28 + step * .72;
    if (shot.echo && !settled) {
      // The image word holds position as the rest of a later reprise
      // expands around it. Scale spacing and glyphs together.
      const release = 1 - smooth(age / Math.min(.84, span * .34));
      const spread = .17 * release * (.6 + shot.strength);
      px += (track.x - word.x) * spread;
      py += (track.y - word.y) * spread;
      size *= 1 - spread;
      if (!word.strong) opacity *= 1 - .35 * release;
    }
    if (reply) {
      // On a reprise let the second clause take over as the first settles.
      // Transform whole rows about the same origin to preserve word spacing.
      const distance = word.row === 0 ? handoff : 1 - handoff;
      const scale = 1 - (.12 + .08 * env.memory) * distance;
      px = mix(center.x, px, scale) + side * (word.row ? 1 : -1) * distance * w * .048;
      py += (word.row ? 1 : -1) * distance * u * (.014 + sea * .03);
      size *= scale;
      opacity *= 1 - distance * .24;
    }
    if (quiet && !settled) {
      const arrive = smooth(phase + .95);
      opacity *= .69 + .31 * arrive;
      py += (1 - arrive) * word.size * .15;
    }
    if (!rapid && !settled && scene !== "rest" && !(cue.attack && word.strong)) {
      const arrive = smooth(phase + .93);
      // Words near the crest settle in reading order. A grounded phrase
      // drops onto the baseline; an ascending phrase rises through it.
      py += word.size * ((1 - arrive) * (env.lift * .34 - env.rain * .25) - hot * env.water * .12);
      if (world === "passage") {
        size *= .66 + .34 * arrive;
        px = mix(w * .5, px, .84 + .16 * arrive);
        opacity *= .66 + .34 * arrive;
      } else if (world === "wash" || world === "silk") {
        py += (1 - arrive) * word.size * .22;
        opacity *= .83 + .17 * arrive;
      } else if (world === "streets") {
        px += (1 - arrive) * word.size * .22;
        py -= hot * word.size * .045;
      }
    }
    if (link?.to === word && anchor) {
      px = mix(anchor.x + link.from.x, px, pass);
      py = mix(anchor.y + link.from.y, py, pass) - u * .09 * Math.sin(Math.PI * pass);
      size = mix(link.from.size, size, pass);
      opacity = 1;
    }
    // The first refrain develops from outlined type. On its return the moving
    // eclipse itself makes the cut, so there's only one reveal at a time.
    const fill = hit && !settled && !shot.eclipse && size > 36 && word.face !== "book" && !(cue.attack && word.strong)
      ? smooth(phase * 1.45 + .58) : 1;
    ink(ctx, word, px, py, size, angle + pivot, motion === "unfold" ? side * rest * .55 : 0,
      opacity * visibility, lit, tint, hot, fill);
  }
  if (scene === "rest" && plate.artist) {
    ctx.save();
    ctx.globalAlpha = pass * visibility;
    ctx.font = `500 ${Math.max(12, u * .024)}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.fillStyle = lit ? "#15202a" : "#fff9ef";
    ctx.fillText(plate.artist, w / 2, center.y + page.height * .5 + u * .05, w * .54);
    ctx.restore();
  }
}
