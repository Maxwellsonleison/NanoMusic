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
  /** Sampler combo name (e.g. opacity-mask `combo: "MASK"`). */
  combo?: string;
  /** Exact combo values required for this uniform to be active. */
  requires?: Record<string, number>;
  /** Texture default path (e.g. `util/noise`) for samplers. */
  textureDefault?: string;
  hidden?: boolean;
};

export type WpeComboDefinition = {
  name: string;
  defaultValue: number;
  options?: Record<string, number>;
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
#define saturate(v) clamp(v, 0.0, 1.0)
#define lerp mix
#define frac fract
#define atan2 atan
// WPE writes transforms as mul(vector, matrix).  Its effect ABI expects that
// spelling to perform matrix * vector in GLSL's column-vector convention
// (not GLSL's native vector * matrix product).  Keep the ordinary scalar and
// component-wise forms as helpers too, instead of a generic macro that would
// silently transpose projective transforms.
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
#define M_PI_2 1.5707963267948966192313216916398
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

const WPE_COMMON_BLENDING_H = `
#ifndef WPE_COMMON_BLENDING_H
#define WPE_COMMON_BLENDING_H
// Only blend modes verified against extracted engine scenes are implemented
// (see sceneImageBlend.ts). Unverified modes fall back to source-over so the
// pass stays renderable; the graph layer is responsible for isolating modes
// it has explicitly marked unsupported.
vec3 wpeBlendColor(int mode, vec3 base, vec3 blend) {
  if (mode == 1) return min(base, blend);
  if (mode == 2) return base * blend;
  if (mode == 3) return vec3(
    blend.r <= 0.0 ? 0.0 : max(0.0, 1.0 - (1.0 - base.r) / blend.r),
    blend.g <= 0.0 ? 0.0 : max(0.0, 1.0 - (1.0 - base.g) / blend.g),
    blend.b <= 0.0 ? 0.0 : max(0.0, 1.0 - (1.0 - base.b) / blend.b));
  if (mode == 6) return 1.0 - (1.0 - base) * (1.0 - blend);
  if (mode == 7) return vec3(
    blend.r >= 1.0 ? 1.0 : min(1.0, base.r / (1.0 - blend.r)),
    blend.g >= 1.0 ? 1.0 : min(1.0, base.g / (1.0 - blend.g)),
    blend.b >= 1.0 ? 1.0 : min(1.0, base.b / (1.0 - blend.b)));
  if (mode == 31) return min(base + blend, vec3(1.0));
  return blend;
}
vec3 ApplyBlending(int mode, vec3 base, vec3 blend, float alpha) {
  return mix(base, wpeBlendColor(mode, base, blend), clamp(alpha, 0.0, 1.0));
}
#endif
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
#define blur3a(uv, offsets) wpeBlur3(g_Texture0, uv, offsets)
#define blur7a(uv, offsets) wpeBlur7(g_Texture0, uv, offsets)
#define blur13a(uv, offsets) wpeBlur13(g_Texture0, uv, offsets)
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

function harvestUniforms(source: string, diagnostics: string[]): WpeUniformBinding[] {
  const uniforms: WpeUniformBinding[] = [];
  for (const line of source.split("\n")) {
    const match = line.match(UNIFORM_PATTERN);
    if (!match) continue;
    const metadata = parseJsonComment(match[4]);
    if (match[4] && !metadata) diagnostics.push(`Uniform ${match[2]} has unparseable metadata comment.`);
    const binding: WpeUniformBinding = {
      name: match[2],
      type: match[1],
      ...(match[3] ? { arraySize: Number(match[3]) } : {}),
    };
    if (metadata) {
      if (typeof metadata.material === "string") binding.property = metadata.material;
      if ("default" in metadata) binding.defaultValue = metadata.default;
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
      if (metadata.hidden === true) binding.hidden = true;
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
    combos.push({
      name,
      defaultValue: typeof metadata.default === "number" ? metadata.default : 0,
      ...(Object.keys(options).length > 0 ? { options } : {}),
    });
  }
  return combos;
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
  // GLSL `#if` expressions must not reference unknown macros on strict
  // preprocessors: default every identifier used in #if/#elif (but not the
  // defined-ness probes #ifdef/#ifndef) to 0 unless already defined.
  for (const match of strippedBody.matchAll(/^\s*#(?:if|elif)\s+(.+)$/gm)) {
    for (const identifier of match[1].matchAll(/\b[A-Za-z_]\w*\b/g)) {
      const name = identifier[0];
      if (name === "defined" || name in defines) continue;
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
function rewriteStrictEsExpressions(source: string): string {
  const floatFunctions = new Set([
    "min", "max", "step", "smoothstep", "mix", "clamp", "pow", "mod",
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

  // Track declared numeric values so `xScale - 1` becomes `xScale - 1.0`,
  // without corrupting integer loop counters or array indices. Number tokens
  // must be standalone: the lookarounds exclude identifier-adjacent digits
  // (dx1, g_Texture1Resolution) and array subscripts (v[0]).
  const numericNames = new Set<string>();
  for (const match of result.matchAll(/\b(?:float|vec[234]|mat[234])\s+(\w+)\b/g)) numericNames.add(match[1]);
  // A function call (builtin or declared) is always a float context:
  // `2 * abs(x)` is as invalid in GLSL ES 3.00 as `2 * x`.
  const numericOperand = (value: string, isCall: boolean) => isCall || value.includes(".") || numericNames.has(value);
  result = result.replace(/\b(\w+(?:\.[xyzwrgba]{1,4})?)\s*([+\-*/])\s*((?<![\w.\[\]])-?\d+(?![\w.\[\]]))/g, (whole, left: string, operator: string, right: string) => {
    return numericOperand(left, false) ? `${left} ${operator} ${right}.0` : whole;
  });
  result = result.replace(/(?<![\w.\[\]])(-?\d+)(?![\w.\[\]])\s*([+\-*/])\s*(\w+(?:\.[xyzwrgba]{1,4})?)(\s*\()?/g, (whole, left: string, operator: string, right: string, callParen: string | undefined) => {
    return numericOperand(right, callParen !== undefined) ? `${left}.0 ${operator} ${right}${callParen ?? ""}` : whole;
  });
  // Declaration initializers take no operator path: `float mask = 1;` must
  // become `float mask = 1.0;` (GLSL ES 3.00 rejects const-int to float).
  result = result.replace(/\b(float|vec[234]|mat[234])\s+(\w+)\s*=\s*((?<![\w.\[\]])-?\d+)(?![\w.\[\]])(\s*;)/g,
    (_whole, type: string, name: string, literal: string, tail: string) => `${type} ${name} = ${literal}.0${tail}`);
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
function rewriteDesktopVectorConveniences(source: string): string {
  let result = source;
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
    const assigned = new RegExp("\\b" + name + "\\s*(?:\\.[xyzwrgba]{1,4})?\\s*[-+*/]?=(?![=])").test(result);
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

  const uniforms = harvestUniforms(normalized, diagnostics);
  const combos = harvestCombos(normalized, diagnostics);

  // Wallpaper Engine implicitly prepends common.h to every shader; explicit
  // `#include "common.h"` lines collapse onto this single injection.
  const emitted = new Set<string>(["common.h"]);
  const expanded = expandIncludes(normalized, options.resolveInclude, diagnostics, 0, emitted);
  let body = sanitizePreprocessorNesting(stripGlslComments(expanded), diagnostics);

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
  body = rewriteStrictEsExpressions(body);
  body = rewriteDesktopVectorConveniences(body);
  body = rewriteDesktopFunctionArgumentCoercions(body);
  if (stage === "fragment") body = rewriteFragmentInputs(body, diagnostics);

  const defines = buildDefines(combos, uniforms, options.combos, body, diagnostics);

  const header: string[] = ["#version 300 es", "precision highp float;", "precision highp int;"];
  if (stage === "fragment" && usesFragColor) header.push("layout(location = 0) out vec4 pc_fragColor;");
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
