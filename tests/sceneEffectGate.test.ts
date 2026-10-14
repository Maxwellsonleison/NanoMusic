import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";
import type { SceneManifest } from "../src/lib/visualLibrary.ts";

const FIXTURES_ROOT = path.resolve(process.env.NANOMUSIC_SCENE_FIXTURES ?? "tests/.scene-fixtures");
const HAS_FIXTURES = fs.existsSync(path.join(FIXTURES_ROOT, "index.json"));
const FIXTURE_INDEX = (HAS_FIXTURES ? JSON.parse(fs.readFileSync(path.join(FIXTURES_ROOT, "index.json"), "utf8")) : { fixtures: [] }) as {
  fixtures: Array<{ id: string; rootDir: string }>;
};

// Licensed local corpus is optional on a clean checkout; synthetic tests still run.
function fixtureTest(name: string, body: () => void) {
  return test(name, { skip: HAS_FIXTURES ? false : "Requires the local tests/.scene-fixtures corpus" }, body);
}
const FIXTURE_ROOT = FIXTURE_INDEX.fixtures.find((fixture) => fixture.id === "3351179520")?.rootDir ?? "";
if (HAS_FIXTURES && !FIXTURE_ROOT) throw new Error("3351179520 conformance fixture is missing");

function loadFixtureGraph() {
  const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURE_ROOT, "scene-manifest.json"), "utf8")) as SceneManifest;
  const source = JSON.parse(fs.readFileSync(path.join(FIXTURE_ROOT, manifest.sceneJsonPath ?? "scene.json"), "utf8"));
  const project = JSON.parse(fs.readFileSync(path.join(FIXTURE_ROOT, "project.json"), "utf8"));
  const properties = project?.general?.properties ?? {};
  const particleRoot = path.join(FIXTURE_ROOT, "particles");
  const particlePresets: Record<string, unknown> = {};
  if (fs.existsSync(particleRoot)) {
    const visit = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) visit(full);
        else if (entry.isFile() && entry.name.endsWith(".json")) {
          particlePresets[path.relative(FIXTURE_ROOT, full).replaceAll("\\", "/")] = JSON.parse(fs.readFileSync(full, "utf8"));
        }
      }
    };
    visit(particleRoot);
  }
  const ir = parseSceneIr(source, manifest, particlePresets, properties);
  return compileRenderGraph(ir, manifest);
}

fixtureTest("user-gated localcontrast keeps its complete four-pass FBO topology in the graph", () => {
  const graph = loadFixtureGraph();
  const chain = graph.passes.filter((pass) => /^pass:680:effect:1:\d+:/.test(pass.id));
  assert.equal(chain.length, 4, "downsample, gaussian x, gaussian y, combine");
  assert.ok(chain.every((pass) => pass.supported && pass.kind === "wpe-shader"), "package stage pairs use the generic shader executor");
  assert.ok(chain.every((pass) => pass.sourceShaderPaths?.vertex.endsWith(".vert") && pass.sourceShaderPaths.fragment.endsWith(".frag")));
  assert.ok(chain.every((pass) => pass.visibility?.kind === "user-property"
    && pass.visibility.propertyName === "newproperty3"
    && pass.visibility.defaultValue === false));
  const [downsample, gaussianX, gaussianY, combine] = chain;
  // downsample: previous (the immutable effect input) -> QuarterBuffer1@v1
  assert.equal(downsample?.originalEffectInput, "node:680:effect:0:select");
  assert.deepEqual(downsample?.binds?.map((bind) => [bind.name, bind.resourceId]), [["previous", "node:680:effect:0:select"]]);
  assert.equal(downsample?.output, "node:680:effect:1:target:_rt_QuarterCompoBuffer1:v1");
  // gaussian x: QuarterBuffer1@v1 -> QuarterBuffer2@v1
  assert.deepEqual(gaussianX?.inputs.filter((id) => id !== gaussianX.sceneColorInput), ["node:680:effect:1:target:_rt_QuarterCompoBuffer1:v1"]);
  assert.ok(gaussianX?.sceneColorInput && gaussianX.inputs.includes(gaussianX.sceneColorInput), "native framebuffer has an explicit immutable SceneColor edge");
  assert.equal(gaussianX?.output, "node:680:effect:1:target:_rt_QuarterCompoBuffer2:v1");
  // gaussian y: QuarterBuffer2@v1 -> QuarterBuffer1@v2 (version bump on rewrite)
  assert.equal(gaussianY?.output, "node:680:effect:1:target:_rt_QuarterCompoBuffer1:v2");
  // combine: QuarterBuffer1@v2 + previous
  assert.ok(combine?.inputs.includes("node:680:effect:1:target:_rt_QuarterCompoBuffer1:v2"));
  assert.ok(combine?.inputs.includes("node:680:effect:0:select"));
  // the quarter-scale FBOs carry their authored scale and ping-pong allocation
  const buffer1v2 = graph.resources.find((resource) => resource.id === "node:680:effect:1:target:_rt_QuarterCompoBuffer1:v2");
  assert.equal(buffer1v2?.scale, 4);
  assert.equal(buffer1v2?.allocation?.pingPongWith, "node:680:effect:1:target:_rt_QuarterCompoBuffer1:v1");
});

