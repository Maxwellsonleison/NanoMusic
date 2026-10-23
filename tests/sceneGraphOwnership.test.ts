import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { captureGraphDrawState } from "../src/lib/scene/sceneGraphDrawState.ts";
import { GraphMaterialCache, captureGraphMaterialState } from "../src/lib/scene/sceneGraphMaterials.ts";
import { ResourceGraphBackend } from "../src/lib/scene/sceneGraphBackend.ts";

test("graph draw state retains the committed transform and both visibility contracts", () => {
  const root = new THREE.Group();
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(2, 3), new THREE.MeshBasicMaterial(), 4);
  root.add(mesh);
  root.position.set(12, 5, 0);
  mesh.position.x = 3;
  mesh.visible = false; // A scene-composite mesh may be hidden independently of its authored root.
  mesh.count = 2;
  root.updateMatrixWorld(true);
  const first = captureGraphDrawState(mesh);
  root.visible = false;
  root.position.x = 100;
  mesh.visible = true;
  mesh.count = 1;
  root.updateMatrixWorld(true);
  assert.equal(first.matrixWorld.elements[12], 15);
  assert.equal(first.visible, false);
  assert.equal(first.ancestorsVisible, true);
  assert.equal(first.instances?.count, 2);
  assert.notEqual(first.instances?.matrix.values, mesh.instanceMatrix.array);
  assert.notEqual(first.geometry, mesh.geometry);
  assert.deepEqual(first.geometry.attributes.position?.values, mesh.geometry.getAttribute("position").array);
  const next = captureGraphDrawState(mesh);
  assert.equal(next.matrixWorld.elements[12], 103);
  assert.equal(next.visible, true);
  assert.equal(next.ancestorsVisible, false);
  assert.equal(next.instances?.count, 1);
  mesh.geometry.dispose(); mesh.material.dispose();
});

test("graph uniforms own mutable values and retain resource handles without Texture.clone", () => {
  const target = new THREE.WebGLRenderTarget(32, 32);
  const source = new THREE.ShaderMaterial({
    uniforms: {
      uSceneColor: { value: target.texture }, uViewport: { value: new THREE.Vector2(32, 32) },
      lights: { value: [new THREE.Vector3(1, 2, 3)] }, spectrum: { value: new Float32Array([.1, .2]) },
      projection: { value: { fov: 50, clip: [1, 1000] } },
    },
    blending: THREE.AdditiveBlending, premultipliedAlpha: true, toneMapped: false,
    defines: { PERSPECTIVE: 1 },
  });
  const cache = new GraphMaterialCache();
  const originalClone = target.texture.clone;
  target.texture.clone = () => { throw new Error("render-target handles must not be cloned"); };
  try {
    const graph = cache.acquire("particle:1", captureGraphMaterialState(source));
    assert.notEqual(graph, source);
    assert.equal(graph.uniforms.uSceneColor!.value, target.texture);
    assert.equal(graph.blending, THREE.AdditiveBlending);
    assert.equal(graph.premultipliedAlpha, true);
    assert.equal(graph.toneMapped, false);
    graph.uniforms.uViewport!.value.set(200, 100);
    graph.uniforms.lights!.value[0].x = 9;
    graph.uniforms.spectrum!.value[0] = 1;
    graph.uniforms.projection!.value.clip[0] = 5;
    graph.defines.PERSPECTIVE = 0;
    assert.deepEqual(source.uniforms.uViewport!.value.toArray(), [32, 32]);
    assert.equal(source.uniforms.lights!.value[0].x, 1);
    assert.ok(source.uniforms.spectrum!.value[0] < .11);
    assert.equal(source.uniforms.projection!.value.clip[0], 1);
    assert.equal(source.defines.PERSPECTIVE, 1);
    const vector = graph.uniforms.uViewport!.value;
    const lights = graph.uniforms.lights!.value;
    const spectrum = graph.uniforms.spectrum!.value;
    source.uniforms.uViewport!.value.set(64, 64);
    assert.equal(cache.acquire("particle:1", captureGraphMaterialState(source)), graph);
    assert.equal(graph.uniforms.uViewport!.value, vector);
    assert.equal(graph.uniforms.lights!.value, lights);
    assert.equal(graph.uniforms.spectrum!.value, spectrum);
    assert.deepEqual(vector.toArray(), [64, 64]);
  } finally {
    target.texture.clone = originalClone;
    cache.dispose(); source.dispose(); target.dispose();
  }
});

