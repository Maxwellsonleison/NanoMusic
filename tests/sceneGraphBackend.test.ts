import assert from "node:assert/strict";
import test from "node:test";

import * as THREE from "three";
import { perspectivePointUniform, withPuppetAtlasRasterUv, wpeEffectQuadPointToThreeUv } from "../src/lib/scene/sceneGraphBackend.ts";
import { SceneRenderExecutor, type RenderPassAdapter } from "../src/lib/scene/sceneRenderExecutor.ts";
import type { RenderGraphIR, RenderPassIR, RenderResourceIR } from "../src/lib/scene/sceneRenderGraph.ts";

test("a top-left perspective identity quad stays upright after both UV domains are converted", () => {
  const corners = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const bound = Object.fromEntries(corners.map((p, n) => [perspectivePointUniform("g_Point" + n), wpeEffectQuadPointToThreeUv(p)]));
  assert.deepEqual(corners.map((_, i) => bound["g_Point" + i]), corners);
  assert.equal(perspectivePointUniform("g_PointerPosition"), "g_PointerPosition");
});

import { PuppetClipRenderer } from "../src/lib/scene/scenePuppetClipRenderer.ts";
import { updateCompositeTransform } from "../src/lib/scene/sceneRuntime.ts";

test("full-project effects retain parent visibility but only region captures inherit the group transform", () => {
  const group = new THREE.Group();
  group.position.set(960, 540, 0);
  group.scale.setScalar(2);
  group.visible = false;
  for (const kind of ["region", "project"] as const) {
    const root = new THREE.Object3D();
    const quad = new THREE.Object3D();
    group.add(root);
    root.add(quad);
    root.position.set(960, 540, 0);
    updateCompositeTransform(root, kind);
    group.updateMatrixWorld(true);
    const center = new THREE.Vector3().setFromMatrixPosition(quad.matrixWorld);
    assert.deepEqual(center.toArray(), kind === "project" ? [960, 540, 0] : [2880, 1620, 0]);
    assert.equal(root.parent?.visible, false);
  }
});

test("a clipped host contributes its posed coverage to its dependent limb and restores shared draw state", () => {
  const material = new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending });
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material) as THREE.Mesh;
  mesh.geometry.userData.puppetClipping = {
    groups: [0, 3, 6].map(start => ({ start, count: 3 })), drawOrder: [0, 1, 2],
    masks: [{ texture: "first", hosts: [0], subjects: [1] }, { texture: "second", hosts: [1], subjects: [2] }],
  };
  const output = new THREE.WebGLRenderTarget(8, 8);
  let currentTarget = output;
  const renderer = {
    autoClear: true, getClearColor: (color: THREE.Color) => color, getClearAlpha: () => 1,
    getRenderTarget: () => currentTarget, setRenderTarget: (rt: THREE.WebGLRenderTarget) => { currentTarget = rt; },
    setClearColor() {}, clear() {}, render() {},
  };
  const draws: [number, string][] = [];
  const clip = new PuppetClipRenderer();
  const draw = () => {
    const range = mesh.geometry.drawRange.start;
    if (mesh.material instanceof THREE.ShaderMaterial) {
      const nested = mesh.material.uniforms.hasParent!.value;
      draws.push([range, nested ? "nested coverage" : "coverage"]);
      if (nested) assert.ok(mesh.material.uniforms.parentMask!.value instanceof THREE.Texture);
    } else {
      draws.push([range, currentTarget === output ? "direct" : "subject"]);
      if (range === 6) throw Error("interrupted");
    }
  };
  assert.throws(() => clip.draw(renderer as unknown as THREE.WebGLRenderer, mesh, new THREE.Camera(),
    output, output.texture, () => output.texture, draw), /interrupted/);
  assert.deepEqual(draws, [[0, "direct"], [0, "coverage"], [3, "subject"], [3, "nested coverage"], [6, "subject"]]);
  assert.deepEqual(mesh.geometry.drawRange, { start: 0, count: Infinity });
  assert.equal(mesh.material, material);
  assert.equal(material.blending, THREE.AdditiveBlending);
  assert.equal(renderer.autoClear, true);
  assert.equal(currentTarget, output);
  clip.dispose(); mesh.geometry.dispose(); material.dispose(); output.dispose();
});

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

