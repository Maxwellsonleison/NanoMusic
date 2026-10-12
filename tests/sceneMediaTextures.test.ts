import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { bindSceneMediaSamplers, sceneMediaTextureSize, isMediaThumbnailAnimation, normalizeMediaThumbnailAnimation, sceneMediaRepresentativeColor } from "../src/lib/scene/sceneMediaTextures.ts";
import { SceneMediaTextureOwner } from "../src/lib/scene/sceneMediaTextureOwner.ts";
import { wpeLayerMvpAtPresent, wpeLayerMvpForAccumulator } from "../src/lib/scene/sceneGraphBackend.ts";
import { compileRenderGraph } from "../src/lib/scene/sceneRenderGraph.ts";
import { parseSceneIr, materialConstantRuntimeProperty, evaluateProperty } from "../src/lib/scene/sceneIr.ts";

test("Mac media samplers preserve the authored fallback and slot, including previous artwork", () => {
  const references = [{ path: "fallback.tex", slot: "pass0[0]" }, { path: "virtual.tex", slot: "pass0[1]" }];
  const overrides = [{ path: "$mediaThumbnail", slot: "pass0:user[0]" }, { path: "$mediaPreviousThumbnail", slot: "pass0:user[1]" }];
  assert.deepEqual(bindSceneMediaSamplers(references, overrides, false), references);
  assert.deepEqual(bindSceneMediaSamplers(references, overrides, true), [
    { ...references[0], systemTexture: "$mediaThumbnail" },
    { ...references[1], systemTexture: "$mediaPreviousThumbnail" },
  ]);
  assert.deepEqual(bindSceneMediaSamplers(references, [{ path: "$unknown", slot: "pass0:user[0]" }], true), references);
});

test("graph base sampler opts into player artwork without changing the default graph", () => {
  const material = {
    path: "materials/cover.json", blendMode: "translucent", shaders: [], referencedByNodes: ["cover"],
    textures: [{ path: "materials/cover.tex", slot: "pass0[0]" }],
    passes: [{ index: 0, shader: "genericimage2", blendMode: "translucent", combos: { VERSION: 2 },
      textures: [{ path: "materials/cover.tex", slot: "pass0[0]" }],
      userTextures: [{ path: "$mediaThumbnail", slot: "pass0:user[0]" }] }],
  };
  const manifest = { assets: [{ path: "materials/cover.tex", kind: "texture", size: 1, texture: { width: 1000, height: 1000, channelLayout: "rgba", colorSpace: "srgb", alphaMode: "straight" } }], dependencies: {
    nodes: [{ id: "cover", materials: [material.path], compatibility: "fully-supported" }], materials: [material],
  } } as never;
  const ir = parseSceneIr({ objects: [{ id: "cover", image: "models/cover.json", size: "1000 1000" }] }, manifest);
  const original = compileRenderGraph(ir, manifest);
  assert.deepEqual(compileRenderGraph(ir, manifest, { mediaTextures: false }), original);
  const enabled = compileRenderGraph(ir, manifest, { mediaTextures: true });
  assert.equal(enabled.passes.find(p => p.id === "pass:cover:base")?.samplers[0]?.systemTexture, "$mediaThumbnail");
  assert.deepEqual(enabled.resources, original.resources, "fallback resource/lifetime remains declared");
});

test("design-space terminal layers get exactly one cover scale at presentation", () => {
  const matrix = new THREE.Matrix4().makeScale(0.3, 0.7, 1);
  const point = new THREE.Vector3(1, 0, 0);
  const correct = point.clone().applyMatrix4(wpeLayerMvpForAccumulator(matrix, [0.5, 1], true));
  assert.equal(correct.x / 0.5, 0.6);
  const legacy = wpeLayerMvpForAccumulator(matrix, [0.5, 1], false);
  assert.deepEqual(legacy.elements, wpeLayerMvpAtPresent(matrix, [0.5, 1]).elements);
  assert.equal(point.clone().applyMatrix4(legacy).x / 0.5, 1.2, "double-crop regression magnifies wide layers");
});

test("artwork dimensions retain aspect ratio with a bounded GPU upload", () => {
  assert.deepEqual(sceneMediaTextureSize(4096, 2048), [1024, 512]);
  assert.deepEqual(sceneMediaTextureSize(300, 600), [300, 600]);
  assert.deepEqual(sceneMediaTextureSize(0, Infinity), [1, 1]);
});