test("graph material replacement disposes only its owned programs and removes obsolete uniforms", () => {
  const source = new THREE.ShaderMaterial({ uniforms: { time: { value: 1 }, obsolete: { value: 2 } } });
  const texture = new THREE.Texture();
  source.uniforms.map = { value: texture };
  let sourceDisposals = 0, textureDisposals = 0, graphDisposals = 0;
  source.addEventListener("dispose", () => sourceDisposals++);
  texture.addEventListener("dispose", () => textureDisposals++);
  const cache = new GraphMaterialCache();
  const first = cache.acquire("node", captureGraphMaterialState(source));
  first.addEventListener("dispose", () => graphDisposals++);
  delete source.uniforms.obsolete;
  cache.acquire("node", captureGraphMaterialState(source));
  assert.equal(first.uniforms.obsolete, undefined);
  source.defines.CHANGED = 1;
  source.needsUpdate = true;
  const second = cache.acquire("node", captureGraphMaterialState(source));
  assert.notEqual(first, second);
  assert.equal(second.defines.CHANGED, 1);
  assert.equal(graphDisposals, 1);
  second.addEventListener("dispose", () => graphDisposals++);
  cache.dispose(); cache.dispose();
  assert.equal(graphDisposals, 2);
  assert.equal(sourceDisposals, 0);
  assert.equal(textureDisposals, 0);
  source.dispose(); texture.dispose();
});

test("material descriptors remain independent after source mutation and reuse only static program metadata", () => {
  const source = new THREE.ShaderMaterial({ uniforms: { tint: { value: new THREE.Color(.2, .3, .4) },
    light: { value: [new THREE.Vector3(1, 2, 3)] }, settings: { value: { clip: [1, 1000] } } }, defines: { PROFILE: 1 } });
  source.userData.audit = { label: "original" };
  const first = captureGraphMaterialState(source);
  source.uniforms.tint!.value.r = .9;
  source.uniforms.light!.value[0].x = 99;
  source.uniforms.settings!.value.clip[0] = 5;
  source.userData.audit.label = "changed";
  const next = captureGraphMaterialState(source);
  assert.equal(first.uniforms.tint!.value.r, .2);
  assert.equal(first.uniforms.light!.value[0].x, 1);
  assert.equal(first.uniforms.settings!.value.clip[0], 1);
  assert.equal((first.userData.audit as { label: string }).label, "original");
  assert.equal(first.program, next.program, "uniform changes do not allocate another program descriptor");
  assert.equal(next.uniforms.tint!.value.r, .9);
  source.defines.PROFILE = 2; source.needsUpdate = true;
  const upgraded = captureGraphMaterialState(source);
  assert.notEqual(upgraded.program, first.program);
  assert.equal(first.program.parameters.defines!.PROFILE, 1);
  const cache = new GraphMaterialCache();
  source.dispose();
  const graph = cache.acquire("retained-descriptor", first);
  assert.equal(graph.uniforms.light!.value[0].x, 1);
  assert.notEqual(graph.uniforms.light!.value[0], first.uniforms.light!.value[0]);
  cache.dispose();
});

