import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { prepareSceneTransform, prepareSceneImage, prepareSceneAudioBars, prepareSceneEffectPatches, prepareSceneDynamicText, prepareSceneLight, prepareSceneTextureUv } from "../src/lib/scene/sceneCpuPreparation.ts";
import { createSceneFrameSnapshot } from "../src/lib/scene/sceneScriptCompatibility.ts";
import type { BuiltinEffectIR, ImageNodeIR } from "../src/lib/scene/sceneIr.ts";
const constant = <T>(value: T) => ({ kind: "constant" as const, value });
const image = (): ImageNodeIR => ({ kind: "image", id: "test", textureId: "test", zIndex: 0, fitMode: "cover", compatibility: "fully-supported",
  visible: constant(true), position: constant([10, 20, 0]), scale: constant([1, 1, 1]), rotation: constant([0, 0, 0]),
  color: constant([1, 1, 1]), opacity: constant(1), brightness: constant(1), size: [200, 100], parallaxDepth: [0, 0], effects: [], blendMode: "normal" });

test("CPU layer outputs own vectors and do not mutate authored/user input", () => {
  const node = image();
  node.position = { kind: "user-property", propertyName: "origin", defaultValue: [0, 0, 0] };
  node.rotation = constant([NaN, Math.PI, Infinity]);
  const frame = createSceneFrameSnapshot({ userProperties: { origin: [4, 5, 6] } });
  const first = prepareSceneTransform(node, frame, false);
  assert.deepEqual(first.position, [4, 5, 6]); assert.deepEqual(first.rotation, [0, Math.PI, 0]); assert.equal(first.visible, false);
  first.position[0] = 99;
  assert.deepEqual(prepareSceneTransform(node, frame).position, [4, 5, 6]);
  assert.deepEqual(frame.userProperties.origin, [4, 5, 6]);
});

test("image preparation preserves pivot policy and applies audio before opacity clamping", () => {
  const node = image(); node.alignment = "topleft"; node.effects = [];
  node.opacity = constant(2); node.blendMode = "additive";
  const frame = createSceneFrameSnapshot({ audioIntensity: 2 });
  const policy = { audioPrimary: false, mappedShakePassCount: 0, localAnchor: false, suppress: false };
  const prepared = prepareSceneImage(node, frame, policy);
  assert.deepEqual(prepared.transform.position, [110, -30, 0]);
  assert.equal(prepared.surface.opacity, .8799999999999999);
  assert.deepEqual(prepareSceneImage(node, frame, { ...policy, localAnchor: true }).transform.position, [10, 20, 0]);
  assert.equal(prepareSceneImage(node, frame, { ...policy, suppress: true }).transform.visible, false);
  node.effects = [{ kind: "shake", strength: 1, speed: 1 }];
  assert.deepEqual(prepareSceneImage(node, frame, { ...policy, mappedShakePassCount: 1 }).transform.position, [110, -30, 0]);
  assert.notDeepEqual(prepareSceneImage(node, frame, policy).transform.position, [110, -30, 0]);
  assert.deepEqual(prepareSceneImage(node, frame, policy), prepareSceneImage(node, frame, policy));
});

test("audio instance output matches affine matrices for both axes without retaining frame storage", () => {
  const frame = createSceneFrameSnapshot({ audio: { left: new Float32Array(64).fill(.5), right: new Float32Array(64).fill(.5), bass: 0, lowMid: 0, mid: 0, highMid: 0, treble: 0, energy: 0, beat: 0 } });
  for (const axis of ["x", "y"] as const) {
    const profile = { count: 16 as const, direction: [-1, 2] as const, scaleAxis: axis, barWidth: constant(3), amplitude: constant(10), spacing: constant(2) };
    const result = prepareSceneAudioBars(profile, frame);
    for (let i = 0; i < profile.count; i++) {
      const scale = new THREE.Vector3(3, 3, 1); scale[axis] = 5;
      const matrix = new THREE.Matrix4().compose(new THREE.Vector3(-2 * (i + 1), 4 * (i + 1), 0), new THREE.Quaternion(), scale);
      assert.deepEqual([...result.slice(i * 16, (i + 1) * 16)], matrix.elements);
    }
    result.fill(99); assert.equal(prepareSceneAudioBars(profile, frame)[15], 1);
  }
});

test("audio brightness retains the compatibility multiplication order", () => {
  const node = image(); node.brightness = constant(.003); node.effects = [{ kind: "luminance", speed: .7, amount: .17 }];
  const frame = createSceneFrameSnapshot({ runtimeSeconds: 1.23, audioIntensity: .74, audio: {
    left: new Float32Array(), right: new Float32Array(), bass: 0, lowMid: 0, mid: 0, highMid: .45, treble: 0, energy: .316, beat: .177,
  } });
  const value = prepareSceneImage(node, frame, { audioPrimary: true, mappedShakePassCount: 0, localAnchor: false, suppress: false });
  assert.equal(value.surface.brightness, .002938184413190804);
});

