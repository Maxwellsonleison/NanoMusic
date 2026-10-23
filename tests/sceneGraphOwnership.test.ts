import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { captureGraphDrawState } from "../src/lib/scene/sceneGraphDrawState.ts";
import { GraphMaterialCache } from "../src/lib/scene/sceneGraphMaterials.ts";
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
  assert.equal(first.instances?.matrix, mesh.instanceMatrix, "GPU attributes remain explicitly borrowed");
  assert.equal(first.geometry, mesh.geometry);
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
    const graph = cache.acquire("particle:1", source);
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
    assert.equal(cache.acquire("particle:1", source), graph);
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
  const first = cache.acquire("node", source);
  first.addEventListener("dispose", () => graphDisposals++);
  delete source.uniforms.obsolete;
  cache.acquire("node", source);
  assert.equal(first.uniforms.obsolete, undefined);
  source.defines.CHANGED = 1;
  source.needsUpdate = true;
  const second = cache.acquire("node", source);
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

test("all node state is captured before graph passes and released even if rendering fails", () => {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.MeshBasicMaterial();
  const mesh = new THREE.Mesh(geometry, material);
  let reads = 0, updates = 0, time = 1;
  const backend = {
    executor: {}, frameNodeIds: new Set(["layer"]),
    frameInputs: undefined as unknown, frameNodes: undefined as unknown, frameParticles: undefined as unknown,
    host: {
      updateTransforms: () => { updates++; mesh.updateMatrixWorld(true); },
      nodeState: () => { reads++; return captureGraphDrawState(mesh); },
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
  assert.equal(reads, 2); assert.equal(updates, 2);
  geometry.dispose(); material.dispose();
});