test("the Puppet raster draw samples the authored row after an atlas-space effect", () => {
  const atlas = new THREE.WebGLRenderTarget(16, 16);
  const output = new THREE.WebGLRenderTarget(16, 16);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
  const sampledRows: number[] = [];
  const renderer = {
    getContext: () => ({ getExtension: () => null, isContextLost: () => false }),
    getClearColor: (color: THREE.Color) => color, getClearAlpha: () => 0,
    setRenderTarget() {}, setClearColor() {}, clear() {},
    render(scene: THREE.Scene) {
      const layer = scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
      assert.equal(layer.material.map, atlas.texture);
      sampledRows.push(new THREE.Vector2(.25, .125).applyMatrix3(atlas.texture.matrix).y);
    },
  };
  const backend = new ResourceGraphBackend({ renderer, nodeMesh: () => mesh } as unknown as ConstructorParameters<typeof ResourceGraphBackend>[0]);
  const executor = backend as unknown as { executePass(pass: unknown, inputs: unknown[], output: unknown): void };
  for (const inputDomain of ["puppet-atlas", undefined]) {
    executor.executePass({ id: "assemble", kind: "puppet-raster", nodeId: "head", inputs: ["effect-result"], output: "assembled", inputDomain },
      [{ kind: "target", target: atlas }], { kind: "target", target: output });
  }
  assert.deepEqual(sampledRows, [.125, .875]);
  backend.dispose();
  atlas.dispose(); output.dispose(); mesh.material.dispose(); mesh.geometry.dispose();
});