test("all node state is captured before graph passes and released even if rendering fails", () => {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.MeshBasicMaterial();
  const mesh = new THREE.Mesh(geometry, material);
  let reads = 0, time = 1;
  const backend = {
    executor: {}, compatibilityConfigured: true, compatibilityEvaluator: { publish: (v: unknown) => v }, geometryResources: { acquire: () => geometry, retain: () => {} }, frameNodeIds: new Set(["layer"]),
    currentHistoryWrites: new Map(), discardGpuFrameTimer: () => {},
    frameInputs: undefined as unknown, frameNodes: undefined as unknown, frameParticles: undefined as unknown,
    host: {
      renderer: { autoClear: true, getRenderTarget: () => null, getClearColor: () => new THREE.Color(),
        getClearAlpha: () => 0, setClearColor: () => {}, setRenderTarget: () => {} },
      nodeState: () => { reads++; return captureGraphDrawState(mesh); },
      sceneFrameCommit: () => ({ epoch: 0, step: time, revision: time }),
      sceneTimeSeconds: () => time, designSize: () => [100, 100] as [number, number], userPropertyValues: () => ({}),
    },
    renderCommittedFrame() {
      const node = (this.frameNodes as Map<string, ReturnType<typeof captureGraphDrawState>>).get("layer")!;
      mesh.position.x = 50; mesh.updateMatrixWorld(true);
      assert.equal(node.matrixWorld.elements[12], time === 1 ? 0 : 50);
      if (time === 1) throw new Error("draw-failed");
    },
  };
  const render = ResourceGraphBackend.prototype.renderFrame;
  assert.throws(() => render.call(backend as never, {} as THREE.WebGLRenderTarget), /draw-failed/);
  assert.equal(backend.frameInputs, undefined);
  assert.equal(backend.frameNodes, undefined);
  assert.equal(backend.frameParticles, undefined);
  time = 2;
  render.call(backend as never, {} as THREE.WebGLRenderTarget);
  assert.equal(reads, 2);
  geometry.dispose(); material.dispose();
});

test("a failed render closes its GPU query and restores the caller's framebuffer state", () => {
  let begins = 0, ends = 0, deletes = 0;
  const extension = { TIME_ELAPSED_EXT: 1 };
  const context = { getExtension: () => extension, isContextLost: () => false, createQuery: () => ({}),
    beginQuery: () => { begins++; }, endQuery: () => { ends++; }, deleteQuery: () => { deletes++; } };
  const initial = new THREE.WebGLRenderTarget(2, 2);
  let target: THREE.WebGLRenderTarget | null = initial;
  const color = new THREE.Color(.2, .3, .4);
  let alpha = .5;
  const renderer = { autoClear: true, getContext: () => context,
    getRenderTarget: () => target, setRenderTarget: (value: typeof target) => { target = value; },
    getClearColor: (destination: THREE.Color) => destination.copy(color), getClearAlpha: () => alpha,
    setClearColor: (value: THREE.Color, opacity: number) => { color.copy(value); alpha = opacity; } };
  const backend = new ResourceGraphBackend({ renderer: renderer as unknown as THREE.WebGLRenderer,
    sceneFrameCommit: () => ({ epoch: 0, step: 1, revision: 1 }), sceneTimeSeconds: () => 0,
    designSize: () => [2, 2], userPropertyValues: () => ({}), nodeState: () => undefined,
  } as ConstructorParameters<typeof ResourceGraphBackend>[0]);
  const state = backend as unknown as Record<string, any>;
  state.executor = {};
  state.renderCommittedFrame = () => {
    state.beginGpuFrameTimer();
    renderer.autoClear = false; target = null; color.setRGB(1, 1, 1); alpha = 0;
    throw Error("draw-failed");
  };
  assert.throws(() => backend.renderFrame(initial), /draw-failed/);
  assert.equal(begins, 1); assert.equal(ends, 1); assert.equal(deletes, 1);
  assert.equal(renderer.autoClear, true); assert.equal(target, initial);
  assert.deepEqual(color.toArray(), [.2, .3, .4]); assert.equal(alpha, .5);
  assert.equal(state.activeGpuFrameQuery, undefined);
  assert.equal(state.pendingGpuFrameQueries.length, 0);
  backend.dispose(); initial.dispose();
});
