import { clamp, mix, smooth } from "./direction";
import type { World } from "./sequence";
import { grain } from "./light";
import { color, daylight, glow, lanterns, noise, sky, surface, type View } from "./landscape";
import type { Environment } from "./imagery";

type Ctx = CanvasRenderingContext2D;
const { sin, cos, PI } = Math;

// Different depth planes sample the same terrain at different speeds.
function ridge(v: View, layer: number, y: number, amplitude: number, tint: string) {
  const {ctx, t, w, h, seed} = v;
  const { water, open, lift, horizon, rain, instrumental } = v.env;
  const scale = (1 - .78 * water) * (.86 + .48 * open);
  const altitude = mix(y, horizon + .03 * layer, water) + .08 * lift;
  ctx.fillStyle = tint;
  ctx.beginPath();
  for (let i = 0; i <= 240; i++) {
    const u = i / 240, k = (6 + 4 * rain) * u + layer * 31 + seed % 73 + t * (.015 + layer * .009);
    const peak = Math.abs(sin(k) + .41 * cos(k * 3.6) + .12 * sin(k * 11) + .044 * sin(k * 37));
    const signal = v.music.trace((1 - u) * 6 + layer * .61);
    const terrain = peak * (.26 + 1.6 * Math.abs(u - .5));
    const relief = mix(terrain, 1.72 * signal, instrumental ? .76 : .1);
    ctx.lineTo(u * w, h * (altitude - scale * amplitude * relief));
  }
  if (instrumental) {
    ctx.lineWidth = Math.max(.9, h * .002);
    ctx.strokeStyle = color(180 + layer * 16,82,76,.62 + .26 * v.music.pulse);
    ctx.stroke();
  }
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.fill();
}

function wash(v: View) {
  const {ctx, w, h, t, music, seed} = v;
  if (v.env.instrumental) {
    sky(v, ["#060717","#172546",color(204 + 44 * music.brightness,60,42),"#091324"]);
    glow(v,.5*w,h*.61,w*.6,h*.32,color(175,85,76,.18 + .46 * music.swell));
    for (let j = 0; j < 4; j++) {
      ridge(v,j,.59 + j * .135,.34,color(207 + 6 * j,59,24 - j * 5,.82));
    }
    return;
  }
  const jade = 156 + 18 * sin(v.hue * PI / 180);
  sky(v, ["#829b9a", "#dfe2d4", "#f4eedc", "#c5d5cc", "#6f8f89"]);
  daylight(v, true);
  ridge(v, 0, .69, .31, color(jade, 13, 48, .24));
  ridge(v, 1, .76, .29, color(jade, 18, 39, .36));
  glow(v, (.5 + sin(t * .13) * .23) * w, .64 * h, w * .76, h * .25, "#fff8dfed");
  ridge(v, 2, .85, .24, color(jade, 21, 28, .58));
  ridge(v, 3, .935, .17, "#1f3c3ce6");
  for (let j = 0; j < 7; j++) {
    const x = w * (((.025 * t + .03 * j + noise(seed) * .6) % 1.3) - .12);
    const y = h * (.235 + .035 * sin(j * 1.3 + t * .52) + .018 * j);
    const span = Math.min(w, h) * (.011 + noise(j) * .012);
    ctx.strokeStyle = "#263a3bbd";
    ctx.lineWidth = span * .12;
    ctx.beginPath();
    ctx.moveTo(x - span, y - span * (.36 + sin(t * 3 + j) * .42));
    ctx.quadraticCurveTo(x - span * .25, y - span * .37, x, y);
    ctx.quadraticCurveTo(x + span * .25, y - span * .52, x + span, y - span * (.47 + sin(t * 3 + j) * .39));
    ctx.stroke();
  }
  ctx.save();
  ctx.globalAlpha = 1 - smooth(2 * Math.max(v.env.rain,v.env.water));
  ctx.fillStyle = "#b8422caa";
  for (let i = 1; i <= 16; i++) {
    const y = (noise(i + 130) + t * (.022 + .025 * noise(i))) % 1;
    const x = (noise(i + seed) + .18 * y + .05 * sin(i + t)) % 1;
    ctx.beginPath();
    ctx.ellipse(w * x, h * y, h * (.004 + music.pulse * .002), h * .0016, t * 1.7 + i, 0, 2 * PI);
    ctx.fill();
  }
  ctx.restore();
}

