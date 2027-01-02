import { parse, type Expression } from "acorn";

/**
 * Wallpaper Engine shader preprocessing (Stage2 S2-B foundation).
 *
 * Workshop scene packages ship desktop-era GLSL: no `#version`, `attribute` /
 * `varying`, `gl_FragColor`, engine `#include "common.h"` headers that are not
 * inside the package, and HLSL-flavored helpers (`texSample2D`, `CAST4`,
 * `saturate`, `0.0f` suffixes). This module converts that source into
 * WebGL2-compatible GLSL 300 es and extracts the uniform ABI from the
 * trailing `// {...}` JSON metadata that binds uniforms to material
 * properties.
 *
 * The transformer is deliberately lexer-assisted, not a full parser: comments
 * are harvested for metadata, then stripped, and replacements run on token
 * boundaries. Shaders that need semantics beyond this layer are rejected via
 * `diagnostics` and must be isolated by the caller instead of approximated.
 */

export type WpeShaderStage = "vertex" | "fragment";

export type WpeUniformBinding = {
  name: string;
  type: string;
  arraySize?: number;
  /** Material property name from the trailing `// {"material": ...}` metadata. */
  property?: string;
  /** Parsed `default` from the metadata (string form preserved for vectors). */
  defaultValue?: unknown;
  /** Authored scalar editor range, retained for runtime value normalization. */
  range?: [number, number];
  /** Sampler combo name (e.g. opacity-mask `combo: "MASK"`). */
  combo?: string;
  /** Exact combo values required for this uniform to be active. */
  requires?: Record<string, number>;
  /** Texture default path (e.g. `util/noise`) for samplers. */
  textureDefault?: string;
  /** WPE numeric sampler semantic (for example `flowmask`). */
  textureMode?: string;
  hidden?: boolean;
};

export type WpeComboDefinition = {
  name: string;
  defaultValue: number;
  options?: Record<string, number>;
  /** Parent combo values required by this editor-only child control. */
  requires?: Record<string, number>;
};

export type ProcessedWpeShader = {
  stage: WpeShaderStage;
  /** Ready-to-compile GLSL 300 es source. */
  source: string;
  /** Effective `#define` values injected in front of the source. */
  defines: Record<string, number>;
  uniforms: WpeUniformBinding[];
  combos: WpeComboDefinition[];
  diagnostics: string[];
};

export type ProcessWpeShaderOptions = {
  stage: WpeShaderStage;
  /** Authoritative combo values (material/effect pass `combos`). */
  combos?: Record<string, unknown>;
  /** Resolve package-local includes; engine headers are built in. */
  resolveInclude?: (name: string) => string | null;
};

const WPE_COMMON_H = `
#ifndef WPE_COMMON_H
#define WPE_COMMON_H
#define CAST2(v) (vec2(v))
#define CAST3(v) (vec3(v))
#define CAST4(v) (vec4(v))
// Wallpaper Engine uses CAST3X3 to discard translation/perspective terms
// when transforming normals or effect-space directions. GLSL ES exposes the
// same conversion through the mat3 constructor (including mat4 -> mat3).
#define CAST3X3(v) (mat3(v))
#define saturate(v) clamp(v, 0.0, 1.0)
#define lerp mix
#define frac fract
#define atan2 atan
// WPE's renderer uploads transforms for GLSL's column-vector convention.
// Preserve the established NanoMusic ABI: mul(vector, matrix) lowers to
// matrix * vector. The LightingV1 adapter uses the same convention and has a
// non-symmetric CPU witness; do not replace these helpers with a macro.
float mul(float a, float b) { return a * b; }
vec2 mul(vec2 a, float b) { return a * b; }
vec3 mul(vec3 a, float b) { return a * b; }
vec4 mul(vec4 a, float b) { return a * b; }
vec2 mul(float a, vec2 b) { return a * b; }
vec3 mul(float a, vec3 b) { return a * b; }
vec4 mul(float a, vec4 b) { return a * b; }
vec2 mul(vec2 v, mat2 m) { return m * v; }
vec3 mul(vec3 v, mat3 m) { return m * v; }
vec4 mul(vec4 v, mat4 m) { return m * v; }
vec2 mul(mat2 m, vec2 v) { return m * v; }
vec3 mul(mat3 m, vec3 v) { return m * v; }
vec4 mul(mat4 m, vec4 v) { return m * v; }
mat2 mul(mat2 a, mat2 b) { return a * b; }
mat3 mul(mat3 a, mat3 b) { return a * b; }
mat4 mul(mat4 a, mat4 b) { return a * b; }
#define fmod(x, y) ((x) - (y) * trunc((x) / (y)))
// Desktop Wallpaper Engine shaders receive these constants from the engine
// preamble. GLSL ES does not provide them as built-ins.
#define M_PI 3.1415926535897932384626433832795
// Wallpaper Engine's own common.h intentionally names 2*pi M_PI_2.
// Preserve that engine ABI even though the conventional C constant has a
// different meaning.
#define M_PI_2 6.28318530718
vec4 texSample2D(sampler2D source, vec2 uv) { return texture(source, uv); }
vec4 texSample2DLod(sampler2D source, vec2 uv, float lod) { return textureLod(source, uv, lod); }
vec2 rotateVec2(vec2 v, float angle) {
  float s = sin(angle);
  float c = cos(angle);
  return vec2(v.x * c - v.y * s, v.x * s + v.y * c);
}
float greyscale(vec3 color) { return dot(color, vec3(0.299, 0.587, 0.114)); }
float greyscale(mat3 kernel) {
  // Sobel-style usage in edgedetection: overall response of the 3x3 window.
  return kernel[0][0] + kernel[0][1] + kernel[0][2]
       + kernel[1][0] + kernel[1][1] + kernel[1][2]
       + kernel[2][0] + kernel[2][1] + kernel[2][2];
}
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
#endif
`;

const WPE_COMMON_FRAGMENT_H = `
${WPE_COMMON_H}
#ifndef WPE_COMMON_FRAGMENT_H
#define WPE_COMMON_FRAGMENT_H
vec3 DecompressNormal(vec4 compressed) {
  // Wallpaper Engine normal maps are DXT5nm: X lives in alpha, Y in green.
  vec3 normal;
  normal.xy = compressed.ag * 2.0 - 1.0;
  normal.z = sqrt(max(0.0, 1.0 - dot(normal.xy, normal.xy)));
  return normal;
}
#endif
`;

export const WPE_COMMON_BLENDING_H = `
#ifndef WPE_COMMON_BLENDING_H
#define WPE_COMMON_BLENDING_H
// Mirrors Wallpaper Engine's assets/shaders/common_blending.h.  These numbers
// are the imageblending combo ABI, not Three.js blend-mode ids.  Keeping the
// complete table here is important: effect shaders (for example glitter) use
// mode 32, which is additive modulation rather than ordinary source-over.
float wpeColorDodge(float base, float blend) { return blend == 1.0 ? blend : min(base / (1.0 - blend), 1.0); }
float wpeColorBurn(float base, float blend) { return blend == 0.0 ? blend : max(1.0 - (1.0 - base) / blend, 0.0); }
float wpeSoftLight(float base, float blend) { return blend < 0.5 ? 2.0 * base * blend + base * base * (1.0 - 2.0 * blend) : sqrt(base) * (2.0 * blend - 1.0) + 2.0 * base * (1.0 - blend); }
vec3 wpeScreen(vec3 base, vec3 blend) { return 1.0 - (1.0 - base) * (1.0 - blend); }
vec3 wpeOverlay(vec3 base, vec3 blend) { return mix(2.0 * base * blend, 1.0 - 2.0 * (1.0 - base) * (1.0 - blend), step(0.5, base)); }
vec3 wpeColorDodge(vec3 base, vec3 blend) { return vec3(wpeColorDodge(base.r, blend.r), wpeColorDodge(base.g, blend.g), wpeColorDodge(base.b, blend.b)); }
vec3 wpeColorBurn(vec3 base, vec3 blend) { return vec3(wpeColorBurn(base.r, blend.r), wpeColorBurn(base.g, blend.g), wpeColorBurn(base.b, blend.b)); }
vec3 wpeSoftLight(vec3 base, vec3 blend) { return vec3(wpeSoftLight(base.r, blend.r), wpeSoftLight(base.g, blend.g), wpeSoftLight(base.b, blend.b)); }
vec3 wpeHslToRgb(vec3 hsl) {
  float f2 = hsl.z < 0.5 ? hsl.z * (1.0 + hsl.y) : hsl.z + hsl.y - hsl.y * hsl.z;
  float f1 = 2.0 * hsl.z - f2;
  vec3 hue = fract(hsl.x + vec3(1.0 / 3.0, 0.0, -1.0 / 3.0));
  vec3 rgb = mix(vec3(f1), vec3(f2), step(hue, vec3(1.0 / 6.0)) * (6.0 * hue) + step(vec3(1.0 / 6.0), hue) * step(hue, vec3(0.5)));
  rgb = mix(rgb, vec3(f1 + (f2 - f1) * (2.0 / 3.0 - hue) * 6.0), step(vec3(0.5), hue) * step(hue, vec3(2.0 / 3.0)));
  rgb = mix(rgb, vec3(f1), step(vec3(2.0 / 3.0), hue));
  return hsl.y == 0.0 ? vec3(hsl.z) : rgb;
}
vec3 wpeRgbToHsl(vec3 color) {
#ifdef HDR
  color = clamp(color, 0.0, 1.0);
#endif
  float lo = min(min(color.r, color.g), color.b);
  float hi = max(max(color.r, color.g), color.b);
  float delta = hi - lo;
  float light = (hi + lo) * 0.5;
  if (delta == 0.0) return vec3(0.0, 0.0, light);
  float saturation = light < 0.5 ? delta / (hi + lo) : delta / (2.0 - hi - lo);
  float dr = ((hi - color.r) / 6.0 + delta * 0.5) / delta;
  float dg = ((hi - color.g) / 6.0 + delta * 0.5) / delta;
  float db = ((hi - color.b) / 6.0 + delta * 0.5) / delta;
  float hue = color.r == hi ? db - dg : (color.g == hi ? 1.0 / 3.0 + dr - db : 2.0 / 3.0 + dg - dr);
  return vec3(fract(hue), saturation, light);
}
vec3 wpeBlendColor(int mode, vec3 base, vec3 blend) {
  if (mode == 1) return min(base, blend);
  if (mode == 2) return base * blend;
  if (mode == 3) return wpeColorBurn(base, blend);
  if (mode == 4 || mode == 20) return max(base + blend - 1.0, 0.0);
  if (mode == 5) return min(base, blend);
  if (mode == 6) return max(base, blend);
  if (mode == 7) return wpeScreen(base, blend);
  if (mode == 8) return wpeColorDodge(base, blend);
  if (mode == 9) return min(base + blend, 1.0);
  if (mode == 10) return max(base, blend);
  if (mode == 11) return wpeOverlay(base, blend);
  if (mode == 12) return wpeSoftLight(base, blend);
  if (mode == 13) return wpeOverlay(blend, base);
  if (mode == 14) return mix(wpeColorBurn(base, 2.0 * blend), wpeColorDodge(base, 2.0 * (blend - 0.5)), step(0.5, blend));
  if (mode == 15) return mix(max(base + 2.0 * blend - 1.0, 0.0), min(base + 2.0 * (blend - 0.5), 1.0), step(0.5, blend));
  if (mode == 16) return mix(min(base, 2.0 * blend), max(base, 2.0 * (blend - 0.5)), step(0.5, blend));
  if (mode == 17) return step(0.5, mix(wpeColorBurn(base, 2.0 * blend), wpeColorDodge(base, 2.0 * (blend - 0.5)), step(0.5, blend)));
  if (mode == 18) return abs(base - blend);
  if (mode == 19) return base + blend - 2.0 * base * blend;
  if (mode == 21) return min(base * base / max(1.0 - blend, vec3(0.000001)), 1.0);
  if (mode == 22) return min(blend * blend / max(1.0 - base, vec3(0.000001)), 1.0);
  if (mode == 23) return min(base, blend) - max(base, blend) + 1.0;
  if (mode == 24) return (base + blend) * 0.5;
  if (mode == 25) return 1.0 - abs(1.0 - base - blend);
  vec3 baseHsl = wpeRgbToHsl(base);
  vec3 blendHsl = wpeRgbToHsl(blend);
  if (mode == 26) return wpeHslToRgb(vec3(blendHsl.x, baseHsl.yz));
  if (mode == 27) return wpeHslToRgb(vec3(baseHsl.x, blendHsl.y, baseHsl.z));
  if (mode == 28) return wpeHslToRgb(vec3(blendHsl.xy, baseHsl.z));
  if (mode == 29) return wpeHslToRgb(vec3(baseHsl.xy, blendHsl.z));
  if (mode == 30) return vec3(max(max(base.r, base.g), base.b)) * blend;
  return blend;
}
vec3 ApplyBlending(int mode, vec3 base, vec3 blend, float alpha) {
  float opacity = clamp(alpha, 0.0, 1.0);
  if (mode == 31) return base + blend * opacity;
  if (mode == 32) return mix(base, base + base * blend, opacity);
  return mix(base, wpeBlendColor(mode, base, blend), opacity);
}
// Native common_blending.h helper used by colour-grade package shaders. This
// shared shim is part of Wallpaper Engine's engine ABI, not a workshop-effect
// special case.
vec3 ContrastSaturationBrightness(vec3 color, float brt, float sat, float con) {
  const vec3 LumCoeff = vec3(0.2125, 0.7154, 0.0721);
  vec3 brtColor = color * brt;
  vec3 intensity = vec3(dot(brtColor, LumCoeff));
  vec3 satColor = mix(intensity, brtColor, sat);
  return mix(vec3(0.5), satColor, con);
}
// Some package shaders use the original common_blending.h's higher-order
// macro spelling directly rather than its numeric ApplyBlending ABI. Keep the
// macros (instead of effect-name branches) so the blend function token is
// expanded at the authored call site, exactly as it is in Wallpaper Engine.
#define BlendOpacity(base, blend, F, O) mix(base, F(base, blend), O)
#define BlendLinearDodge(base, blend) min(base + blend, CAST3(1.0))
#define BlendSoftLight wpeSoftLight
#define RGBToHSL wpeRgbToHsl
#endif
`;

/**
 * Wallpaper Engine's image-level effectpassthrough operates on display-
 * encoded SceneColor values. NanoMusic keeps graph FBOs in a linear working
 * space, so this shared boundary encodes both inputs for ApplyBlending and
 * decodes its result before returning to the scene accumulator. Keeping one
 * shader for Legacy and Graph prevents the two migration paths from drifting
 * in either blend-mode coverage or colour-space semantics.
 */
export const WPE_SCENE_COLOR_TRANSFER = `
  vec3 wpeSceneEncodeSrgb(vec3 color) {
    color = max(color, vec3(0.0));
    return mix(color * 12.92, 1.055 * pow(color, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
  }
  vec3 wpeSceneDecodeSrgb(vec3 color) {
    color = max(color, vec3(0.0));
    return mix(color / 12.92, pow((color + 0.055) / 1.055, vec3(2.4)), step(0.04045, color));
  }
`;

/** The Workshop grading tool receives a display-space framebuffer and
 * performs its own optional gamma conversion in the LINEAR permutation. */
export function wpeDisplayColorGradingFragment(source: string) {
  // Tiled LUTs authored in display space use encoded RGB both for slice
  // addressing and for the luminance-preserving mix. Leave LUT reads raw.
  const src = /\bvec4\s+src\s*=\s*texSample2D\(g_Texture0,\s*v_TexCoord\.xy\s*\);/;
  const graded = /\bgl_FragColor\s*=\s*vec4\(\s*finalRgb,\s*src\.a\s*\);/;
  if (source.includes("u_PreserveLuma") && source.includes("lutColor") && src.test(source) && graded.test(source)) {
    return WPE_SCENE_COLOR_TRANSFER + source
      .replace(src, sample => sample + "\n  src.rgb = wpeSceneEncodeSrgb(src.rgb);")
      .replace(graded, "gl_FragColor = vec4(wpeSceneDecodeSrgb(finalRgb), src.a);");
  }
  const read = /\bvec4\s+albedo\s*=\s*texSample2D\(g_Texture0,\s*v_TexCoord\.xy\s*\);/;
  const write = /\bgl_FragColor\s*=\s*albedo\s*;/;
  if (!source.includes("u_displayInitGamma") || !source.includes("u_channelMultiplier")
    || !read.test(source) || !write.test(source)) return source;
  return WPE_SCENE_COLOR_TRANSFER + source
    .replace(read, (sample) => sample + "\n  albedo.rgb = wpeSceneEncodeSrgb(albedo.rgb);")
    .replace(write, "gl_FragColor = vec4(wpeSceneDecodeSrgb(albedo.rgb), albedo.a);");
}

/** Converted control points already reflect Y. Rotating the reflected
 * axis by +90 degrees would select the opposite half of the image. */
export function wpeSwingFragment(source: string) {
  const normal = /\bvec2\s+axisOrtho\s*=\s*vec2\(\s*-\s*axis\.y\s*,\s*axis\.x\s*\)\s*;/;
  if (!source.includes("distanceAlongAxis") || !source.includes("distanceOrtho") || !source.includes("g_CenterPos")) return source;
  return source.replace(normal, "vec2 axisOrtho = vec2(axis.y, -axis.x);");
}

/** Foliage and ripple sample the layer and its mask in framebuffer UV.
 * Compute motion in top-origin editor coordinates, then reflect the data
 * texture reads and the resulting displacement back to framebuffer UV.
 * Match both stages together so a custom shader never gets half a fix. */