fixtureTest("user-gated lut chain ends in a select pass that bypasses to the effect input", () => {
  const graph = loadFixtureGraph();
  const lutSelect = graph.passes.find((pass) => pass.id === "pass:680:effect:0:select");
  assert.equal(lutSelect?.kind, "copy");
  assert.equal(lutSelect?.supported, true);
  assert.equal(lutSelect?.visibility?.kind, "user-property");
  assert.equal(lutSelect?.fallbackInput, lutSelect?.inputs[1]);
  const localContrastSelect = graph.passes.find((pass) => pass.id === "pass:680:effect:1:select");
  assert.equal(localContrastSelect?.kind, "copy");
  assert.equal(localContrastSelect?.inputs[1], lutSelect?.output, "localcontrast falls back to the LUT result");
  const final = graph.passes.find((pass) => pass.id === "pass:680:final");
  assert.equal(final?.inputs[0], localContrastSelect?.output, "final reads the latest gated effect select");
  // The select aliases the LUT result at runtime. Its downstream localcontrast
  // combine must therefore not reuse the LUT FBO for its own output.
  const combine = graph.passes.find((pass) => pass.id === "pass:680:effect:1:3:0");
  const lutResult = graph.resources.find((resource) => resource.id === lutSelect?.inputs[0]);
  const combineResult = graph.resources.find((resource) => resource.id === combine?.output);
  assert.notEqual(lutResult?.allocation?.slot, combineResult?.allocation?.slot);
});

const gatedManifest = {
  assets: [
    { path: "materials/base.tex", texture: { width: 320, height: 180, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } },
    { path: "materials/masks/opacity.tex", texture: { width: 32, height: 32, channelLayout: "r", colorSpace: "srgb", alphaMode: "straight" } },
  ],
  dependencies: {
    nodes: [{ id: "base", materials: ["materials/base.json", "materials/effects/opacity.json"], effects: [{ index: 0, file: "effects/opacity/effect.json", visible: { user: "gate", value: false }, passes: [] }], compatibility: "fully-supported" }],
    materials: [
      {
        path: "materials/base.json", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }],
        shaders: [{ path: "generic.frag", source: "builtin", role: "layer-required" }],
        passes: [{ index: 0, shader: "generic", blendMode: "translucent", textures: [{ path: "materials/base.tex", slot: "pass0[0]" }], combos: [], constants: {}, clear: false, colorSpace: "srgb" }],
        referencedByNodes: ["base"],
      },
      {
        path: "materials/effects/opacity.json", blendMode: "normal", textures: [{ path: "materials/masks/opacity.tex", slot: "g_Texture1" }],
        shaders: [{ path: "shaders/effects/opacity.frag", source: "package", role: "effect" }],
        passes: [{ index: 0, shader: "effects/opacity", blendMode: "normal", textures: [{ path: "materials/masks/opacity.tex", slot: "g_Texture1" }], combos: { MASK: 1 }, constants: { alpha: 0.4 } }],
        referencedByNodes: ["base"],
      },
    ],
    effects: [{
      path: "effects/opacity/effect.json", framebuffers: [],
      passes: [{ index: 0, material: "materials/effects/opacity.json", compose: false, binds: [] }], dependencies: [],
    }],
  },
} as never;

test("a supported user-gated effect compiles with visibility on every pass plus a select", () => {
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/opacity/effect.json", visible: { user: "gate", value: false } }] }],
  }, gatedManifest);
  const graph = compileRenderGraph(scene, gatedManifest);
  const effectPass = graph.passes.find((pass) => pass.sourceShader === "effects/opacity");
  assert.equal(effectPass?.supported, true);
  assert.deepEqual(effectPass?.visibility, { kind: "user-property", propertyName: "gate", defaultValue: false });
  const select = graph.passes.find((pass) => pass.id === "pass:base:effect:0:select");
  assert.equal(select?.kind, "copy");
  assert.deepEqual(select?.inputs, [effectPass?.output, effectPass?.originalEffectInput]);
  assert.equal(select?.fallbackInput, effectPass?.originalEffectInput);
  const final = graph.passes.find((pass) => pass.nodeId === "base" && pass.kind === "final-composite");
  assert.equal(final?.inputs[0], select?.output);
});

test("an unsupported user-gated chain stays inspectable without advancing the pipeline", () => {
  const manifest = structuredClone(gatedManifest) as never as {
    dependencies: { effects: { passes: { material: string }[] }[]; materials: { path: string; passes?: { shader: string }[] }[] };
  };
  manifest.dependencies.effects[0]!.passes[0]!.material = "materials/effects/unknown.json";
  manifest.dependencies.materials.push({
    path: "materials/effects/unknown.json",
    passes: [{ shader: "effects/unknown", textures: [], combos: [], constants: {} }],
  } as never);
  const scene = parseSceneIr({
    general: { orthogonalprojection: { width: 320, height: 180 } },
    objects: [{ id: "base", image: "models/base.json", size: "320 180", effects: [{ file: "effects/opacity/effect.json", visible: { user: "gate", value: false } }] }],
  }, manifest as never);
  const graph = compileRenderGraph(scene, manifest as never);
  const effectPass = graph.passes.find((pass) => pass.sourceShader === "effects/unknown");
  assert.equal(effectPass?.supported, false);
  assert.equal(effectPass?.visibility?.kind, "user-property");
  assert.equal(graph.passes.some((pass) => pass.id === "pass:base:effect:0:select"), false, "no select until the chain is executable");
  const final = graph.passes.find((pass) => pass.nodeId === "base" && pass.kind === "final-composite");
  assert.notEqual(final?.inputs[0], effectPass?.output, "final still reads the pre-effect image");
});
