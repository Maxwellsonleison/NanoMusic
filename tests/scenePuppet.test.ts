import assert from "node:assert/strict";
import test from "node:test";

import { PUPPET_ATLAS_FLIP_Y, parsePuppetModel, samplePuppetTrack } from "../src/lib/scene/scenePuppet.ts";
import type { PuppetModel } from "../src/lib/scene/scenePuppet.ts";
import { calculatePuppetLayerBlendWeights, createPuppetBindPose } from "../src/lib/scene/scenePuppetPose.ts";

function syntheticPuppet() {
  const bytes: number[] = [];
  const pushAscii = (value: string, terminated = true) => {
    for (const character of value) bytes.push(character.charCodeAt(0));
    if (terminated) bytes.push(0);
  };
  const pushU8 = (value: number) => bytes.push(value & 0xff);
  const pushU32 = (value: number) => {
    bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
  };
  const pushI32 = pushU32;
  const pushF32 = (value: number) => {
    const buffer = Buffer.alloc(4);
    buffer.writeFloatLE(value);
    bytes.push(...buffer);
  };
  const patchU32 = (offset: number, value: number) => {
    bytes[offset] = value & 0xff;
    bytes[offset + 1] = (value >>> 8) & 0xff;
    bytes[offset + 2] = (value >>> 16) & 0xff;
    bytes[offset + 3] = (value >>> 24) & 0xff;
  };

  pushAscii("MDLV0023");
  while (bytes.length < 16) pushU8(0);
  pushU32(0);
  pushU32(80);
  pushF32(2); pushF32(3); pushF32(0); // position
  pushF32(0); pushF32(0); pushF32(1); // normal
  pushF32(1); pushF32(0); pushF32(0); pushF32(1); // tangent
  pushU32(0); pushU32(0); pushU32(0); pushU32(0); // skin indices
  pushF32(1); pushF32(0); pushF32(0); pushF32(0); // skin weights
  pushF32(0.25); pushF32(0.75); // UV
  pushU32(6);
  pushU32(0); // three u16 indices
  pushU8(0); pushU8(0);

  const mdlsOffset = bytes.length;
  pushAscii("MDLS0004");
  const mdlsEndPatch = bytes.length;
  pushU32(0);
  pushU32(1);
  pushU8(0);
  pushU32(0);
  pushI32(0xffffffff);
  pushU32(64);
  for (const value of [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) pushF32(value);
  pushAscii("{}");

  const mdlaOffset = bytes.length;
  patchU32(mdlsEndPatch, mdlaOffset);
  pushAscii("MDLA0006");
  const mdlaEndPatch = bytes.length;
  pushU32(0);
  pushU32(1);
  pushU32(42);
  pushU32(0);
  pushAscii("blink");
  pushAscii("loop");
  pushF32(30);
  pushU32(1);
  pushU32(0);
  pushU32(1);
  pushU32(0);
  pushU32(72);
  for (const value of [0, 0, 0, 0, 0, 0, 1, 1, 1, 10, 0, 0, 0, 0, 0, 1, 0, 1]) pushF32(value);
  patchU32(mdlaEndPatch, bytes.length);
  assert.ok(mdlsOffset > 0 && mdlaOffset > mdlsOffset);
  return Uint8Array.from(bytes).buffer;
}

function syntheticLegacyStaticPuppet() {
  const bytes: number[] = [];
  const pushAscii = (value: string) => {
    for (const character of value) bytes.push(character.charCodeAt(0));
    bytes.push(0);
  };
  const pushU32 = (value: number) => bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
  const pushF32 = (value: number) => {
    const buffer = Buffer.alloc(4);
    buffer.writeFloatLE(value);
    bytes.push(...buffer);
  };
  const patchU32 = (offset: number, value: number) => {
    bytes[offset] = value & 0xff;
    bytes[offset + 1] = (value >>> 8) & 0xff;
    bytes[offset + 2] = (value >>> 16) & 0xff;
    bytes[offset + 3] = (value >>> 24) & 0xff;
  };

  pushAscii("MDLV0013");
  while (bytes.length < 16) bytes.push(0);
  pushU32(0);
  pushU32(52);
  pushF32(7); pushF32(9); pushF32(0);
  pushU32(0); pushU32(0); pushU32(0); pushU32(0);
  pushF32(1); pushF32(0); pushF32(0); pushF32(0);
  pushF32(0.125); pushF32(0.875);
  pushU32(6);
  bytes.push(0, 0, 0, 0, 0, 0);

  pushAscii("MDLS0001");
  const endPatch = bytes.length;
  pushU32(0);
  pushU32(1);
  bytes.push(0);
  pushU32(0);
  pushU32(0xffffffff);
  pushU32(64);
  for (const value of [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) pushF32(value);
  bytes.push(0);
  patchU32(endPatch, bytes.length);
  return Uint8Array.from(bytes).buffer;
}

test("parses bounded MDLV0023 mesh, skin and requested MDLA animation", () => {
  const model = parsePuppetModel(syntheticPuppet(), [42]);
  assert.equal(model.version, "MDLV0023");
  assert.equal(model.skeletonVersion, "MDLS0004");
  assert.equal(model.animationVersion, "MDLA0006");
  assert.equal(model.codecProfile, "reference-pose-v2");
  assert.deepEqual([...model.positions], [2, 3, 0]);
  assert.deepEqual([...model.uvs], [0.25, 0.75]);
  assert.deepEqual([...model.indices], [0, 0, 0]);
  assert.equal(model.bones.length, 1);
  assert.equal(model.animations[0]?.id, 42);
  assert.equal(model.animations[0]?.tracks.length, 1);
});

test("keeps the PNG row conversion required by bottom-left Puppet UVs", () => {
  assert.equal(PUPPET_ATLAS_FLIP_Y, true);
});

test("interpolates dense Puppet transforms and loops at the declared duration", () => {
  const animation = parsePuppetModel(syntheticPuppet(), [42]).animations[0];
  assert.ok(animation);
  const halfway = samplePuppetTrack(animation, animation.tracks[0], 1 / 60);
  assert.equal(halfway[0], 5);
  assert.equal(halfway[7], 0.5);
  const looped = samplePuppetTrack(animation, animation.tracks[0], 1 / 30);
  assert.equal(looped[0], 0);
  assert.equal(looped[7], 1);
});

test("parses the bounded MDLV0013 layout and an MDLS-only static puppet", () => {
  const model = parsePuppetModel(syntheticLegacyStaticPuppet());
  assert.equal(model.version, "MDLV0013");
  assert.equal(model.skeletonVersion, "MDLS0001");
  assert.equal(model.animationVersion, "none");
  assert.equal(model.codecProfile, "legacy-character-sheet");
  assert.deepEqual([...model.positions], [7, 9, 0]);
  assert.deepEqual([...model.uvs], [0.125, 0.875]);
  assert.equal(model.bones.length, 1);
  assert.equal(model.animations.length, 0);
});

test("rejects Puppet data whose weighted bone index is out of range", () => {
  const source = syntheticPuppet();
  new DataView(source).setUint32(16 + 8 + 40, 7, true);
  assert.throws(() => parsePuppetModel(source, [42]), /越界骨骼/);
});

test("rejects an unverified mesh and skeleton version tuple", () => {
  const source = syntheticPuppet();
  const bytes = new Uint8Array(source);
  const marker = new TextEncoder().encode("MDLS0004");
  const offset = bytes.findIndex((_, index) => marker.every((value, markerIndex) => bytes[index + markerIndex] === value));
  assert.ok(offset >= 0);
  bytes.set(new TextEncoder().encode("MDLS0001"), offset);
  assert.throws(() => parsePuppetModel(source, [42]), /版本组合/);
});

test("composes MDLS local bind matrices before calculating inverse skin matrices", () => {
  const identityWithTranslation = (x: number) => Float32Array.from([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, 0, 0, 1,
  ]);
  const model: PuppetModel = {
    version: "MDLV0023",
    skeletonVersion: "MDLS0004",
    animationVersion: "none",
    codecProfile: "reference-pose-v2",
    positions: new Float32Array(),
    uvs: new Float32Array(),
    skinIndices: new Uint16Array(),
    skinWeights: new Float32Array(),
    indices: new Uint16Array(),
    bones: [
      { parent: -1, bindMatrix: identityWithTranslation(10) },
      { parent: 0, bindMatrix: identityWithTranslation(5) },
    ],
    animations: [],
  };
  const pose = createPuppetBindPose(model);
  assert.deepEqual(pose.boneOrder, [0, 1]);
  assert.equal(pose.localBindMatrices[1].elements[12], 5);
  assert.equal(pose.globalBindMatrices[1].elements[12], 15);
  assert.equal(pose.inverseBindMatrices[1].elements[12], -15);
});

test("normalizes overlapping Puppet animation layers and preserves residual bind weight", () => {
  assert.deepEqual(calculatePuppetLayerBlendWeights([1, 1]), {
    globalBlend: 0,
    baseWeights: [0.5, 0.5],
    deltaWeights: [1, 1],
  });
  assert.deepEqual(calculatePuppetLayerBlendWeights([0.5, 0.5]), {
    globalBlend: 0.25,
    baseWeights: [0.25, 0.5],
    deltaWeights: [0.5, 0.5],
  });
});