export function wpeDisplacementSources(vertex: string, fragment: string) {
  const noise = /\bv_TexCoordNoise\.xy\s*=\s*a_TexCoord\.xy\s*\*\s*g_NoiseScale\s*;/;
  const phase = /\bv_Params\.xy\s*=\s*rotateVec2\(\s*a_TexCoord\.xy\s*,\s*g_Direction\s*\)\s*;/;
  const sample = /\btexCoordOffset\s*\+\s*v_TexCoord\.xy\b/;
  if (noise.test(vertex) && phase.test(vertex) && sample.test(fragment) && fragment.includes("v_TexCoordNoise.xy")) {
    return {
      vertex: vertex
        .replace(noise, "v_TexCoordNoise.xy = vec2(a_TexCoord.x, 1.0 - a_TexCoord.y) * g_NoiseScale; v_TexCoordNoise.y = 1.0 - v_TexCoordNoise.y;")
        .replace(phase, "v_Params.xy = rotateVec2(vec2(a_TexCoord.x, 1.0 - a_TexCoord.y), g_Direction);"),
      fragment: fragment.replace(sample, "vec2(texCoordOffset.x, -texCoordOffset.y) + v_TexCoord.xy"),
    };
  }
  const first = /\bvec2\s+coordsRotated\s*=\s*v_TexCoord\.xy\s*;/;
  const second = /\bvec2\s+coordsRotated2\s*=\s*v_TexCoord\.xy\s*\*\s*1\.333\s*;/;
  const scale = /\bv_TexCoordRipple\.yw\s*\*=\s*g_Ratio\s*;/;
  const offset = /\btexCoord\.xy\s*\+=\s*normal\.xy\s*\*\s*g_Strength\b/;
  if (first.test(vertex) && second.test(vertex) && scale.test(vertex) && offset.test(fragment) && fragment.includes("v_TexCoordRipple")) {
    return {
      vertex: vertex
        .replace(first, "vec2 coordsRotated = vec2(v_TexCoord.x, 1.0 - v_TexCoord.y);")
        .replace(second, "vec2 coordsRotated2 = coordsRotated * 1.333;")
        .replace(scale, "$& v_TexCoordRipple.yw = vec2(1.0) - v_TexCoordRipple.yw;"),
      fragment: fragment.replace(offset, "texCoord.xy += vec2(normal.x, -normal.y) * g_Strength"),
    };
  }
  return { vertex, fragment };
}

/** The WaterWaves phase uses the editor's top-origin UV. The perspective
 * branch already supplies that phase via the converted control points.
 * Leave texture and mask reads in framebuffer UV and reflect the offset. */
export function wpeWaterWaveFragment(source: string) {
  const motion = /\bvec2\s+texCoordMotion\s*=\s*texCoord\s*;/;
  const offset = /\bvec2\s+offset\s*=\s*vec2\(\s*v_Direction\.y\s*,\s*-\s*v_Direction\.x\s*\)\s*;/;
  if (!motion.test(source) || !offset.test(source)) return source;
  return source
    .replace(motion, "vec2 texCoordMotion = vec2(texCoord.x, 1.0 - texCoord.y);")
    .replace(offset, "vec2 offset = v_Direction.yx;");
}

/** Wave control points and directions are in editor UVs (downward Y).
 * The source and painted mask samplers already use the framebuffer UVs.
 * Convert only the motion calculation and its resulting displacement. */
export function wpeMultiStageWaveFragment(source: string) {
  const motion = /\bvec2\s+texCoordMotion\s*=\s*v_TexCoord\.xy\s*;/;
  const sample = /\bv_TexCoord\.xy\s*\+\s*texCoordOffset\b/;
  if (!source.includes("calWaveData") || !motion.test(source) || !sample.test(source)) return source;
  return source
    .replace(motion, "vec2 texCoordMotion = vec2(v_TexCoord.x, 1.0 - v_TexCoord.y);")
    .replace(sample, "v_TexCoord.xy + vec2(texCoordOffset.x, -texCoordOffset.y)");
}

/** Pulse mixes both tint endpoints and the original masked pixel in
 * display RGB. Keep coverage, noise and the mask in their original domains. */
export function wpeDisplayPulseFragment(source: string) {
  const read = /\bvec4\s+sample\s*=\s*texSample2D\(\s*g_Texture0\s*,\s*v_TexCoord\.xy\s*\)\s*;/;
  const write = /\bgl_FragColor\s*=\s*vec4\(\s*max\(\s*CAST3\(0\)\s*,\s*albedo\.rgb\s*\)\s*,\s*albedo\.a\s*\)\s*;/;
  if (!read.test(source) || !write.test(source) || !source.includes("g_TintColor1")
    || !source.includes("g_TintColor2") || !source.includes("ApplyBlending")) return source;
  return WPE_SCENE_COLOR_TRANSFER + source
    .replace(read, "$&\n  sample.rgb = wpeSceneEncodeSrgb(sample.rgb);")
    .replace(write, "$&\n  gl_FragColor.rgb = wpeSceneDecodeSrgb(clamp(gl_FragColor.rgb, 0.0, 1.0));");
}

/** These effects blend authored display colors with the previous scene pixel.
 * Only convert the sampled RGB and final RGB, keeping the effect's alpha mode. */
export function wpeDisplayAudioFragment(source: string) {
  if (!/\bg_AudioSpectrum(?:16|32|64)(?:Left|Right)\b/.test(source) || !source.includes("ApplyBlending")) return source;
  const bars = /\bu_BarCount\b/.test(source) && /\bu_BarBounds\b/.test(source) && /\bu_BarColor\b/.test(source);
  const ring = /\bcircleIllumination\b/.test(source) && /\bu_Radius\b/.test(source) && /\bu_Brightness\b/.test(source);
  if (!bars && !ring) return source;
  const read = /\bvec4\s+(scene|albedo)\s*=\s*texSample2D\(\s*g_Texture0\s*,\s*[vp]_TexCoord(?:\.xy)?\s*\)\s*;/;
  const write = /\bgl_FragColor\s*=\s*vec4\(\s*(?:finalColor\s*,\s*alpha|max\(\s*0(?:\.0)?\s*,\s*albedo\.rgb\s*\)\s*,\s*albedo\.a)\s*\)\s*;/;
  if (!read.test(source) || !write.test(source)) return source;
  return WPE_SCENE_COLOR_TRANSFER + source
    .replace(read, "$&\n  $1.rgb = wpeSceneEncodeSrgb($1.rgb);")
    .replace(write, "$&\n  gl_FragColor.rgb = wpeSceneDecodeSrgb(clamp(gl_FragColor.rgb, 0.0, 1.0));");
}

export function wpeDirectSceneOverlayFragment(source: string) {
  return source.replace(/\bvoid\s+main\s*\(/, "void wpeDrawOverlay(") + `
    ${WPE_SCENE_COLOR_TRANSFER}
    void main() {
      wpeDrawOverlay();
      vec4 overlay = gl_FragColor;
      vec4 backdrop = texelFetch(g_Texture0, ivec2(gl_FragCoord.xy), int(0));
      // The native direct pass uses ordinary source-over on display values.
      // Its RGB is already in that domain, while SceneColor is linear.
      gl_FragColor = overlay.a == 0.0 ? backdrop : vec4(
        wpeSceneDecodeSrgb(mix(wpeSceneEncodeSrgb(backdrop.rgb), overlay.rgb, overlay.a)),
        overlay.a + backdrop.a * (1.0 - overlay.a)
      );
    }
  `;
}

export const WPE_SCENE_IMAGE_BLEND_FRAGMENT_SHADER = `
  ${WPE_COMMON_BLENDING_H}
  ${WPE_SCENE_COLOR_TRANSFER}
  varying vec2 vUv;
  uniform sampler2D uSceneColor;
  uniform sampler2D uLayerColor;
  uniform int uBlendMode;
  uniform int uParticleBlend;
  void main() {
    vec4 backdrop = texture2D(uSceneColor, vUv);
    vec4 source = texture2D(uLayerColor, vUv);
    // A particle layer was accumulated against clear black with hardware
    // blending. Its RGB is already alpha-weighted in display space. Do not
    // apply alpha again, or encode the entire scene once per particle.
    if (uParticleBlend != 0) {
      if (source.a <= 0.0 && all(equal(source.rgb, vec3(0.0)))) { gl_FragColor = backdrop; return; }
      float keep = uParticleBlend == 2 ? 1.0 : 1.0 - source.a;
      vec3 rgb = source.rgb + keep * wpeSceneEncodeSrgb(backdrop.rgb);
      gl_FragColor = vec4(wpeSceneDecodeSrgb(rgb), min(1.0, source.a + keep * backdrop.a));
      return;
    }
    // NormalBlending onto the transparent isolation target premultiplies
    // linear RGB. ApplyBlending expects straight display RGB and applies
    // coverage once. Leave the already-composited particle path above alone.
    if (source.a <= 0.0) { gl_FragColor = backdrop; return; }
    vec3 encoded = ApplyBlending(
      uBlendMode,
      wpeSceneEncodeSrgb(backdrop.rgb),
      wpeSceneEncodeSrgb(source.rgb / source.a),
      source.a
    );
    // Mode zero is ordinary source-over for an alpha-modulating filter.
    // The isolated image is already premultiplied by the layer draw.
    if (uBlendMode == 0) {
      gl_FragColor = vec4(wpeSceneDecodeSrgb(encoded), source.a + backdrop.a * (1.0 - source.a));
      return;
    }
    // Exact effectpassthrough alpha ABI: the SceneColor alpha survives and
    // source alpha is ApplyBlending's opacity rather than source-over alpha.
    gl_FragColor = vec4(wpeSceneDecodeSrgb(encoded), backdrop.a);
  }
`;

const WPE_COMMON_BLUR_H = `
${WPE_COMMON_H}
#ifndef WPE_COMMON_BLUR_H
#define WPE_COMMON_BLUR_H
// Binomial kernels. The two-argument entry points are macros so the implicit
// g_Texture0 reference expands at the call site, after the sampler uniform
// has been declared by the including shader.
vec4 wpeBlur3(sampler2D source, vec2 uv, vec2 offsets) {
  vec4 sum = texSample2D(source, uv - offsets);
  sum += texSample2D(source, uv) * 2.0;
  sum += texSample2D(source, uv + offsets);
  return sum * 0.25;
}
vec4 wpeBlur7(sampler2D source, vec2 uv, vec2 offsets) {
  vec4 sum = texSample2D(source, uv - offsets * 3.0);
  sum += texSample2D(source, uv - offsets * 2.0) * 6.0;
  sum += texSample2D(source, uv - offsets) * 15.0;
  sum += texSample2D(source, uv) * 20.0;
  sum += texSample2D(source, uv + offsets) * 15.0;
  sum += texSample2D(source, uv + offsets * 2.0) * 6.0;
  sum += texSample2D(source, uv + offsets * 3.0);
  return sum * 0.015625;
}
vec4 wpeBlur13(sampler2D source, vec2 uv, vec2 offsets) {
  vec4 sum = texSample2D(source, uv - offsets * 6.0);
  sum += texSample2D(source, uv - offsets * 5.0) * 12.0;
  sum += texSample2D(source, uv - offsets * 4.0) * 66.0;
  sum += texSample2D(source, uv - offsets * 3.0) * 220.0;
  sum += texSample2D(source, uv - offsets * 2.0) * 495.0;
  sum += texSample2D(source, uv - offsets) * 792.0;
  sum += texSample2D(source, uv) * 924.0;
  sum += texSample2D(source, uv + offsets) * 792.0;
  sum += texSample2D(source, uv + offsets * 2.0) * 495.0;
  sum += texSample2D(source, uv + offsets * 3.0) * 220.0;
  sum += texSample2D(source, uv + offsets * 4.0) * 66.0;
  sum += texSample2D(source, uv + offsets * 5.0) * 12.0;
  sum += texSample2D(source, uv + offsets * 6.0);
  return sum * 0.000244140625;
}
vec2 wpeBlurRotateVec2(vec2 value, float radians) {
  vec2 cs = vec2(cos(radians), sin(radians));
  return vec2(value.x * cs.x - value.y * cs.y, value.x * cs.y + value.y * cs.x);
}
vec4 wpeBlurRadial13a(sampler2D source, vec2 uv, vec2 center, float amount) {
  vec2 delta = uv - center;
  amount *= 0.025;
  vec2 r1 = wpeBlurRotateVec2(delta, 1.4091998770852122 * amount) - delta;
  vec2 r2 = wpeBlurRotateVec2(delta, 3.2979348079914822 * amount) - delta;
  vec2 r3 = wpeBlurRotateVec2(delta, 5.2062900776825969 * amount) - delta;
  return texSample2D(source, uv) * 0.1976406528809576
    + texSample2D(source, center + r1 + delta) * 0.2959855056006557
    + texSample2D(source, center - r1 + delta) * 0.2959855056006557
    + texSample2D(source, center + r2 + delta) * 0.0935333619980593
    + texSample2D(source, center - r2 + delta) * 0.0935333619980593
    + texSample2D(source, center + r3 + delta) * 0.0116608059608062
    + texSample2D(source, center - r3 + delta) * 0.0116608059608062;
}
vec4 wpeBlurRadial7a(sampler2D source, vec2 uv, vec2 center, float amount) {
  vec2 delta = uv - center;
  amount *= 0.025;
  vec2 r1 = wpeBlurRotateVec2(delta, 2.3515644035337887 * amount) - delta;
  vec2 r2 = wpeBlurRotateVec2(delta, 0.469433779698372 * amount) - delta;
  vec2 r3 = wpeBlurRotateVec2(delta, -1.4091998770852121 * amount) - delta;
  vec2 r4 = wpeBlurRotateVec2(delta, -3.0 * amount) - delta;
  return texSample2D(source, center + r1 + delta) * 0.2028175528299753
    + texSample2D(source, center + r2 + delta) * 0.4044856614512112
    + texSample2D(source, center + r3 + delta) * 0.3213933537319605
    + texSample2D(source, center + r4 + delta) * 0.0713034319868530;
}
vec4 wpeBlurRadial3a(sampler2D source, vec2 uv, vec2 center, float amount) {
  vec2 delta = uv - center;
  vec2 rotated = wpeBlurRotateVec2(delta, amount * 0.025) - delta;
  return texSample2D(source, center + delta) * 0.5
    + texSample2D(source, center + rotated + delta) * 0.25
    + texSample2D(source, center - rotated + delta) * 0.25;
}
#define blur3a(uv, offsets) wpeBlur3(g_Texture0, uv, offsets)
#define blur7a(uv, offsets) wpeBlur7(g_Texture0, uv, offsets)
#define blur13a(uv, offsets) wpeBlur13(g_Texture0, uv, offsets)
#define blurRadial3a(uv, center, amount) wpeBlurRadial3a(g_Texture0, uv, center, amount)
#define blurRadial7a(uv, center, amount) wpeBlurRadial7a(g_Texture0, uv, center, amount)
#define blurRadial13a(uv, center, amount) wpeBlurRadial13a(g_Texture0, uv, center, amount)
#endif
`;

const WPE_COMMON_PERSPECTIVE_H = `
#ifndef WPE_COMMON_PERSPECTIVE_H
#define WPE_COMMON_PERSPECTIVE_H
// Homography mapping the unit square onto the quad (p0..p3) in
// counter-clockwise order starting at the origin corner. GLSL mat3
// construction is COLUMN-major. Wallpaper Engine's common_perspective.h
// assigns m[column][row], then its mul(vec3, mat3) compatibility ABI
// evaluates the matrix against a column vector. Therefore the columns must
// be (a,d,g), (b,e,h), (c,f,1). Supplying the visually tempting row order
// transposes the homography and distorts every non-rectangular quad
// (3351179520 node 98 regression).
mat3 squareToQuad(vec2 p0, vec2 p1, vec2 p2, vec2 p3) {
  float dx1 = p1.x - p2.x;
  float dx2 = p3.x - p2.x;
  float dy1 = p1.y - p2.y;
  float dy2 = p3.y - p2.y;
  float sx = p0.x - p1.x + p2.x - p3.x;
  float sy = p0.y - p1.y + p2.y - p3.y;
  float denominator = dx1 * dy2 - dy1 * dx2;
  float g = denominator == 0.0 ? 0.0 : (sx * dy2 - sy * dx2) / denominator;
  float h = denominator == 0.0 ? 0.0 : (dx1 * sy - dy1 * sx) / denominator;
  float a = p1.x - p0.x + g * p1.x;
  float b = p3.x - p0.x + h * p3.x;
  float c = p0.x;
  float d = p1.y - p0.y + g * p1.y;
  float e = p3.y - p0.y + h * p3.y;
  float f = p0.y;
  return mat3(
    a, d, g,
    b, e, h,
    c, f, 1.0);
}
#endif
`;

const WPE_COMMON_COMPOSITE_H = `
${WPE_COMMON_H}
#ifndef WPE_COMMON_COMPOSITE_H
#define WPE_COMMON_COMPOSITE_H
// WebGL2 has no half-texel center mismatch; the composite offset is identity.
vec2 ApplyCompositeOffset(vec2 uv, vec2 resolution) { return uv; }
// Source-over composite (COMPOSITE=0 "normal"). The under/blend/cutout modes
// of the original header are not yet verified against engine references;
// callers must isolate passes whose COMPOSITE combo selects them.
vec4 ApplyComposite(vec4 base, vec4 blend) {
  return vec4(mix(base.rgb, blend.rgb, blend.a), max(base.a, blend.a));
}
#endif
`;

/** Engine include headers, translated to GLSL 300 es. Keys are include names. */
export const WPE_ENGINE_HEADERS: Record<string, string> = {
  "common.h": WPE_COMMON_H,
  "common_fragment.h": WPE_COMMON_FRAGMENT_H,
  "common_blending.h": WPE_COMMON_BLENDING_H,
  "common_blur.h": WPE_COMMON_BLUR_H,
  "common_perspective.h": WPE_COMMON_PERSPECTIVE_H,
  "common_composite.h": WPE_COMMON_COMPOSITE_H,
};

const MAX_INCLUDE_DEPTH = 8;

const UNIFORM_PATTERN = /^\s*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?(\w+)\s+(\w+)\s*(?:\[\s*(\d+)\s*\])?\s*;\s*(?:\/\/\s*(\{.*\})\s*)?$/;
const COMBO_PATTERN = /\/\/\s*\[COMBO\]\s*(\{.*\})\s*$/;
const INCLUDE_PATTERN = /^(\s*)#include\s*"([^"]+)"/;

function parseJsonComment(text: string | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/** Strip line and block comments while preserving newlines (line numbers). */
export function stripGlslComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "");
}