test("effect preparation emits bounded owned patches, retaining invalid script fallback", () => {
  const effects: BuiltinEffectIR[] = [{ kind: "water-wave", speed: 1, scale: 1, exponent: 1, strength: .3, direction: 0, maskTextureId: "mask", scriptBindings: [
    { bindingPath: "a", targetProperty: "strength", value: constant(5) }, { bindingPath: "b", targetProperty: "direction", value: constant(3 * Math.PI) },
  ] }, { kind: "opacity-mask", alpha: .4, scriptBindings: [{ bindingPath: "c", targetProperty: "alpha", value: constant(NaN) }] }];
  const before = structuredClone(effects), patches = prepareSceneEffectPatches(effects, createSceneFrameSnapshot({}));
  assert.equal(patches.length, 2); assert.equal(patches[0]!.value, 1); assert.ok(Math.abs(patches[1]!.value - Math.PI) < 1e-12);
  assert.deepEqual(effects, before); patches[0]!.value = 0; assert.deepEqual(effects, before);
});

test("dynamic text uses the one explicit civil clock and explicit refresh deadline", () => {
  const epoch = new Date(2024, 0, 2, 4, 5, 37).getTime(), frame = createSceneFrameSnapshot({ wallClockEpochMs: epoch });
  const binding = { kind: "seconds" as const, hidden: false, suffix: "s", refreshMs: 2000 };
  const previousNow = Date.now;
  Date.now = () => { throw Error("ambient clock must not be read"); };
  try {
    assert.deepEqual(prepareSceneDynamicText(binding, frame, 0), { value: "37s", nextCheckAt: epoch + 1000 });
    assert.equal(prepareSceneDynamicText(binding, frame, epoch + 1), undefined);
  } finally { Date.now = previousNow; }
  for (const value of [NaN, Infinity, 8.64e15 + 1]) assert.equal(createSceneFrameSnapshot({ wallClockEpochMs: value }).wallClockEpochMs, 0);
  assert.equal(frame.wallClockEpochMs, epoch);
});

test("light preparation returns independent bounded intensity/radius values", () => {
  const light = { id: "light", kind: "point" as const, position: constant<[number, number, number]>([1, 2, 3]), rotation: constant<[number, number, number]>([0, 0, 0]), color: constant<[number, number, number]>([1, .5, 0]), visible: constant(true), intensity: constant(-2), radius: constant(-4), castShadow: false };
  const prepared = prepareSceneLight(light, createSceneFrameSnapshot({}));
  assert.equal(prepared.intensity, 0); assert.equal(prepared.radius, 0);
  prepared.color[0] = 0; assert.equal(light.color.value[0], 1);
});

test("texture preparation preserves sprite versus Puppet row origin and applies scroll only once", () => {
  const sequence = { columns: 2, rows: 2, frameCount: 1, fps: 1, loop: true, textureSize: [200, 100] as [number, number],
    frames: [{ imageIndex: 0, duration: 1, x: 100, y: 25, width: 50, height: 25 }] };
  const sourceWindow = { repeat: [.5, .5] as [number, number], offset: [.25, .25] as [number, number] };
  const frame = createSceneFrameSnapshot({ runtimeSeconds: 1 });
  const scroll = { kind: "scroll" as const, speedX: constant(.1), speedY: constant(.2), repeat: [1, 1] as [number, number] };
  const sprite = prepareSceneTextureUv({ sequence }, frame, sourceWindow, scroll, "resource-graph");
  assert.deepEqual(sprite, { repeat: [.125, .125], offset: [.5625, .5625] });
  const puppet = prepareSceneTextureUv({ puppetSequence: sequence }, frame, sourceWindow, scroll, "resource-graph", { index: 0, frame: sequence.frames[0]! });
  assert.deepEqual(puppet, { repeat: [.125, .125], offset: [.5625, .3125] });
  assert.throws(() => prepareSceneTextureUv({ puppetSequence: sequence }, frame, sourceWindow, scroll, "resource-graph"), /simulation sample/);
  const legacy = prepareSceneTextureUv({ sequence }, frame, sourceWindow, scroll, "legacy-node-pipeline");
  assert.notDeepEqual(legacy.offset, sprite.offset);
  assert.deepEqual(sourceWindow, { repeat: [.5, .5], offset: [.25, .25] });
});
