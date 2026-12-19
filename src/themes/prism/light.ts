import { surface, type View } from "./landscape";
import { paletteHue } from "./imagery";
import { mix, smooth, type Shot } from "./direction";

type Context = CanvasRenderingContext2D;
const tau = Math.PI * 2;
export type Lens = { x: number; y: number; rx: number; ry: number; angle: number; glow: number; shadow?: number; water?: number };

export function lensAt(shot: Shot, progress: number, variation: number): Lens {
  const { scene, side, strength } = shot;
  const p = smooth(progress);
  switch (scene) {
    case "rest": return { x: .5, y: .46, rx: .23, ry: .23, angle: 0, glow: .3 };
    case "horizon": return { x: .5 + side * (.15 - .19 * p), y: .55 - .14 * p,
      rx: .29, ry: .29, angle: 0, glow: .76, water: 1 };
    case "verse": return { x: .5 - side * (.29 - .12 * p), y: .48 + .08 * Math.sin(variation + p * 2),
      rx: .22 + strength * .16, ry: .22 + strength * .16, angle: 0, glow: .48 };
    case "build": return { x: .5 + side * (.29 - p * .5), y: .49,
      rx: .16 + .35 * p, ry: .89, angle: side * (.54 - .32 * p), glow: .78 };
    case "rush": return { x: .5 + side * (.63 - p * 1.26), y: .5, rx: .075, ry: 1.7, angle: side * .24, glow: .32 };
    case "hit": return { x: .5, y: .47, rx: .84 - .54 * p, ry: .84 - .54 * p, angle: 0, glow: 1 };
    case "hook": {
      const r = shot.wide ? .61 + .18 * strength : .35 + .12 * strength;
      const shadow = shot.eclipse ? (shot.wide ? .76 : .5) + .15 * Math.sin(p * Math.PI) : 0;
      return { x: .5 + side * (shot.wide ? .12 - .24 * p : -.38 + .39 * p), y: .49 + .12 * Math.cos(variation),
        rx: r, ry: r, angle: 0, glow: .87, shadow };
    }
  }
}

export function interpolate(a: Lens, b: Lens, t: number): Lens {
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), rx: mix(a.rx, b.rx, t),
    ry: mix(a.ry, b.ry, t), angle: mix(a.angle, b.angle, t), glow: mix(a.glow, b.glow, t),
    shadow: mix(a.shadow ?? 0, b.shadow ?? 0, t), water: mix(a.water ?? 0, b.water ?? 0, t) };
}

let paper: CanvasPattern | null = null;
export function grain(ctx: Context) {
  if (paper) return paper;
  const tile = document.createElement("canvas");
  tile.width = tile.height = 160;
  const c = tile.getContext("2d")!;
  const dots = c.createImageData(160, 160);
  let seed = 23;
  for (let i = 0; i < dots.data.length; i += 4) {
    seed = Math.imul(seed, 1664525) + 1013904223 | 0;
    dots.data[i] = dots.data[i + 1] = dots.data[i + 2] = seed >>> 24;
    dots.data[i + 3] = 17;
  }
  c.putImageData(dots, 0, 0);
  return paper = ctx.createPattern(tile, "repeat");
}

