/**
 * Wallpaper Engine image-level blending is the `effectpassthrough` shader:
 * it reads SceneColor and the rendered layer, then calls common_blending.h's
 * ApplyBlending.  This is deliberately separate from Three/WebGL blend
 * factors.  The numeric values below are the official imageblending ABI.
 */
export type SceneImageBlendKind =
  | "darken" | "multiply" | "color-burn" | "subtract" | "minimum"
  | "lighten" | "screen" | "color-dodge" | "add" | "maximum"
  | "overlay" | "soft-light" | "hard-light" | "vivid-light" | "linear-light"
  | "pin-light" | "hard-mix" | "difference" | "exclusion" | "reflect"
  | "glow" | "phoenix" | "average" | "negation" | "hue" | "saturation"
  | "color" | "luminosity" | "tint" | "linear-dodge" | "additive-modulation";

const KIND_BY_MODE: Readonly<Record<number, SceneImageBlendKind>> = {
  1: "darken", 2: "multiply", 3: "color-burn", 4: "subtract", 5: "minimum",
  6: "lighten", 7: "screen", 8: "color-dodge", 9: "add", 10: "maximum",
  11: "overlay", 12: "soft-light", 13: "hard-light", 14: "vivid-light", 15: "linear-light",
  16: "pin-light", 17: "hard-mix", 18: "difference", 19: "exclusion", 20: "subtract",
  21: "reflect", 22: "glow", 23: "phoenix", 24: "average", 25: "negation",
  26: "hue", 27: "saturation", 28: "color", 29: "luminosity", 30: "tint",
  31: "linear-dodge", 32: "additive-modulation",
};

export function sceneImageBlendKind(mode: number | undefined): SceneImageBlendKind | undefined {
  return mode === undefined ? undefined : KIND_BY_MODE[mode];
}

export function isSupportedSceneImageBlendMode(mode: number | undefined) {
  return sceneImageBlendKind(mode) !== undefined;
}

type Color = readonly [number, number, number];
type MutableColor = [number, number, number];

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const mix = (a: number, b: number, amount: number) => a + (b - a) * amount;
const map = (a: Color, fn: (value: number, index: number) => number): MutableColor => [fn(a[0], 0), fn(a[1], 1), fn(a[2], 2)];
const combine = (a: Color, b: Color, fn: (base: number, blend: number) => number): MutableColor => [fn(a[0], b[0]), fn(a[1], b[1]), fn(a[2], b[2])];

function colorDodge(base: number, blend: number) { return blend === 1 ? blend : Math.min(base / (1 - blend), 1); }
function colorBurn(base: number, blend: number) {
  if (blend === 0) return blend;
  const result = Math.max(1 - (1 - base) / blend, 0);
  return Math.abs(result) < 1e-12 ? 0 : result;
}
function softLight(base: number, blend: number) {
  return blend < 0.5
    ? 2 * base * blend + base * base * (1 - 2 * blend)
    : Math.sqrt(Math.max(0, base)) * (2 * blend - 1) + 2 * base * (1 - blend);
}
function overlay(base: number, blend: number) { return base < 0.5 ? 2 * base * blend : 1 - 2 * (1 - base) * (1 - blend); }

function rgbToHsl(color: Color): MutableColor {
  const lo = Math.min(...color), hi = Math.max(...color), delta = hi - lo;
  const light = (hi + lo) / 2;
  if (delta === 0) return [0, 0, light];
  const saturation = light < 0.5 ? delta / (hi + lo) : delta / (2 - hi - lo);
  const dr = ((hi - color[0]) / 6 + delta / 2) / delta;
  const dg = ((hi - color[1]) / 6 + delta / 2) / delta;
  const db = ((hi - color[2]) / 6 + delta / 2) / delta;
  const hue = color[0] === hi ? db - dg : color[1] === hi ? 1 / 3 + dr - db : 2 / 3 + dg - dr;
  return [((hue % 1) + 1) % 1, saturation, light];
}

function hueToRgb(f1: number, f2: number, hue: number) {
  const value = ((hue % 1) + 1) % 1;
  if (6 * value < 1) return f1 + (f2 - f1) * 6 * value;
  if (2 * value < 1) return f2;
  if (3 * value < 2) return f1 + (f2 - f1) * (2 / 3 - value) * 6;
  return f1;
}

function hslToRgb(hsl: Color): MutableColor {
  if (hsl[1] === 0) return [hsl[2], hsl[2], hsl[2]];
  const f2 = hsl[2] < 0.5 ? hsl[2] * (1 + hsl[1]) : hsl[2] + hsl[1] - hsl[2] * hsl[1];
  const f1 = 2 * hsl[2] - f2;
  return [hueToRgb(f1, f2, hsl[0] + 1 / 3), hueToRgb(f1, f2, hsl[0]), hueToRgb(f1, f2, hsl[0] - 1 / 3)];
}

