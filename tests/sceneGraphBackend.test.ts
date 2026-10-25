import assert from "node:assert/strict";
import test from "node:test";

import * as THREE from "three";
import { withPuppetAtlasRasterUv } from "../src/lib/scene/sceneGraphBackend.ts";

test("Puppet atlas rasters convert FBO UV rows and restore shared sampler state even on failure", () => {
  const target = new THREE.WebGLRenderTarget(16, 16), material = new THREE.MeshBasicMaterial({ map: target.texture });
  target.texture.matrix.makeTranslation(.1, .2);
  const original = target.texture.matrix.clone();
  assert.throws(() => withPuppetAtlasRasterUv(material, target.texture, () => {
    assert.deepEqual(new THREE.Vector2(.25, .1).applyMatrix3(target.texture.matrix).toArray(), [.25, .9]);
    assert.equal(target.texture.matrixAutoUpdate, false);
    throw Error("draw failed");
  }), /draw failed/);
  assert.deepEqual(target.texture.matrix.elements, original.elements);
  assert.equal(target.texture.matrixAutoUpdate, true);
  target.dispose(); material.dispose();
});

test("Puppet image uploads keep their UVs while shader-backed FBO rasters flip only for the draw", () => {
  const image = new THREE.Texture(), target = new THREE.WebGLRenderTarget(16, 16);
  const repeat = new THREE.Vector2(.8, .7), offset = new THREE.Vector2(.1, .2);
  const material = new THREE.ShaderMaterial({ uniforms: { uUvRepeat: { value: repeat }, uUvOffset: { value: offset } } });
  withPuppetAtlasRasterUv(material, image, () => assert.deepEqual(repeat.toArray(), [.8, .7]));
  withPuppetAtlasRasterUv(material, target.texture, () => {
    assert.deepEqual(repeat.toArray(), [1, -1]); assert.deepEqual(offset.toArray(), [0, 1]);
  });
  assert.deepEqual(repeat.toArray(), [.8, .7]); assert.deepEqual(offset.toArray(), [.1, .2]);
  image.dispose(); target.dispose(); material.dispose();
});

import { ResourceGraphBackend, canReadProducedResourceAtPassOrder, criticalPassCoverage, packWpeFlowSamplerPixels, packWpeRgSamplerPixels, texturesShareImageSource } from "../src/lib/scene/sceneGraphBackend.ts";

test("identity fallback never resolves a resource from the current or a future producer", () => {
  assert.equal(canReadProducedResourceAtPassOrder(3, 4), true);
  assert.equal(canReadProducedResourceAtPassOrder(4, 4), false);
  assert.equal(canReadProducedResourceAtPassOrder(5, 4), false);
  assert.equal(canReadProducedResourceAtPassOrder(undefined, 4), true);
});

test("recognizes an autosize texture clone as the graph's source atlas", () => {
  const atlas = new THREE.Texture({ width: 4096, height: 4096 });
  const autosizeClone = atlas.clone();
  autosizeClone.repeat.set(3840 / 4096, 2160 / 4096);
  const effectTarget = new THREE.WebGLRenderTarget(1536, 864);

  assert.equal(texturesShareImageSource(autosizeClone, atlas), true);
  assert.equal(texturesShareImageSource(autosizeClone, effectTarget.texture), false);

  atlas.dispose();
  autosizeClone.dispose();
  effectTarget.dispose();
});

test("critical coverage does not count author-disabled passes as renderer failures", () => {
  assert.deepEqual(criticalPassCoverage(80, 78, 2), {
    eligibleCriticalPasses: 78,
    coverage: 1,
  });
  assert.deepEqual(criticalPassCoverage(80, 77, 2), {
    eligibleCriticalPasses: 78,
    coverage: 0.987,
  });
  assert.deepEqual(criticalPassCoverage(2, 0, 2), {
    eligibleCriticalPasses: 0,
    coverage: 1,
  });
});

test("reconstructs an RG88 WPE sampler from its decoded R/G channel images", () => {
  // The TEX decoder emits each numeric channel as a greyscale PNG.  A WPE
  // shader sampling `.rg` must therefore receive (raw R, raw G), not the
  // display preview's (raw R, duplicated R) RGB channels.
  const red = new Uint8ClampedArray([
    116, 116, 116, 255,
    146, 146, 146, 255,
  ]);
  const green = new Uint8ClampedArray([
    255, 255, 255, 255,
    0, 0, 0, 255,
  ]);

  assert.deepEqual([...packWpeRgSamplerPixels(red, green)], [
    116, 255, 0, 255,
    146, 0, 0, 255,
  ]);
});