function expandIncludes(
  source: string,
  resolveInclude: ((name: string) => string | null) | undefined,
  diagnostics: string[],
  depth: number,
  emitted: Set<string>,
): string {
  if (depth > MAX_INCLUDE_DEPTH) {
    diagnostics.push(`Include depth exceeds ${MAX_INCLUDE_DEPTH}; possible cycle.`);
    return source;
  }
  return source.split("\n").map((line) => {
    const match = line.match(INCLUDE_PATTERN);
    if (!match) return line;
    const name = match[2];
    const engine = WPE_ENGINE_HEADERS[name];
    if (engine !== undefined) {
      // Engine headers are include-once; common.h is also injected implicitly.
      if (emitted.has(name)) return "";
      emitted.add(name);
      return engine;
    }
    const resolved = resolveInclude?.(name);
    if (resolved == null) {
      diagnostics.push(`Unresolved include "${name}".`);
      return "";
    }
    return expandIncludes(resolved, resolveInclude, diagnostics, depth + 1, emitted);
  }).join("\n");
}

type PreprocessorRequirement = Record<string, number> | undefined;

function simplePreprocessorRequirement(expression: string): PreprocessorRequirement {
  const source = expression.trim();
  const direct = /^([A-Za-z_]\w*)$/.exec(source);
  if (direct) return { [direct[1]!]: 1 };
  const negated = /^!\s*([A-Za-z_]\w*)$/.exec(source);
  if (negated) return { [negated[1]!]: 0 };
  const left = /^([A-Za-z_]\w*)\s*==\s*(-?\d+)$/.exec(source);
  if (left) return { [left[1]!]: Number(left[2]) };
  const right = /^(-?\d+)\s*==\s*([A-Za-z_]\w*)$/.exec(source);
  if (right) return { [right[2]!]: Number(right[1]) };
  return undefined;
}

