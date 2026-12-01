import assert from "node:assert/strict";
import test from "node:test";
import { processWpeShader } from "../src/lib/scene/sceneShaderProcess.ts";

test("rounded mask pixel widths use scalar and vector fragment derivatives", () => {
  const effect = "void main() { vec2 uv = gl_FragCoord.xy; vec2 pixel = abs(ddx(uv)) + abs(ddy(uv)); float d = length(uv); gl_FragColor = vec4(pixel, ddx(d), ddy(d)); }";
  const source = processWpeShader(effect, { stage: "fragment" }).source;
  assert.match(source, /^#define ddx dFdx$/m);
  assert.match(source, /^#define ddy dFdy$/m);
  const authored = processWpeShader("#define ddx(v) (v)\nfloat ddy(float v){return v;}\n" + effect, { stage: "fragment" }).source;
  assert.doesNotMatch(authored, /^#define (?:ddx dFdx|ddy dFdy)$/m);
  assert.doesNotMatch(processWpeShader(effect, { stage: "vertex" }).source, /^#define (?:ddx dFdx|ddy dFdy)$/m);
});

test("integer combo ternaries require bool without rewriting comparisons or boolean conditions", () => {
  const result = processWpeShader(`
    #if INVERT == 1
    #endif
    #if (INVERT ? 1 : 0)
    #endif
    void main() {
      float mask = 0.5;
      bool enabled = true;
      int counter = 2;
      mask = INVERT ? 1.0 - mask : mask;
      mask = counter ? 1.0 : mask;
      mask = enabled ? 1.0 : mask;
      mask = counter > INVERT ? 1.0 : mask;
      gl_FragColor = vec4(mask);
    }`, { stage: "fragment", combos: { INVERT: 2 } }).source;
  assert.match(result, /mask = \(INVERT != 0\) \?/);
  assert.match(result, /mask = \(counter != 0\) \?/);
  assert.match(result, /mask = enabled \?/);
  assert.match(result, /counter > INVERT \?/);
  assert.match(result, /#if INVERT == 1/);
  assert.match(result, /#if \(INVERT \? 1 : 0\)/);
  assert.match(result, /#define INVERT 2/);
});

test("colour grading helpers and scalar-to-vector mix endpoints survive ES translation", () => {
  const result = processWpeShader(`
    #include "common_blending.h"
    uniform vec3 tint;
    uniform float gain;
    void main() {
      vec3 shadows = mix(0.5, tint * ((1.0 + gain * 1.5) / 2.0), gain);
      vec3 selected = LINEAR ? RGBToHSL(shadows) : BlendSoftLight(tint, shadows);
      float opacity = mix(0.5, tint.r * gain, gain);
      gl_FragColor = vec4(selected, opacity);
    }`, { stage: "fragment", combos: { LINEAR: 1 } }).source;
  assert.match(result, /#define BlendSoftLight wpeSoftLight/);
  assert.match(result, /#define RGBToHSL wpeRgbToHsl/);
  assert.match(result, /vec3 shadows = mix\(vec3\(0\.5\),\s*tint \*/);
  assert.match(result, /vec3 selected = \(LINEAR != 0\) \?/);
  assert.match(result, /float opacity = mix\(0\.5,\s*tint\.r \* gain,/);
});

test("float compound literals are promoted while integer destinations and array indices remain integral", () => {
  const result = processWpeShader(`
    varying vec2 v_PointDelta;
    void main() {
      float scale = 1.0;
      int counter = 2;
      ivec2 indexes = ivec2(1, 2);
      float samples[4];
      v_PointDelta.x *= 100;
      scale += -2;
      counter += 2;
      indexes.x *= 100;
      samples[0] *= 2;
      gl_Position = vec4(v_PointDelta, 0.0, 1.0);
    }`, { stage: "vertex" }).source;
  assert.match(result, /v_PointDelta.x \*= 100.0;/);
  assert.match(result, /scale \+= -2.0;/);
  assert.match(result, /counter \+= 2;/);
  assert.match(result, /indexes.x \*= 100;/);
  assert.match(result, /samples\[0\] \*= 2;/);
  assert.match(result, /float samples\[4\]/);
});

test("float ternary masks, angle scales and reserved locals survive the desktop-to-ES translation", () => {
  const result = processWpeShader(`
    void main() {
      vec4 wpe_reserved_input = vec4(0.0);
      vec4 input = vec4(1.0);
      float edge = atan2(input.y, input.x) / 6.283185 * 4;
      float outside = step(0.0, edge);
      vec4 final = outside ? input : wpe_reserved_input;
      final = edge == outside ? final : input;
      gl_FragColor = final;
    }`, { stage: "fragment" }).source;
  assert.match(result, /vec4 wpe_reserved_input_local = vec4\(1\.0\)/);
  assert.match(result, /atan2\(wpe_reserved_input_local\.y, wpe_reserved_input_local\.x\) \/ 6\.283185 \* 4\.0;/);
  assert.match(result, /bool\(outside\) \? wpe_reserved_input_local : wpe_reserved_input;/);
  assert.match(result, /edge == outside \? final : wpe_reserved_input_local/);
});

test("float casts establish the type of chained literals without changing combo array sizes", () => {
  const result = processWpeShader(`
    void main() {
      float weights[QUALITY];
      float qualityNormalizer = float(QUALITY) * 0.4 + 1;
      gl_FragColor = vec4(qualityNormalizer);
    }`, { stage: "fragment", combos: { QUALITY: 8 } }).source;
  assert.match(result, /float\(QUALITY\) \* 0.4 \+ 1.0/);
  assert.match(result, /weights\[QUALITY\]/);
  assert.match(result, /#define QUALITY 8/);
});

test("an unused stage alias cannot override the live uniform type from the other stage", () => {
  const declarations = `
    uniform vec2 resolution;
    #define res resolution
    #define size res
    void main() { gl_Position = vec4(size, 0.0, 1.0); }`;
  const vertex = processWpeShader(declarations, { stage: "vertex" });
  const fragment = processWpeShader(`
    uniform float resolution;
    #if REF_RES
    #define res resolution
    #else
    #define res vec2(512.0)
    #endif
    void main() { gl_FragColor = vec4(1.0); }`, { stage: "fragment", combos: { REF_RES: 1 } });
  assert.deepEqual(vertex.uniforms.map(u => [u.name, u.type]), [["resolution", "vec2"]]);
  assert.match(vertex.source, /uniform vec2 resolution;/);
  assert.doesNotMatch(fragment.source, /uniform float resolution;/);
  assert.deepEqual(fragment.uniforms, []);
});

test("a radial transition can read a uniform-derived global constant from a helper", () => {
  const source = processWpeShader(`
    uniform float u_Feather;
    const float FEATHER = u_Feather * 0.5;
    const float radius = 1.0;
    float edge(float x) { return smoothstep(x - FEATHER, x + FEATHER, radius); }
    void main() { gl_FragColor = vec4(edge(0.5)); }`, { stage: "fragment" }).source;
  assert.match(source, /#define FEATHER \(float\(u_Feather \* 0\.5\)\)/);
  assert.match(source, /const float radius = 1\.0;/);
});

test("2D texture offsets divide by the logical resolution while explicit physical texels keep zw", () => {
  const source = processWpeShader(`
    uniform vec4 g_Texture0Resolution;
    uniform vec2 g_Offset;
    void main() {
      vec2 delta = g_Offset / g_Texture0Resolution;
      vec2 strength = (CAST2(500.0) / g_Texture0Resolution) * delta;
      gl_FragColor = vec4(strength / g_Texture0Resolution.zw, 0.0, 1.0);
    }`, { stage: "fragment" }).source;
  assert.match(source, /g_Offset\s*\/\s*g_Texture0Resolution\.xy/);
  assert.match(source, /CAST2\(500\.0\)\s*\/\s*g_Texture0Resolution\.xy/);
  assert.match(source, /strength\s*\/\s*g_Texture0Resolution\.zw/);
});
