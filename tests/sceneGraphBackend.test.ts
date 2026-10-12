import assert from "node:assert/strict";
import test from "node:test";

import * as THREE from "three";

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
