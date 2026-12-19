import { clamp, mix, smooth, type Dynamics } from "./direction";
import type { Environment } from "./imagery";

export type View = { ctx: CanvasRenderingContext2D; w: number; h: number; t: number; hue: number;
  music: Dynamics; seed: number; accent: number; env: Environment };

const { sin, cos, PI } = Math;
export const noise = (i: number) => {
  const s = sin(i * 173.31 + 25.42) * 43758.5453;
  return s - Math.floor(s);
};
export const color = (h: number, s: number, l: number, a = 1) => `hsla(${h},${s}%,${l}%,${a})`;

export function sky({ctx, w, h}: View, stops: string[]) {
  const fill = ctx.createLinearGradient(0, 0, 0, h);
  stops.forEach((s, i) => fill.addColorStop(i / (stops.length - 1), s));
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, w, h);
}

export function glow({ctx}: View, x: number, y: number, rx: number, ry: number, tint: string) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(rx, ry);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, tint);
  g.addColorStop(1, "transparent");
  ctx.fillStyle = g;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

// All depth planes see the same moving light. The reflection below uses
// its exact bearing even while a scene is opening across the previous one.
function bearing({seed, env, t}: View) {
  const side = seed % 2 ? 1 : -1;
  return .5 + side * (.33 - .11 * env.phase + .03 * sin(.17 * t));
}

export function daylight(v: View, paper = false) {
  const {ctx, w, h, env: e, accent} = v;
  const strength = Math.max(e.sunset,e.moon);
  const light = smooth((strength - .14) / .86);
  if (light < .025) return;
  const x = bearing(v) * w;
  const dusk = e.sunset / strength;
  const y = h * mix(.21 + e.memory * .08, e.horizon - .38 + .43 * e.phase, dusk);
  const r = Math.min(w,h) * (.048 + .082 * light + .03 * accent);
  ctx.save();
  ctx.globalAlpha = light;
  if (e.sunset > 0) {
    ctx.globalAlpha = light * dusk;
    const warmth = (1 - e.phase) * e.sunset;
    sky(v, paper ? ["#557aa2", "#e4c7c9", "#fff2d6", "#f5b892", "#5f7187"]
      : ["#0e1338", color(242 + warmth * 58,42,20 + warmth * 11),
         color(329 + warmth * 23,60,32 + warmth * 20),color(373 + warmth * 19,89,62), "#251d43"]);
  }
  ctx.globalAlpha = light;
  glow(v, x, y, w * .38, h * .45, color(32,100,67,.27 + dusk * .45));
  const disk = ctx.createLinearGradient(x, y-r, x, y+r);
  disk.addColorStop(0, "#fff9d9");
  disk.addColorStop(1, color(41 - 30 * dusk,95,90 - 25 * dusk));
  ctx.fillStyle = disk;
  ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * PI); ctx.fill();
  ctx.restore();
}

