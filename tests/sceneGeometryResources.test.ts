import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { SceneGeometryResourceTable, GraphGeometryCache } from "../src/lib/scene/sceneGeometryResources.ts";
import { captureGraphDrawState } from "../src/lib/scene/sceneGraphDrawState.ts";

test("retained particle/pose frames own buffers, unchanged uploads reuse storage, topology retires once", () => {
  const table = new SceneGeometryResourceTable(), cache = new GraphGeometryCache();
  const source = new THREE.InstancedBufferGeometry();
  const position = new THREE.Float32BufferAttribute([1, 2, 3, 4, 5, 6], 3).setUsage(THREE.DynamicDrawUsage);
  source.setAttribute("position", position);
  source.setAttribute("particle", new THREE.InstancedBufferAttribute(new Float32Array([.5, .8]), 1, false, 2));
  source.setIndex([0, 1]); source.instanceCount = 2; source.addGroup(0, 2, 1); source.setDrawRange(1, 1);
  const first = table.geometry(source), uploaded = cache.acquire(first);
  let disposed = 0, runtimeDisposed = 0;
  uploaded.addEventListener("dispose", () => disposed++); source.addEventListener("dispose", () => runtimeDisposed++);
  const gpuArray = uploaded.getAttribute("position").array;
  assert.notEqual(gpuArray, first.attributes.position!.values);
  position.setX(0, 9); position.needsUpdate = true;
  const second = table.geometry(source);
  assert.equal(first.attributes.position!.values[0], 1);
  assert.equal(second.attributes.position!.values[0], 9);
  assert.equal(table.geometry(source).attributes.position, second.attributes.position);
  assert.equal(cache.acquire(second), uploaded);
  assert.equal(uploaded.getAttribute("position").array, gpuArray);
  assert.equal(gpuArray[0], 9);
  assert.equal((uploaded.getAttribute("particle") as THREE.InstancedBufferAttribute).meshPerAttribute, 2);
  assert.equal((uploaded as THREE.InstancedBufferGeometry).instanceCount, 2);
  assert.deepEqual(uploaded.groups, source.groups); assert.deepEqual(uploaded.drawRange, source.drawRange);
  delete source.attributes.particle;
  const replaced = cache.acquire(table.geometry(source));
  assert.notEqual(replaced, uploaded); assert.equal(disposed, 1);
  assert.equal(replaced.getAttribute("particle"), undefined);
  assert.equal(runtimeDisposed, 0);
  cache.retain(new Set()); cache.dispose(); assert.equal(cache.size, 0);
  source.dispose();
});

test("interleaved normalized integers, morphs, bounds and aliases cross resource boundary independently", () => {
  const source = new THREE.BufferGeometry();
  const data = new THREE.InterleavedBuffer(new Uint16Array([10, 20, 999, 30, 40, 888]), 3);
  source.setAttribute("uv", new THREE.InterleavedBufferAttribute(data, 2, 0, true));
  source.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 1, 0], 3));
  source.morphAttributes.position = [new THREE.Float32BufferAttribute([0, 1, 0, 1, 2, 0], 3)];
  source.morphTargetsRelative = true; source.computeBoundingBox(); source.computeBoundingSphere();
  const table = new SceneGeometryResourceTable(), cache = new GraphGeometryCache();
  const frame = table.geometry(source), gpu = cache.acquire(frame);
  assert.deepEqual([...gpu.getAttribute("uv").array], [10, 20, 30, 40]);
  assert.equal(gpu.getAttribute("uv").normalized, true);
  gpu.setAttribute("a_Position", gpu.getAttribute("position"));
  gpu.morphAttributes.position![0]!.setX(0, 500); gpu.boundingBox!.min.x = -100;
  assert.equal(source.getAttribute("a_Position"), undefined);
  assert.equal(frame.morphAttributes.position![0]!.values[0], 0);
  assert.equal(frame.boundingBox!.min.x, 0);
  data.array[0] = 200; data.needsUpdate = true;
  assert.equal(table.geometry(source).attributes.uv!.values[0], 200);
  assert.equal(frame.attributes.uv!.values[0], 10);
  cache.dispose(); source.dispose();
});

test("instance matrices and colours survive mutation and source retirement", () => {
  const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 1);
  mesh.setColorAt(0, new THREE.Color(.2, .3, .4)); mesh.instanceColor!.needsUpdate = true;
  const table = new SceneGeometryResourceTable(), frame = captureGraphDrawState(mesh, table);
  mesh.instanceMatrix.array[12] = 900; mesh.instanceMatrix.needsUpdate = true;
  mesh.instanceColor!.array[0] = 1; mesh.instanceColor!.needsUpdate = true;
  mesh.dispose(); mesh.geometry.dispose(); mesh.material.dispose();
  assert.equal(frame.instances!.matrix.values[12], 0);
  assert.ok(Math.abs(frame.instances!.color!.values[0]! - .2) < 1e-6);
});

test("aliased attributes share one renderer upload and update once while retained CPU frames stay valid", () => {
  const table = new SceneGeometryResourceTable(), cache = new GraphGeometryCache(), source = new THREE.BufferGeometry();
  const attribute = new THREE.Float32BufferAttribute([1, 2, 3], 3).setUsage(THREE.DynamicDrawUsage);
  source.setAttribute("position", attribute); source.setAttribute("a_Position", attribute);
  const first = table.geometry(source), uploaded = cache.acquire(first), buffer = uploaded.getAttribute("position");
  assert.equal(first.attributes.position, first.attributes.a_Position);
  assert.equal(buffer, uploaded.getAttribute("a_Position"));
  attribute.setX(0, 5); attribute.needsUpdate = true;
  cache.acquire(table.geometry(source));
  assert.equal(uploaded.getAttribute("position"), buffer); assert.equal(buffer.version, 1);
  assert.equal(buffer.array[0], 5); assert.equal(first.attributes.position!.values[0], 1);
  let disposed = 0; uploaded.addEventListener("dispose", () => disposed++);
  cache.retain(new Set()); cache.dispose(); assert.equal(disposed, 1);
  source.dispose();
});

test("interleaved instancing retains divisor, normalization and versioned numeric values", () => {
  const table = new SceneGeometryResourceTable(), cache = new GraphGeometryCache(), source = new THREE.InstancedBufferGeometry();
  const data = new THREE.InstancedInterleavedBuffer(new Uint16Array([10, 20, 999, 30, 40, 888]), 3, 4);
  source.setAttribute("instanceData", new THREE.InterleavedBufferAttribute(data, 2, 0, true));
  const first = table.geometry(source), uploaded = cache.acquire(first), attribute = uploaded.getAttribute("instanceData") as THREE.InstancedBufferAttribute;
  assert.equal(attribute.meshPerAttribute, 4); assert.equal(attribute.normalized, true);
  assert.deepEqual([...attribute.array], [10, 20, 30, 40]);
  data.array[0] = 50; data.needsUpdate = true; cache.acquire(table.geometry(source));
  assert.equal(attribute.array[0], 50); assert.equal(first.attributes.instanceData!.values[0], 10);
  data.meshPerAttribute = 2;
  const replaced = cache.acquire(table.geometry(source));
  assert.notEqual(replaced, uploaded); assert.equal((replaced.getAttribute("instanceData") as THREE.InstancedBufferAttribute).meshPerAttribute, 2);
  cache.dispose(); source.dispose();
});