test("changes an authored top-left flow vector into Three's bottom-left UV basis", () => {
  const red = new Uint8ClampedArray([
    127, 127, 127, 255,
    116, 116, 116, 255,
    146, 146, 146, 255,
  ]);
  const green = new Uint8ClampedArray([
    127, 127, 127, 255,
    255, 255, 255, 255,
    0, 0, 0, 255,
  ]);

  assert.deepEqual([...packWpeFlowSamplerPixels(red, green)], [
    127, 127, 0, 255, // neutral stays neutral
    116, 0, 0, 255,   // +Y in top-left UV becomes -Y in bottom-left UV
    146, 254, 0, 255,
  ]);
});


test("a disposed graph cannot register a sampler whose decode finishes late", async () => {
  const original = THREE.TextureLoader.prototype.loadAsync;
  let finish!: (texture: THREE.Texture) => void;
  const pending = new Promise<THREE.Texture>((resolve) => { finish = resolve; });
  THREE.TextureLoader.prototype.loadAsync = () => pending;
  let registered = 0;
  const backend = new ResourceGraphBackend({
    renderer: { getContext: () => ({ getExtension: () => null, isContextLost: () => false }) } as unknown as THREE.WebGLRenderer,
    artifactUrl: () => "asset://late.png",
    registerTexture: () => { registered += 1; },
  } as ConstructorParameters<typeof ResourceGraphBackend>[0]);
  const graph = { passes: [{ kind: "base-texture", samplers: [{ name: "g_Texture0", textureId: "late.tex" }] }] };
  try {
    const preparing = backend.prepareSamplers(graph as Parameters<typeof backend.prepareSamplers>[0]);
    backend.dispose();
    const texture = new THREE.Texture();
    let deleted = 0;
    texture.addEventListener("dispose", () => { deleted += 1; });
    finish(texture);
    await preparing;
    assert.equal(registered, 0);
    assert.equal(deleted, 1);
  } finally {
    THREE.TextureLoader.prototype.loadAsync = original;
    backend.dispose();
  }
});

test("a cancelled graph cannot register a sampler whose decode finishes late", async () => {
  const original = THREE.TextureLoader.prototype.loadAsync;
  let finish!: (texture: THREE.Texture) => void;
  const pending = new Promise<THREE.Texture>((resolve) => { finish = resolve; });
  THREE.TextureLoader.prototype.loadAsync = () => pending;
  let registered = 0;
  const backend = new ResourceGraphBackend({
    renderer: { getContext: () => ({ getExtension: () => null, isContextLost: () => false }) } as unknown as THREE.WebGLRenderer,
    artifactUrl: () => "asset://late.png",
    registerTexture: () => { registered += 1; },
  } as ConstructorParameters<typeof ResourceGraphBackend>[0]);
  const graph = { passes: [{ kind: "base-texture", samplers: [{ name: "g_Texture0", textureId: "late.tex" }] }] };
  try {
    const preparing = backend.prepareSamplers(graph as Parameters<typeof backend.prepareSamplers>[0]);
    backend.cancelPreparation();
    const texture = new THREE.Texture();
    let deleted = 0;
    texture.addEventListener("dispose", () => { deleted += 1; });
    finish(texture);
    await preparing;
    assert.equal(registered, 0);
    assert.equal(deleted, 1);
  } finally {
    THREE.TextureLoader.prototype.loadAsync = original;
    backend.dispose();
  }
});

test("Mac alias evaluation preserves tint and opacity without drawing or rewriting source pixels", () => {
  const texture = new THREE.Texture();
  const chains = new Map([["source", { texture, color: [.8, .6, .4], alpha: .5 }]]);
  const backend = {
    host: { designSpaceLayerProjection: true }, physicalAliasesEnabled: true,
    chainByResource: chains, debugStates: [],
    chainForInput: (_pass: unknown, _inputs: unknown, id: string) => chains.get(id),
    evaluateConstant: (value: unknown) => value,
  };
  const execute = (ResourceGraphBackend.prototype as unknown as { executePass(this: typeof backend, pass: unknown, inputs: unknown[], output: unknown): void }).executePass;
  execute.call(backend, { kind: "tint", physicalAlias: true, id: "tint", inputs: ["source"], output: "tinted", constants: { color: [.5, 1, .25] } }, [], { kind: "texture", texture });
  execute.call(backend, { kind: "opacity", physicalAlias: true, id: "opacity", inputs: ["tinted"], output: "faded", constants: { opacity: .4 } }, [], { kind: "texture", texture });
  assert.deepEqual(chains.get("faded"), { texture, color: [.4, .6, .1], alpha: .2 });
  assert.deepEqual(chains.get("source"), { texture, color: [.8, .6, .4], alpha: .5 });
  texture.dispose();
});

