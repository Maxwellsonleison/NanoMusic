import assert from "node:assert/strict";
import test from "node:test";
import { processWpeShader } from "../src/lib/scene/sceneShaderProcess.ts";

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
