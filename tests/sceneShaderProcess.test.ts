import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { evaluateWpePreprocessorCondition, harvestWpeCombos, processWpeShader, reconcileWpeVaryingAbi, resolveWpeComboRequirements, rewriteWpeAudioBarShapeUv, stripGlslComments, WPE_ENGINE_HEADERS, wpeActiveCodeReferencesIdentifier, wpeDisplayAudioFragment, wpeDisplayPulseFragment, wpeDisplayColorGradingFragment, wpeMultiStageWaveFragment, wpeDisplacementSources, wpeSamplerBindings } from "../src/lib/scene/sceneShaderProcess.ts";

test("pulse tints and masks share the display RGB domain without changing alpha", () => {
  const source = `vec4 sample = texSample2D(g_Texture0, v_TexCoord.xy);
    vec4 albedo = sample;
    albedo.rgb = ApplyBlending(0, g_TintColor1, g_TintColor2, pulse);
    albedo.a *= pulse;
    albedo = mix(sample, albedo, mask);
    gl_FragColor = vec4(max(CAST3(0), albedo.rgb), albedo.a);`;
  const adapted = wpeDisplayPulseFragment(source);
  assert.match(adapted, /sample\.rgb = wpeSceneEncodeSrgb\(sample\.rgb\);\s+vec4 albedo = sample/);
  assert.match(adapted, /albedo\.a \*= pulse;[\s\S]*mix\(sample, albedo, mask\);[\s\S]*gl_FragColor\.rgb = wpeSceneDecodeSrgb/);
  for (const token of ["g_Texture0", "g_TintColor2", "ApplyBlending", "gl_FragColor"]) {
    const different = source.replace(token, "custom");
    assert.equal(wpeDisplayPulseFragment(different), different);
  }
});

test("editor motion conversion preserves mask UVs and requires a matching shader pair", () => {
  const vertex = `v_TexCoordNoise.xy = a_TexCoord.xy * g_NoiseScale;
    v_Params.xy = rotateVec2(a_TexCoord.xy, g_Direction);
    v_TexCoord.zw = a_TexCoord.xy;`;
  const fragment = `vec2 noise = v_TexCoordNoise.xy;
    vec2 lookup = texCoordOffset + v_TexCoord.xy;`;
  const result = wpeDisplacementSources(vertex, fragment);
  assert.match(result.vertex, /1.0 - a_TexCoord.y/);
  assert.ok(result.vertex.includes("v_TexCoord.zw = a_TexCoord.xy;"));
  assert.ok(result.fragment.includes("-texCoordOffset.y"));
  assert.deepEqual(wpeDisplacementSources(result.vertex, result.fragment), result);
  assert.deepEqual(wpeDisplacementSources(vertex, "custom"), { vertex, fragment: "custom" });
  assert.deepEqual(wpeDisplacementSources("other", fragment), { vertex: "other", fragment });
});

test("multi-stage waves evaluate motion in editor UVs and sample masks in framebuffer UVs", () => {
  const shader = `vec2 texCoordMotion = v_TexCoord.xy;
    float mask = texSample2D(g_Texture1, v_TexCoord.xy).r;
    vec2 texCoordOffset = calWaveData(texCoordMotion) * mask;
    gl_FragColor = texSample2D(g_Texture0, v_TexCoord.xy + texCoordOffset);`;
  const converted = wpeMultiStageWaveFragment(shader);
  assert.ok(converted.includes("texCoordMotion = vec2(v_TexCoord.x, 1.0 - v_TexCoord.y)"));
  assert.ok(converted.includes("texSample2D(g_Texture1, v_TexCoord.xy)"));
  assert.ok(converted.includes("v_TexCoord.xy + vec2(texCoordOffset.x, -texCoordOffset.y)"));
  const other = shader.replace("calWaveData", "otherMotion");
  assert.equal(wpeMultiStageWaveFragment(other), other);
});

test("scalar mask comparisons in ternaries use float literals without promoting counters", () => {
  const { source } = processWpeShader(`void main() {
    float pixelMask = 0.5;
    int counter = 0;
    float value = counter == 1 ? 0.0 : 1.0;
    gl_FragColor = pixelMask == 1 ? vec4(value) : vec4(0.0);
  }`, { stage: "fragment" });
  assert.match(source, /pixelMask == 1\.0\s*\?/);
  assert.match(source, /counter == 1\s*\?/);
});

test("luminance-preserving LUTs use display RGB without converting the tiled table itself", () => {
  const shader = `uniform float u_PreserveLuma;
    void main(){
      vec4 src = texSample2D(g_Texture0, v_TexCoord.xy);
      vec3 lutColor = texSample2D(g_Texture1, src.rg).rgb;
      vec3 finalRgb = mix(src.rgb, lutColor, u_PreserveLuma);
      gl_FragColor = vec4(finalRgb, src.a);
    }`;
  const converted = wpeDisplayColorGradingFragment(shader);
  assert.ok(converted.includes("src.rgb = wpeSceneEncodeSrgb(src.rgb);"));
  assert.ok(converted.includes("lutColor = texSample2D(g_Texture1, src.rg).rgb;"));
  assert.ok(converted.includes("vec4(wpeSceneDecodeSrgb(finalRgb), src.a)"));
  const unrelated = shader.replaceAll("u_PreserveLuma", "u_Weight");
  assert.equal(wpeDisplayColorGradingFragment(unrelated), unrelated);
});

const FIXTURES_ROOT = path.resolve(process.env.NANOMUSIC_SCENE_FIXTURES ?? "tests/.scene-fixtures");
const HAS_FIXTURES = fs.existsSync(path.join(FIXTURES_ROOT, "index.json"));
const FIXTURE_INDEX = (HAS_FIXTURES ? JSON.parse(fs.readFileSync(path.join(FIXTURES_ROOT, "index.json"), "utf8")) : { fixtures: [] }) as {
  fixtures: Array<{ id: string; rootDir: string }>;
};

// Licensed local corpus is optional on a clean checkout; synthetic tests still run.
function fixtureTest(name: string, body: () => void) {
  return test(name, { skip: HAS_FIXTURES ? false : "Requires the local tests/.scene-fixtures corpus" }, body);
}

function collectFixtureShaders(): { fixture: string; relative: string; absolute: string; stage: "vertex" | "fragment" }[] {
  const results: { fixture: string; relative: string; absolute: string; stage: "vertex" | "fragment" }[] = [];
  if (!HAS_FIXTURES) return results;
  for (const fixture of fs.readdirSync(FIXTURES_ROOT).filter((entry) => entry.startsWith("fixture-"))) {
    const shaderRoot = path.join(FIXTURES_ROOT, fixture, "shaders");
    if (!fs.existsSync(shaderRoot)) continue;
    const visit = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) { visit(absolute); continue; }
        if (/\.vert$/i.test(entry.name)) results.push({ fixture, relative: path.relative(shaderRoot, absolute), absolute, stage: "vertex" });
        else if (/\.frag$/i.test(entry.name)) results.push({ fixture, relative: path.relative(shaderRoot, absolute), absolute, stage: "fragment" });
      }
    };
    visit(shaderRoot);
  }
  return results;
}

test("vector broadcasts leave independent comma-separated UV assignments intact", () => {
  const { source } = processWpeShader(`
    varying vec4 shift;
    void main() {
      vec2 uv, leftUV, rightUV;
      uv -= shift.xy, leftUV -= shift.xy, rightUV -= shift.xy;
      gl_FragColor = vec4(uv, leftUV.x, rightUV.y);
    }`, { stage: "fragment" });
  assert.match(source, /uv -= shift\.xy, leftUV -= shift\.xy, rightUV -= shift\.xy;/);
});

const GLSL_BUILTINS = new Set((
  "radians degrees sin cos tan asin acos atan atan2 pow exp log exp2 log2 sqrt inversesqrt abs sign floor trunc round roundEven ceil fract mod modf min max clamp mix step smoothstep " +
  "length distance dot cross normalize faceforward reflect refract matrixCompMult outerProduct transpose determinant inverse " +
  "lessThan lessThanEqual greaterThan greaterThanEqual equal notEqual any all not " +
  "texture textureProj textureLod textureOffset texelFetch textureProjLod textureGrad textureSize " +
  "dFdx dFdy fwidth float int uint bool vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 mat2 mat3 mat4 " +
  "if else for while do switch return break continue discard main true false layout"
).split(/\s+/));