test("Mac GPU storage copies retain distinct targets and fall back for conversion or Windows", () => {
  const source = new THREE.WebGLRenderTarget(16, 16), target = new THREE.WebGLRenderTarget(16, 16);
  let transfers = 0, draws = 0;
  const chains = new Map([["source", { texture: source.texture, color: [1, 1, 1], alpha: 1 }]]);
  const backend = {
    host: { designSpaceLayerProjection: true, renderer: { initRenderTarget: () => {}, copyTextureToTexture: (from: THREE.Texture, to: THREE.Texture) => { assert.equal(from, source.texture); assert.equal(to, target.texture); transfers++; }, setRenderTarget: () => {}, render: () => { draws++; }, clear: () => {} } },
    fullscreenScene: { children: [{}] }, fullscreenCamera: {},
    physicalTargetCopiesEnabled: true, targetsByResource: new Map(), resourceKindById: new Map(), chainByResource: chains,
    initializedTargets: new WeakSet(), drawnResources: new Set(), debugStates: [],
    chainForInput: () => chains.get("source"), isTransientTexture: () => true,
    feedbackSafeSource: (texture: THREE.Texture) => texture, textureInfo: () => ({}),
    blitMaterial: { uniforms: { uMap: { value: null }, uUvScale: { value: new THREE.Vector2() }, uUvOffset: { value: new THREE.Vector2() } } },
    drawFullscreen: (material: THREE.ShaderMaterial, output: THREE.WebGLRenderTarget, clear: unknown) => (ResourceGraphBackend.prototype as unknown as { drawFullscreen(this: unknown, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget, clear: unknown): boolean }).drawFullscreen.call(backend, material, output, clear),
  };
  const execute = (ResourceGraphBackend.prototype as unknown as { executePass(this: typeof backend, pass: unknown, inputs: unknown[], output: unknown): void }).executePass;
  const pass = { kind: "copy", id: "copy", inputs: ["source"], output: "copy", clear: false };
  execute.call(backend, pass, [], { kind: "target", target });
  assert.equal(transfers, 1); assert.equal(draws, 0);
  assert.equal(chains.get("copy")?.texture, target.texture, "distinct SSA storage is retained");
  target.texture.type = THREE.HalfFloatType;
  execute.call(backend, pass, [], { kind: "target", target });
  assert.equal(transfers, 1); assert.equal(draws, 1, "precision conversion stays a shader draw");
  target.texture.type = source.texture.type;
  backend.host.designSpaceLayerProjection = false;
  execute.call(backend, pass, [], { kind: "target", target });
  assert.equal(transfers, 1); assert.equal(draws, 2, "Windows keeps the original path");
  source.dispose(); target.dispose();
});

test("SceneColor prefill transfers only full identity storage on Mac", () => {
  const source = new THREE.WebGLRenderTarget(16, 16), target = new THREE.WebGLRenderTarget(16, 16);
  let copies = 0, draws = 0;
  const material = new THREE.ShaderMaterial({ uniforms: { uMap: { value: source.texture }, uUvScale: { value: new THREE.Vector2(1, 1) }, uUvOffset: { value: new THREE.Vector2() } } });
  const backend = {
    host: { designSpaceLayerProjection: true, renderer: { initRenderTarget: () => {}, copyTextureToTexture: () => { copies++; }, setRenderTarget: () => {}, render: () => { draws++; }, clear: () => {} } },
    physicalTargetCopiesEnabled: true, blitMaterial: material, initializedTargets: new WeakSet(), fullscreenScene: { children: [{}] }, fullscreenCamera: {},
  };
  const draw = (ResourceGraphBackend.prototype as unknown as { drawFullscreen(this: typeof backend, material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget, clear: unknown): void }).drawFullscreen;
  draw.call(backend, material, target, false);
  assert.equal(copies, 1); assert.equal(draws, 0);
  material.uniforms.uUvScale!.value.x = .5;
  draw.call(backend, material, target, false);
  assert.equal(copies, 1); assert.equal(draws, 1, "crop/resampling remains shader work");
  material.uniforms.uUvScale!.value.x = 1;
  backend.host.designSpaceLayerProjection = false;
  draw.call(backend, material, target, false);
  assert.equal(copies, 1); assert.equal(draws, 2, "Windows prefill stays unchanged");
  material.dispose(); source.dispose(); target.dispose();
});