test("Puppet raster keeps an aliased effect target out of the pool through its draw", () => {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
  const targets: THREE.WebGLRenderTarget[] = [];
  let currentTarget: THREE.WebGLRenderTarget;
  let puppetDraws = 0;
  const renderer = {
    extensions: { has: () => false },
    getContext: () => ({ getExtension: () => null, isContextLost: () => false }),
    getClearColor: (color: THREE.Color) => color, getClearAlpha: () => 0,
    getRenderTarget: () => currentTarget,
    setRenderTarget: (target: THREE.WebGLRenderTarget) => { currentTarget = target; },
    setClearColor() {}, clear() {},
    render(scene: THREE.Scene) {
      const layer = scene.children[0] as typeof mesh;
      if (layer.geometry !== mesh.geometry) return;
      puppetDraws++;
      assert.equal(layer.material.map, targets[0].texture);
      assert.notEqual(layer.material.map, currentTarget.texture);
    },
  };
  const backend = new ResourceGraphBackend({
    renderer, designSize: () => [16, 16], designSpaceLayerProjection: true, nodeMesh: () => mesh,
    registerTarget: (target: THREE.WebGLRenderTarget) => targets.push(target),
  } as unknown as ConstructorParameters<typeof ResourceGraphBackend>[0]);
  const resource = (id: string, allocation?: RenderResourceIR["allocation"]): RenderResourceIR => ({
    id, kind: "temporary", width: 16, height: 16, colorSpace: "linear", alphaMode: "straight", allocation,
  });
  const pass = (output: string, kind: RenderPassIR["kind"], inputs: string[], physicalAlias = false): RenderPassIR => ({
    id: output, nodeId: "head", kind, inputs, output, physicalAlias, samplers: [], combos: [], constants: {},
    blend: "normal", clear: false, colorSpace: "linear", alphaMode: "straight", supported: true, diagnosticIds: [],
  });
  const graph = {
    passes: [pass("effect", "solid-color", []), pass("select", "copy", ["effect"], true),
      pass("tint", "tint", ["select"], true), pass("raster", "puppet-raster", ["tint"]), pass("next", "solid-color", [])],
    resources: [resource("effect", { slot: 0, firstUse: 0, lastUse: 3 }), resource("select"), resource("tint"),
      resource("raster", { slot: 1, firstUse: 3, lastUse: 3 }), resource("next", { slot: 2, firstUse: 4, lastUse: 4 })],
    diagnostics: [],
  } as RenderGraphIR;
  const executor = new SceneRenderExecutor();
  executor.prepare(graph);
  backend.prepare(executor, graph);
  try {
    const { adapter } = backend as unknown as { adapter: RenderPassAdapter<unknown> };
    executor.executeResources(adapter, { preciseMaterializedLifetimes: true });
    assert.equal(puppetDraws, 1);
    assert.equal(targets.length, 2, "a later pass can reuse one of the two retired targets");
  } finally {
    backend.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  }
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

test("a Puppet material base samples the external atlas orientation while effects retain their declared sampler", () => {
  const atlas = new THREE.Texture();
  atlas.flipY = false;
  const ordinarySampler = new THREE.Texture();
  ordinarySampler.flipY = true;
  const backend = {
    host: { nodeIsPuppet: () => true },
    resourceKindById: new Map([["albedo", "external-texture"], ["raster", "temporary"]]),
    samplerTextures: new Map([["girl.tex", ordinarySampler]]),
  };
  const resolve = (ResourceGraphBackend.prototype as unknown as {
    textureForWpeSampler(this: typeof backend, pass: unknown, index: number, chain: unknown): { texture: THREE.Texture; origin: string };
  }).textureForWpeSampler;
  const pass = { nodeId: "girl", geometry: "layer", inputs: ["albedo"], samplers: [{ name: "g_Texture0", textureId: "girl.tex" }] };
  const chain = { texture: atlas, color: [1, 1, 1], alpha: 1 };
  assert.equal(resolve.call(backend, pass, 0, chain).texture, atlas);
  assert.equal(resolve.call(backend, { ...pass, inputs: ["raster"] }, 0, chain).texture, ordinarySampler);
  backend.host.nodeIsPuppet = () => false;
  assert.equal(resolve.call(backend, pass, 0, chain).texture, ordinarySampler);
  assert.equal(atlas.flipY, false);
  assert.equal(ordinarySampler.flipY, true);
  atlas.dispose(); ordinarySampler.dispose();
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

test("Puppet atlas masks retain raw top-down channels without changing a shared raster sampler", () => {
  const texture = new THREE.DataTexture(new Uint8Array([127, 254, 0, 255]), 1, 1);
  texture.flipY = true;
  const registered: THREE.Texture[] = [];
  const backend = { puppetAtlasSamplerTextures: new Map(), host: { registerTexture: (value: THREE.Texture) => registered.push(value) } };
  const adapt = (ResourceGraphBackend.prototype as unknown as {
    puppetAtlasSamplerTexture(this: typeof backend, texture: THREE.Texture): THREE.Texture;
  }).puppetAtlasSamplerTexture;
  const atlas = adapt.call(backend, texture);
  assert.notEqual(atlas, texture);
  assert.equal(atlas.flipY, false);
  assert.equal(texture.flipY, true);
  assert.equal(atlas.image, texture.image);
  assert.deepEqual([...atlas.image.data], [127, 254, 0, 255]);
  assert.equal(adapt.call(backend, texture), atlas);
  assert.equal(registered.length, 1);
  texture.dispose(); atlas.dispose();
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
  Object.assign(backend.host, { mobileResourcePool: true });
  execute.call(backend, pass, [], { kind: "target", target });
  assert.equal(transfers, 1); assert.equal(draws, 3, "mobile aliases do not enable desktop GPU copies");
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
  Object.assign(backend.host, { mobileResourcePool: true });
  draw.call(backend, material, target, false);
  assert.equal(copies, 1); assert.equal(draws, 3, "mobile prefill keeps shader sampling after failed pixel acceptance");
  material.dispose(); source.dispose(); target.dispose();
});

test("mobile pool cannot retain unused logical attachments at the expense of rendered targets", () => {
  const unused = new THREE.WebGLRenderTarget(8, 8), rendered = new THREE.WebGLRenderTarget(8, 8);
  let disposed = 0; unused.addEventListener("dispose", () => disposed++);
  const backend = { host: { mobileResourcePool: true }, initializedTargets: new WeakSet([rendered]),
    targetDisposals: 0, pooledBytes: 0, peakPooledBytes: 0, targetPool: new Map(), pooledTargetOrder: new Set<THREE.WebGLRenderTarget>(),
    mobileTargetRecords: new WeakMap(), mobileTargetResidencyEnabled: false, poolFrame: 1, poolEvictions: 0, poolAdmissionRejects: 0 };
  const release = (ResourceGraphBackend.prototype as unknown as { releaseTarget(this: typeof backend, target: THREE.WebGLRenderTarget): void }).releaseTarget;
  release.call(backend, unused); assert.equal(disposed, 1); assert.equal(backend.pooledBytes, 0);
  release.call(backend, rendered); assert(backend.pooledBytes > 0); assert.equal(backend.targetDisposals, 1);
  assert.equal([...backend.targetPool.values()].flat()[0], rendered);
  rendered.dispose();
});

test("mobile idle-target eviction admits the current working set within the unchanged budget", () => {
  const targets = Array.from({ length: 3 }, () => new THREE.WebGLRenderTarget(4096, 4096, { type: THREE.HalfFloatType }));
  const disposed: number[] = []; targets.forEach((t, i) => t.addEventListener("dispose", () => disposed.push(i)));
  const backend = { host: { mobileResourcePool: true }, initializedTargets: new WeakSet(targets),
    targetDisposals: 0, pooledBytes: 0, peakPooledBytes: 0, targetPool: new Map(), pooledTargetOrder: new Set<THREE.WebGLRenderTarget>(),
    mobileTargetRecords: new WeakMap(), mobileTargetResidencyEnabled: false, poolFrame: 1, poolEvictions: 0, poolAdmissionRejects: 0 };
  const release = (ResourceGraphBackend.prototype as unknown as { releaseTarget(this: typeof backend, target: THREE.WebGLRenderTarget): void }).releaseTarget;
  targets.forEach(t => release.call(backend, t));
  assert.deepEqual(disposed, [0], "only the oldest idle attachment is evicted");
  assert.equal(backend.pooledBytes, 256 * 1024 * 1024);
  assert.deepEqual([...backend.targetPool.values()].flat(), targets.slice(1));
  assert.equal(backend.pooledTargetOrder.size, 2);
  targets.slice(1).forEach(t => t.dispose());
});