// A receding wave has a long smooth back and a thin moving crest. The space
// between crests grows towards the viewer. Bass changes height, never phase.
export function surface(v: View, paper: boolean) {
  const {ctx, w, h, env: e, t, music, accent} = v;
  if (e.tide < .025) return;
  const y = h * e.horizon, depth = h - y;
  const x = bearing(v) * w;
  const opacity = smooth(e.tide * 1.72);
  const warm = clamp(e.sunset * (1.2 - e.phase) + e.lamps * .72);
  const tint = 201 + 32 * e.sunset - 29 * e.rain;
  const foam = color(40 - warm * 22,87,84);
  ctx.save();
  ctx.globalAlpha = opacity;
  const lake = ctx.createLinearGradient(0, y, 0, h);
  lake.addColorStop(0, paper ? color(tint,21,69) : color(tint,47,36));
  lake.addColorStop(.18, color(tint,42,paper ? 47 : 21));
  lake.addColorStop(1, "#06102a");
  ctx.fillStyle = lake;
  ctx.fillRect(0,y,w,depth);
  glow(v, x,y,w * .29,depth * 1.4,color(46 - 35 * warm,90,65,.2 + .39 * Math.max(e.sunset,e.moon)));
  const amplitude = h * (.004 + .026 * e.water + .016 * accent) * (.52 + e.open + .14 * music.pulse);
  for (let row = 0; row < 12; row++) {
    const z = (row + .5) / 12, phase = t * .71 + row * 4;
    ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const u = i / 60, a = u * (23 - z * 15);
      const wave = sin(a + phase) + .38 * sin(2.4 * a - phase) + .17 * cos(5 * a - phase * 2);
      ctx.lineTo(u * w, y + z ** 2 * depth + z * amplitude * wave);
    }
    ctx.strokeStyle = color(197 + warm * 165,78,78,.23 + music.pulse * z * .21);
    ctx.lineWidth = Math.max(.65,h * .002 * z); ctx.stroke();
    ctx.lineTo(w,h); ctx.lineTo(0,h);
    ctx.fillStyle = color(tint,56,13,.13 + .13 * z); ctx.fill();
  }
  ctx.fillStyle = foam;
  for (let i = 0; i < 100; i++) {
    const u = noise(i + 31);
    ctx.globalAlpha = opacity * (.36 + .3 * sin(t * 2.2 + i));
    const cx = x + w * ((noise(i) - .5) * (.065 + u * .18) + .015 * sin(i * 4 + t));
    ctx.fillRect(cx, y + u ** 2 * depth, w * (.003 + .042 * u * noise(i+71)), 1 + u * 1.6);
  }
  ctx.restore();
}

// The wires of the street and the hem of the fabric can carry the same
// lights. As the music opens up, the lights lift off at different speeds.
export function lanterns(v: View, suspended: boolean) {
  const {ctx,w,h,t,env:e,seed,music,accent} = v;
  if (e.lamps < .03) return;
  const unit = Math.min(w,h);
  const release = suspended ? smooth(e.open + .48 * e.phase - .32) : 1;
  const sway = .12 * sin(t * .7);
  ctx.save();
  for (let i = 0; i < 18; i++) {
    const depth = (i+1) / 18, k = noise(seed+i);
    const u = 1.24 * ((k + .012 * t * depth) % 1) - .12;
    const rise = (noise(i+5) + t * (.024 + .015 * depth)) % 1;
    const x = w * (u + .035 * sin(t * .28 + i));
    const y = h * mix(.12 + .72 * u * (1-u) + .035 * sin(i), 1.05 - rise * 1.25, release);
    const r = unit * (.005 + depth ** 3 * .048) * (1 + .18 * accent);
    const alpha = smooth((e.lamps - .14) * 1.45) * mix(1,smooth(rise * 7) * smooth((1-rise) * 7), release)
      * (.32 + .68 * smooth(Math.abs(.5 - u) * 4));
    ctx.save();
    ctx.translate(x,y); ctx.rotate(sway + .13 * sin(t+i));
    ctx.globalAlpha = alpha * (1 - release);
    ctx.fillStyle = "#f7b768"; ctx.fillRect(-.55,-h,1.1,h);
    ctx.globalAlpha = alpha;
    glow(v,0,0,r*3.3,r*3.3,color(18,100,53,.55 + .32 * music.pulse));
    const paper = ctx.createLinearGradient(-r,0,r,0);
    paper.addColorStop(0,"#ca2820"); paper.addColorStop(.45,"#ffde82"); paper.addColorStop(1,"#f43516");
    ctx.fillStyle = paper;
    ctx.beginPath(); ctx.ellipse(0,0,r,r*1.15,0,0,2*PI); ctx.fill();
    ctx.strokeStyle = "#9e311c88";
    ctx.lineWidth = Math.max(.5,r * .035);
    for (const j of [-1,1]) {
      ctx.beginPath(); ctx.moveTo(r*j*.26,-r);
      ctx.quadraticCurveTo(r*j*1.05,0,r*j*.26,r); ctx.stroke();
    }
    ctx.fillStyle = "#f6b958";
    for (const j of [-1,1]) ctx.fillRect(-r*.5,j*r-r*.09,r,r*.18);
    ctx.fillRect(-r*.046,r,r*.092,r*.82);
    ctx.restore();
  }
  ctx.restore();
}