// Both the light and the text use this same aperture. The lettering swaps
// ink exactly where the bright surface passes underneath it.
export function expose(view: View, lens: Lens) {
  const {ctx, w, h, t: time, music: sound, env} = view;
  const hue = paletteHue(view.hue,env);
  const u = Math.min(w, h);
  const radius = Math.sqrt(w * h);
  const breath = 1 + sound.pulse * .038 + sound.rise * .16;
  const stretch = env.water * .78 + env.memory * .22 - env.lift * .46 - env.rain * .26;
  const x = lens.x * w, y = (lens.y - .105 * env.lift + env.water * .09) * h;
  const rx = lens.rx * radius * breath * (1 + stretch);
  const ry = lens.ry * radius * breath / (1 + stretch);
  const angle = lens.angle + env.force * .24 * Math.sin(time * .61) + env.spin * .8 * Math.sin(time * 1.4);
  const value = (offset: number, s: number, l: number, alpha = 1) => `hsla(${hue + offset},${s}%,${l}%,${alpha})`;
  const bg = ctx.createRadialGradient(x, y, 0, x, y, Math.max(w, h) * .86);
  bg.addColorStop(0, value(-9, 81, 19 + lens.glow * 13));
  bg.addColorStop(.54, value(-23, 49, 9));
  bg.addColorStop(1, "#06070d");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  surface(view, false);
  const aperture = new Path2D();
  // Use the same contour for the glass, the outline and the type mask.
  // Sharp passages fold the perimeter into facets, water makes it undulate.
  const contour = new Path2D();
  const fold = env.force * env.force * .24;
  const count = 112;
  for (let i = 0; i < count; i++) {
    const a = i * tau / count;
    const r = 1 + fold * Math.abs(Math.sin(3 * a + time * .5)) + env.spin * .16 * Math.cos(5 * a + time)
      + env.water * .12 * Math.sin(4 * a + time * 1.4) + env.rain * .16 * Math.sin(3*a - Math.PI);
    const u = r * Math.cos(a), v = r * Math.sin(a);
    if (i === 0) contour.moveTo(u,v);
    else contour.lineTo(u,v);
  }
  contour.closePath();
  aperture.addPath(contour, new DOMMatrix().translate(x,y).rotate(angle * 360 / tau).scale(rx,ry));
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(rx, ry);
  const halo = ctx.createRadialGradient(0, 0, .98, 0, 0, 1.58);
  halo.addColorStop(0, value(0, 96, 59, lens.glow * .65));
  halo.addColorStop(.25, value(4, 96, 57, lens.glow * .19));
  halo.addColorStop(1, value(0, 93, 52, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(-1.6, -1.6, 3.2, 3.2);
  const glass = ctx.createLinearGradient(-.7, -.76, .82, .75);
  glass.addColorStop(0, value(19, 99, 89));
  glass.addColorStop(.41, value(8, 98, 76));
  glass.addColorStop(.72, value(-6, 94, 69));
  glass.addColorStop(1, value(-25, 100, 82));
  ctx.fillStyle = glass;
  ctx.fill(contour);
  ctx.restore();

  // The glass has a moving caustic and a small group of etched grooves.
  ctx.save();
  ctx.clip(aperture);
  ctx.translate(x, y);
  ctx.rotate(.38 * Math.sin(time * .31) + lens.angle);
  const flare = ctx.createLinearGradient(0, -ry, 0, ry);
  const seam = .44 + .19 * Math.sin(time * .61) + sound.pulse * .03;
  flare.addColorStop(0, "#ffffff00");
  flare.addColorStop(seam, "#fffce769");
  flare.addColorStop(seam + .004, value(-35, 80, 58, .21));
  flare.addColorStop(1, "#ffffff00");
  ctx.fillStyle = flare;
  const d = Math.max(rx, ry) * 1.5;
  ctx.fillRect(-d, -d, 2 * d, 2 * d);
  ctx.restore();
  ctx.lineWidth = Math.max(.75, u / 960);
  ctx.strokeStyle = "#fffceb9a";
  if (lens.shadow) {
    const r = lens.shadow * (1 - env.water * .16 - env.rain * .19 - env.spin * .2) * Math.min(rx, ry);
    const cx = x + .08 * Math.min(rx,ry) * Math.sin(time * 1.8);
    const night = ctx.createRadialGradient(cx, y, r * .55, cx, y, r);
    night.addColorStop(0, "#0b0b12");
    night.addColorStop(1, value(-25, 49, 16));
    ctx.fillStyle = night;
    ctx.beginPath();
    ctx.arc(cx, y, r, 0, tau);
    ctx.fill();
    // Reverse winding cuts a moving hole in the type's light-ink mask.
    aperture.moveTo(cx + r, y);
    aperture.arc(cx, y, r, tau, 0, true);
  }
  ctx.stroke(aperture);
  for (let i = 1; i <= 9; i++) {
    const gap = u * (.005 * i + (1 + sound.drive) * .0011 * i * i + sound.rise * .08);
    ctx.beginPath();
    const a = time * .16 + i * .059;
    ctx.ellipse(x, y, rx + gap, ry + gap, angle, a, a + 4.8 - i * .16);
    ctx.strokeStyle = value(20, 97, 86, .32 / Math.sqrt(i));
    ctx.stroke();
  }
  const texture = grain(ctx);
  if (texture) {
    ctx.fillStyle = texture;
    ctx.fillRect(0, 0, w, h);
  }
  // Keep the player's white chrome readable even during the largest swell.
  const shade = ctx.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, "#070914c9");
  shade.addColorStop(.23, "#07091400");
  shade.addColorStop(.73, "#07091400");
  shade.addColorStop(1, "#070914e0");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);
  return aperture;
}

// Downsample once instead of making the GPU copy the full canvas for each strip.
let reflection: HTMLCanvasElement | undefined;
export function reflect(ctx: Context, w: number, h: number, time: number, amount: number, pulse: number) {
  if (amount < .01) return;
  const edge = h * .56;
  const strip = reflection ??= document.createElement("canvas");
  const width = Math.min(960, Math.ceil(w));
  if (strip.width !== width || strip.height !== 172) {
    strip.width = width;
    strip.height = 172;
  }
  strip.getContext("2d")!.drawImage(ctx.canvas, 0, ctx.canvas.height * .259,
    ctx.canvas.width, ctx.canvas.height * .301, 0, 0, width, strip.height);
  ctx.save();
  ctx.globalAlpha = amount * .89;
  ctx.fillStyle = "#080911";
  ctx.fillRect(0, edge, w, h - edge);
  const step = h * .007;
  for (let i = 0; i < 43; i++) {
    const z = i / 43;
    const dx = Math.sin(i * 2.22 + time * 2.1) * w * (.001 + z * .022) * (1 + pulse);
    ctx.globalAlpha = amount * .65 * (1 - z) ** 2;
    ctx.drawImage(strip, 0, (42 - i) * 4, width, 4,
      dx, edge + i * step, w, step + .5);
  }
  ctx.globalAlpha = amount * .66;
  ctx.fillStyle = "#fff9e9";
  ctx.fillRect(0, edge, w, 1);
  ctx.restore();
}