function mergePreprocessorRequirements(stack: readonly PreprocessorRequirement[]): PreprocessorRequirement {
  const merged: Record<string, number> = {};
  for (const requirement of stack) {
    if (!requirement) continue;
    for (const [name, value] of Object.entries(requirement)) {
      if (name in merged && merged[name] !== value) return undefined;
      merged[name] = value;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Attach simple surrounding #if requirements to uniforms. Shader metadata
 * often omits this information (for example `#if COPYBG` around a global
 * framebuffer sampler), yet an inactive sampler must never be resolved or
 * preflighted. Complex expressions intentionally remain unspecified: only
 * exact single-combo conditions are inferred.
 */
function harvestUniforms(source: string, diagnostics: string[]): WpeUniformBinding[] {
  const uniforms: WpeUniformBinding[] = [];
  const conditionalStack: { ifRequirement: PreprocessorRequirement; activeRequirement: PreprocessorRequirement }[] = [];
  for (const line of source.split("\n")) {
    const ifMatch = /^\s*#if\s+(.+)$/.exec(line);
    if (ifMatch) {
      const requirement = simplePreprocessorRequirement(ifMatch[1]!);
      conditionalStack.push({ ifRequirement: requirement, activeRequirement: requirement });
      continue;
    }
    if (/^\s*#else\b/.test(line)) {
      const current = conditionalStack.at(-1);
      if (current) {
        const entries = current.ifRequirement ? Object.entries(current.ifRequirement) : [];
        current.activeRequirement = entries.length === 1 ? { [entries[0]![0]]: entries[0]![1] === 0 ? 1 : 0 } : undefined;
      }
      continue;
    }
    const elifMatch = /^\s*#elif\s+(.+)$/.exec(line);
    if (elifMatch) {
      const current = conditionalStack.at(-1);
      if (current) current.activeRequirement = simplePreprocessorRequirement(elifMatch[1]!);
      continue;
    }
    if (/^\s*#endif\b/.test(line)) {
      conditionalStack.pop();
      continue;
    }
    const match = line.match(UNIFORM_PATTERN);
    if (!match) continue;
    const metadata = parseJsonComment(match[4]);
    if (match[4] && !metadata) diagnostics.push(`Uniform ${match[2]} has unparseable metadata comment.`);
    const binding: WpeUniformBinding = {
      name: match[2],
      type: match[1],
      ...(match[3] ? { arraySize: Number(match[3]) } : {}),
    };
    const inferredRequires = mergePreprocessorRequirements(conditionalStack.map((entry) => entry.activeRequirement));
    if (metadata) {
      if (typeof metadata.material === "string") binding.property = metadata.material;
      if ("default" in metadata) binding.defaultValue = metadata.default;
      if (Array.isArray(metadata.range) && metadata.range.length === 2) {
        const minimum = Number(metadata.range[0]);
        const maximum = Number(metadata.range[1]);
        if (Number.isFinite(minimum) && Number.isFinite(maximum) && minimum < maximum) binding.range = [minimum, maximum];
      }
      if (typeof metadata.combo === "string") binding.combo = metadata.combo;
      if (metadata.require && typeof metadata.require === "object" && !Array.isArray(metadata.require)) {
        const requires: Record<string, number> = {};
        for (const [name, value] of Object.entries(metadata.require as Record<string, unknown>)) {
          const number = typeof value === "number" ? value : Number(value);
          if (Number.isFinite(number)) requires[name] = number;
        }
        if (Object.keys(requires).length > 0) binding.requires = requires;
      }
      if (typeof metadata.default === "string" && match[1] === "sampler2D") binding.textureDefault = metadata.default;
      if (typeof metadata.mode === "string" && match[1] === "sampler2D") binding.textureMode = metadata.mode;
      if (metadata.hidden === true) binding.hidden = true;
    }
    if (inferredRequires) {
      const mergedRequires = { ...inferredRequires, ...(binding.requires ?? {}) };
      const hasConflict = Object.entries(inferredRequires).some(([name, value]) => binding.requires?.[name] !== undefined && binding.requires[name] !== value);
      if (!hasConflict) binding.requires = mergedRequires;
    }
    uniforms.push(binding);
  }
  return uniforms;
}

/** Exported combo metadata scan used to unify compile-time combos across
 * shader stages (see prepareWpePrograms). */
export function harvestWpeCombos(source: string): WpeComboDefinition[] {
  const diagnostics: string[] = [];
  return harvestCombos(source, diagnostics);
}

function harvestCombos(source: string, diagnostics: string[]): WpeComboDefinition[] {
  const combos: WpeComboDefinition[] = [];
  const seen = new Set<string>();
  for (const line of source.split("\n")) {
    const match = line.match(COMBO_PATTERN);
    if (!match) continue;
    const metadata = parseJsonComment(match[1]);
    if (!metadata) {
      diagnostics.push("Unparseable [COMBO] metadata comment.");
      continue;
    }
    const name = metadata.combo;
    if (typeof name !== "string" || seen.has(name)) continue;
    seen.add(name);
    const options: Record<string, number> = {};
    if (metadata.options && typeof metadata.options === "object") {
      for (const [key, value] of Object.entries(metadata.options as Record<string, unknown>)) {
        if (typeof value === "number") options[key] = value;
      }
    }
    const requires: Record<string, number> = {};
    if (metadata.require && typeof metadata.require === "object" && !Array.isArray(metadata.require)) {
      for (const [key, value] of Object.entries(metadata.require as Record<string, unknown>)) {
        const number = typeof value === "number" ? value : Number(value);
        if (Number.isFinite(number)) requires[key] = number;
      }
    }
    combos.push({
      name,
      defaultValue: typeof metadata.default === "number" ? metadata.default : 0,
      ...(Object.keys(options).length > 0 ? { options } : {}),
      ...(Object.keys(requires).length > 0 ? { requires } : {}),
    });
  }
  return combos;
}

/**
 * Wallpaper Engine serialises only a changed dependent UI combo on some
 * effects.  Its editor nevertheless enables the parent requirement.  Apply
 * that declarative relation before preprocessing, without overriding an
 * explicitly authored parent value.  This is generic combo metadata handling
 * (not a shader-name special case).
 */
export function resolveWpeComboRequirements(
  definitions: readonly WpeComboDefinition[],
  defaults: Readonly<Record<string, number>>,
  authored: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = { ...defaults, ...authored };
  const activated = new Set(Object.keys(authored));
  let changed = true;
  while (changed) {
    changed = false;
    for (const definition of definitions) {
      if (!activated.has(definition.name) || !definition.requires) continue;
      for (const [parent, expected] of Object.entries(definition.requires)) {
        if (Object.prototype.hasOwnProperty.call(authored, parent)) continue;
        if (resolved[parent] === expected) continue;
        resolved[parent] = expected;
        activated.add(parent);
        changed = true;
      }
    }
  }
  return resolved;
}

function comboValue(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function buildDefines(
  combos: WpeComboDefinition[],
  uniforms: WpeUniformBinding[],
  overrides: Record<string, unknown> | undefined,
  strippedBody: string,
  diagnostics: string[],
): Record<string, number> {
  const defines: Record<string, number> = {};
  for (const combo of combos) defines[combo.name] = combo.defaultValue;
  // Sampler metadata combos (e.g. opacity-mask MASK) default to disabled.
  for (const uniform of uniforms) {
    if (uniform.combo && !(uniform.combo in defines)) defines[uniform.combo] = 0;
  }
  if (overrides) {
    for (const [name, raw] of Object.entries(overrides)) {
      const value = comboValue(raw);
      if (value === undefined) {
        diagnostics.push(`Combo "${name}" has a non-numeric value; default retained.`);
        continue;
      }
      defines[name] = value;
    }
  }
  // Do not redefine macros the shader defines itself (e.g. M_PI_F).
  for (const name of Object.keys(defines)) {
    if (new RegExp(`^\\s*#define\\s+${name}\\b`, "m").test(strippedBody)) delete defines[name];
  }
  const presenceProbes = new Set([
    ...[...strippedBody.matchAll(/^\s*#(?:ifdef|ifndef)\s+([A-Za-z_]\w*)/gm)].map((match) => match[1]),
    ...[...strippedBody.matchAll(/\bdefined\s*(?:\(\s*([A-Za-z_]\w*)\s*\)|([A-Za-z_]\w*))/g)].map((match) => match[1] ?? match[2]),
  ]);
  // GLSL `#if` expressions must not reference unknown macros on strict
  // preprocessors: default every identifier used in #if/#elif (but not the
  // defined-ness probes #ifdef/#ifndef) to 0 unless already defined.
  for (const match of strippedBody.matchAll(/^\s*#(?:if|elif)\s+(.+)$/gm)) {
    for (const identifier of match[1].matchAll(/\b[A-Za-z_]\w*\b/g)) {
      const name = identifier[0];
      if (name === "defined" || name in defines || presenceProbes.has(name)) continue;
      if (new RegExp(`^\\s*#define\\s+${name}\\b`, "m").test(strippedBody)) continue;
      defines[name] = 0;
    }
  }
  return defines;
}

/**
 * GLSL ES has no implicit int-to-float conversion and no bool-to-float cast.
 * Desktop Workshop shaders use both forms freely. Keep this deliberately
 * narrow: only literals passed as the first min/max operand and `float(...)`
 * expressions which actually contain a boolean operator are rewritten.
 */
function rewriteStrictEsExpressions(source: string, injectedDefines: Readonly<Record<string, number>> = {}): string {
  const floatFunctions = new Set([
    "min", "max", "step", "smoothstep", "mix", "lerp", "clamp", "pow", "mod",
    "atan", "atan2", "vec2", "vec3", "vec4", "mat2", "mat3", "mat4",
  ]);
  const rewriteFloatArguments = (input: string) => {
    let output = "";
    let cursor = 0;
    const call = /\b([A-Za-z_]\w*)\s*\(/g;
    for (let match = call.exec(input); match; match = call.exec(input)) {
      const name = match[1];
      const open = match.index + match[0].lastIndexOf("(");
      let depth = 0;
      let close = -1;
      for (let index = open; index < input.length; index += 1) {
        if (input[index] === "(") depth += 1;
        else if (input[index] === ")" && --depth === 0) { close = index; break; }
      }
      if (close < 0) break;
      if (!floatFunctions.has(name)) continue;
      const args: string[] = [];
      let argumentStart = open + 1;
      depth = 0;
      for (let index = argumentStart; index <= close; index += 1) {
        const char = input[index];
        if (char === "(") depth += 1;
        else if (char === ")") depth -= 1;
        if ((char === "," && depth === 0) || index === close) {
          args.push(input.slice(argumentStart, index));
          argumentStart = index + 1;
        }
      }
      output += input.slice(cursor, open + 1);
      // Process nested calls before inspecting literal arguments.  A regex
      // scan sees `mix(...)` before its nested `smoothstep(...)`; without
      // this descent the inner call is skipped when the outer close-paren
      // advances the cursor, leaving e.g. `smoothstep(x, 1, y)` invalid in
      // GLSL ES (all three operands must share the float type).
      output += args.map((argument) => {
        const nested = rewriteFloatArguments(argument);
        return /^\s*(-?\d+)\s*$/.test(nested)
          ? nested.replace(/(-?\d+)/, "$1.0")
          : nested;
      }).join(",");
      output += ")";
      cursor = close + 1;
      call.lastIndex = close + 1;
    }
    return output === "" ? input : `${output}${input.slice(cursor)}`;
  };

  // Iterate because a vec constructor can be nested inside a float builtin.
  let result = rewriteFloatArguments(rewriteFloatArguments(source));

  // The desktop audio ABI historically exposed a spectrum as an array of
  // vec4s, while the WebGL bridge deliberately exposes the same 16/32/64
  // samples as a flat float array.  A few Workshop shaders index the old ABI
  // as `spectrum[i / 4][i % 4]`, even when their source declaration says
  // `float spectrum[64]`.  This is not legal GLSL in either representation;
  // lower the well-defined packed-index idiom to the equivalent flat sample.
  // Keep this spelling-specific to the documented engine ABI, never to an
  // effect name or arbitrary nested array.
  result = result.replace(
    /\b(g_AudioSpectrum(?:16|32|64)(?:Left|Right))\s*\[\s*([A-Za-z_]\w*)\s*\/\s*4(?:\.0)?\s*\]\s*\[\s*\2\s*%\s*4(?:\.0)?\s*\]/g,
    (_whole, spectrum: string, index: string) => `${spectrum}[int(${index})]`,
  );

  // Some desktop packages use WEMath's old `clamp(min, max, value)` order.
  // GLSL ES only accepts `clamp(value, min, max)`. Literal bounds make this
  // conversion unambiguous and preserve ordinary GLSL clamp calls.
  result = result.replace(
    /\bclamp\(\s*(-?(?:\d+\.\d*|\.\d+|\d+))\s*,\s*(-?(?:\d+\.\d*|\.\d+|\d+))\s*,\s*([^()]+(?:\([^()]*\)[^()]*)?)\)/g,
    (_whole, low: string, high: string, value: string) => `clamp(${value.trim()}, ${low}, ${high})`,
  );

  // Track declared numeric values so `xScale - 1` becomes `xScale - 1.0`,
  // without corrupting integer loop counters or array indices. Number tokens
  // must be standalone: the lookarounds exclude identifier-adjacent digits
  // (dx1, g_Texture1Resolution) and array subscripts (v[0]).
  const numericNames = new Set<string>();
  for (const match of result.matchAll(/\b(?:float|vec[234]|mat[234])\s+(\w+)\b/g)) numericNames.add(match[1]);
  const integerNames = new Set<string>();
  for (const match of result.matchAll(/\b(?:const\s+)?(?:int|uint)\s+(\w+)\b/g)) integerNames.add(match[1]);
  const booleanNames = new Set<string>();
  for (const match of result.matchAll(/\bbool\s+(\w+)\b/g)) booleanNames.add(match[1]);
  // Editor properties marked as integer still arrive through WPE's float
  // uniform ABI. Desktop GLSL permits them directly as an integer loop range;
  // ES requires an explicit conversion at both loop boundaries.
  result = result.replace(
    /for\s*\(\s*int\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*;\s*\1\s*([<>]=?)\s*([A-Za-z_]\w*)\s*;/g,
    (whole, index: string, start: string, operator: string, end: string) => {
      if (!numericNames.has(start) && !numericNames.has(end)) return whole;
      const lower = numericNames.has(start) ? `int(floor(${start}))` : start;
      const upper = numericNames.has(end) ? `int(floor(${end}))` : end;
      return `for (int ${index} = ${lower}; ${index} ${operator} ${upper};`;
    },
  );
  // Literal-start loops can compare an int counter with a float uniform too.
  // Promote the counter at comparison, retaining fractional-bound semantics.
  const comparisonFloatNames = new Set([...result.matchAll(/\bfloat\s+(\w+)\b/g)].map(item => item[1]));
  result = result.replace(/(?<![\w.])([A-Za-z_]\w*)\s*([<>]=?)\s*([A-Za-z_]\w*)\b/g,
    (whole, left: string, operator: string, right: string) => {
      if (integerNames.has(left) && comparisonFloatNames.has(right) && !integerNames.has(right)) return `float(${left}) ${operator} ${right}`;
      if (comparisonFloatNames.has(left) && integerNames.has(right) && !integerNames.has(left)) return `${left} ${operator} float(${right})`;
      return whole;
    });
  // Combo values are injected as integer preprocessor defines. They are
  // frequently used as a float scale (for example an audio spectrum's
  // RESOLUTION), while still being required as integers for array sizes and
  // #if expressions.  Cast only at a mixed numeric operation; never rewrite
  // the define itself.
  const integerMacroNames = new Set<string>();
  for (const match of result.matchAll(/^\s*#define\s+(\w+)\s+(-?\d+)\s*$/gm)) integerMacroNames.add(match[1]);
  // Float-valued macros participate in regular arithmetic just like declared
  // float uniforms.  Keep their spelling intact, but use that type knowledge
  // when normalising a neighbouring integer literal (M_PI_F / 10 -> / 10.0).
  // This avoids an invalid mixed scalar expression after macro expansion.
  const floatMacroNames = new Set<string>();
  for (const match of result.matchAll(/^\s*#define\s+(\w+)\s+(-?(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*$/gm)) {
    floatMacroNames.add(match[1]);
  }
  for (const [name, value] of Object.entries(injectedDefines)) {
    if (Number.isInteger(value)) integerMacroNames.add(name);
  }
  // Desktop combo switches and scalar masks can be used as ternary conditions.
  // ES requires bool. Only convert a bare, known numeric condition after an
  // expression boundary; do not alter comparisons, boolean switches or #if.
  result = result.replace(
    /(^|(?<![!=<>])=(?!=)|[(,:;{}?])([ \t]*)([A-Za-z_]\w*)([ \t]*\?)/gm,
    (whole, prefix: string, spacing: string, name: string, suffix: string, offset: number) => {
      const lineStart = result.lastIndexOf("\n", offset - 1) + 1;
      if (result.slice(lineStart, offset).trimStart().startsWith("#")) return whole;
      if (integerMacroNames.has(name) || integerNames.has(name)) return `${prefix}${spacing}(${name} != 0)${suffix}`;
      return comparisonFloatNames.has(name) && !booleanNames.has(name) ? `${prefix}${spacing}bool(${name})${suffix}` : whole;
    },
  );
  // Float/vector compound assignments also need explicit float literals.
  // Type the destination through its declaration, keeping integer counters,
  // integer-vector components and array subscripts unchanged.
  result = result.replace(
    /\b([A-Za-z_]\w*)(\.[xyzwrgba]{1,4})?\s*([+\-*/]=)\s*(-?\d+)(\s*;)/g,
    (whole, name: string, swizzle: string | undefined, operator: string, literal: string, tail: string) =>
      numericNames.has(name) ? `${name}${swizzle ?? ""} ${operator} ${literal}.0${tail}` : whole,
  );
  // A combo define has to stay integral at preprocessor and array-size sites,
  // but desktop GLSL freely promotes it when a decimal operand establishes a
  // float expression. WebGL2 does not: `(QUALITY + 1.0) * 0.6` is rejected
  // unless the combo is cast at the arithmetic use site.
  result = result.replace(
    /\b([A-Za-z_]\w*)\s*([+\-*/])\s*(-?(?:\d+\.\d*|\.\d+)(?:[eE][+\-]?\d+)?)/g,
    (whole, name: string, operator: string, literal: string) => integerMacroNames.has(name)
      ? `float(${name}) ${operator} ${literal}`
      : whole,
  );
  result = result.replace(
    /(-?(?:\d+\.\d*|\.\d+)(?:[eE][+\-]?\d+)?)\s*([+\-*/])\s*\b([A-Za-z_]\w*)\b/g,
    (whole, literal: string, operator: string, name: string) => integerMacroNames.has(name)
      ? `${literal} ${operator} float(${name})`
      : whole,
  );
  // A function call (builtin or declared) is always a float context:
  // `2 * abs(x)` is as invalid in GLSL ES 3.00 as `2 * x`.
  // A swizzle inherits the type of its declared base.  Treating `uv.xy` as
  // an unknown identifier here leaves desktop expressions such as
  // `(uv / 1) - 1` with an invalid integer literal on WebGL2.
  const numericOperand = (value: string, isCall: boolean) => {
    const base = value.split(".")[0]!;
    return isCall || value.includes(".") || numericNames.has(base) || floatMacroNames.has(base);
  };
  result = result.replace(/\b(\w+(?:\.[xyzwrgba]{1,4})?)\s*([+\-*/])\s*((?<![\w.\[\]])-?\d+(?![\w.\[\]]))/g, (whole, left: string, operator: string, right: string) => {
    return numericOperand(left, false) ? `${left} ${operator} ${right}.0` : whole;
  });
  result = result.replace(/(?<![\w.\[\]])(-?\d+)(?![\w.\[\]])\s*([+\-*/])\s*(\w+(?:\.[xyzwrgba]{1,4})?)(\s*\()?/g, (whole, left: string, operator: string, right: string, callParen: string | undefined) => {
    return numericOperand(right, callParen !== undefined) ? `${left}.0 ${operator} ${right}${callParen ?? ""}` : whole;
  });
  // Desktop WPE accepts a float divided by a parenthesised integer macro
  // expression (common in audio sample spacing). ES 3.00 requires the inner
  // expression to be promoted explicitly.
  result = result.replace(
    /\b(\w+(?:\.[xyzwrgba]{1,4})?)\s*([*/])\s*\(\s*(-?\d+)\s*([+\-*/])\s*(\w+)\s*\)/g,
    (whole, left: string, operator: string, literal: string, innerOperator: string, right: string) => (
      numericOperand(left, false) && (integerMacroNames.has(right) || integerNames.has(right))
        ? `${left} ${operator} (${literal}.0 ${innerOperator} float(${right}))`
        : whole
    ),
  );
  // Mixed scalar expressions are common in desktop WPE shaders: a loop
  // counter or a const int is divided by a declared float, or an integer
  // constant participates in a decimal expression.  Only cast an identifier
  // when the opposite side is known numeric; integer-only expressions keep
  // their original type for loop bounds and array indices.
  // Do not start a match on the component of a swizzle.  Without the
  // lookbehind `hsl.y * hsl.z` was seen as a scalar variable named `y`, and
  // the integer coercion repair turned it into the invalid `hsl.float(y)`.
  // A swizzle is already typed by its base vector and must stay intact.
  result = result.replace(/(?<![\w.])(\w+(?:\.[xyzwrgba]{1,4})?)\s*([+\-*/])\s*(\w+(?:\.[xyzwrgba]{1,4})?)/g, (whole, left: string, operator: string, right: string) => {
    const leftBase = left.split(".")[0]!;
    const rightBase = right.split(".")[0]!;
    const leftNumeric = numericNames.has(leftBase) || floatMacroNames.has(leftBase);
    const rightNumeric = numericNames.has(rightBase) || floatMacroNames.has(rightBase);
    if (integerNames.has(left) && rightNumeric) return `float(${left}) ${operator} ${right}`;
    if (leftNumeric && integerNames.has(right)) return `${left} ${operator} float(${right})`;
    if (integerMacroNames.has(left) && rightNumeric) return `float(${left}) ${operator} ${right}`;
    if (leftNumeric && integerMacroNames.has(right)) return `${left} ${operator} float(${right})`;
    return whole;
  });
  result = result.replace(/(?<![\w.])(-?\d+)(?![\w.])\s*([+\-*/])\s*(-?\d+\.\d+(?:[eE][+-]?\d+)?)/g,
    (_whole, left: string, operator: string, right: string) => `${left}.0 ${operator} ${right}`);
  result = result.replace(/(?<![\w.])(-?\d+\.\d+(?:[eE][+\-]?\d+)?)\s*([*/])\s*(-?\d+)(?![\w.])/g,
    (_whole, left: string, operator: string, right: string) => `${left} ${operator} ${right}.0`);
  // Float builtin results are another common chain head.  `frac(x) * 2 - 1`
  // must first become `frac(x) * 2.0`, after which the chain rule below turns
  // the trailing `- 1` into `- 1.0`.
  result = result.replace(/\b(?:float|frac|floor|ceil|abs|sin|cos|sqrt|length)\([^()]*\)\s*([+\-*/])\s*((?<![\w.])-?\d+)(?![\w.])/g,
    (_whole, operator: string, literal: string) => _whole.slice(0, _whole.lastIndexOf(literal)) + `${literal}.0`);
  // Continue a numeric vector/scalar chain after its first literal has been
  // normalised: `pointer * 2 - 1` and `frac(x) * 2 - 1` both need the final
  // literal to be a float as well.
  result = result.replace(/\b(\w+(?:\.[xyzwrgba]{1,4})?)\s*[+\-*/]\s*-?\d+\.\d+\s*([+\-*/])\s*((?<![\w.])-?\d+)(?![\w.])/g,
    (whole, first: string, operator: string, literal: string) => numericNames.has(first.split(".")[0]!)
      ? whole.slice(0, whole.lastIndexOf(literal)) + `${literal}.0`
      : whole);
  result = result.replace(/\b(?:float|frac|floor|ceil|abs|sin|cos|sqrt|length)\([^()]*\)\s*[+\-*/]\s*-?\d+\.\d+\s*([+\-*/])\s*((?<![\w.])-?\d+)(?![\w.])/g,
    (whole, _operator: string, literal: string) => whole.slice(0, whole.lastIndexOf(literal)) + `${literal}.0`);
  // The same chained form often has a parenthesised vector head, e.g.
  // `(uv / 1) - 1`.  The first pass above types the divisor; this pass types
  // the remaining integer literal without changing integer-only maths.
  result = result.replace(/\(\s*(\w+(?:\.[xyzwrgba]{1,4})?)\s*[+\-*/]\s*-?\d+\.\d+\s*\)\s*([+\-*/])\s*((?<![\w.])-?\d+)(?![\w.])/g,
    (whole, first: string, operator: string, literal: string) => numericOperand(first, false)
      ? whole.slice(0, whole.lastIndexOf(literal)) + `${literal}.0`
      : whole);
  // Desktop WPE also permits a sampled vector to participate directly in
  // scalar arithmetic: `texture(...).xyz * 2 - 1`. GLSL ES has no implicit
  // integer broadcast, so normalise both literals without touching sampler
  // indices or integer-only expressions.
  // Include constructors as well as sampled swizzles: both `vec2(a, b) * 5`
  // and `texture(map, uv).xyz * 2 - 1` rely on desktop GLSL's implicit
  // integer-to-vector broadcast.
  const vectorExpression = "(?:\\bvec[234]\\([^()]*\\)|\\b[A-Za-z_]\\w*\\([^()]*\\)\\.[xyzwrgba]{2,4})";
  result = result.replace(new RegExp(`(${vectorExpression})\\s*([+\\-*/])\\s*((?<![\\w.])-?\\d+)(?![\\w.])`, "g"),
    (_whole, vector: string, operator: string, literal: string) => `${vector} ${operator} ${literal}.0`);
  result = result.replace(new RegExp(`(${vectorExpression}\\s*[+\\-*/]\\s*-?\\d+\\.\\d+)\\s*([+\\-*/])\\s*((?<![\\w.])-?\\d+)(?![\\w.])`, "g"),
    (_whole, prefix: string, operator: string, literal: string) => `${prefix} ${operator} ${literal}.0`);
  // Declaration initializers take no operator path: `float mask = 1;` must
  // become `float mask = 1.0;` (GLSL ES 3.00 rejects const-int to float).
  result = result.replace(/\b(float|vec[234]|mat[234])\s+(\w+)\s*=\s*((?<![\w.\[\]])-?\d+)(?![\w.\[\]])(\s*;)/g,
    (_whole, type: string, name: string, literal: string, tail: string) => `${type} ${name} = ${literal}.0${tail}`);
  // A typed vector initializer establishes a float/vector expression context
  // for every scalar literal in that initializer. Desktop GLSL broadcasts
  // these integers (`vec4 blur = (... + 2 * colour) / 16`); GLSL ES does not.
  // Preserve bracketed literals because they are array indices, and leave
  // existing decimal values intact.
  result = result.replace(/\b(vec[234])\s+(\w+)\s*=\s*([^;]+)(;)/g,
    (_whole, type: string, name: string, expression: string, tail: string) => {
      const promoted = expression.replace(/(?<![\w.\[])(-?\d+)(?![\w.\]])/g, (literal, _digits, offset: number) => {
        // A comparison inside a vector initializer still uses its operand type.
        const comparison = /\b([A-Za-z_]\w*)\s*(?:==|!=|<=|>=|<|>)\s*$/.exec(expression.slice(0, offset));
        if (comparison && (integerMacroNames.has(comparison[1]) || integerNames.has(comparison[1]))) return literal;
        return `${literal}.0`;
      });
      return `${type} ${name} = ${promoted}${tail}`;
    });
  // The same desktop implicit conversion is legal on a later assignment as
  // well (`varying float factor; factor = 1;`).  It occurs prominently in
  // parameterised audio-bar vertices, so infer scalar float destinations from
  // the declaration table rather than hard-coding a material.
  result = result.replace(/\b([A-Za-z_]\w*)\s*=\s*((?<![\w.\[\]])-?\d+)(?![\w.\[\]])(\s*;)/g,
    (whole, name: string, literal: string, tail: string) => numericNames.has(name)
      ? `${name} = ${literal}.0${tail}`
      : whole);
  // `const float sampleDrop = sampleCount - 1` is valid in the desktop
  // dialect although sampleCount is an int. Keep the count integer for its
  // loop bound but make the float initializer explicit.
  result = result.replace(/\b((?:const\s+)?float\s+\w+\s*=\s*)(\w+)\s*([+\-*/])\s*((?<![\w.])-?\d+)(?![\w.])(\s*;)/g,
    (whole, prefix: string, left: string, operator: string, literal: string, tail: string) => integerNames.has(left)
      ? `${prefix}float(${left}) ${operator} ${literal}.0${tail}`
      : whole);
  // An array-count macro may also be used as a floating coordinate scale.
  // Preserve its integer spelling at array declarations and #if sites; only
  // cast it in an explicitly float-typed initializer.
  result = result.replace(/\b((?:const\s+)?float\s+\w+\s*=\s*)(\w+)(\s*;)/g,
    (whole, prefix: string, value: string, tail: string) => (integerMacroNames.has(value) || integerNames.has(value))
      ? `${prefix}float(${value})${tail}`
      : whole);
  // ES requires an integral array index. Workshop audio shaders often use a
  // floor-derived float sample coordinate; narrow it only for declared arrays
  // and declared float variables, leaving real integer indices untouched.
  const scalarFloatNames = new Set<string>();
  for (const match of result.matchAll(/\bfloat\s+([A-Za-z_]\w*)\b/g)) scalarFloatNames.add(match[1]);
  const arrayNames = new Set<string>();
  for (const match of result.matchAll(/\b(?:float|vec[234]|int|uint)\s+([A-Za-z_]\w*)\s*\[/g)) arrayNames.add(match[1]);
  result = result.replace(/\b([A-Za-z_]\w*)\s*\[\s*([A-Za-z_]\w*)\s*\]/g,
    (whole, array: string, index: string) => arrayNames.has(array) && scalarFloatNames.has(index)
      ? `${array}[int(${index})]`
      : whole);
  // `step` and `smoothstep` return float in every GLSL version. A number of
  // desktop Workshop shaders declare their binary mask as int and rely on an
  // implicit conversion, which WebGL2 rejects. Keep genuine integer math
  // intact; only lower known float-producing builtins.
  result = result.replace(/\bint\s+([A-Za-z_]\w*)\s*=\s*((?:smooth)?step\s*\([^;]+\))\s*;/g,
    (_whole, name: string, expression: string) => `float ${name} = ${expression};`);
  // Desktop shaders implicitly truncate float-built sample indices. Keep the
  // integral destination/index ABI, making that truncation explicit in ES.
  result = result.replace(/\b(int|uint)\s+([A-Za-z_]\w*)\s*=\s*((?:floor|ceil|clamp)\s*\([^;]+)\s*;/g,
    (_whole, type: string, name: string, expression: string) => `${type} ${name} = ${type}(${expression.trim()});`);
  // An explicit int() in a floating coordinate must retain its truncation,
  // then promote back to float before arithmetic (int(freq) + 0.5).
  result = result.replace(/\b(int|uint)\(([^()]*)\)\s*([+\-*/])\s*(-?(?:\d+\.\d*|\.\d+)(?:[eE][+\-]?\d+)?|[A-Za-z_]\w*)/g,
    (whole, type: string, expression: string, operator: string, right: string) => /^-?(?:\d+\.|\.)/.test(right) || scalarFloatNames.has(right)
      ? `float(${type}(${expression})) ${operator} ${right}` : whole);
  // Likewise, desktop WPE permits multiplying a numeric mask by a boolean.
  // GLSL ES requires an explicit numeric form.
  result = result.replace(/\b([A-Za-z_]\w*)\s*\*=\s*([A-Za-z_]\w*)\s*;/g,
    (whole, left: string, right: string) => booleanNames.has(right)
      ? `${left} *= (${right} ? 1.0 : 0.0);`
      : whole);
  // The same desktop numeric-mask convention is also written inline instead
  // of through a declared bool: `depth *= (depth < limit) * strength`.
  // Preserve the comparison and lower only its numeric use.
  result = result.replace(
    /(\b[A-Za-z_]\w*(?:\.[xyzwrgba]{1,4})?\s*[*/]=\s*)\(\s*([^()]+?\s*(?:==|!=|<=|>=|<|>)\s*[^()]+?)\s*\)/g,
    (_whole, prefix: string, comparison: string) => `${prefix}((${comparison.trim()}) ? 1.0 : 0.0)`,
  );
  let cursor = 0;
  while (cursor < result.length) {
    const start = result.indexOf("float(", cursor);
    if (start < 0) break;
    let depth = 0;
    let end = -1;
    for (let index = start + "float".length; index < result.length; index += 1) {
      const char = result[index];
      if (char === "(") depth += 1;
      else if (char === ")") {
        depth -= 1;
        if (depth === 0) { end = index; break; }
      }
    }
    if (end < 0) break;
    const expression = result.slice(start + "float(".length, end);
    if (/(?:==|!=|<=|>=|&&|\|\||(?<!<)<(?!=)|(?<!>)>(?!=))/.test(expression)) {
      result = `${result.slice(0, start)}((${expression}) ? 1.0 : 0.0)${result.slice(end + 1)}`;
      cursor = start + expression.length + 16;
    } else {
      cursor = end + 1;
    }
  }
  return result;
}

/**
 * Desktop WPE GLSL permits a small set of HLSL-like vector conveniences that
 * GLSL ES rejects: a vec4 can be passed where a vec2 is expected, scalars can
 * initialise a vec2, and a vec2 operation can silently truncate a vec4
 * resolution uniform.  Lower those operations explicitly.  These are syntax
 * and ABI repairs (rather than an effect-name special case), so they benefit all
 * package shaders using the same desktop dialect.
 */
function rewriteDesktopVectorConveniences(source: string, injectedIntegerMacros: ReadonlySet<string> = new Set()): string {
  let result = source;
  // Retain the declared vector widths for the two desktop conveniences below.
  // Workshop's desktop compiler permits both scalar-component assignments from
  // integer literals and narrowing a vector argument at a mix() call; GLSL ES
  // permits neither.  Restricting the rewrites to declared vectors keeps loop
  // counters, integer vectors and array indices untouched.
  const vectorWidths = new Map<string, number>();
  for (const match of result.matchAll(/\bvec([234])\s+([A-Za-z_]\w*)\b/g)) {
    vectorWidths.set(match[2], Number(match[1]));
  }
  const floatNames = new Set<string>();
  const uintNames = new Set<string>();
  const integerMacroNamesForVectorConvenience = new Set<string>();
  for (const match of result.matchAll(/\bfloat\s+([A-Za-z_]\w*)\b/g)) floatNames.add(match[1]);
  for (const match of result.matchAll(/\buint\s+([A-Za-z_]\w*)\b/g)) uintNames.add(match[1]);
  for (const match of result.matchAll(/^[ \t]*#define[ \t]+([A-Za-z_]\w*)[ \t]+-?\d+[ \t]*$/gm)) integerMacroNamesForVectorConvenience.add(match[1]);
  for (const name of injectedIntegerMacros) integerMacroNamesForVectorConvenience.add(name);
  // GLSL ES does not promote integer literals for scalar float equality
  // inside a ternary. Keep macro branches and integer counters untouched.
  result = result.replace(/(?<![\w.])([A-Za-z_]\w*)\s*(==|!=)\s*(-?\d+)(?![\w.])(?=\s*\?)/g,
    (whole, name: string, op: string, literal: string) =>
      floatNames.has(name) && !integerMacroNamesForVectorConvenience.has(name)
        ? `${name} ${op} ${literal}.0` : whole);
  // Desktop declarations may broadcast scalars across several comma-separated
  // vector declarators (`vec2 a = 0.0, b = 0.0, c = expression`). Split only
  // top-level commas so constructors and helper calls retain their arguments.
  result = result.replace(/\bvec([234])\s+([^;]+);/g, (whole, widthText: string, declaration: string) => {
    // A vecN function return type is not a declaration. Without this guard,
    // the regexp can span from `vec2 helper(...) {` to the first scalar local
    // and rewrite `float samples = 24.0` as `vec2(24.0)`.
    if (!declaration.includes("=") || /^[A-Za-z_]\w*\s*\(/.test(declaration) || /[{}]/.test(declaration)) return whole;
    const width = Number(widthText);
    const parts: string[] = [];
    let start = 0;
    let depth = 0;
    for (let index = 0; index <= declaration.length; index += 1) {
      const char = declaration[index];
      if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
      if ((char === "," && depth === 0) || index === declaration.length) {
        const part = declaration.slice(start, index);
        parts.push(part.replace(
          /(=\s*)(-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+\-]?\d+)?)\s*$/,
          (_match, prefix: string, scalar: string) => `${prefix}vec${width}(${scalar})`,
        ));
        start = index + 1;
      }
    }
    return `vec${width} ${parts.join(",")};`;
  });
  result = result.replace(
    /\b([A-Za-z_]\w*)\.([xyzwrgba])\s*=\s*((?<![\w.])-?\d+)(?![\w.])(\s*;)/g,
    (whole, vector: string, component: string, literal: string, tail: string) => vectorWidths.has(vector)
      ? `${vector}.${component} = ${literal}.0${tail}`
      : whole,
  );
  // g_PointerPosition is a vec2 engine ABI value. A few Workshop shaders
  // declare the derived value as float yet subsequently subtract it from UV
  // coordinates; desktop WPE accepts that loose declaration. Preserve the
  // actual vector expression in GLSL ES, independent of the effect package.
  result = result.replace(
    /\bfloat\s+([A-Za-z_]\w*)\s*=\s*([^;]*\bg_PointerPosition(?:\.[xy]{2})?[^;]*);/g,
    (_whole, name: string, expression: string) => `vec2 ${name} = ${expression};`,
  );
  // Narrow a vec4/vec3 argument to the declared vec2/vec3 target of mix().
  // The swizzled-assignment form below handles `albedo.rgb = ...`; this form
  // covers ordinary `vec3 colour = mix(albedo, ...)` declarations.
  result = result.replace(
    /\bvec([23])\s+([A-Za-z_]\w*)\s*=\s*mix\(\s*([A-Za-z_]\w*)(?![\w.]|\s*\.)/g,
    (whole, width: string, _target: string, firstArgument: string) => (vectorWidths.get(firstArgument) ?? 0) > Number(width)
      ? whole.slice(0, whole.lastIndexOf(firstArgument)) + `${firstArgument}.${Number(width) === 2 ? "xy" : "rgb"}`
      : whole,
  );
  // WPE's audio bar shaders calculate a floating frequency, then use it as a
  // discrete spectrum index. Desktop GLSL accepts `%`/assignment coercions;
  // WebGL2 needs a defined floor/mod/uint conversion.
  result = result.replace(
    /\buint\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)\s*%\s*([A-Za-z_]\w*|\d+)\s*;/g,
    (whole, target: string, numerator: string, denominator: string) => floatNames.has(numerator)
      ? `uint ${target} = uint(mod(floor(${numerator}), float(${denominator})));`
      : whole,
  );
  result = result.replace(
    /\(\s*([A-Za-z_]\w*)\s*\+\s*((?<![\w.])-?\d+)\s*\)\s*%\s*([A-Za-z_]\w*|\d+)/g,
    (whole, left: string, literal: string, denominator: string) => uintNames.has(left)
      ? `(${left} + uint(${literal})) % uint(${denominator})`
      : whole,
  );
  // Example from hue_shift: `albedo.rgb = mix(albedo, newAlbedo, mask)`.
  // The desktop dialect narrows the vec4 first argument to the vec3 target;
  // make that target-width selection explicit. This handles every swizzled
  // vec2/vec3 target and is not tied to an effect name or uniform.
  result = result.replace(
    /\b([A-Za-z_]\w*)\.([xyzwrgba]{2,3})\s*=\s*mix\(\s*([A-Za-z_]\w*)(?![\w.]|\s*\.)/g,
    (whole, target: string, swizzle: string, firstArgument: string) => {
      const targetWidth = swizzle.length;
      return (vectorWidths.get(firstArgument) ?? 0) > targetWidth
        ? `${target}.${swizzle} = mix(${firstArgument}.${swizzle}`
        : whole;
    },
  );
  // WPE's common helper accepts a 2D vector. Some package vertices pass their
  // vec4 varying directly and rely on desktop GLSL silently selecting .xy.
  result = result.replace(/\brotateVec2\s*\(\s*([A-Za-z_]\w*)\s*,/g, "rotateVec2($1.xy,");
  // Scalar products commonly initialise a vec2 strength factor. vec2(scalar)
  // is the GLSL ES spelling of the desktop scalar broadcast and remains a
  // no-op when the expression has already become a vector expression.
  result = result.replace(
    /(\bvec2\s+\w+\s*=\s*)(?!vec2\s*\()([A-Za-z_]\w*(?:\.[xyzwrgba]{1,4})?\s*[+\-*/]\s*[A-Za-z_]\w*(?:\.[xyzwrgba]{1,4})?)(\s*;)/g,
    "$1vec2($2)$3",
  );
  // A TextureNResolution ABI value is vec4 (logical width/height followed by
  // physical width/height). Desktop shaders that multiply a vec2 by
  // `scalar / resolution` use its first two components implicitly.
  result = result.replace(
    /(\b\w+\s*\*=\s*)([^;]+?)\s*\/\s*(g_Texture\d+Resolution)(\s*;)/g,
    (_whole, prefix: string, numerator: string, resolution: string, tail: string) => `${prefix}vec2(${numerator.trim()}) / ${resolution}.xy${tail}`,
  );
  result = result.replace(/(\b(?:CAST2|vec2)\([^()]*\)\s*\/\s*g_Texture\d+Resolution)\b(?!\s*\.)/g, "$1.xy");
  result = result.replace(/(\bvec2\(\s*)(\w+)(\s*\/\s*g_Texture\d+Resolution)(\s*\))/g,
    (whole, prefix: string, numerator: string, divisor: string, closing: string) =>
      vectorWidths.get(numerator) === 2 ? `${prefix}${numerator}${divisor}.xy${closing}` : whole);
  // The desktop WPE compiler permits the colour portion of a sampled vec4 to
  // initialise a narrower vector. WebGL GLSL deliberately does not perform
  // that narrowing. Sampling has a fixed vec4 result in both engines, so the
  // destination declaration supplies an unambiguous, shader-agnostic choice
  // of prefix (RGB for vec3, XY for vec2). This is intentionally restricted
  // to declarations: assignments without a declared destination can carry a
  // semantic alpha use and must remain untouched.
  result = result.replace(
    /\bvec([23])\s+([A-Za-z_]\w*)\s*=\s*(texSample2D\s*\([^;]+?\))(\s*;)/g,
    (_whole, width: string, _target: string, sample: string, tail: string) => `vec${width} ${_target} = ${sample}.${Number(width) === 3 ? "rgb" : "xy"}${tail}`,
  );
  // The same desktop narrowing is frequently used for opacity masks.  A
  // sampler has a fixed vec4 result in WebGL, whereas the authored desktop
  // source may assign it directly to a float.  Mask semantics in WPE are the
  // red channel, so make that selection explicit rather than allowing a
  // failed shader (or guessing from the effect name).
  result = result.replace(
    /\bfloat\s+([A-Za-z_]\w*)\s*=\s*(texSample2D\s*\([^;]+?\))(\s*;)/g,
    (_whole, target: string, sample: string, tail: string) => `float ${target} = ${sample}.r${tail}`,
  );
  // A desktop vec4 constructor is also commonly assigned to an RGB/UV
  // destination (for example `vec3 colour = vec4(r, g, b, a)`).  The target
  // declaration makes this narrowing unambiguous just like a sampled vec4.
  result = result.replace(
    /\bvec([23])\s+([A-Za-z_]\w*)\s*=\s*(vec([234])\s*\([^;]+\))(\s*;)/g,
    (whole, width: string, _target: string, constructor: string, sourceWidth: string, tail: string) => Number(sourceWidth) > Number(width)
      ? `vec${width} ${_target} = ${constructor}.${Number(width) === 3 ? "rgb" : "xy"}${tail}`
      : whole,
  );
  // texSample2D/texSample2DLod's second argument has a fixed vec2 ABI. Desktop WPE lets a
  // wider named temporary occur anywhere inside that coordinate expression,
  // e.g. `u_Offset * timer + pointer`; WebGL2 does not. Parse the call's
  // top-level comma instead of relying on a brittle one-token regexp, then
  // trim only declared vec3/vec4 names in the coordinate argument. Existing
  // swizzles remain untouched and sampler expressions are never inspected.
  const rewriteTextureCoordinates = (input: string): string => {
    let output = "";
    let cursor = 0;
    const call = /\btexSample2D(?:Lod)?\s*\(/g;
    for (let match = call.exec(input); match; match = call.exec(input)) {
      const lodCall = match[0].includes("Lod");
      const open = match.index + match[0].lastIndexOf("(");
      let depth = 0;
      const commas: number[] = [];
      let close = -1;
      for (let index = open + 1; index < input.length; index += 1) {
        const char = input[index];
        if (char === "(") depth += 1;
        else if (char === ")") {
          if (depth === 0) { close = index; break; }
          depth -= 1;
        } else if (char === "," && depth === 0) commas.push(index);
      }
      if (commas.length < (lodCall ? 2 : 1) || close < 0) continue;
      const coordinateStart = commas[0]! + 1;
      const coordinateEnd = lodCall ? commas[1]! : close;
      const coordinate = input.slice(coordinateStart, coordinateEnd).replace(
        /(?<![\w.])([A-Za-z_]\w*)(?![\w.])/g,
        (whole, name: string) => (vectorWidths.get(name) ?? 0) > 2 ? `${name}.xy` : whole,
      );
      let tail = input.slice(coordinateEnd, close);
      // Desktop GLSL accepts an integer zero for the float LOD argument;
      // WebGL2 requires the overload to match exactly.
      if (lodCall) tail = tail.replace(/^(\s*,\s*)([+-]?\d+)(\s*)$/, "$1$2.0$3");
      output += input.slice(cursor, coordinateStart) + coordinate + tail;
      cursor = close;
      call.lastIndex = close + 1;
    }
    return output === "" ? input : `${output}${input.slice(cursor)}`;
  };
  result = rewriteTextureCoordinates(result);
  // texSample2D has a fixed vec2 coordinate ABI. Desktop shaders frequently
  // hand it a time-carrying vec3/vec4 varying and rely on an implicit .xy;
  // make that lossless prefix explicit for a simple named coordinate.
  result = result.replace(
    /(texSample2D\s*\(\s*[^,]+,\s*)([A-Za-z_]\w*)(\s*\))/g,
    (whole, prefix: string, coordinate: string, suffix: string) => (vectorWidths.get(coordinate) ?? 0) > 2
      ? `${prefix}${coordinate}.xy${suffix}`
      : whole,
  );
  // The same desktop narrowing appears at the head of compound declaration
  // expressions, for example `vec2 cursor = transformedCursor * scale`.
  // The declared target is authoritative; only a known wider named source is
  // trimmed, leaving explicit swizzles and equal-width expressions alone.
  result = result.replace(
    /\bvec([23])\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)(?=\s*[+\-*/])/g,
    (whole, width: string, _target: string, sourceName: string) => (vectorWidths.get(sourceName) ?? 0) > Number(width)
      ? whole.slice(0, whole.lastIndexOf(sourceName)) + `${sourceName}.${Number(width) === 2 ? "xy" : "rgb"}`
      : whole,
  );
  // A bare scalar initializer is another desktop-only broadcast.  Unlike the
  // expression form above, this has no operator to trigger that rule.  The
  // declaration gives us the target width, and the recorded float type makes
  // the conversion unambiguous (`vec3 colour = opacity`).
  result = result.replace(
    /\bvec([234])\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)(\s*;)/g,
    (whole, width: string, _target: string, sourceName: string, tail: string) => floatNames.has(sourceName)
      ? `vec${width} ${_target} = vec${width}(${sourceName})${tail}`
      : whole,
  );
  // Desktop WPE also silently narrows a named vector on a plain assignment
  // (`v_NoiseCoord = v_TexCoord`).  This differs from the sample case above:
  // both operands are declared variables, so selecting the destination-width
  // prefix is deterministic and preserves the authored coordinate origin.
  result = result.replace(
    /\b([A-Za-z_]\w*)\s*=\s*([A-Za-z_]\w*)(\s*;)/g,
    (whole, target: string, sourceName: string, tail: string) => {
      const targetWidth = vectorWidths.get(target) ?? 0;
      const sourceWidth = vectorWidths.get(sourceName) ?? 0;
      if (targetWidth > 1 && sourceWidth > targetWidth) {
        return `${target} = ${sourceName}.${targetWidth === 2 ? "xy" : "rgb"}${tail}`;
      }
      return whole;
    },
  );
  // Desktop GLSL permits `vecN += scalar` as a component-wise broadcast.
  // WebGL2 requires the constructor explicitly.  Resolve names in each
  // function scope: overloaded helpers frequently reuse a parameter name
  // (for example `float TnSin(float angle)` and `vec4 TnSin(vec4 angle)`).
  // A global name map would incorrectly turn the scalar overload into
  // `angle += vec4(...)`.
  const rewriteScopedVectorBroadcasts = (input: string): string => {
    const functionHeader = /\b(?:void|float|int|uint|bool|vec[234]|mat[234])\s+[A-Za-z_]\w*\s*\(([^)]*)\)\s*\{/g;
    let output = "";
    let cursor = 0;
    for (let match = functionHeader.exec(input); match; match = functionHeader.exec(input)) {
      const open = match.index + match[0].length - 1;
      let depth = 1;
      let close = -1;
      for (let index = open + 1; index < input.length; index += 1) {
        if (input[index] === "{") depth += 1;
        else if (input[index] === "}" && --depth === 0) { close = index; break; }
      }
      if (close < 0) break;
      const parameters = match[1] ?? "";
      const body = input.slice(open + 1, close);
      const scopedWidths = new Map<string, number>();
      const scalarNames = new Set<string>();
      const collect = (text: string) => {
        for (const declaration of text.matchAll(/\bvec([234])\s+([A-Za-z_]\w*)\b/g)) scopedWidths.set(declaration[2], Number(declaration[1]));
        for (const declaration of text.matchAll(/\b(?:float|int|uint|bool)\s+([A-Za-z_]\w*)\b/g)) scalarNames.add(declaration[1]);
      };
      collect(parameters);
      collect(body);
      const rewritten = body.replace(/\b([A-Za-z_]\w*)\s*([+\-])=\s*([^;]+)(;)/g,
        (whole, target: string, operator: string, expression: string, tail: string) => {
          // Interface variables can be shadowed by the fragment-input repair
          // before this pass runs.  Fall back to the shader declaration map
          // when the local body has no declaration, while `scalarNames`
          // remains authoritative for an overload-local scalar parameter.
          const width = scopedWidths.get(target) ?? vectorWidths.get(target) ?? 0;
          if (width < 2 || scalarNames.has(target) || /\bvec[234]\s*\(/.test(expression)) return whole;
          // A comma-separated list of assignments is not a scalar RHS.
          if (/,\s*[A-Za-z_]\w*(?:\.\w+)?\s*[-+*/]?=(?!=)/.test(expression)) return whole;
          for (const name of scopedWidths.keys()) {
            if (new RegExp(`\\b${name}\\b`).test(expression)) return whole;
          }
          return `${target} ${operator}= vec${width}(${expression.trim()})${tail}`;
        });
      output += input.slice(cursor, open + 1) + rewritten;
      cursor = close;
      functionHeader.lastIndex = close + 1;
    }
    return output === "" ? input : `${output}${input.slice(cursor)}`;
  };
  result = rewriteScopedVectorBroadcasts(result);
  // A swizzle target carries its width in the syntax itself. Desktop WPE
  // broadcasts a scalar divisor/multiplier for compound assignments, while
  // GLSL ES requires an explicit matching vector (`albedo.rgb /= scalar`).
  result = result.replace(
    /\b([A-Za-z_]\w*)\.([xyzwrgba]{2,4})\s*([*/])=\s*([^;]+)(;)/g,
    (whole, target: string, swizzle: string, operator: string, expression: string, tail: string) => {
      if (/\bvec[234]\s*\(/.test(expression)) return whole;
      const promoted = expression.replace(/(?<!float\()\b([A-Za-z_]\w*)\b/g, (name) => integerMacroNamesForVectorConvenience.has(name) ? `float(${name})` : name);
      return `${target}.${swizzle} ${operator}= vec${swizzle.length}(${promoted.trim()})${tail}`;
    },
  );
  // Likewise, a few Workshop shaders use a time-carrying vec3/vec4 varying
  // in a 2D distance expression (`length(abs(v - CAST2(offset)))`). The
  // smaller operand makes the intended screen-space prefix explicit. Do not
  // touch matching-width expressions or arbitrary constructors: this only
  // lowers a known, lossless width mismatch where the wider name was declared
  // in the shader and the other side is explicitly vec2-shaped.
  result = result.replace(
    /\b([A-Za-z_]\w*)\s*([+\-*/])\s*(CAST2\s*\([^()]*\)|vec2\s*\([^()]*\))/g,
    (whole, left: string, operator: string, right: string) => (vectorWidths.get(left) ?? 0) > 2
      ? `${left}.xy ${operator} ${right}`
      : whole,
  );
  // `dot` establishes the vector width of both operands. Desktop shaders
  // often write a scalar broadcast and a vec4 source inside a vec3 luminance
  // expression; GLSL ES requires both choices to be explicit. This recognises
  // the common `dot(1.0 - pow(colour * factor, exponent), vec3(...))` form
  // without relying on an effect name or uniform spelling.
  result = result.replace(
    /dot\(\s*(-?\d+(?:\.\d+)?)\s*([+\-])\s*pow\(\s*([A-Za-z_]\w*)\s*([+\-*/])\s*([^,()]+)\s*,\s*([^()]+)\)\s*,\s*vec3\s*\(/g,
    (whole, literal: string, operator: string, colour: string, innerOperator: string, factor: string, exponent: string) => (vectorWidths.get(colour) ?? 0) > 3
      ? `dot(vec3(${literal}) ${operator} pow(${colour}.rgb ${innerOperator} ${factor}, vec3(${exponent.trim()})), vec3(`
      : whole,
  );
  // Desktop GLSL broadcasts a scalar exponent over a vector base. WebGL2
  // exposes only matching pow overloads, so lower pow(vecN, scalar) with a
  // vector constructor. The balanced-call parser keeps this syntax-driven and
  // works for package helpers as well as direct colour calculations.
  const vectorWidthOfExpression = (expression: string, widths = vectorWidths): number => {
    const value = expression.trim();
    const swizzle = /^([A-Za-z_]\w*)\.([xyzwrgba]{1,4})$/.exec(value);
    if (swizzle) return swizzle[2].length;
    const direct = widths.get(value);
    if (direct !== undefined) return direct;
    const unary = /^(?:abs|normalize|clamp|saturate)\s*\(\s*([A-Za-z_]\w*(?:\.[xyzwrgba]{1,4})?)\s*\)$/.exec(value);
    if (unary) return vectorWidthOfExpression(unary[1], widths);
    const constructor = /^vec([234])\s*\(/.exec(value);
    return constructor ? Number(constructor[1]) : 0;
  };
  const containsVectorExpression = (expression: string, widths = vectorWidths): boolean => {
    for (const [name, width] of widths) {
      if (width > 1 && new RegExp(`\\b${name}(?:\\.[xyzwrgba]{2,4})?\\b`).test(expression)) return true;
    }
    return /\bvec[234]\s*\(/.test(expression);
  };
  // A shader may reuse a local name in separate functions (for example a
  // `vec4 col` helper return and a later `vec3 col` in main).  Desktop GLSL
  // resolves that lexically; a file-wide declaration map would select the
  // later declaration and produce an invalid WebGL overload.  Collect the
  // enclosing function's declarations before performing type-driven repairs.
  const vectorWidthsAt = (input: string, position: number): Map<string, number> => {
    const functionHeader = /\b(?:void|float|int|uint|bool|vec[234]|mat[234])\s+[A-Za-z_]\w*\s*\(([^)]*)\)\s*\{/g;
    for (let match = functionHeader.exec(input); match; match = functionHeader.exec(input)) {
      const open = match.index + match[0].length - 1;
      let depth = 1;
      let close = -1;
      for (let index = open + 1; index < input.length; index += 1) {
        if (input[index] === "{") depth += 1;
        else if (input[index] === "}" && --depth === 0) { close = index; break; }
      }
      if (close < 0) break;
      if (position > open && position < close) {
        const scoped = new Map(vectorWidths);
        const declarations = `${match[1] ?? ""}\n${input.slice(open + 1, close)}`;
        for (const declaration of declarations.matchAll(/\bvec([234])\s+([A-Za-z_]\w*)\b/g)) {
          scoped.set(declaration[2], Number(declaration[1]));
        }
        // Names are legal to reuse across desktop GLSL functions.  A global
        // vector map alone can therefore misclassify scalar helper parameters
        // such as BlendTransparency(float base, float blend, float opacity)
        // when another function uses a vec3 with the same name.  Scalar
        // declarations inside the enclosing function are authoritative.
        for (const declaration of declarations.matchAll(/\b(?:float|int|uint|bool)\s+([A-Za-z_]\w*)\b/g)) {
          scoped.delete(declaration[1]);
        }
        return scoped;
      }
      functionHeader.lastIndex = close + 1;
    }
    return vectorWidths;
  };
  const narrowVectorExpression = (expression: string, width: number, widths: Map<string, number>): string | undefined => {
    const direct = /^([A-Za-z_]\w*)(?:\.([xyzwrgba]{1,4}))?$/.exec(expression.trim());
    if (!direct) return undefined;
    const actualWidth = direct[2]?.length ?? widths.get(direct[1]) ?? 0;
    if (actualWidth <= width || width < 2) return undefined;
    return `${direct[1]}.${width === 2 ? "xy" : width === 3 ? "rgb" : "xyzw"}`;
  };
  // HLSL broadcasts scalar assignment results and truncates a wider RHS to
  // the destination prefix. Restrict lowering to expressions whose type is
  // established by declarations/builtin signatures; unknown helpers remain
  // the compiler's responsibility.
  const scalarExpression = (expression: string, widths: Map<string, number>): boolean => {
    const scalarBuiltins = new Set(["abs", "sin", "cos", "tan", "pow", "sqrt", "saturate", "clamp", "min", "max", "fmod", "mod", "float", "fract", "floor", "ceil", "exp", "log"]);
    const floats = new Set([...result.matchAll(/\bfloat\s+([A-Za-z_]\w*)\b/g)].map((item) => item[1]));
    for (const token of expression.matchAll(/\b([A-Za-z_]\w*)(?:\.([xyzwrgba]{1,4}))?/g)) {
      if (token[2]) { if (token[2].length !== 1 || !widths.has(token[1])) return false; }
      else if (widths.has(token[1]) || (!floats.has(token[1]) && !scalarBuiltins.has(token[1]) && !/^M_PI/.test(token[1]))) return false;
    }
    return !/[\[\]?:]/.test(expression);
  };
  result = result.replace(/(?<![\w.])\b([A-Za-z_]\w*)\s*=\s*([^;{}]+);/g,
    (whole, target: string, expression: string, position: number) => {
      const widths = vectorWidthsAt(result, position);
      const width = widths.get(target);
      return width && scalarExpression(expression, widths) && !/^vec[234]\s*\(/.test(expression.trim())
        ? `${target} = vec${width}(${expression.trim()});` : whole;
    });
  // step returns the width of its second argument. Desktop conversion of
  // that result to float selects component zero, independent of mask role.
  result = result.replace(/\bfloat\s+([A-Za-z_]\w*)\s*=\s*(step\s*\(\s*[^,()]+,\s*([A-Za-z_]\w*)\s*\))\s*;/g,
    (whole, target: string, expression: string, value: string, position: number) => vectorWidthsAt(result, position).has(value)
      ? `float ${target} = (${expression}).x;` : whole);
  const rewriteVectorPowCalls = (input: string): string => {
    let output = "";
    let cursor = 0;
    const call = /\bpow\s*\(/g;
    for (let match = call.exec(input); match; match = call.exec(input)) {
      const open = match.index + match[0].lastIndexOf("(");
      let depth = 1;
      let close = -1;
      for (let index = open + 1; index < input.length; index += 1) {
        if (input[index] === "(") depth += 1;
        else if (input[index] === ")" && --depth === 0) { close = index; break; }
      }
      if (close < 0) break;
      const arguments_ = splitTopLevelArguments(input.slice(open + 1, close));
      const width = arguments_.length === 2 ? vectorWidthOfExpression(arguments_[0]) : 0;
      const exponent = arguments_[1]?.trim() ?? "";
      if (width > 1 && exponent !== "" && vectorWidthOfExpression(exponent) !== width && !containsVectorExpression(exponent)) {
        output += input.slice(cursor, open + 1) + `${arguments_[0]}, vec${width}(${arguments_[1]})` + ")";
        cursor = close + 1;
      } else if (arguments_.length === 2 && scalarExpression(arguments_[0], vectorWidthsAt(input, match.index))
        && /^[\w.\s+*/-]+$/.test(exponent)) {
        const scopedWidths = vectorWidthsAt(input, match.index);
        const exponentWidths = [...exponent.matchAll(/\b([A-Za-z_]\w*)(?:\.([xyzwrgba]{1,4}))?/g)]
          .map(token => token[2]?.length ?? scopedWidths.get(token[1]) ?? 0).filter(w => w > 1);
        if (exponentWidths.length && new Set(exponentWidths).size === 1) {
          output += input.slice(cursor, open + 1) + `vec${exponentWidths[0]}(${arguments_[0]}), ${arguments_[1]})`;
          cursor = close + 1;
        }
      }
      call.lastIndex = close + 1;
    }
    return output === "" ? input : `${output}${input.slice(cursor)}`;
  };
  result = rewriteVectorPowCalls(result);
  // Desktop WPE accepts a scalar as a broadcast argument to mix/min/max even
  // when the other arguments are vectors. WebGL2 exposes only equal-width
  // overloads on several drivers (notably for `mix(vec4, vec4, float)`), so
  // make the broadcast explicit from the declared vector operands. This is
  // syntax/type driven rather than tied to a material name: it covers colour
  // selectors, clamp helpers and post-process passes alike.
  const rewriteVectorBuiltinScalarBroadcasts = (input: string): string => {
    let output = "";
    let cursor = 0;
    const call = /\b(mix|min|max)\s*\(/g;
    for (let match = call.exec(input); match; match = call.exec(input)) {
      const open = match.index + match[0].lastIndexOf("(");
      let depth = 1;
      let close = -1;
      for (let index = open + 1; index < input.length; index += 1) {
        if (input[index] === "(") depth += 1;
        else if (input[index] === ")" && --depth === 0) { close = index; break; }
      }
      if (close < 0) break;
      const arguments_ = splitTopLevelArguments(input.slice(open + 1, close));
      const scopedWidths = vectorWidthsAt(input, match.index);
      let widths = arguments_.map((argument) => vectorWidthOfExpression(argument, scopedWidths));
      let changed = false;
      if (match[1] === "mix" && arguments_.length === 3) {
        // Desktop mix broadcasts a scalar first endpoint to match a vector
        // second endpoint, including a colour multiplied by a scalar gain.
        if ((widths[0] ?? 0) <= 1) {
          const endpoint = /^([A-Za-z_]\w*(?:\.[xyzwrgba]{1,4})?)(?:\s*\*\s*([\w.()+*/\s-]+))?$/.exec(arguments_[1].trim());
          const width = endpoint ? vectorWidthOfExpression(endpoint[1], scopedWidths) : 0;
          if (width > 1 && scalarExpression(arguments_[0], scopedWidths)
            && (!endpoint?.[2] || scalarExpression(endpoint[2], scopedWidths))) {
            arguments_[0] = `vec${width}(${arguments_[0]})`;
            widths[0] = width;
            changed = true;
          }
        }
        // WPE's permissive desktop compiler selects the first colour operand's
        // width when it mixes RGB with RGBA. Preserve the shared colour
        // channels explicitly; the surrounding vec4 constructor (when
        // present) retains/sets alpha in the authored code.
        const width = widths[0] ?? 0;
        if (width > 1 && (widths[1] ?? 0) > width) {
          const narrowed = narrowVectorExpression(arguments_[1] ?? "", width, scopedWidths);
          if (narrowed) {
            arguments_[1] = narrowed;
            widths = arguments_.map((argument) => vectorWidthOfExpression(argument, scopedWidths));
            changed = true;
          }
        }
        if (width > 1 && (widths[2] ?? 0) === 0 && !containsVectorExpression(arguments_[2] ?? "", scopedWidths)) {
          arguments_[2] = `vec${width}(${arguments_[2]!.trim()})`;
          changed = true;
        }
      } else if ((match[1] === "min" || match[1] === "max") && arguments_.length === 2) {
        const vectorIndex = (widths[0] ?? 0) > 1 ? 0 : (widths[1] ?? 0) > 1 ? 1 : -1;
        const scalarIndex = vectorIndex === 0 ? 1 : vectorIndex === 1 ? 0 : -1;
        const width = vectorIndex >= 0 ? widths[vectorIndex]! : 0;
        if (width > 1 && scalarIndex >= 0 && (widths[scalarIndex] ?? 0) === 0 && !containsVectorExpression(arguments_[scalarIndex] ?? "", scopedWidths)) {
          arguments_[scalarIndex] = `vec${width}(${arguments_[scalarIndex]!.trim()})`;
          changed = true;
        }
      }
      if (changed) {
        output += input.slice(cursor, open + 1) + arguments_.join(", ") + ")";
        cursor = close + 1;
      }
      call.lastIndex = close + 1;
    }
    return output === "" ? input : `${output}${input.slice(cursor)}`;
  };
  result = rewriteVectorBuiltinScalarBroadcasts(result);
  // WPE also permits a wider local colour temporary to be returned from a
  // narrower helper (the common pattern is `vec3 fn() { vec4 colour; return
  // colour; }`). The function's declared return type is unambiguous, unlike a
  // general assignment, so trim only simple named return values here.
  const rewriteFunctionReturnVectorNarrowing = (input: string): string => {
    const functionHeader = /\b(vec[234])\s+[A-Za-z_]\w*\s*\(([^)]*)\)\s*\{/g;
    let output = "";
    let cursor = 0;
    for (let match = functionHeader.exec(input); match; match = functionHeader.exec(input)) {
      const open = match.index + match[0].length - 1;
      let depth = 1;
      let close = -1;
      for (let index = open + 1; index < input.length; index += 1) {
        if (input[index] === "{") depth += 1;
        else if (input[index] === "}" && --depth === 0) { close = index; break; }
      }
      if (close < 0) break;
      const width = Number(match[1].slice(3));
      const scopedWidths = new Map(vectorWidths);
      const declarations = `${match[2] ?? ""}\n${input.slice(open + 1, close)}`;
      for (const declaration of declarations.matchAll(/\bvec([234])\s+([A-Za-z_]\w*)\b/g)) {
        scopedWidths.set(declaration[2], Number(declaration[1]));
      }
      const body = input.slice(open + 1, close).replace(/\breturn\s+([A-Za-z_]\w*)\s*;/g,
        (whole, value: string) => {
          const narrowed = narrowVectorExpression(value, width, scopedWidths);
          return narrowed ? `return ${narrowed};` : whole;
        });
      output += input.slice(cursor, open + 1) + body;
      cursor = close;
      functionHeader.lastIndex = close + 1;
    }
    return output === "" ? input : `${output}${input.slice(cursor)}`;
  };
  result = rewriteFunctionReturnVectorNarrowing(result);
  const floatParameters = new Map<string, number[]>();
  const overloadCounts = new Map<string, number>();
  for (const definition of result.matchAll(/\b(?:void|float|vec[234])\s+(\w+)\s*\(([^)]*)\)\s*\{/g)) {
    overloadCounts.set(definition[1], (overloadCounts.get(definition[1]) ?? 0) + 1);
    const indexes = splitTopLevelArguments(definition[2]).flatMap((parameter, index) => /^\s*(?:in\s+)?float\s+/.test(parameter) ? [index] : []);
    if (indexes.length) floatParameters.set(definition[1], indexes);
  }
  // Calls are balanced rather than matched by a fixed nesting-depth regexp.
  for (const [helper, indexes] of floatParameters) {
    // A vector overload already accepts these arguments. Choosing the scalar
    // overload by textual order would corrupt common blend helpers.
    if (overloadCounts.get(helper) !== 1) continue;
    const call = new RegExp(`\\b${helper}\\s*\\(`, "g");
    let output = "", cursor = 0;
    for (let match = call.exec(result); match; match = call.exec(result)) {
      const open = match.index + match[0].length - 1;
      let depth = 1, close = open + 1;
      while (close < result.length && depth) { if (result[close] === "(") depth++; else if (result[close] === ")") depth--; close++; }
      if (depth) break;
      if (/^\s*\{/.test(result.slice(close))) { call.lastIndex = close; continue; }
      const args = splitTopLevelArguments(result.slice(open + 1, close - 1));
      const widths = vectorWidthsAt(result, match.index);
      let changed = false;
      for (const index of indexes) {
        const argument = args[index];
        if (!argument) continue;
        const wider = [...argument.matchAll(/\b([A-Za-z_]\w*)(?:\.([xyzwrgba]{1,4}))?/g)].some((token) => (token[2]?.length ?? widths.get(token[1]) ?? 0) > 1);
        if (wider && !/[()?\[\]]/.test(argument)) { args[index] = `(${argument.trim()}).x`; changed = true; }
      }
      if (changed) { output += result.slice(cursor, open + 1) + args.join(",") + ")"; cursor = close; }
      call.lastIndex = close;
    }
    if (output) result = output + result.slice(cursor);
  }

  // GLSL ES also forbids a *mutable* global initializer that reads a uniform.
  // A read-only scalar expression can instead expand at each use site, even
  // inside helpers or a conditional shader branch.
  result = result.replace(
    /^[ \t]*const\s+float\s+(\w+)\s*=\s*((\w+)\s*[*/+-]\s*\d+(?:\.\d+)?)\s*;[ \t]*$/gm,
    (whole, name: string, expression: string, operand: string, index: number) => {
      if (!new RegExp(`\\buniform\\s+float\\s+${operand}\\b`).test(result)) return whole;
      const prefix = stripGlslComments(result.slice(0, index));
      if ((prefix.match(/{/g)?.length ?? 0) !== (prefix.match(/}/g)?.length ?? 0)) return whole;
      // A preprocessor alias must not shadow a separate local declaration.
      if ([...result.matchAll(new RegExp(`\\b(?:float|int|bool|[biu]?vec[234]|mat[234])\\s+${name}\\b`, "g"))].length !== 1) return whole;
      return `#define ${name} (float(${expression}))`;
    },
  );
  // Desktop shaders occasionally declare a value `const` even though it
  // depends on uniforms or a runtime builtin. GLSL ES rejects that while the
  // mutable local has identical runtime semantics. Keep true literal
  // constants intact and relax only initializers that are visibly dynamic.
  result = result.replace(
    /\bconst\s+(float|vec[234]|mat[234])\s+([A-Za-z_]\w*)\s*=\s*([^;]+)(;)/g,
    (whole, type: string, name: string, expression: string, tail: string) => /\b(?:[gu]_\w+|sin|cos|tan|radians|degrees|pow|texture|texSample2D)\b/.test(expression)
      || [...expression.matchAll(/\b([A-Za-z_]\w*)\b/g)].some((token) =>
        new RegExp(`(?<!const\\s)\\b(?:float|vec[234]|mat[234])\\s+${token[1]}\\b`).test(result))
      ? `${type} ${name} = ${expression}${tail}`
      : whole,
  );
  return result;
}

function splitTopLevelArguments(source: string): string[] {
  const arguments_: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      arguments_.push(source.slice(start, index));
      start = index + 1;
    }
  }
  arguments_.push(source.slice(start));
  return arguments_;
}

/**
 * Desktop WPE GLSL implicitly converts a float expression to an `int`
 * function parameter. GLSL ES requires an explicit constructor. Discover the
 * declared integer parameter positions from the shader itself, then lower
 * calls at those positions. This keeps the rule ABI-based and works for any
 * package helper, not just the wave shader.
 */
function rewriteDesktopFunctionArgumentCoercions(source: string): string {
  const integerParameters = new Map<string, Set<number>>();
  for (const definition of source.matchAll(/\b(?:void|float|int|vec[234]|mat[234])\s+(\w+)\s*\(([^)]*)\)\s*\{/g)) {
    const parameters = splitTopLevelArguments(definition[2]);
    const integerIndexes = new Set<number>();
    parameters.forEach((parameter, index) => {
      if (/^(?:\s*(?:in|out|inout)\s+)?int\b/.test(parameter)) integerIndexes.add(index);
    });
    if (integerIndexes.size > 0) integerParameters.set(definition[1], integerIndexes);
  }
  if (integerParameters.size === 0) return source;

  let result = "";
  let cursor = 0;
  const call = /\b([A-Za-z_]\w*)\s*\(/g;
  for (let match = call.exec(source); match; match = call.exec(source)) {
    const integerIndexes = integerParameters.get(match[1]);
    if (!integerIndexes) continue;
    const open = match.index + match[0].lastIndexOf("(");
    let depth = 0;
    let close = -1;
    for (let index = open; index < source.length; index += 1) {
      if (source[index] === "(") depth += 1;
      else if (source[index] === ")" && --depth === 0) { close = index; break; }
    }
    if (close < 0) break;
    // A declaration is followed by `{`; calls are not. Leave declarations
    // intact even if their return type was not recognised above.
    if (source.slice(close + 1).match(/^\s*\{/)) {
      call.lastIndex = close + 1;
      continue;
    }
    const arguments_ = splitTopLevelArguments(source.slice(open + 1, close));
    let changed = false;
    for (const index of integerIndexes) {
      const argument = arguments_[index];
      if (argument === undefined) continue;
      const trimmed = argument.trim();
      if (/^-?\d+$/.test(trimmed) || /^int\s*\(/.test(trimmed)) continue;
      const leading = argument.match(/^\s*/)?.[0] ?? "";
      const trailing = argument.match(/\s*$/)?.[0] ?? "";
      arguments_[index] = `${leading}int(${trimmed})${trailing}`;
      changed = true;
    }
    if (!changed) {
      call.lastIndex = close + 1;
      continue;
    }
    result += source.slice(cursor, open + 1) + arguments_.join(",") + ")";
    cursor = close + 1;
    call.lastIndex = close + 1;
  }
  return result === "" ? source : `${result}${source.slice(cursor)}`;
}


/**
 * Drops unmatched #else/#endif (Wallpaper Engine's own preprocessor silently
 * consumes them; ANGLE rejects them). #if/#ifdef/#ifndef nesting is tracked
 * line-wise; anything closing below depth zero is removed with a diagnostic.
 */
function sanitizePreprocessorNesting(body: string, diagnostics: string[]): string {
  let depth = 0;
  return body.split("\n").filter((line) => {
    if (/^\s*#(?:if|ifdef|ifndef)\b/.test(line)) {
      depth += 1;
      return true;
    }
    if (/^\s*#endif\b/.test(line)) {
      if (depth === 0) {
        diagnostics.push("Dropped unmatched #endif (tolerated by Wallpaper Engine, rejected by GLSL ES).");
        return false;
      }
      depth -= 1;
      return true;
    }
    if (/^\s*#else\b/.test(line) && depth === 0) {
      diagnostics.push("Dropped unmatched #else (tolerated by Wallpaper Engine, rejected by GLSL ES).");
      return false;
    }
    return true;
  }).join("\n");
}

/** Desktop WPE tolerates `#elif CONDITION;`; GLSL ES preprocessors reject it. */
function normalizePreprocessorDirectiveSemicolons(body: string): string {
  return body.replace(/^(\s*#\s*(?:if|elif)\b[^\n;]*?)\s*;\s*$/gm, "$1");
}

/**
 * Fragment `in` variables are read-only in GLSL ES 3.00, but the desktop
 * dialect lets shaders write varyings and even truncate vec4 to vec2 on
 * assignment. For every written fragment input we introduce a mutable local
 * copy at the top of main(). Explicit vec4-to-vec2 initializer truncations
 * are lowered in place without changing the varying's ABI width.
 */
function rewriteFragmentInputs(body: string, diagnostics: string[]): string {
  const declarations = [...body.matchAll(/^\s*in\s+(vec[234]|float)\s+(\w+)\s*;\s*$/gm)];
  if (declarations.length === 0) return body;
  const initializers: string[] = [];
  let result = body;
  for (const declaration of declarations) {
    const [full, type, name] = declaration;
    // A local declaration such as `float timer = ...` shadows the desktop
    // varying by design. It is not a write to the varying, so do not inject a
    // same-named mutable copy (which would make GLSL ES redeclare timer).
    const assignmentsOnly = result.replace(new RegExp("\\b(?:const\\s+)?(?:float|int|uint|bool|vec[234]|mat[234])\\s+" + name + "\\s*=(?!=)", "g"), "");
    const assigned = new RegExp("\\b" + name + "\\s*(?:\\.[xyzwrgba]{1,4})?\\s*[-+*/]?=(?![=])").test(assignmentsOnly);
    // A bare vec4 use is not evidence of a vec4 -> vec2 truncation: it may
    // be an argument to a vec4 ABI helper (multi-stage-wave's calWaveData is
    // one real example). Only rewrite an explicit vec2 initializer.
    const vec2Initializer = type === "vec4" && new RegExp(
      "\\bvec2\\s+\\w+\\s*=\\s*[^;]*\\b" + name + "\\b(?![\\w.])",
    ).test(result);
    if (!assigned && !vec2Initializer) continue;
    const copyType = type;
    if (copyType === type && type === "vec4") {
      // The variable keeps full width for .zw reads, but desktop GLSL also
      // lets it truncate implicitly in vec2-typed assignments — make that
      // explicit (ES 3.00 rejects vec4 -> vec2 conversion).
      result = result.replace(new RegExp("(vec2\\s+\\w+\\s*=\\s*[^;]*?)\\b" + name + "\\b(?![\\w.])", "g"), "$1" + name + ".xy");
    }
    // Do NOT rename the `in` declaration: the vertex stage outputs the same
    // name and varyings must match across stages. Instead, shadow the input
    // with a mutable main-scope local of the same name — its initializer
    // still reads the outer `in` (GLSL scoping), while every later use in
    // main binds to the writable local.
    if (assigned) {
      initializers.push(copyType + " " + name + " = " + name + ";");
      diagnostics.push("Fragment input " + name + " shadowed by a mutable main-scope " + copyType + " (desktop varying-write semantics).");
    }
  }
  if (initializers.length > 0) {
    result = result.replace(/void\s+main\s*\(\s*\)\s*\{/, (match) => match + "\n\t" + initializers.join("\n\t"));
  }
  return result;
}

/**
 * The widely reused Simple Audio Bars Workshop shader evaluates its generated
 * shape in Wallpaper Engine's top-left UV domain, while sampling the previous
 * scene image with the ordinary effect texture coordinate. Three's fullscreen
 * quad exposes a bottom-left `a_TexCoord`; using that value for both jobs makes
 * a Bottom bar grow down from the top edge of its composition layer.
 *
 * Keep the texture lookup untouched (changing it would vertically mirror the
 * captured scene) and convert only the procedural shape coordinates. The ABI
 * signature deliberately requires the whole audio-bar family rather than a
 * package id or scene id, so unrelated shaders cannot be rewritten by an
 * accidental variable-name match.
 */
export function rewriteWpeAudioBarShapeUv(source: string) {
  // Enhanced variants split the captured scene (p) and shape (v) in the
  // vertex stage. Convert before the authored deformation and rotation.
  if (source.includes("i_DCorrectingFactor") && /#define\s+BOTTOM\s+0\b/.test(source)
    && /#define\s+STEREO_V\s+9\b/.test(source) && /\bBAR_STYLE\b/.test(source)
    && /\bp_TexCoord\s*=\s*a_TexCoord(?:\.xy)?\s*;/.test(source)) {
    return source.replace(/\bv_TexCoord\s*=\s*a_TexCoord(?:\.xy)?\s*;/,
      "v_TexCoord = vec2(a_TexCoord.x, 1.0 - a_TexCoord.y);");
  }

  const isAudioBarFamily = [
    /\bu_BarCount\b/,
    /\bu_BarBounds\b/,
    /\bg_AudioSpectrum(?:16|32|64)(?:Left|Right)\b/,
    /#define\s+BOTTOM\s+0\b/,
    /\bshapeCoord\b/,
  ].every((pattern) => pattern.test(source));
  if (!isAudioBarFamily) return source;

  const topLeftUv = "vec2(v_TexCoord.x, 1.0 - v_TexCoord.y)";
  return source
    .replace(/\bvec2\s+shapeCoord\s*=\s*v_TexCoord(?:\.xy)?\s*;/g, `vec2 shapeCoord = ${topLeftUv};`)
    .replace(/\bvec2\s+shapeCoord\s*=\s*v_TexCoord\.yx\s*;/g, `vec2 shapeCoord = ${topLeftUv}.yx;`)
    .replace(
      /\bvec2\s+circleCoord\s*=\s*\(\s*v_TexCoord(?:\.xy)?\s*-\s*0\.5\s*\)\s*\*\s*2(?:\.0)?\s*;/g,
      `vec2 circleCoord = (${topLeftUv} - 0.5) * 2.0;`,
    );
}

function rewriteWpeVhsZeroBlend(source: string): string {
  const scalesDistortion = /\bdistortion\s*\*=\s*g_NoiseAlpha\s*;/;
  const samplesOriginal = /\bvec4\s+orig\s*=\s*texSample2D\(\s*g_Texture0\s*,\s*v_TexCoord\.xy\s*\+\s*distortion(?:\s*\*\s*vhsBlend)?\s*\)\s*;/;
  const blendsOriginal = /\bgl_FragColor\s*=\s*mix\(\s*orig\s*,\s*albedo\s*,\s*g_NoiseAlpha\s*\*\s*vhsBlend\s*\)\s*;/;
  if (![scalesDistortion, samplesOriginal, blendsOriginal].every((pattern) => pattern.test(source))) return source;

  // At zero strength both the original UV displacement and the effect
  // weight are zero. Skip the effect math so its intermediate samples
  // cannot contaminate the disabled output.
  return source.replace(/\bvoid\s+main\s*\(\s*\)\s*\{/, [
    "$&",
    "  if (g_NoiseAlpha == 0.0) {",
    "    gl_FragColor = texSample2D(g_Texture0, v_TexCoord.xy);",
    "    return;",
    "  }",
  ].join("\n"));
}

/**
 * Convert Wallpaper Engine shader source into GLSL 300 es. Never throws:
 * unrecoverable input yields an empty `source` plus diagnostics.
 */
export function processWpeShader(source: string, options: ProcessWpeShaderOptions): ProcessedWpeShader {
  const { stage } = options;
  const diagnostics: string[] = [];
  if (typeof source !== "string" || source.trim() === "") {
    return { stage, source: "", defines: {}, uniforms: [], combos: [], diagnostics: ["Empty shader source."] };
  }
  const normalized = source.replace(/\r\n?/g, "\n");

  let uniforms = harvestUniforms(normalized, diagnostics);
  const combos = harvestCombos(normalized, diagnostics);

  // Wallpaper Engine implicitly prepends common.h to every shader; explicit
  // `#include "common.h"` lines collapse onto this single injection.
  const emitted = new Set<string>(["common.h"]);
  const expanded = expandIncludes(normalized, options.resolveInclude, diagnostics, 0, emitted);
  let body = normalizePreprocessorDirectiveSemicolons(sanitizePreprocessorNesting(stripGlslComments(expanded), diagnostics));
  // A desktop stage can retain a stale uniform solely through an unused
  // object-like alias. ES linkers check its type against the live stage, and
  // its metadata would overwrite that stage's binding even after linking.
  if (!body.includes("##") && /^[ \t]*#define[ \t]+\w+[ \t]+\w+[ \t]*$/m.test(body)) {
    const macroUses = new Set(body.replace(/^[ \t]*#define[ \t]+\w+/gm, "").match(/\b[A-Za-z_]\w*\b/g));
    const candidates = new Set<string>();
    body = body.replace(/^[ \t]*#define[ \t]+(\w+)[ \t]+(\w+)[ \t]*$/gm, (line, alias: string, value: string) => {
      if (macroUses.has(alias) || !uniforms.some(uniform => uniform.name === value)) return line;
      candidates.add(value);
      return "";
    });
    if (candidates.size > 0) {
      const lines = body.split("\n");
      const used = new Set(lines.filter(line => !UNIFORM_PATTERN.test(line)).join("\n").match(/\b[A-Za-z_]\w*\b/g));
      const unused = new Set([...candidates].filter(name => !used.has(name)));
      body = lines.map(line => unused.has(UNIFORM_PATTERN.exec(line)?.[2] ?? "") ? "" : line).join("\n");
      uniforms = uniforms.filter(uniform => !unused.has(uniform.name));
    }
  }
  body = rewriteWpeAudioBarShapeUv(body);
  if (stage === "fragment") {
    body = rewriteWpeVhsZeroBlend(body);
  }

  // Desktop GLSL keyword mapping.
  if (stage === "vertex") {
    body = body.replace(/\battribute\b/g, "in").replace(/\bvarying\b/g, "out");
  } else {
    body = body.replace(/\bvarying\b/g, "in");
  }
  const usesFragColor = /\bgl_FragColor\b/.test(body);
  if (usesFragColor) body = body.replace(/\bgl_FragColor\b/g, "pc_fragColor");
  // HLSL-style float suffixes are illegal in GLSL ES 3.00.
  body = body.replace(/\b(\d+(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?[fF]\b/g, (_match, digits: string, exponent: string | undefined) => digits + (exponent ?? ""));
  // `sample` is legal in the legacy desktop dialect but reserved in GLSL ES
  // 3.00. Rename the bare identifier before handing the program to WebGL2.
  body = body.replace(/\bsample\b/g, "wpe_sample");
  // "input", "active" and double underscores are reserved in GLSL ES, but legal in Workshop's
  // desktop dialect. Rename consistently and avoid authored-name collisions.
  const reservedNames = new Set([...body.matchAll(/\b[A-Za-z_]\w*\b/g)].map((item) => item[0]).filter((name) => (name === "input" || name === "active" || name.includes("__")) && !uniforms.some((uniform) => uniform.name === name)));
  for (const name of reservedNames) {
    let replacement = `wpe_reserved_${name.replace(/_+/g, "_").replace(/^_|_$/g, "")}`;
    while (new RegExp(`\\b${replacement}\\b`).test(body)) replacement += "_local";
    body = body.replace(new RegExp(`\\b${name}\\b`, "g"), replacement);
  }
  // Build combo defines before coercion lowering: a combo such as RESOLUTION
  // is emitted in the generated header, yet is already an integer operand in
  // the authored body and must be cast at mixed float arithmetic sites.
  const defines = buildDefines(combos, uniforms, options.combos, body, diagnostics);
  // A numeric fallback must not make an absent macro exist for #ifdef or
  // defined(). Replace only unknown numeric operands, preserving presence
  // probes and explicitly supplied zero-valued macros.
  const knownMacros = new Set([...Object.keys(defines), ...[...body.matchAll(/^\s*#define\s+([A-Za-z_]\w*)/gm)].map((match) => match[1])]);
  body = body.replace(/^(\s*#(?:if|elif)\s+)([^\n]+)/gm, (_match, prefix: string, expression: string) => prefix + expression.replace(/\bdefined\s*(?:\(\s*[A-Za-z_]\w*\s*\)|[A-Za-z_]\w*)|\b[A-Za-z_]\w*\b/g, (token: string) => /^defined\b/.test(token) || knownMacros.has(token) ? token : "0"));
  body = rewriteStrictEsExpressions(body, defines);
  body = rewriteDesktopVectorConveniences(body, new Set(Object.entries(defines).filter(([, value]) => Number.isInteger(value)).map(([name]) => name)));
  body = rewriteDesktopFunctionArgumentCoercions(body);
  if (stage === "fragment") body = rewriteFragmentInputs(body, diagnostics);

  const header: string[] = ["#version 300 es", "precision highp float;", "precision highp int;"];
  if (stage === "fragment" && usesFragColor) header.push("layout(location = 0) out vec4 pc_fragColor;");
  if (stage === "fragment") {
    for (const [name, builtin] of [["ddx", "dFdx"], ["ddy", "dFdy"]]) {
      if (new RegExp(`\\b${name}\\s*\\(`).test(body) && !knownMacros.has(name)
        && !new RegExp(`\\b(?:float|vec[234])\\s+${name}\\s*\\(`).test(body)) {
        header.push(`#define ${name} ${builtin}`);
      }
    }
  }
  header.push(WPE_COMMON_H);
  for (const [name, value] of Object.entries(defines)) header.push(`#define ${name} ${value}`);

  return {
    stage,
    source: `${header.join("\n")}\n${body}`,
    defines,
    uniforms,
    combos,
    diagnostics,
  };
}

/** Sampler uniforms of a processed shader, in declaration order. */
export function wpeSamplerBindings(processed: ProcessedWpeShader): WpeUniformBinding[] {
  return processed.uniforms.filter((uniform) => uniform.type === "sampler2D");
}

/**
 * Report whether an identifier is referenced by the active permutation of an
 * already processed WPE shader. Uniform declarations themselves do not count:
 * desktop shaders commonly declare auxiliary samplers globally and only read
 * them inside a disabled `#if` branch. WebGL optimizes those uniforms away, so
 * requiring their textures before draw would reject a valid permutation.
 */
/** Evaluate numeric preprocessor conditions without dynamic code execution.
 * Release WebViews forbid Function/eval under CSP; AST nodes never execute
 * calls, assignments, property access or package-provided JavaScript. */
export function evaluateWpePreprocessorCondition(expression: string, defines: ReadonlyMap<string, number>): boolean {
  const normalized = expression
    .replace(/\bdefined\s*(?:\(\s*([A-Za-z_]\w*)\s*\)|([A-Za-z_]\w*))/g,
      (_match, parenthesized: string | undefined, bare: string | undefined) => String(defines.has(parenthesized ?? bare!) ? 1 : 0))
    .replace(/\b[A-Za-z_]\w*\b/g, (name) => String(defines.get(name) ?? 0));
  if (!/^[\d\s()+*/%<>=!&|.^~?:\-]+$/.test(normalized)) return false;
  const value = (node: Expression, depth = 0): number => {
    if (depth > 128) throw new Error("Preprocessor expression nesting exceeded");
    if (node.type === "Literal" && typeof node.value === "number") return node.value;
    if (node.type === "UnaryExpression") {
      const operand = value(node.argument, depth + 1);
      switch (node.operator) {
        case "!": return Number(!operand);
        case "+": return operand;
        case "-": return -operand;
        case "~": return ~operand;
      }
    }
    if (node.type === "BinaryExpression" || node.type === "LogicalExpression") {
      const left = value(node.left as Expression, depth + 1);
      // C preprocessor logical operators yield a boolean integer.
      if (node.operator === "&&") return Number(Boolean(left) && Boolean(value(node.right, depth + 1)));
      if (node.operator === "||") return Number(Boolean(left) || Boolean(value(node.right, depth + 1)));
      const right = value(node.right, depth + 1);
      switch (node.operator) {
        case "+": return left + right;
        case "-": return left - right;
        case "*": return left * right;
        case "/": return left / right;
        case "%": return left % right;
        case "==": case "===": return Number(left === right);
        case "!=": case "!==": return Number(left !== right);
        case "<": return Number(left < right);
        case "<=": return Number(left <= right);
        case ">": return Number(left > right);
        case ">=": return Number(left >= right);
        case "&": return left & right;
        case "|": return left | right;
        case "^": return left ^ right;
        case "<<": return left << right;
        case ">>": return left >> right;
        case ">>>": return left >>> right;
      }
    }
    if (node.type === "ConditionalExpression") return value(node.test, depth + 1)
      ? value(node.consequent, depth + 1) : value(node.alternate, depth + 1);
    throw new Error("Unsupported preprocessor expression");
  };
  try {
    const program = parse(normalized, { ecmaVersion: 2022 });
    const statement = program.body[0];
    if (program.body.length !== 1 || statement?.type !== "ExpressionStatement") return false;
    return Boolean(value(statement.expression));
  } catch { return false; }
}

export function wpeActiveCodeReferencesIdentifier(source: string, identifier: string): boolean {
  const numericDefines = new Map<string, number>();
  const stack: { parentActive: boolean; active: boolean; matched: boolean }[] = [];
  let active = true;
  const escaped = identifier.replace(/[$()*+.?[\]^{|}]/g, "\\$&");
  const use = new RegExp(`\\b${escaped}\\b`);
  const declaration = new RegExp(`^\\s*uniform\\s+\\w+\\s+${escaped}(?:\\s*\\[[^\\]]+\\])?\\s*;`);
  const evaluate = (expression: string) => evaluateWpePreprocessorCondition(expression, numericDefines);
  for (const line of source.split("\n")) {
    const directive = /^\s*#\s*(if|ifdef|ifndef|elif|else|endif|define)\b\s*(.*)$/.exec(line);
    if (directive) {
      const [, command, rest] = directive;
      if (command === "if" || command === "ifdef" || command === "ifndef") {
        const condition = command === "ifdef" ? numericDefines.has(rest.trim())
          : command === "ifndef" ? !numericDefines.has(rest.trim()) : evaluate(rest);
        stack.push({ parentActive: active, active: active && condition, matched: active && condition });
        active = active && condition;
      } else if (command === "elif" && stack.length) {
        const current = stack.at(-1)!;
        current.active = current.parentActive && !current.matched && evaluate(rest);
        current.matched ||= current.active;
        active = current.active;
      } else if (command === "else" && stack.length) {
        const current = stack.at(-1)!;
        current.active = current.parentActive && !current.matched;
        current.matched ||= current.active;
        active = current.active;
      } else if (command === "endif" && stack.length) {
        stack.pop();
        active = stack.at(-1)?.active ?? true;
      } else if (command === "define" && active) {
        const match = /^([A-Za-z_]\w*)\s+(-?(?:\d+(?:\.\d*)?|\.\d+))\b/.exec(rest);
        if (match) numericDefines.set(match[1], Number(match[2]));
        else {
          const name = /^([A-Za-z_]\w*)\b/.exec(rest)?.[1];
          if (name) numericDefines.set(name, 1);
        }
      }
      continue;
    }
    if (active && !declaration.test(line) && use.test(line)) return true;
  }
  return false;
}

export type WpeVaryingAbiMismatch = {
  name: string;
  vertexType: string;
  fragmentType: string;
  resolution: "vertex-unused" | "fragment-unused" | "vertex-narrowed" | "fragment-narrowed" | "fragment-widened" | "semantic-conflict";
};

type StageVarying = { declaration: string; type: string; name: string; suffix: string };

function stageVaryings(source: string, qualifier: "in" | "out"): StageVarying[] {
  // The source still contains #if branches; only the active branch reaches
  // the driver. Looking at every textual declaration falsely turns an
  // ordinary NODE_COUNT / GLOBAL_ROTATION permutation into a type conflict.
  const numericDefines = new Map<string, number>();
  const stack: { parentActive: boolean; active: boolean; matched: boolean }[] = [];
  let active = true;
  const result: StageVarying[] = [];
  const declaration = new RegExp(
    "^\\s*(?:flat\\s+)?" + qualifier + "\\s+(?:highp\\s+|mediump\\s+|lowp\\s+)?(\\w+)\\s+(\\w+)(\\s*\\[[^\\]]+\\])?\\s*;\\s*$",
  );
  const evaluate = (expression: string) => evaluateWpePreprocessorCondition(expression, numericDefines);
  for (const line of source.split("\n")) {
    const directive = /^\s*#\s*(if|ifdef|ifndef|elif|else|endif|define)\b\s*(.*)$/.exec(line);
    if (directive) {
      const [, command, rest] = directive;
      if (command === "if" || command === "ifdef" || command === "ifndef") {
        const condition = command === "ifdef" ? numericDefines.has(rest.trim())
          : command === "ifndef" ? !numericDefines.has(rest.trim()) : evaluate(rest);
        stack.push({ parentActive: active, active: active && condition, matched: active && condition });
        active = active && condition;
      } else if (command === "elif" && stack.length) {
        const current = stack.at(-1)!;
        current.active = current.parentActive && !current.matched && evaluate(rest);
        current.matched ||= current.active;
        active = current.active;
      } else if (command === "else" && stack.length) {
        const current = stack.at(-1)!;
        current.active = current.parentActive && !current.matched;
        current.matched ||= current.active;
        active = current.active;
      } else if (command === "endif" && stack.length) {
        stack.pop();
        active = stack.at(-1)?.active ?? true;
      } else if (command === "define" && active) {
        const match = /^([A-Za-z_]\w*)\s+(-?(?:\d+(?:\.\d*)?|\.\d+))\b/.exec(rest);
        if (match) numericDefines.set(match[1], Number(match[2]));
        else {
          const name = /^([A-Za-z_]\w*)\b/.exec(rest)?.[1];
          if (name) numericDefines.set(name, 1);
        }
      }
      continue;
    }
    if (!active) continue;
    const match = declaration.exec(line);
    if (match) result.push({ declaration: match[0], type: match[1], name: match[2], suffix: match[3] ?? "" });
  }
  return result;
}

function identifierUseCount(source: string, name: string): number {
  return (source.match(new RegExp("\\b" + name.replace(/[$()*+.?[\\]^{|}]/g, "\\$&") + "\\b", "g")) ?? []).length;
}

function vectorWidth(type: string): number | undefined {
  return /^vec([234])$/.exec(type)?.[1] ? Number(/^vec([234])$/.exec(type)![1]) : undefined;
}

function varyingOnlyUsesPrefix(source: string, varying: StageVarying, width: number): boolean {
  const withoutDeclaration = source.replace(varying.declaration, "");
  const expression = new RegExp("\\b" + varying.name.replace(/[$()*+.?[\\]^{|}]/g, "\\$&") + "\\b(?![\\w])", "g");
  let match: RegExpExecArray | null;
  while ((match = expression.exec(withoutDeclaration))) {
    const suffix = withoutDeclaration.slice(match.index + varying.name.length).match(/^\.([xyzwrgba]{1,4})/)?.[1];
    if (!suffix) return false;
    const allowed = width === 2 ? "xy" : width === 3 ? "xyz" : "xyzw";
    if ([...suffix].some((component) => !allowed.includes(component))) return false;
  }
  return true;
}

/**
 * Reconcile cross-stage varying declarations after desktop GLSL has been
 * lowered to ES 3.0. Some official WPE shaders retain a stale, unused varying
 * declaration in one stage (glitter_prepare is vec2 in the vertex and unused
 * vec4 in the fragment). WebGL links that with a warning. We may safely strip
 * the unused declaration; a mismatch used by both stages remains a hard ABI
 * conflict for the caller to isolate instead of rendering undefined data.
 */
export function reconcileWpeVaryingAbi(vertexSource: string, fragmentSource: string): {
  vertexSource: string;
  fragmentSource: string;
  mismatches: WpeVaryingAbiMismatch[];
} {
  let vertex = vertexSource;
  let fragment = fragmentSource;
  const mismatches: WpeVaryingAbiMismatch[] = [];
  const fragmentByName = new Map(stageVaryings(fragment, "in").map((varying) => [varying.name, varying]));
  for (const output of stageVaryings(vertex, "out")) {
    const input = fragmentByName.get(output.name);
    if (!input || (output.type === input.type && output.suffix === input.suffix)) continue;
    if (identifierUseCount(fragment, input.name) === 1) {
      fragment = fragment.replace(input.declaration, "");
      mismatches.push({ name: input.name, vertexType: output.type + output.suffix, fragmentType: input.type + input.suffix, resolution: "fragment-unused" });
      continue;
    }
    if (identifierUseCount(vertex, output.name) === 1) {
      vertex = vertex.replace(output.declaration, "");
      mismatches.push({ name: output.name, vertexType: output.type + output.suffix, fragmentType: input.type + input.suffix, resolution: "vertex-unused" });
      continue;
    }
    const outputWidth = vectorWidth(output.type);
    const inputWidth = vectorWidth(input.type);
    if (outputWidth !== undefined && inputWidth !== undefined && outputWidth < inputWidth && !output.suffix && !input.suffix
      && varyingOnlyUsesPrefix(fragment, input, outputWidth)) {
      fragment = fragment.replace(input.declaration, input.declaration.replace(input.type, output.type));
      mismatches.push({ name: input.name, vertexType: output.type, fragmentType: input.type, resolution: "fragment-narrowed" });
      continue;
    }
    // Some package vertices declare a stale vec4 varying but author only its
    // `.xy` channels, while the fragment correctly declares and consumes a
    // vec2. Narrowing the producer is preferable to widening the consumer:
    // the suffix proof guarantees that no z/w value is authored or observed.
    if (outputWidth !== undefined && inputWidth !== undefined && outputWidth > inputWidth && !output.suffix && !input.suffix
      && varyingOnlyUsesPrefix(vertex, output, inputWidth)) {
      vertex = vertex.replace(output.declaration, output.declaration.replace(output.type, input.type));
      mismatches.push({ name: output.name, vertexType: output.type, fragmentType: input.type, resolution: "vertex-narrowed" });
      continue;
    }
    // A recurring desktop-WPE ABI pattern is a vec4 emitted by the vertex
    // shader (two UV pairs) and a fragment variant which declares vec2 then
    // consumes only `.xy`. Desktop linking accepts it; WebGL2 does not. The
    // explicit suffix proof guarantees the fragment never relies on implicit
    // vec4 -> vec2 narrowing, so widening its declaration preserves the exact
    // interpolated values without inventing a scene/effect exception.
    if (outputWidth !== undefined && inputWidth !== undefined && outputWidth > inputWidth && !output.suffix && !input.suffix
      && varyingOnlyUsesPrefix(fragment, input, inputWidth)) {
      fragment = fragment.replace(input.declaration, input.declaration.replace(input.type, output.type));
      mismatches.push({ name: input.name, vertexType: output.type, fragmentType: input.type, resolution: "fragment-widened" });
      continue;
    }
    // A packed two-UV vertex can also have a stale vec2 consumer declaration
    // that explicitly reads .zw for its mask. Widen only when every use has
    // a proved width. A bare 2D texture coordinate stays .xy; unknown helper
    // arguments remain a semantic conflict rather than changing their ABI.
    if (outputWidth === 4 && inputWidth === 2 && !output.suffix && !input.suffix) {
      const escaped = input.name.replace(/[$()*+.?[\]^{|}]/g, "\\$&");
      const sampling = new RegExp(`\\b((?:texture|texture2D|texSample2D)\\s*\\(\\s*[A-Za-z_]\\w*\\s*,\\s*)${escaped}\\s*(?=[,)])`, "g");
      const narrowedSampling = fragment.replace(sampling, `$1${input.name}.xy`);
      if (varyingOnlyUsesPrefix(narrowedSampling, input, outputWidth)) {
        fragment = narrowedSampling.replace(input.declaration, input.declaration.replace(input.type, output.type));
        mismatches.push({ name: input.name, vertexType: output.type, fragmentType: input.type, resolution: "fragment-widened" });
        continue;
      }
    }
    mismatches.push({ name: output.name, vertexType: output.type + output.suffix, fragmentType: input.type + input.suffix, resolution: "semantic-conflict" });
  }
  return { vertexSource: vertex, fragmentSource: fragment, mismatches };
}