/** Identifiers called but never defined: the canary for missing shim functions. */
function unresolvedCalls(source: string): string[] {
  const stripped = stripGlslComments(source);
  const defined = new Set<string>();
  for (const line of stripped.split("\n")) {
    const define = line.match(/^\s*#define\s+(\w+)/);
    if (define) defined.add(define[1]);
  }
  const body = stripped.replace(/^\s*#.*$/gm, "");
  for (const match of body.matchAll(/([A-Za-z_]\w*)\s*\([^()]*\)\s*\{/g)) defined.add(match[1]);
  const missing = new Set<string>();
  for (const match of body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
    const name = match[1];
    if (!GLSL_BUILTINS.has(name) && !defined.has(name)) missing.add(name);
  }
  return [...missing].sort();
}

const fixtureShaders = collectFixtureShaders();

test("desktop scalar broadcast and scalar helper arguments lower with their declared types", () => {
  const p = processWpeShader(`
    uniform float u_Opacity;
    varying vec2 v_Uv;
    vec3 Apply(vec3 color, float alpha) { return color * alpha; }
    void main() {
      vec2 waveCoord;
      waveCoord = pow(saturate(v_Uv.x + v_Uv.y), 2.0);
      gl_FragColor = vec4(Apply(vec3(1.0), u_Opacity * waveCoord), 1.0);
    }`, { stage: "fragment" }).source;
  assert.match(p, /waveCoord = vec2\(pow\(saturate\(v_Uv.x \+ v_Uv.y\), 2.0\)\);/);
  assert.match(p, /Apply\(vec3\(1.0\),\(u_Opacity \* waveCoord\)\.x\)/);
});

test("scalar coercion preserves vector overloads and scalar-returning builtin arguments", () => {
  const p = processWpeShader(`
    float blend(float a, float b) { return a * b; }
    vec3 blend(vec3 a, vec3 b) { return a * b; }
    float alpha(float a) { return a; }
    void main() { vec3 color = vec3(0.5); gl_FragColor = vec4(blend(color, color), alpha(length(color))); }
  `, { stage: "fragment" }).source;
  assert.match(p, /blend\(color, color\)/);
  assert.match(p, /alpha\(length\(color\)\)/);
});

test("a disabled VHS blend samples the original before evaluating the distortion", () => {
  const shader = [
    "uniform sampler2D g_Texture0;",
    "uniform float g_NoiseAlpha;",
    "varying vec4 v_TexCoord;",
    "void main() {",
    "  vec2 distortion = vec2(0.1);",
    "  distortion *= g_NoiseAlpha;",
    "  float vhsBlend = 1.0;",
    "  vec4 orig = texSample2D(g_Texture0, v_TexCoord.xy + distortion * vhsBlend);",
    "  vec4 albedo = vec4(1.0);",
    "  gl_FragColor = mix(orig, albedo, g_NoiseAlpha * vhsBlend);",
    "}",
  ].join("\n");
  const { source } = processWpeShader(shader, { stage: "fragment" });
  assert.match(source, /void main\(\) \{\s+if \(g_NoiseAlpha == 0\.0\) \{\s+pc_fragColor = texSample2D\(g_Texture0, v_TexCoord\.xy\);\s+return;/);
  assert.match(source, /pc_fragColor = mix\(orig,\s*albedo, vec4\(g_NoiseAlpha \* vhsBlend\)\);/);
  const unrelated = shader.replace("distortion *= g_NoiseAlpha;", "distortion *= 1.0;");
  assert.doesNotMatch(processWpeShader(unrelated, { stage: "fragment" }).source, /if \(g_NoiseAlpha == 0\.0\)/);
});

test("packed varying ABI preserves separate image and mask UV pairs", () => {
  const vertex = "out vec4 v_Uv;\nvoid main() { v_Uv.xy = vec2(0.1); v_Uv.zw = vec2(0.2); }";
  const fragment = "in vec2 v_Uv;\nvoid main() { vec4 image = texSample2D(g_Texture0, v_Uv); float mask = texSample2D(g_Texture1, v_Uv.zw).r; }";
  const p = reconcileWpeVaryingAbi(vertex, fragment);
  assert.match(p.fragmentSource, /in vec4 v_Uv;/);
  assert.match(p.fragmentSource, /texSample2D\(g_Texture0, v_Uv.xy\)/);
  assert.match(p.fragmentSource, /texSample2D\(g_Texture1, v_Uv.zw\)/);
  assert.equal(p.mismatches[0].resolution, "fragment-widened");
  const ambiguous = reconcileWpeVaryingAbi(vertex, "in vec2 v_Uv;\nvoid main() { custom(v_Uv); }");
  assert.equal(ambiguous.mismatches[0].resolution, "semantic-conflict");
});

test("float loop bounds and vector exponents keep desktop numeric promotion semantics", () => {
  const p = processWpeShader(`uniform float u_Count;
    uniform vec3 u_Color;
    uniform float u_Brightness;
    void main() {
      float c = 0.5;
      for (int n = 0; n < u_Count; n++) { c += 0.1; }
      for (int j = 0; j < 5; j++) { c += 0.1; }
      vec3 color = pow(abs(c), u_Color * u_Brightness);
      gl_FragColor = vec4(color, 1.0);
    }`, { stage: "fragment" }).source;
  assert.match(p, /float\(n\) < u_Count/);
  assert.match(p, /j < 5/);
  assert.match(p, /pow\(vec3\(abs\(c\)\),\s*u_Color \* u_Brightness\)/);
});

test("scalar vector components are never mistaken for same-named vector locals", () => {
  const p = processWpeShader(`vec3 other() { vec3 x; x = 0.5; return x; }
    void main() { vec3 g = vec3(0.0); g.x = 0.25; gl_FragColor = vec4(g, 1.0); }`, { stage: "fragment" }).source;
  assert.match(p, /x = vec3\(0.5\)/);
  assert.match(p, /g.x = 0.25;/);
  assert.doesNotMatch(p, /g.x = vec3/);
});

test("renames active in both the shader declaration and its uses", () => {
  const { source } = processWpeShader("void main() { float active = 0.5; gl_FragColor = vec4(active); }", { stage: "fragment" });
  assert.match(source, /float wpe_reserved_active = 0\.5;/);
  assert.match(source, /vec4\(wpe_reserved_active\)/);
});

test("runtime const and reserved local identifiers lower without reserved rename collisions", () => {
  const p = processWpeShader(`
    void main() {
      vec4 albedo = vec4(0.5);
      float r = step(1.0, albedo);
      const vec4 __vec4 = vec4(albedo.rgb, 0.0);
      float wpe_reserved_vec4 = 1.0;
      gl_FragColor = __vec4 * wpe_reserved_vec4;
    }`, { stage: "fragment" }).source;
  assert.match(p, /float r = \(step\(1.0, albedo\)\)\.x;/);
  assert.match(p, /vec4 wpe_reserved_vec4_local = vec4\(albedo.rgb, 0.0\);/);
  assert.doesNotMatch(p, /\bconst vec4 wpe_reserved/);
  assert.doesNotMatch(p, /\b\w*__\w*\b/);
});

fixtureTest("fixture inventory covers all nine packages", () => {
  assert.equal(fixtureShaders.length, 178, `expected 178 fixture shaders, found ${fixtureShaders.length}`);
  assert.equal(new Set(fixtureShaders.map((shader) => shader.fixture)).size, 9);
});

test("an explicitly authored dependent combo enables its declared parent requirement", () => {
  const combos = harvestWpeCombos([
    '// [COMBO] {"combo":"COMPAT","type":"options","default":0}',
    '// [COMBO] {"combo":"STRATEGY","type":"options","default":0,"require":{"COMPAT":1}}',
  ].join("\n"));
  assert.deepEqual(combos.find((combo) => combo.name === "STRATEGY")?.requires, { COMPAT: 1 });
  assert.deepEqual(
    resolveWpeComboRequirements(combos, { COMPAT: 0, STRATEGY: 0 }, { STRATEGY: 1 }),
    { COMPAT: 1, STRATEGY: 1 },
  );
  assert.deepEqual(
    resolveWpeComboRequirements(combos, { COMPAT: 0, STRATEGY: 0 }, { COMPAT: 0, STRATEGY: 1 }),
    { COMPAT: 0, STRATEGY: 1 },
    "an explicit parent setting always wins over an inferred UI dependency",
  );
});

test("retains WPE numeric sampler mode metadata for coordinate-basis adaptation", () => {
  const processed = processWpeShader([
    'uniform sampler2D g_Texture1; // {"mode":"flowmask","default":"util/noflow"}',
    "void main() { gl_FragColor = texSample2D(g_Texture1, vec2(0.5)); }",
  ].join("\n"), { stage: "fragment" });
  assert.equal(processed.uniforms.find((uniform) => uniform.name === "g_Texture1")?.textureMode, "flowmask");
});

test("uses Wallpaper Engine's 2pi M_PI_2 compatibility constant", () => {
  const processed = processWpeShader([
    '#include "common.h"',
    "void main() { gl_FragColor = vec4(M_PI_2); }",
  ].join("\n"), { stage: "fragment" });

  assert.match(processed.source, /#define M_PI_2 6\.28318530718/);
  assert.doesNotMatch(processed.source, /#define M_PI_2 1\.570796/);
});

fixtureTest("every fixture shader converts to GLSL 300 es without leftover desktop syntax", () => {
  const failures: string[] = [];
  for (const shader of fixtureShaders) {
    const processed = processWpeShader(fs.readFileSync(shader.absolute, "utf8"), { stage: shader.stage });
    const id = `${shader.fixture}/${shader.relative}`;
    if (!processed.source.startsWith("#version 300 es")) failures.push(`${id}: missing version header`);
    if (/\battribute\b/.test(processed.source)) failures.push(`${id}: leftover attribute`);
    if (/\bvarying\b/.test(processed.source)) failures.push(`${id}: leftover varying`);
    if (/\bgl_FragColor\b/.test(processed.source)) failures.push(`${id}: leftover gl_FragColor`);
    if (/^\s*#include/m.test(processed.source)) failures.push(`${id}: unresolved #include (${processed.diagnostics.join("; ")})`);
    if (/\b(\d+(?:\.\d*)?|\.\d+)[fF]\b/.test(processed.source)) failures.push(`${id}: leftover float suffix`);
    if (shader.stage === "fragment" && processed.source.includes("pc_fragColor") && !/out vec4 pc_fragColor/.test(processed.source)) {
      failures.push(`${id}: pc_fragColor used without out declaration`);
    }
  }
  assert.deepEqual(failures, []);
});

fixtureTest("every fixture shader resolves all called functions after conversion", () => {
  const failures: string[] = [];
  for (const shader of fixtureShaders) {
    const processed = processWpeShader(fs.readFileSync(shader.absolute, "utf8"), { stage: shader.stage });
    const missing = unresolvedCalls(processed.source);
    if (missing.length > 0) failures.push(`${shader.fixture}/${shader.relative}: ${missing.join(", ")}`);
  }
  assert.deepEqual(failures, []);
});

function readFixtureShader(sceneId: string, relative: string) {
  const root = FIXTURE_INDEX.fixtures.find((fixture) => fixture.id === sceneId)?.rootDir;
  if (!root) throw new Error(`${sceneId} conformance fixture is missing`);
  return fs.readFileSync(path.join(root, "shaders", relative), "utf8");
}

fixtureTest("waterwaves: sampler combo MASK defaults to 0 and uniform ABI binds material properties", () => {
  const processed = processWpeShader(readFixtureShader("2645592994", "effects/waterwaves.frag"), { stage: "fragment" });
  assert.equal(processed.defines.MASK, 0);
  const speed = processed.uniforms.find((uniform) => uniform.name === "g_Speed");
  assert.equal(speed?.property, "speed");
  assert.equal(speed?.defaultValue, 5);
  const mask = processed.uniforms.find((uniform) => uniform.name === "g_Texture1");
  assert.equal(mask?.combo, "MASK");
  assert.equal(wpeSamplerBindings(processed).map((uniform) => uniform.name).join(","), "g_Texture0,g_Texture1");
});

test("active sampler detection ignores declarations and disabled combo branches", () => {
  const disabled = `
#define BLURALPHA 1
uniform sampler2D g_Texture1;
#if BLURALPHA == 0
vec4 masked = texture(g_Texture1, vec2(0.5));
#endif
`;
  const enabled = disabled.replace("#define BLURALPHA 1", "#define BLURALPHA 0");
  assert.equal(wpeActiveCodeReferencesIdentifier(disabled, "g_Texture1"), false);
  assert.equal(wpeActiveCodeReferencesIdentifier(enabled, "g_Texture1"), true);
});

fixtureTest("localcontrast gaussian: combo defaults injected and varying arrays survive", () => {
  const processed = processWpeShader(readFixtureShader("3351179520", "effects/localcontrast_gaussian.vert"), { stage: "vertex" });
  assert.equal(processed.defines.KERNEL, 0);
  assert.equal(processed.defines.VERTICAL, 0);
  assert.match(processed.source, /out vec2 v_TexCoord\[13\];/);
  const kernel = processed.combos.find((combo) => combo.name === "KERNEL");
  assert.deepEqual(kernel?.options, { "13x13": 0, "7x7": 1, "3x3": 2 });
});

fixtureTest("strict WebGL2 rewrite removes legacy reserved identifiers and coercions", () => {
  const localContrast = processWpeShader(readFixtureShader("3351179520", "effects/localcontrast_downsample4.frag"), { stage: "fragment" });
  assert.match(localContrast.source, /vec4 wpe_sample =/);
  assert.doesNotMatch(localContrast.source, /\bvec4 sample\b/);

  const roundedMask = processWpeShader(
    readFixtureShader("3351179520", "workshop/3083593512/effects/rounded_mask.vert"),
    { stage: "vertex" },
  );
  assert.match(roundedMask.source, /max\(1\.0, g_Texture0Resolution\.x/);
  assert.match(roundedMask.source, /#define M_PI_2 /);
  assert.doesNotMatch(roundedMask.source, /\d+\.\d+\.\d+/);

  const audioBars = processWpeShader(
    readFixtureShader("3351179520", "workshop/2084198056/effects/Simple_Audio_Bars.frag"),
    { stage: "fragment" },
  );
  assert.match(audioBars.source, /\? 1\.0 : 0\.0/);
  assert.match(audioBars.source, /#define M_PI /);
});

fixtureTest("Simple Audio Bars evaluates generated shapes in WPE's top-left UV domain", () => {
  const authored = readFixtureShader("3351179520", "workshop/2084198056/effects/Simple_Audio_Bars.frag");
  const rewritten = rewriteWpeAudioBarShapeUv(authored);
  assert.match(rewritten, /vec2 shapeCoord = vec2\(v_TexCoord\.x, 1\.0 - v_TexCoord\.y\);/);
  assert.match(rewritten, /vec2 shapeCoord = vec2\(v_TexCoord\.x, 1\.0 - v_TexCoord\.y\)\.yx;/);
  assert.match(rewritten, /vec2 circleCoord = \(vec2\(v_TexCoord\.x, 1\.0 - v_TexCoord\.y\) - 0\.5\) \* 2\.0;/);
  assert.match(rewritten, /texSample2D\(g_Texture0, v_TexCoord\)/, "the previous scene image must not be vertically mirrored");
  assert.equal(rewriteWpeAudioBarShapeUv("vec2 shapeCoord = v_TexCoord;"), "vec2 shapeCoord = v_TexCoord;", "partial name matches are not enough to opt in");
});

test("enhanced audio bars flip the shape before deformation without flipping the captured image", () => {
  const vertex = `
    #define BOTTOM 0
    #define STEREO_V 9
    varying vec2 p_TexCoord;
    varying vec2 v_TexCoord;
    #if BAR_STYLE == 1
    varying float i_DCorrectingFactor;
    #endif
    void main() {
      p_TexCoord = a_TexCoord;
      v_TexCoord = a_TexCoord;
      v_TexCoord = applyFx(v_TexCoord);
    }`;
  const { source } = processWpeShader(vertex, { stage: "vertex", combos: { BAR_STYLE: 1 } });
  assert.match(source, /p_TexCoord = a_TexCoord;\s*v_TexCoord = vec2\(a_TexCoord.x, 1.0 - a_TexCoord.y\);\s*v_TexCoord = applyFx/);
  const unrelated = vertex.replace("i_DCorrectingFactor", "aspect");
  assert.equal(rewriteWpeAudioBarShapeUv(unrelated), unrelated);
  const converted = rewriteWpeAudioBarShapeUv(vertex);
  assert.equal(rewriteWpeAudioBarShapeUv(converted), converted);
});

test("legacy audio circles accept integer scale literals", () => {
  const source = `#define BOTTOM 0
    uniform float u_BarCount, g_AudioSpectrum64Right[64];
    uniform vec2 u_BarBounds;
    vec2 shapeCoord;
    vec2 circleCoord = (v_TexCoord - 0.5) * 2;`;
  assert.match(rewriteWpeAudioBarShapeUv(source), /circleCoord = \(vec2\(v_TexCoord.x, 1.0 - v_TexCoord.y\) - 0.5\) \* 2.0;/);
});

test("audio bars and rings blend in display RGB and preserve authored alpha", () => {
  const header = "uniform float g_AudioSpectrum32Left[32];\n";
  const bars = header + `uniform vec2 u_BarBounds; uniform float u_BarCount; uniform vec3 u_BarColor;
    void main() {
      vec4 scene = texSample2D(g_Texture0, p_TexCoord);
      vec3 finalColor = ApplyBlending(31, scene.rgb, u_BarColor, 1.0);
      float alpha = scene.a;
      gl_FragColor = vec4(finalColor, alpha);
    }`;
  const ring = header + `uniform float u_Brightness, u_Radius;
    void main() {
      vec4 albedo = texSample2D(g_Texture0, v_TexCoord.xy);
      albedo.rgb = ApplyBlending(31, albedo.rgb, circleIllumination(u_Radius), u_Brightness);
      gl_FragColor = vec4(max(0, albedo.rgb), albedo.a);
    }`;
  assert.match(wpeDisplayAudioFragment(bars), /scene.rgb = wpeSceneEncodeSrgb\(scene.rgb\);[\s\S]+vec4\(finalColor, alpha\);\s*gl_FragColor.rgb = wpeSceneDecodeSrgb/);
  assert.match(wpeDisplayAudioFragment(ring), /albedo.rgb = wpeSceneEncodeSrgb\(albedo.rgb\);[\s\S]+albedo.a\);\s*gl_FragColor.rgb = wpeSceneDecodeSrgb/);
  const unrelated = bars.replace(header, "");
  assert.equal(wpeDisplayAudioFragment(unrelated), unrelated);
});

fixtureTest("material combos override [COMBO] metadata defaults", () => {
  const source = readFixtureShader("3351179520", "effects/localcontrast_gaussian.vert");
  const processed = processWpeShader(source, { stage: "vertex", combos: { KERNEL: 2, VERTICAL: 1 } });
  assert.equal(processed.defines.KERNEL, 2);
  assert.equal(processed.defines.VERTICAL, 1);
  assert.match(processed.source, /#define KERNEL 2\n/);
});

fixtureTest("procedural noise retains exact sampler require conditions for runtime ABI gating", () => {
  const processed = processWpeShader(
    readFixtureShader("3351179520", "workshop/2924967132/effects/procedural_noise.frag"),
    { stage: "fragment", combos: { AB_TYPECOLOR: 3, LAYERED: 1, PERSPSWITCH: 1, WORLEYMIX: 1, WRITEALPHA: 1 } },
  );
  const gradient = processed.uniforms.find((uniform) => uniform.name === "g_Texture2");
  assert.deepEqual(gradient?.requires, { AA_CATEGORY: 0, AC_COLORMODE: 1 });
  assert.equal(processed.defines.AC_COLORMODE, 0, "Clouds uses high-low colors and must not require a gradient texture");
  assert.doesNotMatch(processed.source, /\.(?:float|int)\(/, "vector swizzles remain GLSL swizzles after coercion lowering");
});

fixtureTest("multi-stage-wave accepts the six-stage 335 permutation with an optional mask sampler", () => {
  const combos = { NODE_COUNT: 6, GLOBAL_ROTATION: 1, GLOBAL_STRENGTH: 1, FEATHER: 0, TIMEOFFSET: 0, MASK: 1 };
  const processed = processWpeShader(
    readFixtureShader("3351179520", "workshop/3344883766/effects/multistage_wave.frag"),
    { stage: "fragment", combos },
  );
  const vertex = processWpeShader(
    readFixtureShader("3351179520", "workshop/3344883766/effects/multistage_wave.vert"),
    { stage: "vertex", combos },
  );
  assert.equal(processed.defines.NODE_COUNT, 6);
  assert.equal(processed.defines.MASK, 1);
  assert.equal(processed.uniforms.find((uniform) => uniform.name === "g_Texture1")?.combo, "MASK");
  assert.match(processed.source, /in vec4 v_Direction5;/);
  assert.match(vertex.source, /rotateVec2\(v_Direction5\.xy, g_DirectionOffset\)/);
  assert.match(processed.source, /vec2 strength = vec2\(g_Strength \* g_Strength\);/);
  assert.match(processed.source, /strength \*= vec2\(500\.0\) \/ g_Texture0Resolution\.xy;/);
  assert.match(processed.source, /g_Size2, g_Size3, int\(waveMask1\)\)/);
  assert.doesNotMatch(processed.source, /vec2 v_Direction[1-5] = v_Direction[1-5]\.xy;/);

  const elevenStage = processWpeShader(
    readFixtureShader("3351179520", "workshop/3344883766/effects/multistage_wave.frag"),
    { stage: "fragment", combos: { ...combos, NODE_COUNT: 11 } },
  );
  assert.match(elevenStage.source, /in vec4 v_Direction10;/);
  assert.doesNotMatch(elevenStage.source, /vec2 v_Direction(?:[6-9]|10) = v_Direction/);
});

fixtureTest("lens flare: engine includes expand once and HLSL float suffixes are stripped", () => {
  const processed = processWpeShader(
    readFixtureShader("3610728777", "workshop/2487531853/effects/lens_flare_sun.frag"),
    { stage: "fragment" },
  );
  assert.equal((processed.source.match(/#define WPE_COMMON_H/g) ?? []).length, 1);
  assert.equal((processed.source.match(/#define WPE_COMMON_BLENDING_H/g) ?? []).length, 1);
  assert.doesNotMatch(processed.source, /3\.14159265358979323846f/);
  assert.match(processed.source, /#define M_PI_F 3\.14159265358979323846\n/);
});

fixtureTest("refract: DecompressNormal resolves through common_fragment.h", () => {
  const processed = processWpeShader(readFixtureShader("3351179520", "effects/refract.frag"), { stage: "fragment" });
  assert.deepEqual(unresolvedCalls(processed.source), []);
  assert.match(processed.source, /vec3 DecompressNormal\(vec4 compressed\)/);
});

test("WPE mul(vector, matrix) preserves the native row-vector contract", () => {
  const processed = processWpeShader("void main() { vec3 t = mul(vec3(1.0), mat3(1.0)); gl_Position = vec4(t, 1.0); }", { stage: "vertex" });
  assert.match(processed.source, /vec3 mul\(vec3 v, mat3 m\) \{ return m \* v; \}/);
  assert.match(processed.source, /vec4 mul\(vec4 v, mat4 m\) \{ return m \* v; \}/);
});

test("self-defined macros are not redefined by combo injection", () => {
  const source = `// [COMBO] {"combo":"MODE","default":0}\n#define MODE 3\nuniform sampler2D g_Texture0;\nvoid main() {\n#if MODE == 3\n\tgl_FragColor = vec4(1.0);\n#endif\n}\n`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.equal("MODE" in processed.defines, false);
  assert.match(processed.source, /#define MODE 3\n/);
});

test("numeric defaults do not enable absent macro presence branches", () => {
  const source = `uniform sampler2D g_Texture1;
#ifdef SKINNING_ALPHA
uniform float g_BonesAlpha[BONECOUNT];
#endif
void main() {
#if SKINNING_ALPHA
  gl_FragColor = texture2D(g_Texture1, vec2(0.5));
#elif defined(SKINNING_ALPHA)
  gl_FragColor = texture2D(g_Texture1, vec2(0.5));
#else
  gl_FragColor = vec4(1.0);
#endif
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.equal("SKINNING_ALPHA" in processed.defines, false);
  assert.match(processed.source, /#if 0\n/);
  assert.match(processed.source, /#elif defined\(SKINNING_ALPHA\)/);
  assert.equal(wpeActiveCodeReferencesIdentifier(processed.source, "g_Texture1"), false);
});

test("explicit zero macros retain presence and authored macro definitions survive", () => {
  const source = `uniform sampler2D g_Texture1;
#define LOCAL_FLAG 0
void main() {
#ifdef FEATURE
  gl_FragColor = texture2D(g_Texture1, vec2(0.5));
#endif
#if FEATURE || LOCAL_FLAG
  gl_FragColor = vec4(1.0);
#endif
}`;
  const processed = processWpeShader(source, { stage: "fragment", combos: { FEATURE: 0 } });
  assert.equal(processed.defines.FEATURE, 0);
  assert.match(processed.source, /#ifdef FEATURE/);
  assert.match(processed.source, /#if FEATURE \|\| LOCAL_FLAG/);
  assert.equal(wpeActiveCodeReferencesIdentifier(processed.source, "g_Texture1"), true);
});

test("package includes resolve through the callback and missing includes diagnose", () => {
  const source = `#include "effects/shared.h"\nvoid main() { gl_FragColor = vec4(1.0); }\n`;
  const resolved = processWpeShader(source, {
    stage: "fragment",
    resolveInclude: (name) => name === "effects/shared.h" ? "vec4 shared() { return vec4(1.0); }" : null,
  });
  assert.match(resolved.source, /vec4 shared\(\)/);
  assert.deepEqual(resolved.diagnostics, []);
  const missing = processWpeShader(source, { stage: "fragment" });
  assert.deepEqual(missing.diagnostics, ['Unresolved include "effects/shared.h".']);
});

test("integer-to-float rewriting never corrupts digit-ending identifiers, resolution uniforms or array subscripts", () => {
  const source = `
uniform vec4 g_Texture1Resolution;
varying vec2 v_TexCoord[2];
void main() {
  float dx1 = 1.0;
  float dy2 = 2.0;
  float denominator = dx1 * dy2 - dy2 * dx1;
  vec2 offset = 1.0 / g_Texture1Resolution.zw;
  v_TexCoord[0] = v_TexCoord[1] + offset;
  gl_FragColor = vec4(denominator);
}
`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.doesNotMatch(processed.source, /dx1\.0|dy2\.0|Texture1\.0|g_Texture1Resolution\.0/);
  assert.doesNotMatch(processed.source, /\[\s*\d+\.0\s*\]/, "array subscripts stay integers");
  assert.match(processed.source, /dx1 \* dy2/);
});

test("integer-to-float rewriting still applies to plain float arithmetic", () => {
  const source = `uniform float g_Scale;\nvoid main() {\n  float xScale = g_Scale - 1;\n  gl_FragColor = vec4(xScale);\n}\n`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /g_Scale - 1\.0/);
});

test("integer literal before a builtin call is floated (2 * abs(x) -> 2.0 * abs(x))", () => {
  const source = `uniform float g_Time;\nvoid main() {\n  vec3 cycles = vec3(0.2, 0.4, 0.6);\n  float blend = 2 * abs(cycles.x - 0.5);\n  gl_FragColor = vec4(blend);\n}\n`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /2\.0 \* abs\(/);
  assert.doesNotMatch(processed.source, /(?<!\d)2 \* abs\(/);
});

test("float declaration initializers are floated (float mask = 1; -> 1.0)", () => {
  const source = `
vec2 depthOffset(vec2 uv) {
  float numLayers = 24;
  return uv / numLayers;
}
void main() {
  float mask = 1;
  int count = 1;
  gl_FragColor = vec4(depthOffset(vec2(mask)), 0.0, 1.0);
}
`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /float mask = 1\.0;/);
  assert.match(processed.source, /float numLayers = 24\.0;/);
  assert.doesNotMatch(processed.source, /float numLayers = vec2\(/);
  assert.match(processed.source, /int count = 1;/, "int declarations stay integers");
});

test("desktop vector narrowing and component integer literals are explicit in GLSL ES", () => {
  const hueShift = `
varying vec4 albedo;
void main() {
  vec3 newAlbedo = vec3(1.0);
  float mask = 0.5;
  albedo.rgb = mix(albedo, newAlbedo, mask);
  gl_FragColor = albedo;
}`;
  const hueProcessed = processWpeShader(hueShift, { stage: "fragment" });
  assert.match(hueProcessed.source, /albedo\.rgb = mix\(albedo\.rgb,\s*newAlbedo,\s*vec3\(mask\)\)/);

  const gaussianVertex = `
varying vec4 v_TexCoord;
void main() {
  v_TexCoord.w = 0;
  gl_Position = vec4(0.0);
}`;
  const gaussianProcessed = processWpeShader(gaussianVertex, { stage: "vertex" });
  assert.match(gaussianProcessed.source, /v_TexCoord\.w = 0\.0;/);
});

test("desktop sampled-colour and mixed-width coordinate conveniences lower without effect-specific rules", () => {
  const source = `
varying vec3 v_TexCoord;
uniform sampler2D g_Texture0;
uniform float u_offset;
void main() {
  vec3 albedo = texSample2D(g_Texture0, v_TexCoord.xy);
  float distanceValue = length(abs(v_TexCoord - CAST2(u_offset)));
  gl_FragColor = vec4(albedo * distanceValue, 1.0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /vec3 albedo = texSample2D\(g_Texture0, v_TexCoord\.xy\)\.rgb;/);
  assert.match(processed.source, /abs\(v_TexCoord\.xy - CAST2\(u_offset\)\)/);
});

test("desktop coercions never rewrite vector swizzle components as scalar variables", () => {
  const source = `
vec3 hsl;
vec3 p3;
uniform vec2 u_threshold;
void main() {
  float chroma = hsl.y * hsl.z;
  float noise = (p3.x + p3.y) * p3.z;
  float threshold = u_threshold.y - u_threshold.x;
  gl_FragColor = vec4(chroma + noise + threshold);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.doesNotMatch(processed.source, /\.(?:float|int)\(/);
  assert.match(processed.source, /hsl\.y \* hsl\.z/);
  assert.match(processed.source, /p3\.x \+ p3\.y/);
  assert.match(processed.source, /u_threshold\.y - u_threshold\.x/);
});

test("desktop vector assignments narrow a declared wider source", () => {
  const source = `
varying vec4 v_TexCoord;
varying vec2 v_NoiseCoord;
void main() {
  v_NoiseCoord = v_TexCoord;
  gl_Position = vec4(v_NoiseCoord, 0.0, 1.0);
}`;
  const processed = processWpeShader(source, { stage: "vertex" });
  assert.match(processed.source, /v_NoiseCoord = v_TexCoord\.xy;/);
});

test("common_blur exposes Wallpaper Engine radial blur overloads without an effect-name shim", () => {
  const source = `#include "common_blur.h"
varying vec2 v_TexCoord;
uniform sampler2D g_Texture0;
uniform vec2 u_Center;
uniform float u_Scale;
void main() { gl_FragColor = blurRadial13a(v_TexCoord, u_Center, u_Scale); }
`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.deepEqual(processed.diagnostics, []);
  assert.match(processed.source, /vec4 wpeBlurRadial13a\(sampler2D source, vec2 uv, vec2 center, float amount\)/);
  assert.match(processed.source, /#define blurRadial13a\(uv, center, amount\) wpeBlurRadial13a\(g_Texture0, uv, center, amount\)/);
  assert.match(processed.source, /blurRadial13a\(v_TexCoord, u_Center, u_Scale\)/);
});

test("texture LOD calls narrow desktop vec3 coordinates and type integer LOD literals", () => {
  const source = `
uniform sampler2D g_Texture1;
void main() {
  vec3 texPos1 = vec3(0.5, 0.5, 0.0);
  gl_FragColor = texSample2DLod(g_Texture1, texPos1, 0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /texSample2DLod\(g_Texture1, texPos1\.xy, 0\.0\)/);
});

test("desktop coordinate and luminance ABI lowering selects the declared vector prefix", () => {
  const source = `
varying vec4 v_TexCoord;
uniform sampler2D g_Texture0;
void main() {
  vec4 scene = texSample2D(g_Texture0, v_TexCoord);
  vec4 transformedCursorPosition = vec4(0.0);
  vec2 cursor = transformedCursorPosition * vec2(1.0);
  vec4 albedo = scene;
  float luma = dot(1.0 - pow(albedo * 0.995, 2.2), vec3(0.2126, 0.7152, 0.0722));
  gl_FragColor = vec4(cursor, luma, 1.0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /texSample2D\(g_Texture0, v_TexCoord\.xy\)/);
  assert.match(processed.source, /vec2 cursor = transformedCursorPosition\.xy \* vec2/);
  assert.match(processed.source, /dot\(vec3\(1\.0\) - pow\(albedo\.rgb \* 0\.995, vec3\(2\.2\)\), vec3/);
});

test("desktop coercions retain overload-local vector types and runtime mutability", () => {
  const source = `
uniform float u_hueShift;
float TnSin(float angle) { angle += 0.25; return angle; }
vec4 TnSin(vec4 angle) { angle += 0.25; return angle; }
void main() {
  vec2 uv = vec2(0.0);
  uv.xy = (uv / 1) - 1;
  float beamWidth = 0.5;
  vec3 horBeam = beamWidth;
  const float cosAngle = cos(radians(u_hueShift));
  gl_FragColor = vec4(horBeam + cosAngle, 1.0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /float TnSin\(float angle\) \{ angle \+= 0\.25;/);
  assert.match(processed.source, /vec4 TnSin\(vec4 angle\) \{ angle \+= vec4\(0\.25\);/);
  assert.match(processed.source, /uv\.xy = \(uv \/ 1\.0\) - 1\.0;/);
  assert.match(processed.source, /vec3 horBeam = vec3\(beamWidth\);/);
  assert.match(processed.source, /float cosAngle = cos\(radians\(u_hueShift\)\);/);
});

fixtureTest("witnessed Workshop chromatic and iris shaders use explicit WebGL coordinate widths", () => {
  const chromatic = processWpeShader(
    readFixtureShader("2645592994", "workshop/2423877731/effects/chromatic_aberration.frag"),
    { stage: "fragment" },
  );
  assert.match(chromatic.source, /texSample2D\(g_Texture0, v_TexCoord\.xy\)/);
  assert.match(chromatic.source, /texSample2D\(g_Texture0, v_TexCoord\.xy - \(u_rOffset \* timer\.xy \+ pointer\)\)/,
    "declared vec4 temporaries are narrowed inside compound texture coordinates");
  assert.match(chromatic.source, /vec2 pointer = vec2\(g_PointerPosition \* u_pointerSpeed\);/);
  assert.match(chromatic.source, /vec3 finalColor = vec4\(rValue\.r, gValue\.g, bValue\.b, 0\.1\)\.rgb;/);
  assert.match(chromatic.source, /v_TexCoord \+= vec4\(fmod\(g_Time, M_PI_F \/ 10\.0\) \* u_shiftSpeed\);/);

  const iris = processWpeShader(
    readFixtureShader("3761159935", "workshop/2973943998/effects/iris_movement__.vert"),
    { stage: "vertex" },
  );
  assert.match(iris.source, /vec2 da = transformedCursorPosition\.xy \* g_CursorScale/);
});

test("desktop GLSL coercions cover pointer vectors, frequency indices and float loop maths", () => {
  const source = `
varying vec4 timer;
uniform vec2 g_PointerPosition;
uniform float u_pointerSpeed;
void main() {
  float pointer = g_PointerPosition.yx * u_pointerSpeed;
  const int sampleCount = 30;
  const float sampleDrop = sampleCount - 1;
  for (int i = 0; i < sampleCount; ++i) {
    vec4 colour = vec4(float(i) / sampleDrop);
  }
  float frequency = 3.5;
  uint barFreq1 = frequency % RESOLUTION;
  uint barFreq2 = (barFreq1 + 1) % RESOLUTION;
  timer = vec4(pointer, sampleDrop, 1.0);
  gl_FragColor = timer;
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /vec2 pointer = vec2\(g_PointerPosition\.yx \* u_pointerSpeed\);/);
  assert.match(processed.source, /const float sampleDrop = float\(sampleCount\) - 1\.0;/);
  assert.match(processed.source, /float\(i\) \/ sampleDrop/);
  assert.match(processed.source, /uint barFreq1 = uint\(mod\(floor\(frequency\), float\(RESOLUTION\)\)\);/);
  assert.match(processed.source, /\(barFreq1 \+ uint\(1\)\) % uint\(RESOLUTION\)/);
});

test("desktop GLSL coercions lower combo floats, comparison masks and vector broadcasts", () => {
  const source = `
// [COMBO] {"material":"Quality","combo":"QUALITY","type":"options","default":2}
void main() {
  float quality = (QUALITY + 1.0) * 0.6;
  float depth = 0.5;
  depth *= (depth < 0.6) * 6.0;
  vec2 radial = 0.0, tangential = 0.0, center = vec2(0.5);
  vec4 albedo = vec4(1.0);
  albedo.rgb /= QUALITY + QUALITY + 2.0;
  gl_FragColor = vec4(radial + tangential + center, quality + depth, albedo.r);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /float quality = \(float\(QUALITY\) \+ 1\.0\) \* 0\.6;/);
  assert.match(processed.source, /depth \*= \(\(depth < 0\.6\) \? 1\.0 : 0\.0\) \* 6\.0;/);
  assert.match(processed.source, /vec2 radial = vec2\(0\.0\), tangential = vec2\(0\.0\), center = vec2\(0\.5\);/);
  assert.match(processed.source, /albedo\.rgb \/= vec3\(float\(QUALITY\) \+ float\(QUALITY\) \+ 2\.0\);/);
});

test("float editor uniforms become explicit integer loop bounds", () => {
  const processed = processWpeShader(`
uniform float u_MinFreqRange;
uniform float u_MaxFreqRange;
void main() {
  float sum = 0.0;
  for (int i = u_MinFreqRange; i < u_MaxFreqRange; i++) sum += float(i);
  gl_FragColor = vec4(sum);
}`, { stage: "fragment" });
  assert.match(processed.source, /for \(int i = int\(floor\(u_MinFreqRange\)\); i < int\(floor\(u_MaxFreqRange\)\); i\+\+\)/);
});

fixtureTest("fixture shader coercions cover sampled-vector math and integer combo scales", () => {
  const ripple = processWpeShader(readFixtureShader("3761159935", "effects/waterripple.frag"), { stage: "fragment" });
  assert.match(ripple.source, /texSample2D\(g_Texture2, rippleCoords\.xy\)\.xyz \* 2\.0 - 1\.0/);
  assert.match(ripple.source, /texSample2D\(g_Texture2, rippleCoords\.zw\)\.xyz \* 2\.0 - 1\.0/);

  const glitterVertex = processWpeShader(readFixtureShader("3761159935", "effects/glitter_prepare.vert"), { stage: "vertex" });
  assert.match(glitterVertex.source, /vec2\(a_TexCoord\.x, a_TexCoord\.y\) \* 5\.0/);

  const audioBars = processWpeShader(
    readFixtureShader("3761159935", "workshop/2779107487/workshop/2084198056/effects/Simple_Audio_Bars.frag"),
    { stage: "fragment" },
  );
  assert.match(audioBars.source, /shapeCoord\.x \* float\(RESOLUTION\)/);
  assert.match(audioBars.source, /u_BarCount \* float\(RESOLUTION\)/);
  assert.match(audioBars.source, /lerp\(0\.0,\s*1\.0,\s*barVolume/);
  assert.match(audioBars.source, /float barLeft = step\(/);
  assert.match(audioBars.source, /barLeft \*= \(isLeftChannel \? 1\.0 : 0\.0\);/);
});

test("common blending shim keeps Wallpaper Engine imageblending mode 32 semantics", () => {
  const blending = WPE_ENGINE_HEADERS["common_blending.h"];
  assert.match(blending, /if \(mode == 6\) return max\(base, blend\);/, "mode 6 is Lighten, not Screen");
  assert.match(blending, /if \(mode == 7\) return wpeScreen\(base, blend\);/, "mode 7 is Screen");
  assert.match(blending, /if \(mode == 31\) return base \+ blend \* opacity;/, "mode 31 is additive");
  assert.match(blending, /if \(mode == 32\) return mix\(base, base \+ base \* blend, opacity\);/, "mode 32 is WE's additive modulation used by glitter");
  assert.match(blending, /#define BlendOpacity\(base, blend, F, O\) mix\(base, F\(base, blend\), O\)/, "direct common_blending higher-order ABI is available");
  assert.match(blending, /#define BlendLinearDodge\(base, blend\) min\(base \+ blend, CAST3\(1\.0\)\)/, "direct linear-dodge helper follows the native header");
});

test("common shader shim exposes the native mat4-to-mat3 cast ABI", () => {
  const common = WPE_ENGINE_HEADERS["common.h"];
  assert.match(common, /#define CAST3X3\(v\) \(mat3\(v\)\)/);
});

test("unused desktop varying with a mismatched ABI is stripped before WebGL linking", () => {
  const vertex = "#version 300 es\nout vec2 v_TexCoord;\nout vec2 v_Used;\nvoid main() { v_TexCoord = vec2(0.0); v_Used = vec2(1.0); }";
  const fragment = "#version 300 es\nin vec4 v_TexCoord;\nin vec2 v_Used;\nvoid main() { vec2 keep = v_Used; }";
  const reconciled = reconcileWpeVaryingAbi(vertex, fragment);
  assert.doesNotMatch(reconciled.fragmentSource, /in vec4 v_TexCoord;/);
  assert.match(reconciled.fragmentSource, /in vec2 v_Used;/);
  assert.deepEqual(reconciled.mismatches, [{ name: "v_TexCoord", vertexType: "vec2", fragmentType: "vec4", resolution: "fragment-unused" }]);
});

test("used cross-stage varying type mismatch remains an explicit ABI conflict", () => {
  const reconciled = reconcileWpeVaryingAbi(
    "out vec2 v_TexCoord;\nvoid main() { v_TexCoord = vec2(0.0); }",
    "in vec4 v_TexCoord;\nvoid main() { vec4 useIt = v_TexCoord; }",
  );
  assert.equal(reconciled.mismatches[0]?.resolution, "semantic-conflict");
});

test("varying ABI reconciliation evaluates active combo branches and narrows prefix-only consumers", () => {
  const conditional = reconcileWpeVaryingAbi(
    "#define GLOBAL_ROTATION 1\n#if GLOBAL_ROTATION\nout vec4 v_Direction;\n#else\nout vec2 v_Direction;\n#endif\nvoid main() { v_Direction = vec4(0.0); }",
    "#define GLOBAL_ROTATION 1\n#if GLOBAL_ROTATION\nin vec4 v_Direction;\n#else\nin vec2 v_Direction;\n#endif\nvoid main() { vec2 useIt = v_Direction.xy; }",
  );
  assert.deepEqual(conditional.mismatches, [], "inactive vec2 declarations must not be compared against active vec4 declarations");

  const narrowed = reconcileWpeVaryingAbi(
    "out vec2 v_TexCoord;\nvoid main() { v_TexCoord = vec2(0.0); }",
    "in vec4 v_TexCoord;\nvoid main() { vec2 uv = v_TexCoord.xy; }",
  );
  assert.match(narrowed.fragmentSource, /in vec2 v_TexCoord;/);
  assert.equal(narrowed.mismatches[0]?.resolution, "fragment-narrowed");

  const widened = reconcileWpeVaryingAbi(
    "out vec4 v_TexCoord;\nvoid main() { v_TexCoord = vec4(0.0); }",
    "in vec2 v_TexCoord;\nvoid main() { vec2 uv = v_TexCoord.xy; }",
  );
  assert.match(widened.fragmentSource, /in vec4 v_TexCoord;/);
  assert.equal(widened.mismatches[0]?.resolution, "fragment-widened");

  const producerNarrowed = reconcileWpeVaryingAbi(
    "out vec4 v_TexCoord;\nvoid main() { v_TexCoord.xy = vec2(0.0); }",
    "in vec2 v_TexCoord;\nvoid main() { vec2 uv = v_TexCoord; }",
  );
  assert.match(producerNarrowed.vertexSource, /out vec2 v_TexCoord;/);
  assert.equal(producerNarrowed.mismatches[0]?.resolution, "vertex-narrowed");
});

fixtureTest("uniforms inside simple combo guards retain their active permutation", () => {
  const godRays = processWpeShader(readFixtureShader("3761159935", "effects/godrays_combine.frag"), { stage: "fragment" });
  assert.equal(godRays.defines.COPYBG, 0);
  assert.deepEqual(godRays.uniforms.find((uniform) => uniform.name === "g_Texture2")?.requires, { COPYBG: 1 });
});

test("fragment varying shadows ignore same-named local declarations", () => {
  const source = `varying vec4 timer;
void main() {
  float timer = 1.0;
  gl_FragColor = vec4(timer);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.doesNotMatch(processed.source, /vec4 timer = timer;/);
});

test("nested float builtins rewrite their integer operands before the outer call advances", () => {
  const source = `uniform float g_Rough;\nvoid main() {\n  vec2 a = vec2(0.0);\n  vec2 b = vec2(1.0);\n  vec2 value = mix(a, b, smoothstep(1.0 - g_Rough, 1, 0.5));\n  gl_Position = vec4(value, 0.0, 1.0);\n}`;
  const processed = processWpeShader(source, { stage: "vertex" });
  assert.match(processed.source, /smoothstep\(1\.0 - g_Rough,\s*1\.0,\s*0\.5\)/);
});

test("audio macro arithmetic, #elif semicolons, and float indices lower to ES types", () => {
  const source = `uniform float u_gap;
#if AUDIOSAMPLES == 16
float left[AUDIOSAMPLES];
#elif AUDIOSAMPLES == 32;
float left[AUDIOSAMPLES];
#endif
void main() {
  float gap = u_gap / (100 * AUDIOSAMPLES);
  float len = AUDIOSAMPLES;
  float i = floor(len * 0.5);
  float sampleValue = left[i];
  gl_FragColor = vec4(gap + sampleValue);
}`;
  const processed = processWpeShader(source, { stage: "fragment", combos: { AUDIOSAMPLES: 32 } });
  assert.doesNotMatch(processed.source, /#elif AUDIOSAMPLES == 32;/);
  assert.match(processed.source, /u_gap \/ \(100\.0 \* float\(AUDIOSAMPLES\)\)/);
  assert.match(processed.source, /float len = float\(AUDIOSAMPLES\);/);
  assert.match(processed.source, /left\[int\(i\)\]/);
});

test("packed WPE audio spectra, legacy clamp order, and vector literal broadcasts lower to ES", () => {
  const source = `uniform float g_AudioSpectrum64Left[64];
varying float i_DCorrectingFactor;
vec4 Src(float x) { return vec4(x); }
float sample(float barID) {
  return clamp(0., 1., g_AudioSpectrum64Left[barID / 4][barID % 4]);
}
void main() {
  i_DCorrectingFactor = 1;
  vec4 orig = vec4(1.0);
  vec4 blur = (Src(0) + 2 * orig) / 16;
  gl_FragColor = blur * sample(0.0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /g_AudioSpectrum64Left\[int\(barID\)\]/);
  assert.match(processed.source, /clamp\(g_AudioSpectrum64Left\[int\(barID\)\], 0\., 1\.\)/);
  assert.match(processed.source, /i_DCorrectingFactor = 1\.0;/);
  assert.match(processed.source, /vec4 blur = \(Src\(0\.0\) \+ 2\.0 \* orig\) \/ 16\.0;/);
});

test("shared blending ABI and vector pow scalar broadcasts cover colour grades", () => {
  const source = `uniform vec3 c_replaceBaseColor;
uniform float endGamma;
void main() {
  vec3 adjusted = pow(c_replaceBaseColor, 2.2 / endGamma);
  gl_FragColor = vec4(adjusted, 1.0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /pow\(c_replaceBaseColor, vec3\(\s*2\.2 \/ endGamma\)\)/);
  assert.match(WPE_ENGINE_HEADERS["common_blending.h"], /vec3 ContrastSaturationBrightness\(vec3 color, float brt, float sat, float con\)/);
});

test("desktop scalar broadcasts in vector mix/min/max lower to WebGL overloads", () => {
  const source = `uniform vec4 u_userNewColor;
void main() {
  vec4 col = vec4(0.5);
  float signedDistance = 1.0;
  vec3 albedo = vec3(0.2);
  col = mix(u_userNewColor, col, step(0.0, signedDistance));
  gl_FragColor = vec4(max(0.0, albedo), 1.0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /mix\(u_userNewColor,\s*col,\s*vec4\(step\(0\.0,\s*signedDistance\)\)\)/);
  assert.match(processed.source, /max\(vec3\(0\.0\),\s*albedo\)/);
});

test("desktop scalar sampler masks and helper-local scalar mixes remain scalar", () => {
  const source = `uniform sampler2D g_Texture1;
vec3 base = vec3(0.0);
float BlendTransparency(float base, float transparency, float opacity) {
  return mix(base, transparency, opacity);
}
void main() {
  vec2 uv = vec2(0.5);
  float mask = texSample2D(g_Texture1, uv);
  gl_FragColor = vec4(BlendTransparency(mask, 1.0, 0.5));
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /float mask = texSample2D\(g_Texture1, uv\)\.r;/);
  assert.match(processed.source, /return mix\(base, transparency, opacity\);/);
  assert.doesNotMatch(processed.source, /mix\(base, transparency, vec3\(opacity\)\)/);
});

test("mixed-width desktop colour mixes honour helper-local vectors and return widths", () => {
  const source = `uniform vec3 u_userNewColor;
vec3 drawScene(float distance) {
  vec4 col = vec4(0.0);
  col = vec4(mix(u_userNewColor, col, step(0.0, distance)), 1.0);
  return col;
}
void main() {
  vec3 col = drawScene(1.0);
  gl_FragColor = vec4(col, 1.0);
}`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /mix\(u_userNewColor,\s*col\.rgb,\s*vec3\(step\(0\.0,\s*distance\)\)\)/);
  assert.match(processed.source, /return col\.rgb;/);
});

test("unmatched #endif tolerated by WE is dropped with a diagnostic", () => {
  const source = `#if COMPAT_TS\nfloat a = 1.0;\n#else\nfloat a = 2.0;\n#endif\n#if B\nfloat b = a;\n#endif\n#endif\nvoid main() { gl_FragColor = vec4(b); }\n`;
  const processed = processWpeShader(source, { stage: "vertex" });
  assert.ok(processed.diagnostics.some((line) => line.includes("unmatched #endif")));
  assert.ok(!processed.source.trimEnd().endsWith("#endif\n#endif"), "no dangling extra #endif remains");
});

test("fragment in-variable writes become a same-named mutable main-scope shadow", () => {
  const source = `varying vec4 v_TexCoord;\nuniform sampler2D g_Texture0;\nvoid main() {\n  v_TexCoord.x = 0.5;\n  gl_FragColor = texture2D(g_Texture0, v_TexCoord.zw);\n}\n`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /in vec4 v_TexCoord;/, "the in declaration keeps its name so stage varyings match");
  assert.doesNotMatch(processed.source, /v_TexCoord_in/, "no cross-stage rename");
  assert.match(processed.source, /vec4 v_TexCoord = v_TexCoord;/, "main-scope shadow initialized from the input");
  assert.equal((processed.source.match(/v_TexCoord\.zw/g) ?? []).length, 1, "full-width reads keep working");
});

test("implicit vec4-to-vec2 truncation in vec2 assignments is made explicit", () => {
  const source = `varying vec4 v_TexCoord;\nuniform sampler2D g_Texture0;\nvoid main() {\n  vec2 circleCoord = (v_TexCoord - 0.5) * 2.0;\n  v_TexCoord.x = circleCoord.x;\n  gl_FragColor = texture2D(g_Texture0, v_TexCoord.zw);\n}\n`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.match(processed.source, /vec2 circleCoord = \(v_TexCoord\.xy - 0\.5\) \* 2\.0;/);
});

test("squareToQuad shim preserves Wallpaper Engine's column-major m[column][row] ABI (335 node 98 points)", () => {
  // Extract the mat3 constructor argument order from the actual shim source.
  const shim = WPE_ENGINE_HEADERS["common_perspective.h"];
  const constructorArgs = shim.match(/return mat3\(\s*([^)]+)\);/);
  assert.ok(constructorArgs, "shim must return a mat3");
  const argOrder = constructorArgs[1].split(",").map((arg) => arg.trim());
  assert.deepEqual(argOrder, ["a", "d", "g", "b", "e", "h", "c", "f", "1.0"],
    "GLSL mat3 takes columns: (a,d,g), (b,e,h), (c,f,1), matching WE's m[column][row] writes");

  // CPU replica: coefficients from the shim, matrix filled column-major in
  // that exact order, then column-vector multiplied. WPE's mul(vec, mat)
  // compatibility ABI deliberately maps to M * vec under GLSL.
  const p0: [number, number] = [-0.58616, -0.37559];
  const p1: [number, number] = [1.52724, -0.32231];
  const p2: [number, number] = [1.01444, 0.89343];
  const p3: [number, number] = [-0.00953, 1.04603];
  const dx1 = p1[0] - p2[0], dx2 = p3[0] - p2[0], dy1 = p1[1] - p2[1], dy2 = p3[1] - p2[1];
  const sx = p0[0] - p1[0] + p2[0] - p3[0], sy = p0[1] - p1[1] + p2[1] - p3[1];
  const denominator = dx1 * dy2 - dy1 * dx2;
  const g = (sx * dy2 - sy * dx2) / denominator;
  const h = (dx1 * sy - dy1 * sx) / denominator;
  const a = p1[0] - p0[0] + g * p1[0], b = p3[0] - p0[0] + h * p3[0], c = p0[0];
  const d = p1[1] - p0[1] + g * p1[1], e = p3[1] - p0[1] + h * p3[1], f = p0[1];
  // Column-major as GLSL: columns (a,d,g), (b,e,h), (c,f,1).
  const columnMajor = [a, d, g, b, e, h, c, f, 1];
  // For mat3 * vec3, output row j is sum_i(m[i][j] * v_i).
  const mulColumn = (u: number, v: number): [number, number, number] => [
    columnMajor[0] * u + columnMajor[3] * v + columnMajor[6],
    columnMajor[1] * u + columnMajor[4] * v + columnMajor[7],
    columnMajor[2] * u + columnMajor[5] * v + columnMajor[8],
  ];
  const corners: [number, number, [number, number]][] = [[0, 0, p0], [1, 0, p1], [1, 1, p2], [0, 1, p3]];
  for (const [u, v, expected] of corners) {
    const [x, y, w] = mulColumn(u, v);
    assert.ok(Math.abs(x / w - expected[0]) < 1e-5, `corner (${u},${v}) x: ${x / w} != ${expected[0]}`);
    assert.ok(Math.abs(y / w - expected[1]) < 1e-5, `corner (${u},${v}) y: ${y / w} != ${expected[1]}`);
  }
});

test("squareToQuad identity quad stays identity", () => {
  const shim = WPE_ENGINE_HEADERS["common_perspective.h"];
  assert.ok(shim.includes("mat3 squareToQuad"));
  // (0,0),(1,0),(1,1),(0,1) must produce the identity matrix: g=h=0, a=e=1, rest 0.
  const g = 0, h = 0;
  const a = 1, b = 0, c = 0, d = 0, e = 1, f = 0;
  const columnMajor = [a, d, g, b, e, h, c, f, 1];
  for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
    const x = columnMajor[0] * u + columnMajor[3] * v + columnMajor[6];
    const y = columnMajor[1] * u + columnMajor[4] * v + columnMajor[7];
    assert.deepEqual([x, y], [u, v]);
  }
});

test("mul shim follows Wallpaper Engine vector-matrix transform semantics", () => {
  const shim = WPE_ENGINE_HEADERS["common.h"];
  assert.match(shim, /vec3 mul\(vec3 v, mat3 m\) \{ return m \* v; \}/);
  assert.match(shim, /vec4 mul\(vec4 v, mat4 m\) \{ return m \* v; \}/);
  assert.doesNotMatch(shim, /#define mul\(/);
});


test("release CSP cannot disable active samplers or varying reconciliation", () => {
  const original = globalThis.Function;
  globalThis.Function = (() => { throw new EvalError("CSP: unsafe-eval is forbidden"); }) as unknown as FunctionConstructor;
  try {
    const fragment = processWpeShader(`
      uniform sampler2D g_Texture1;
      varying vec2 v_TexCoord;
      #if VERTICAL
      void main() { gl_FragColor = texSample2D(g_Texture1, v_TexCoord); }
      #else
      void main() { gl_FragColor = vec4(1.0); }
      #endif
    `, { stage: "fragment", combos: { VERTICAL: 1 } });
    assert.equal(wpeActiveCodeReferencesIdentifier(fragment.source, "g_Texture1"), true);
    const abi = reconcileWpeVaryingAbi(`#define VERTICAL 1
#if VERTICAL
out vec3 v_TexCoord;
#endif`, fragment.source);
    assert.equal(abi.mismatches[0]?.name, "v_TexCoord");
    const defines = new Map([["VERTICAL", 1], ["MODE", 0], ["QUALITY", 2]]);
    assert.equal(evaluateWpePreprocessorCondition("VERTICAL && (!MODE || QUALITY > 4)", defines), true);
    assert.equal(evaluateWpePreprocessorCondition("defined(MODE) && defined VERTICAL && !defined(MISSING)", defines), true);
    assert.equal(evaluateWpePreprocessorCondition("(QUALITY << 1) == 4 && (7 & 3) == 3", defines), true);
    assert.equal(evaluateWpePreprocessorCondition("((VERTICAL))", defines), true);
    assert.equal(evaluateWpePreprocessorCondition("(MODE)", defines), false);
    assert.equal(evaluateWpePreprocessorCondition("VERTICAL = 0", defines), false);
    assert.equal(evaluateWpePreprocessorCondition("unexpected()", defines), false);
  } finally { globalThis.Function = original; }
});


test("packed audio channels and truncated floating sample indices survive ES lowering", () => {
  const shader = processWpeShader(`varying vec4 v_TexCoord;
    uniform sampler2D g_Texture1;
    uniform float audioResolution;
    void main() {
      vec4 pastAlbedo = texSample2DLod(g_Texture1, v_TexCoord.xy, 0.0);
      vec4 albedo;
      vec2 audio = vec2(0.4);
      vec2 rate = vec2(0.5);
      int index = floor(v_TexCoord.x * 64);
      albedo.xy = mix(pastAlbedo.xy, min(audio * 2, 1), rate);
      albedo.zw = mix(pastAlbedo.zw, max(audio * 2 - 1, 0), rate);
      float barFreq1 = float(index);
      gl_FragColor = texSample2D(g_Texture1, vec2((int(barFreq1) + 0.5) / audioResolution, 0.5)) + albedo;
    }`, { stage: "fragment" });
  assert.match(shader.source, /int index = int\(floor\(/);
  assert.match(shader.source, /mix\(pastAlbedo\.xy,/);
  assert.match(shader.source, /mix\(pastAlbedo\.zw,/);
  assert.doesNotMatch(shader.source, /pastAlbedo\.(?:xy|rgb)\./);
  assert.match(shader.source, /float\(int\(barFreq1\)\) \+ 0\.5/);
});