test("artwork commits at frame evaluation, rejects stale decodes and releases current/previous textures", () => {
  const originalImage = globalThis.Image;
  const originalDocument = globalThis.document;
  const images: FakeImage[] = [];
  class FakeImage {
    naturalWidth = 4096; naturalHeight = 2048; src = ""; crossOrigin = "";
    onload: (() => void) | null = null; onerror: (() => void) | null = null;
    constructor() { images.push(this); }
    removeAttribute() { this.src = ""; }
  }
  globalThis.Image = FakeImage as never;
  globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData() { return { data: new Uint8ClampedArray([128, 64, 32, 255]) }; } }) }) } as never;
  const owner = new SceneMediaTextureOwner();
  try {
    owner.setUrl("first");
    const stale = images[0]!.onload!;
    owner.setUrl("second");
    assert.equal(images[1]!.crossOrigin, "anonymous", "Tauri artwork canvas remains origin-clean for GPU upload");
    assert.equal(images[0]!.src, "", "stale image request is cancelled");
    stale(); owner.commitFrame();
    assert.equal(owner.texture("$mediaThumbnail"), undefined);
    images[1]!.onload!();
    assert.equal(owner.texture("$mediaThumbnail"), undefined, "async completion cannot mutate the current frame");
    owner.commitFrame(10);
    assert.equal(owner.elapsedSeconds(10.5), 0.5);
    const first = owner.texture("$mediaThumbnail")!;
    assert.equal(first.image.width, 1024);
    let disposed = 0;
    first.addEventListener("dispose", () => disposed++);
    owner.setUrl("third"); images[2]!.onload!(); owner.commitFrame();
    const second = owner.texture("$mediaThumbnail")!;
    second.addEventListener("dispose", () => disposed++);
    assert.equal(owner.texture("$mediaPreviousThumbnail"), first);
    assert.equal(owner.elapsedSeconds(0.5), 0.5, "a new cover restarts the event clock");
    owner.setUrl(undefined); owner.commitFrame();
    assert.equal(disposed, 2);
    assert.equal(owner.texture("$mediaThumbnail"), undefined);
    assert.equal(owner.texture("$mediaPreviousThumbnail"), undefined);
    owner.setUrl("late"); const late = images[3]!.onload!; owner.dispose(); late(); owner.commitFrame();
    assert.equal(owner.texture("$mediaThumbnail"), undefined);
  } finally {
    owner.dispose(); globalThis.Image = originalImage; globalThis.document = originalDocument;
  }
});

test("thumbnail event replays a scalar c0 fade on the existing timeline evaluator", () => {
  const script = "export function mediaThumbnailChanged(event) { if (event.hasThumbnail) { var anim = thisObject.getAnimation(); anim.stop(); anim.play(); } }";
  assert.equal(isMediaThumbnailAnimation(script), true);
  const raw = { value: 1, script, animation: { options: { fps: 60, startpaused: true }, c0: [{ frame: 0, value: 1 }, { frame: 60, value: 0 }] } };
  const property = materialConstantRuntimeProperty(normalizeMediaThumbnailAnimation(raw));
  assert.equal(property?.kind, "script");
  assert.ok(property?.kind === "script" && property.timeline);
  const timeline = { kind: "timeline" as const, ...property.timeline };
  assert.equal(evaluateProperty(timeline, 0), 1);
  assert.equal(evaluateProperty(timeline, 0.5), 0.5);
  assert.equal(evaluateProperty(timeline, 2), 0);
  assert.equal(materialConstantRuntimeProperty(raw)?.kind, "script", "Windows retains original scalar parsing");
  assert.ok(!materialConstantRuntimeProperty(raw)?.timeline);
});

test("thumbnail adapter rejects arbitrary event code and retains unsupported values", () => {
  const raw = { script: "export function mediaThumbnailChanged(event) { fetch('https://example.test'); }", animation: { c0: [{ frame: 0, value: 1 }] } };
  assert.equal(isMediaThumbnailAnimation(raw.script), false);
  assert.equal(normalizeMediaThumbnailAnimation(raw), raw);
});


test("representative artwork colour ignores transparent pixels and stays bounded", () => {
  assert.deepEqual(sceneMediaRepresentativeColor([255,0,0,255, 0,255,0,0]), [1,0,0]);
  assert.deepEqual(sceneMediaRepresentativeColor([0,0,0,0]), [1,1,1]);
  assert.deepEqual(sceneMediaRepresentativeColor([255,255,255,255, 0,0,0,255]), [.5,.5,.5]);
});

test("Mac material colour scripts keep declared vector dimensions while Windows retains scalar decoding", () => {
  const raw={value:"1 0.5 0.2",script:"export function update(value){return value;}"};
  const vector=materialConstantRuntimeProperty(raw,true)!;
  assert.deepEqual(evaluateProperty(vector,0,{}),[1,.5,.2]);
  assert.equal(materialConstantRuntimeProperty(raw)?.defaultValue,1);
});