function blendColor(kind: Exclude<SceneImageBlendKind, "linear-dodge" | "additive-modulation">, base: Color, blend: Color): MutableColor {
  switch (kind) {
    case "darken": case "minimum": return combine(base, blend, Math.min);
    case "multiply": return combine(base, blend, (a, b) => a * b);
    case "color-burn": return combine(base, blend, colorBurn);
    case "subtract": return combine(base, blend, (a, b) => Math.max(a + b - 1, 0));
    case "lighten": case "maximum": return combine(base, blend, Math.max);
    case "screen": return combine(base, blend, (a, b) => 1 - (1 - a) * (1 - b));
    case "color-dodge": return combine(base, blend, colorDodge);
    case "add": return combine(base, blend, (a, b) => Math.min(a + b, 1));
    case "overlay": return combine(base, blend, overlay);
    case "soft-light": return combine(base, blend, softLight);
    case "hard-light": return combine(blend, base, overlay);
    case "vivid-light": return combine(base, blend, (a, b) => b < .5 ? colorBurn(a, 2 * b) : colorDodge(a, 2 * (b - .5)));
    case "linear-light": return combine(base, blend, (a, b) => b < .5 ? Math.max(a + 2 * b - 1, 0) : Math.min(a + 2 * (b - .5), 1));
    case "pin-light": return combine(base, blend, (a, b) => b < .5 ? Math.min(a, 2 * b) : Math.max(a, 2 * (b - .5)));
    case "hard-mix": return combine(base, blend, (a, b) => (b < .5 ? colorBurn(a, 2 * b) : colorDodge(a, 2 * (b - .5))) < .5 ? 0 : 1);
    case "difference": return combine(base, blend, (a, b) => Math.abs(a - b));
    case "exclusion": return combine(base, blend, (a, b) => a + b - 2 * a * b);
    case "reflect": return combine(base, blend, (a, b) => b === 1 ? b : Math.min(a * a / (1 - b), 1));
    case "glow": return combine(base, blend, (a, b) => a === 1 ? a : Math.min(b * b / (1 - a), 1));
    case "phoenix": return combine(base, blend, (a, b) => Math.min(a, b) - Math.max(a, b) + 1);
    case "average": return combine(base, blend, (a, b) => (a + b) / 2);
    case "negation": return combine(base, blend, (a, b) => 1 - Math.abs(1 - a - b));
    case "hue": { const a = rgbToHsl(base), b = rgbToHsl(blend); return hslToRgb([b[0], a[1], a[2]]); }
    case "saturation": { const a = rgbToHsl(base), b = rgbToHsl(blend); return hslToRgb([a[0], b[1], a[2]]); }
    case "color": { const a = rgbToHsl(base), b = rgbToHsl(blend); return hslToRgb([b[0], b[1], a[2]]); }
    case "luminosity": { const a = rgbToHsl(base), b = rgbToHsl(blend); return hslToRgb([a[0], a[1], b[2]]); }
    case "tint": { const maximum = Math.max(...base); return map(blend, (value) => maximum * value); }
  }
}

/** CPU mirror of official common_blending.h, used by graph tests/diagnostics. */
export function evaluateSceneImageBlend(kind: SceneImageBlendKind, backdrop: Color, source: Color, opacity = 1): MutableColor {
  const alpha = clamp01(opacity);
  if (kind === "linear-dodge") return combine(backdrop, source, (a, b) => a + b * alpha);
  if (kind === "additive-modulation") return combine(backdrop, source, (a, b) => mix(a, a + a * b, alpha));
  const blended = blendColor(kind, backdrop, source);
  // Official modes 5 and 10 intentionally ignore the supplied opacity.
  if (kind === "minimum" || kind === "maximum") return blended;
  if (alpha === 0) return [backdrop[0], backdrop[1], backdrop[2]];
  if (alpha === 1) return blended;
  return combine(backdrop, blended, (a, b) => mix(a, b, alpha));
}

const encodeSrgbChannel = (value: number) => {
  const linear = Math.max(0, value);
  return linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
};
const decodeSrgbChannel = (value: number) => {
  const encoded = Math.max(0, value);
  return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
};

/** CPU mirror of the SceneColor boundary used by both runtime backends. */
export function evaluateSceneImageBlendInLinearScene(
  kind: SceneImageBlendKind,
  backdropLinear: Color,
  sourceLinear: Color,
  opacity = 1,
): MutableColor {
  const encoded = evaluateSceneImageBlend(
    kind,
    map(backdropLinear, encodeSrgbChannel),
    map(sourceLinear, encodeSrgbChannel),
    opacity,
  );
  return map(encoded, decodeSrgbChannel);
}