export function drizzle({ctx, env, t, seed, w, h}: View, paper: boolean) {
  if (env.rain > .025) {
    ctx.save();
    ctx.globalAlpha = env.rain;
    ctx.beginPath();
    for (let i = 0; i < 130; i++) {
      const k = noise(i + 224), y = (noise(i) + t * (.32 + .36 * k)) % 1;
      const x = w * ((noise(i + seed) + .13 * y) % 1);
      ctx.moveTo(x, y * h);
      ctx.lineTo(x + .007 * k * w, (y + .047 * k) * h);
    }
    ctx.lineWidth = Math.max(.85, h * .0015);
    ctx.strokeStyle = paper ? "#33586c75" : "#beecff75";
    ctx.stroke();
    for (let i = 0; i < 21; i++) {
      const p = (noise(i) + t * .66) % 1;
      const r = (p * .04 + .002) * w * (.4 + noise(i + 51));
      ctx.strokeStyle = color(174, 45, 94, (1 - p) * .58);
      ctx.beginPath();
      ctx.ellipse(noise(seed + i) * w, h * mix(env.horizon,1,noise(i + 3)), r, r * .12, 0, 0, PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function streets(v: View) {
  const {ctx, w, h, t, music, seed} = v;
  const cold = 210 + sin(v.hue * PI / 180) * 20 + 44 * v.env.force;
  const horizon = cold + (seed % 2 === 0 ? 100 : -52) + 24 * music.brightness;
  sky(v, ["#070916",color(cold, 55, 20), color((cold + horizon) * .5, 40, 32),
    color(horizon + 14, 73, 53 + 20 * music.brightness), "#130c2d"]);
  glow(v, w * .73, h * .64, w * .61, h * .38, color(horizon, 93, 66, .55 + .34 * music.drive));
  daylight(v);
  const { open, lamps, tide, lift, force, spin, memory } = v.env;
  // A tense phrase closes the canyon from above. On a turn each depth
  // plane banks by a different amount. Keep the lettering on a level plane.
  const fold = smooth((force + .61 * spin - .36) * 1.6) * (1 - lamps);
  const bank = spin * .24 * sin(t * 1.3);
  for (let layer = -1; layer < 3; layer++) {
    const reverse = layer < 0;
    if (reverse && fold < .01) continue;
    ctx.save();
    ctx.translate(w*.5,h*.5);
    ctx.rotate(bank * (1 + layer * .21));
    ctx.translate(-w*.5,-h*.5);
    if (reverse) {
      ctx.translate(0, h * (.36 + .61 * fold));
      ctx.scale(1,-1);
    }
    const plane = reverse ? 1 : layer;
    const step = Math.max(w, h) * (.027 + plane * .018);
    const scroll = t * (reverse ? -.64 : .4 + plane * .41) + v.accent * (plane + 1) * .37;
    const margin = Math.ceil(h * Math.abs(bank) / step) + 2;
    for (let i = Math.floor(scroll) - margin; i <= scroll + w / step + margin; i++) {
      const key = seed + i * 59 + layer * 73;
      const x = (i - scroll) * step, bw = step * (.72 + .53 * noise(key));
      const distance = Math.abs(.5 - x / w);
      const skyline = .68 + plane * .085 + lift * .085 - tide * .042 + memory * .08
        - fold * .45 * distance ** 2 + spin * .064 * sin(8 * x / w + t);
      const top = h * (skyline - noise(key + 1) ** 2 * (.14 + force * .22) * (1 - .65 * lamps)
        + (.32 - open) * (.32 - Math.abs(.5 - x / w)));
      const roof = smooth(lamps * 1.5) * bw;
      ctx.fillStyle = reverse ? "#16162f" : color(cold + 14 - plane * 8,37 + plane * 6,32 - plane * 11);
      ctx.fillRect(x, top, bw, h * 1.45 - top);
      if (roof > .5) {
        ctx.beginPath();
        ctx.moveTo(x - roof * .2, top - roof * .11);
        ctx.quadraticCurveTo(x + bw * .21, top, x + bw * .5, top - roof * .47);
        ctx.quadraticCurveTo(x + bw * .79, top, x + bw + roof * .2, top - roof * .11);
        ctx.lineTo(x + bw,top + 1); ctx.lineTo(x,top + 1); ctx.fill();
        ctx.strokeStyle = color(37,90,68,lamps * .7);
        ctx.lineWidth = 1; ctx.stroke();
      } else if (noise(key) > .65) {
        ctx.fillRect(x + bw * .24, top - h * .057, 1.3, h * .06);
        ctx.fillStyle = "#ff5e66";
        ctx.fillRect(x + bw * .24, top - h * .057, 2.2, 2.2);
      }
      ctx.fillStyle = lamps > .35 ? "#ffb15c" : noise(key) > .4 ? "#ffc8a293" : "#88cfff91";
      if (fold > .05 && noise(key) > .53) {
        ctx.fillStyle = color(reverse ? 345 : 188,99,73,fold * (.38 + music.pulse * .46));
        ctx.fillRect(x,top,bw*.04,h*.18);
      }
      for (let k = 0; k < 22; k++) {
        if (noise(key + k * 11) < .58) continue;
        ctx.fillRect(x + (.11 + k % 4 * .22) * bw, top + (.017 + Math.floor(k / 4) * .022) * h, bw * .118, h * .005);
      }
    }
    ctx.restore();
  }
  glow(v, w * .5, h * .46, w * .68, h * .39, "#0a0820ed");
  // A nearby rail crosses the skyline faster than the distant buildings.
  ctx.fillStyle = "#07091a";
  ctx.fillRect(0, h * .86, w, h * .14);
  for (let i = 0; i < 8; i++) {
    const x = w * (1 - ((t * (.47 + .04 * i) + noise(i)) % 1.25));
    ctx.fillStyle = i % 2 ? "#81f5ffab" : "#ff607bae";
    ctx.fillRect(x, h * (.835 + noise(i + 9) * .031), w * (.034 + .1 * noise(i)), 1 + music.pulse);
  }
  ctx.strokeStyle = color(232,40,6,.69 * (1 - fold));
  ctx.lineWidth = 1.4;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath(); ctx.moveTo(0, h * (.08 + .046 * i));
    ctx.quadraticCurveTo(.65 * w, h * (.24 + .023 * i + .028 * sin(t)), w, .08 * h);
    ctx.stroke();
  }
}

function passage(v: View) {
  const {ctx, w, h, t, music, seed} = v;
  const hue = 184 + v.env.force * 115 + 45 * cos(v.hue * PI / 180) + 32 * (music.brightness - .5);
  const {open, lift, force, memory, tide} = v.env;
  const spread = clamp(open * .6 + Math.abs(lift) * .75 + tide * .7 + v.accent * .5);
  const x = w * (.5 + (.06 + .11 * force) * sin(t * .31 + seed % 5));
  const y = h * (.52 + .18 * lift + .06 * cos(.48 * t) + .09 * tide);
  sky(v, ["#02050d", "#0b142a", "#070810"]);
  glow(v, x, y, w * .55, h * .62, color(hue, 93, 43, .55 + music.pulse * .23));
  daylight(v);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((.025 + .23 * force) * sin(t * .34) * (1 - spread));
  // Let the ceiling stretch out to the vanishing point. As the viewpoint
  // descends, the same luminous ribs become lanes on the ground.
  const floor = clamp(-lift + tide * .48 + memory * .3);
  ctx.lineWidth = 1 + floor * 1.35;
  ctx.strokeStyle = color(hue,85,78,.64 * spread);
  for (let i = -7; i <= 7; i++) {
    ctx.beginPath();
    ctx.moveTo(i * w * .002, h * .016);
    ctx.quadraticCurveTo(i * w * .025, h * .24, w * (i * .17 + .32 * sin(t * .37)), h);
    ctx.stroke();
  }
  for (let i = 0; i < 17; i++) {
    const z = ((i + t * 1.56) % 17) / 17;
    const scale = .082 * (1 + v.accent * .5) / (1.045 - z);
    const a = w * scale * (.78 + 1.25 * spread), b = h * scale * (.8 + .4 * force);
    const bend = w * scale * scale * .62 * sin(t * .37);
    const roof = b * (1 + spread * 2);
    const twist = b * force * sin(z * 5 - t * .69);
    ctx.save();
    ctx.translate(bend, 0);
    ctx.rotate(force * force * (z - .5) * sin(t * .31) * 1.8 + v.env.spin * z * sin(1.6 * t - z * 2));
    ctx.globalAlpha = 1 - floor * .92;
    ctx.beginPath();
    ctx.moveTo(-a,b);
    ctx.bezierCurveTo(-a,-b, -a * (.83 + spread), -roof + twist, 0, -roof);
    ctx.bezierCurveTo(a * (.83 + spread), -roof - twist, a,-b,a,b);
    ctx.strokeStyle = color(i % 4 === 0 ? 28 : hue, 91, 72, .14 + z * (.58 + music.pulse * .28));
    ctx.lineWidth = Math.max(1, scale * h * .012);
    ctx.stroke();
    ctx.lineWidth *= 6;
    ctx.strokeStyle = color(hue, 95, 65, z * .085);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = color(hue, 92, 70, z * (.23 + floor * .48));
    ctx.fillRect(-a,b,2 * a,1 + z * floor);
    ctx.restore();
  }
  // Continuous edges to the road, with a bright band on a bass transient.
  ctx.globalAlpha = floor;
  for (const side of [-1,1]) {
    ctx.beginPath();
    ctx.moveTo(0,h*.015);
    ctx.quadraticCurveTo(side * w * .14,h * .24,w * (side * .88 + .32 * sin(t*.37)),h);
    ctx.lineWidth = h * (.021 + .02 * music.pulse);
    ctx.strokeStyle = color(hue,97,58,.18); ctx.stroke();
    ctx.lineWidth = h * .004;
    ctx.strokeStyle = color(hue,93,85); ctx.stroke();
  }
  ctx.globalAlpha = 1 - .85 * spread;
  for (let i = 0; i < 115; i++) {
    const a = i * 2.4, q = (noise(i) + t * .135) % 1, r = h * (.04 + q * q);
    ctx.strokeStyle = color(hue, 80, 80, .65 * q);
    ctx.lineWidth = .7 + q;
    ctx.beginPath();
    ctx.moveTo(cos(a) * r, sin(a) * r);
    const r2 = r * (1 + q * (.035 + music.pulse * .21));
    ctx.lineTo(cos(a) * r2, sin(a) * r2);
    ctx.stroke();
  }
  ctx.restore();
  glow(v, .5 * w, h * .48, .55 * w, .33 * h, "#030511ba");
}

function silk(v: View) {
  const {ctx, w, h, t, music} = v;
  const { lamps, water, force, open, lift, memory, rain, moon } = v.env;
  const cold = Math.max(water,rain,moon,-v.env.temperature);
  const red = 352 + 24 * lamps - 147 * cold + 19 * cos(v.hue * PI / 180) - 24 * (music.brightness - .5);
  sky(v, [color(red, 78, 25), color(red - 32,60,9), color(red - 61,54,6), color(red, 96, 27)]);
  daylight(v);
  const curtain = smooth(lamps * 1.42 + force * .84 + rain * .35);
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(w / 2, h * .5);
    ctx.scale(side, side);
    ctx.rotate(mix(-.13 + sin(t * .53) * .13, -PI * .5 + .09 * sin(t * .41), curtain)
      + v.env.spin * .66 * sin(t * 1.42));
    ctx.globalAlpha = 1 - (side < 0 ? .94 : .37) * water;
    for (let i = 0; i < 8; i++) {
      const k = t * .64 + side + i * .28;
      const base = .12 + .15 * open + .026 * i - .036 * music.pulse + v.accent * .15;
      const y = mix(h * (base + .1 * lift), w * (.19 + .036 * i + open * .1), curtain);
      const fabric = ctx.createLinearGradient(-w * .6, y, w * .65, y * .74);
      fabric.addColorStop(0, color(red - 23,66,10));
      fabric.addColorStop(.28 + .1 * sin(k), color(red, 91, 40));
      fabric.addColorStop(.54 + .12 * cos(k), color(red - 10,86,22));
      fabric.addColorStop(.8, color(red + 17, 96, 58));
      fabric.addColorStop(1, color(red - 19,79,14));
      ctx.beginPath(); ctx.moveTo(-w * .8, y + .35 * h * cos(k));
      const fall = h * (1 - memory * .48 - water * .32 + .53 * v.env.spin);
      ctx.bezierCurveTo(-w * .12, y - fall * (.23 + sin(k) * .2), w * .06, y + fall * (.24 + cos(k) * .22), w * .8, y - h * .28);
      ctx.lineTo(w * .8, h); ctx.lineTo(-w * .8, h); ctx.closePath();
      ctx.fillStyle = fabric; ctx.fill();
      ctx.strokeStyle = color(red + (i % 3 ? 22 : 47),95,74,i % 3 ? .38 : .86);
      ctx.lineWidth = .8; ctx.stroke();
    }
    ctx.restore();
  }
  glow(v, .48 * w, .48 * h, .67 * w, .39 * h, "#1c0819cb");
}

function aurora(v: View) {
  const {ctx, w, h, t, music} = v;
  const { moon, sunset, open, memory, force, lift } = v.env;
  sky(v, ["#04091c","#0c2041",color(210 + moon * 154,32,32 + moon * 24),"#060d1b"]);
  daylight(v);
  for (let i = 0; i < 165; i++) {
    ctx.fillStyle = color(204, 90, 93, .4 + .36 * sin(t * 1.5 + i));
    ctx.fillRect((noise(i) + t * .0022) % 1 * w, noise(i + 513) * h * .7, 1.4, 1.4);
  }
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const layers = 36;
  ctx.globalAlpha = (1 - Math.max(moon, sunset) * .71) * (1 - .46 * memory);
  for (let i = 0; i < layers; i++) {
    const u = i / (layers - 1), phase = u * 5 + t * .31;
    const edge = h * (.31 + .2 * lift + (.08 + .23 * open + v.accent * .14) * cos(phase));
    const g = ctx.createLinearGradient(0, edge - h * .36, 0, h * .69);
    g.addColorStop(0, "#774bff00");
    g.addColorStop(.44, color(137 + 84 * force + 51 * music.brightness + 66 * u, 98, 60, .053 + music.drive * .052));
    g.addColorStop(1, "#3bcdda00");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(-.15 * w, edge);
    ctx.bezierCurveTo(.44 * w, edge + h * (.25 + u * .41), .56 * w, h * (.09 - lift * .15 + sin(phase) * (.12 + .26 * force)), 1.1 * w, h * (.1 + u * .24));
    ctx.lineTo(w * 1.1, -.3 * h); ctx.lineTo(-.15 * w, -.3 * h); ctx.fill();
  }
  ctx.restore();
  ridge(v, 0, .86, .26, "#151b36");
  ridge(v, 1, .94, .32, "#070f22");
  glow(v, w * .5, h * .47, w * .77, h * .47, "#060e25f0");
}

const render = { wash, streets, passage, silk, aurora };

export function paint(world: Exclude<World, "prism">, v: View) {
  const { ctx, w, h } = v;
  ctx.save();
  if (v.accent > 0) {
    ctx.translate(w * .5,h * .5);
    ctx.scale(1 + v.accent * .094,1 + v.accent * .094);
    ctx.translate(-w * .5,-h * .5);
  }
  render[world](v);
  const paper = world === "wash" && !v.env.instrumental;
  surface(v, paper);
  if (world !== "passage") lanterns(v, world === "silk" || world === "streets");
  drizzle(v, paper);
  // Maintain a quiet band under the lower clause when a bright source
  // travels behind it. Paper carries dark ink, the night skies carry white.
  glow(v,w * .5,h * .55,w * .68,h * .33,paper ? "#fff9e883" : "#07091b62");
  const texture = grain(ctx);
  if (texture) { ctx.fillStyle = texture; ctx.fillRect(0, 0, w, h); }
  const shade = ctx.createLinearGradient(0, 0, 0, h);
  shade.addColorStop(0, "#030511b5");
  shade.addColorStop(.25, "#03051100");
  shade.addColorStop(.72, "#03051100");
  shade.addColorStop(1, "#030511dd");
  ctx.fillStyle = shade; ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

// All cuts use a single opaque boundary. Each setting reveals the next frame
// in the direction of its geometry, without an additive flash or a blank frame.
export function reveal(ctx: Ctx, world: World, w: number, h: number, progress: number, side: number, env: Environment) {
  ctx.beginPath();
  if (env.tide > .52) {
    const edge = h * mix(1.065, -.065, progress);
    ctx.moveTo(0,h);
    for (let i = 0; i <= 64; i++) {
      const u = i / 64;
      ctx.lineTo(u*w, edge + h * .04 * sin(u * 8 + progress * 4 * side));
    }
    ctx.lineTo(w,h);
  } else if (env.spin > .42) {
    const angle = -PI / 2;
    ctx.moveTo(w * .5,h * .5);
    ctx.arc(w * .5,h * .5,Math.hypot(w,h) * .52,angle,angle + side * 2 * PI * progress,side < 0);
  } else if (world === "passage" || world === "prism") {
    const r = Math.hypot(w, h) * .51 * progress;
    if (world === "passage") ctx.rect(w * .5 - r, h * .5 - r * h / w, 2 * r, 2 * r * h / w);
    else ctx.arc(w * .5, h * .5, r, 0, 2 * PI);
  } else if (world === "silk") {
    const a = h * progress * .82;
    ctx.moveTo(0, h * .5 - a);
    ctx.quadraticCurveTo(w * .5, h * .5 - a * .36, w, h * .5 - a);
    ctx.lineTo(w, h * .5 + a);
    ctx.quadraticCurveTo(w * .5, h * .5 + a * .36, 0, h * .5 + a);
  } else if (world === "wash" || world === "aurora") {
    ctx.moveTo(0, h);
    for (let i = 0; i <= 100; i++) {
      const fringe = world === "wash" ? .019 * sin(i * .74) + noise(i) * .03 : 0;
      ctx.lineTo(i / 100 * w, h * (1.16 - progress * 1.32 + .088 * sin(i * .07) + fringe));
    }
    ctx.lineTo(w, h);
  } else {
    const edge = w * (1.4 * progress - .2), slant = .18 * w * side;
    ctx.moveTo(0, 0); ctx.lineTo(edge + slant, 0); ctx.lineTo(edge - slant, h); ctx.lineTo(0, h);
  }
  ctx.closePath();
  ctx.clip();
}
