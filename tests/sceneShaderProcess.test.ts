import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { processWpeShader, stripGlslComments, wpeSamplerBindings } from "../src/lib/scene/sceneShaderProcess.ts";

const FIXTURES_ROOT = path.resolve("tests/.scene-fixtures");

function collectFixtureShaders(): { fixture: string; relative: string; absolute: string; stage: "vertex" | "fragment" }[] {
  const results: { fixture: string; relative: string; absolute: string; stage: "vertex" | "fragment" }[] = [];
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

test("fixture inventory covers all eight packages", () => {
  assert.equal(fixtureShaders.length, 170, `expected 170 fixture shaders, found ${fixtureShaders.length}`);
  assert.equal(new Set(fixtureShaders.map((shader) => shader.fixture)).size, 8);
});

test("every fixture shader converts to GLSL 300 es without leftover desktop syntax", () => {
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

test("every fixture shader resolves all called functions after conversion", () => {
  const failures: string[] = [];
  for (const shader of fixtureShaders) {
    const processed = processWpeShader(fs.readFileSync(shader.absolute, "utf8"), { stage: shader.stage });
    const missing = unresolvedCalls(processed.source);
    if (missing.length > 0) failures.push(`${shader.fixture}/${shader.relative}: ${missing.join(", ")}`);
  }
  assert.deepEqual(failures, []);
});

function readFixtureShader(fixture: string, relative: string) {
  return fs.readFileSync(path.join(FIXTURES_ROOT, fixture, "shaders", relative), "utf8");
}

test("waterwaves: sampler combo MASK defaults to 0 and uniform ABI binds material properties", () => {
  const processed = processWpeShader(readFixtureShader("fixture-0", "effects/waterwaves.frag"), { stage: "fragment" });
  assert.equal(processed.defines.MASK, 0);
  const speed = processed.uniforms.find((uniform) => uniform.name === "g_Speed");
  assert.equal(speed?.property, "speed");
  assert.equal(speed?.defaultValue, 5);
  const mask = processed.uniforms.find((uniform) => uniform.name === "g_Texture1");
  assert.equal(mask?.combo, "MASK");
  assert.equal(wpeSamplerBindings(processed).map((uniform) => uniform.name).join(","), "g_Texture0,g_Texture1");
});

test("localcontrast gaussian: combo defaults injected and varying arrays survive", () => {
  const processed = processWpeShader(readFixtureShader("fixture-3", "effects/localcontrast_gaussian.vert"), { stage: "vertex" });
  assert.equal(processed.defines.KERNEL, 0);
  assert.equal(processed.defines.VERTICAL, 0);
  assert.match(processed.source, /out vec2 v_TexCoord\[13\];/);
  const kernel = processed.combos.find((combo) => combo.name === "KERNEL");
  assert.deepEqual(kernel?.options, { "13x13": 0, "7x7": 1, "3x3": 2 });
});

test("strict WebGL2 rewrite removes legacy reserved identifiers and coercions", () => {
  const localContrast = processWpeShader(readFixtureShader("fixture-3", "effects/localcontrast_downsample4.frag"), { stage: "fragment" });
  assert.match(localContrast.source, /vec4 wpe_sample =/);
  assert.doesNotMatch(localContrast.source, /\bvec4 sample\b/);

  const roundedMask = processWpeShader(
    readFixtureShader("fixture-3", "workshop/3083593512/effects/rounded_mask.vert"),
    { stage: "vertex" },
  );
  assert.match(roundedMask.source, /max\(1\.0, g_Texture0Resolution\.x/);
  assert.match(roundedMask.source, /#define M_PI_2 /);
  assert.doesNotMatch(roundedMask.source, /\d+\.\d+\.\d+/);

  const audioBars = processWpeShader(
    readFixtureShader("fixture-3", "workshop/2084198056/effects/Simple_Audio_Bars.frag"),
    { stage: "fragment" },
  );
  assert.match(audioBars.source, /\? 1\.0 : 0\.0/);
  assert.match(audioBars.source, /#define M_PI /);
});

test("material combos override [COMBO] metadata defaults", () => {
  const source = readFixtureShader("fixture-3", "effects/localcontrast_gaussian.vert");
  const processed = processWpeShader(source, { stage: "vertex", combos: { KERNEL: 2, VERTICAL: 1 } });
  assert.equal(processed.defines.KERNEL, 2);
  assert.equal(processed.defines.VERTICAL, 1);
  assert.match(processed.source, /#define KERNEL 2\n/);
});

test("lens flare: engine includes expand once and HLSL float suffixes are stripped", () => {
  const processed = processWpeShader(
    readFixtureShader("fixture-6", "workshop/2487531853/effects/lens_flare_sun.frag"),
    { stage: "fragment" },
  );
  assert.equal((processed.source.match(/#define WPE_COMMON_H/g) ?? []).length, 1);
  assert.equal((processed.source.match(/#define WPE_COMMON_BLENDING_H/g) ?? []).length, 1);
  assert.doesNotMatch(processed.source, /3\.14159265358979323846f/);
  assert.match(processed.source, /#define M_PI_F 3\.14159265358979323846\n/);
});

test("refract: DecompressNormal resolves through common_fragment.h", () => {
  const processed = processWpeShader(readFixtureShader("fixture-3", "effects/refract.frag"), { stage: "fragment" });
  assert.deepEqual(unresolvedCalls(processed.source), []);
  assert.match(processed.source, /vec3 DecompressNormal\(vec4 compressed\)/);
});

test("self-defined macros are not redefined by combo injection", () => {
  const source = `// [COMBO] {"combo":"MODE","default":0}\n#define MODE 3\nuniform sampler2D g_Texture0;\nvoid main() {\n#if MODE == 3\n\tgl_FragColor = vec4(1.0);\n#endif\n}\n`;
  const processed = processWpeShader(source, { stage: "fragment" });
  assert.equal("MODE" in processed.defines, false);
  assert.match(processed.source, /#define MODE 3\n/);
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
