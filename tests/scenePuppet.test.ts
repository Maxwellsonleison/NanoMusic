import assert from "node:assert/strict";
import test from "node:test";

import { genericImage2PuppetSurfaceBasis, inspectPuppetTrackTimeline, PUPPET_ATLAS_FLIP_Y, parsePuppetModel, samplePuppetTrack, samplePuppetTrackFrames } from "../src/lib/scene/scenePuppet.ts";
import type { PuppetModel } from "../src/lib/scene/scenePuppet.ts";
import { advancePuppetLayerClock, calculatePuppetLayerBlendWeights, composePuppetAttachmentLocal, createPuppetBindPose, initialPuppetLayerClock, puppetEulerToQuaternion, puppetPoseWeight, resolvePuppetAttachmentLocal, setPuppetLayerClockPlayback } from "../src/lib/scene/scenePuppetPose.ts";
import * as THREE from "three";

function matrixMaxDelta(left: THREE.Matrix4, right: THREE.Matrix4) {
  return Math.max(...left.elements.map((value, index) => Math.abs(value - right.elements[index]!)));
}

function syntheticStaticMesh() {
  const buffer = new ArrayBuffer(80 + 3 * 48 + 4 + 6 + 7);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  bytes.set(new TextEncoder().encode("MDLV0023\0"));
  [9, 1, 1].forEach((value, index) => view.setUint32(9 + index * 4, value, true));
  bytes.set(new TextEncoder().encode("materials/test.json\0"), 21);
  view.setUint32(72, 15, true);
  view.setUint32(76, 3 * 48, true);
  [[2, 3, 0], [4, 3, 0], [2, 5, 0]].forEach((position, vertex) => {
    [...position, 0, 0, 1, 1, 0, 0, 1, vertex / 2, 0.75].forEach((value, index) => view.setFloat32(80 + vertex * 48 + index * 4, value, true));
  });
  view.setUint32(224, 6, true);
  [0, 1, 2].forEach((value, index) => view.setUint16(228 + index * 2, value, true));
  return buffer;
}

test("MDLV0023 unskinned meshes preserve authored triangles and use an identity bind pose", () => {
  const model = parsePuppetModel(syntheticStaticMesh());
  assert.equal(model.codecProfile, "static-mesh");
  assert.equal(model.skeletonVersion, "none");
  assert.deepEqual([...model.positions], [2, 3, 0, 4, 3, 0, 2, 5, 0]);
  assert.deepEqual([...model.indices], [0, 1, 2]);
  assert.deepEqual([...model.uvs], [0, 0.75, 0.5, 0.75, 1, 0.75]);
  assert.deepEqual([...model.skinWeights], [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  assert.ok(model.skinIndices.every(value => value === 0));
  assert.deepEqual([...model.bones[0]!.bindMatrix], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  assert.equal(model.animations.length, 0);
});

test("unskinned meshes reject unknown profiles, invalid indices and nonfinite geometry", () => {
  for (const [offset, value] of [[9, 10], [72, 14], [76, 100000], [228, 5]]) {
    const buffer = syntheticStaticMesh();
    new DataView(buffer).setUint32(offset!, value!, true);
    assert.throws(() => parsePuppetModel(buffer), /Puppet MDL 无效/);
  }
  const buffer = syntheticStaticMesh();
  new DataView(buffer).setFloat32(80, NaN, true);
  assert.throws(() => parsePuppetModel(buffer), /Puppet MDL 无效/);
});

test("genericimage2 keeps Wallpaper Engine's canonical skinned Puppet surface basis", () => {
  assert.deepEqual(genericImage2PuppetSurfaceBasis(), { normal: [0, 0, 1], tangent: [1, 0, 0], bitangentSign: 1 });
});

function syntheticPuppet(boneName = "", includeMdlsExtension = false, clipping?: { hosts: number[]; texture?: string }) {
  const bytes: number[] = [];
  const pushAscii = (value: string, terminated = true) => {
    for (const character of value) bytes.push(character.charCodeAt(0));
    if (terminated) bytes.push(0);
  };
  const pushU8 = (value: number) => bytes.push(value & 0xff);
  const pushI16 = (value: number) => bytes.push(value & 0xff, (value >> 8) & 0xff);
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
  pushU32(clipping ? 18 : 6);
  pushU32(0); // three u16 indices
  pushU8(0); pushU8(0);
  if (clipping) {
    for (let i = 0; i < 6; i++) pushI16(0);
    pushU8(1); pushU32(1); pushU32(12); // one original vertex
    for (let i = 0; i < 3; i++) pushF32(0);
    pushU8(1); pushU32(3 * 16);
    for (let i = 0; i < 3; i++) {
      pushU32(0); pushU32(0); pushU32(i * 3); pushU32(3);
    }
    pushU32(1);
    pushU32(289); pushU32(0); pushAscii(clipping.texture ?? "masks/clipping_mask_test");
    pushU32(0); pushU32(1); pushU32(0);
    pushU32(clipping.hosts.length);
    for (const host of clipping.hosts) pushU32(host);
  }

  const mdlsOffset = bytes.length;
  pushAscii("MDLS0004");
  const mdlsEndPatch = bytes.length;
  pushU32(0);
  pushU32(1);
  pushAscii(boneName);
  pushU32(0);
  pushI32(0xffffffff);
  pushU32(64);
  for (const value of [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) pushF32(value);
  pushAscii("{}");
  if (includeMdlsExtension) {
    pushI16(0); // prefix
    pushU8(0); // no reference transforms
    pushU32(0); // no triplets
    pushU32(0); // opaque field
    pushU8(1); // one vec3 + mat4 entry per bone
    for (const value of [0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]) pushF32(value);
    pushU8(1); // index map
    pushU32(0);
    pushU8(1); // secondary per-bone values
    pushU32(123);
  }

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

/** Real MDLV0023 exports may carry one opaque scalar immediately before the
 * skin-index quartet. Keep this fixture deliberately small: it proves the
 * parser chooses the 84-byte layout rather than drifting every later vertex
 * by four bytes. */
function syntheticPuppetWithAuxiliaryVertexScalar() {
  const bytes = [...new Uint8Array(syntheticPuppet())];
  const vertexStart = 24; // MDLV marker/padding + mesh header in syntheticPuppet.
  const scalar = Buffer.alloc(4);
  scalar.writeFloatLE(0.625);
  bytes.splice(vertexStart + 40, 0, ...scalar);
  // The mesh header stores vertex byte length at byte 20. The rest of the
  // model follows the inserted scalar, so repair the absolute section ends.
  bytes[20] = 84;
  bytes[21] = 0;
  bytes[22] = 0;
  bytes[23] = 0;
  const mdls = Buffer.from(bytes).indexOf(Buffer.from("MDLS0004\0"));
  const mdla = Buffer.from(bytes).indexOf(Buffer.from("MDLA0006\0"));
  assert.ok(mdls >= 0 && mdla > mdls);
  bytes[mdls + 9] = mdla & 0xff;
  bytes[mdls + 10] = (mdla >>> 8) & 0xff;
  bytes[mdls + 11] = (mdla >>> 16) & 0xff;
  bytes[mdls + 12] = (mdla >>> 24) & 0xff;
  const end = bytes.length;
  bytes[mdla + 9] = end & 0xff;
  bytes[mdla + 10] = (end >>> 8) & 0xff;
  bytes[mdla + 11] = (end >>> 16) & 0xff;
  bytes[mdla + 12] = (end >>> 24) & 0xff;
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

function syntheticMdlv16Puppet(version: "MDLV0014" | "MDLV0016" | "MDLV0017" | "MDLV0019" = "MDLV0016", childBone = false) {
  const bytes: number[] = [];
  const pushAscii = (value: string) => {
    for (const character of value) bytes.push(character.charCodeAt(0));
    bytes.push(0);
  };
  const pushU8 = (value: number) => bytes.push(value & 0xff);
  const pushU16 = (value: number) => bytes.push(value & 0xff, (value >>> 8) & 0xff);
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

  const modernVertex = version === "MDLV0017" || version === "MDLV0019";
  pushAscii(version);
  pushU32(0x01800009); // position + skin indices + skin weights + UV
  pushU32(1); // skin count
  pushU32(1); // mesh count
  pushAscii("materials/test");
  pushU32(0); // flag_a
  if (version !== "MDLV0014") pushU32(modernVertex ? 0x0180000f : 0x01800009);
  pushU32(modernVertex ? 80 : 52);
  pushF32(2); pushF32(3); pushF32(0);
  if (modernVertex) {
    for (const value of [0, 0, 1, 1, 0, 0, 1]) pushF32(value);
  }
  pushU32(0); pushU32(0); pushU32(0); pushU32(0);
  pushF32(1); pushF32(0); pushF32(0); pushF32(0);
  pushF32(0.25); pushF32(0.75);
  pushU32(6);
  pushU16(0); pushU16(0); pushU16(0);

  pushAscii("MDLS0002");
  const mdlsEndPatch = bytes.length;
  pushU32(0);
  pushU16(childBone ? 2 : 1); pushU16(0);
  for (let bone = 0; bone < (childBone ? 2 : 1); bone++) {
    pushAscii(bone === 0 ? "root" : "child");
    pushU32(0); // simulation type
    pushU32(bone === 0 ? 0xffffffff : 0);
    pushU32(64);
    const x = childBone ? (bone === 0 ? 10 : 5) : 0;
    for (const value of [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]) pushF32(value);
    pushAscii("");
  }
  pushU16(0); // extras flag
  pushU8(0); // no world-bind table
  for (let index = 0; index < 8; index += 1) pushU8(0);
  pushU8(0); // no skin-pivot table
  pushU8(0); // no bone-index table
  patchU32(mdlsEndPatch, bytes.length);

  pushAscii({ MDLV0014: "MDLA0002", MDLV0016: "MDLA0003", MDLV0017: "MDLA0004", MDLV0019: "MDLA0005" }[version]);
  const mdlaEndPatch = bytes.length;
  pushU32(0);
  pushU32(1);
  pushU32(7); pushU32(0);
  pushAscii("idle"); pushAscii("loop");
  pushF32(30); pushU32(1); pushU32(0); pushU32(1);
  pushU32(0); pushU32(72);
  for (const value of [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 1, 1, 1]) pushF32(value);
  pushU32(0); // translation block flag
  pushU8(0); // no blend curves
  pushU32(0); // no events
  patchU32(mdlaEndPatch, bytes.length);
  return Uint8Array.from(bytes).buffer;
}

function syntheticPuppetWithAnimationEvent() {
  const bytes = [...new Uint8Array(syntheticPuppet())];
  const mdlaOffset = Buffer.from(bytes).indexOf(Buffer.from("MDLA0006\0"));
  assert.ok(mdlaOffset >= 0);
  const pushU32 = (value: number) => bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
  const pushF32 = (value: number) => {
    const buffer = Buffer.alloc(4);
    buffer.writeFloatLE(value);
    bytes.push(...buffer);
  };
  pushU32(1);
  pushF32(7 / 30);
  bytes.push(...Buffer.from('{"frame":7,"name":"start-head"}\0'));
  const end = bytes.length;
  bytes[mdlaOffset + 9] = end & 0xff;
  bytes[mdlaOffset + 10] = (end >>> 8) & 0xff;
  bytes[mdlaOffset + 11] = (end >>> 16) & 0xff;
  bytes[mdlaOffset + 12] = (end >>> 24) & 0xff;
  return Uint8Array.from(bytes).buffer;
}

test("parses bounded MDLV0023 mesh, skin and requested MDLA animation", () => {
  const model = parsePuppetModel(syntheticPuppet(), [42]);
  assert.equal(model.version, "MDLV0023");
  assert.equal(model.skeletonVersion, "MDLS0004");
  assert.equal(model.animationVersion, "MDLA0006");
  assert.equal(model.codecProfile, "reference-pose-v2");
  assert.deepEqual([...model.positions], [2, 3, 0]);
  assert.deepEqual([...model.normals ?? []], [0, 0, 1]);
  assert.deepEqual([...model.tangents ?? []], [1, 0, 0]);
  assert.deepEqual([...model.uvs], [0.25, 0.75]);
  assert.deepEqual([...model.indices], [0, 0, 0]);
  assert.equal(model.bones.length, 1);
  assert.equal(model.animations[0]?.id, 42);
  assert.equal(model.animations[0]?.tracks.length, 1);
});

test("parses the verified 84-byte MDLV0023 vertex profile without UV drift", () => {
  const model = parsePuppetModel(syntheticPuppetWithAuxiliaryVertexScalar(), [42]);
  assert.deepEqual([...model.positions], [2, 3, 0]);
  assert.deepEqual([...model.uvs], [0.25, 0.75]);
  assert.deepEqual([...model.skinIndices], [0, 0, 0, 0]);
  assert.deepEqual([...model.skinWeights], [1, 0, 0, 0]);
});

test("parses an MDLS bone record with a non-empty bone name", () => {
  const model = parsePuppetModel(syntheticPuppet("root"), [42]);
  assert.equal(model.bones.length, 1);
  assert.equal(model.bones[0]?.parent, -1);
  assert.equal(model.animations[0]?.id, 42);
});

test("audits both MDLS0004 per-bone tables without applying opaque extension values", () => {
  const model = parsePuppetModel(syntheticPuppet("root", true), [42]);
  assert.deepEqual(model.skeletonAudit, {
    recordsEndOffset: 215,
    declaredEndOffset: 313,
    trailingByteLength: 98,
    layout: "mdls0004-observed",
    prefix: 0,
    referenceTransformCount: 0,
    unknownTripletCount: 0,
    offsetTransformCount: 1,
    boneIndexMapCount: 1,
    secondaryBoneValueCount: 1,
    unclassifiedTrailingByteLength: 0,
  });
});

test("keeps Wallpaper Engine's top-edge-v=0 Puppet atlas convention", () => {
  assert.equal(PUPPET_ATLAS_FLIP_Y, false);
});

test("composes MDLA Euler angles in Wallpaper Engine Z-Y-X order", () => {
  const angles: [number, number, number] = [0.37, -0.51, 0.83];
  const actual = puppetEulerToQuaternion(new THREE.Quaternion(), ...angles);
  const expected = new THREE.Quaternion()
    .setFromAxisAngle(new THREE.Vector3(0, 0, 1), angles[2])
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), angles[1]))
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angles[0]));
  assert.ok(actual.angleTo(expected) < 1e-6);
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

test("preserves named MDLA events independently from bone-frame tracks", () => {
  const animation = parsePuppetModel(syntheticPuppetWithAnimationEvent(), [42]).animations[0];
  assert.ok(animation);
  assert.equal(animation.events[0]?.name, "start-head");
  assert.equal(animation.events[0]?.frame, 7);
  assert.ok(Math.abs((animation.events[0]?.timeSeconds ?? 0) - 7 / 30) < 1e-7);
});

test("wraps the final playable Puppet frame to frame zero instead of the terminal duplicate", () => {
  const animation = { id: 1, name: "loop", mode: "loop" as const, fps: 1, frameCount: 2, tracks: [] };
  const track = { flags: 0, keyframes: Float32Array.from([
    0, 0, 0, 0, 0, 0, 1, 1, 1,
    10, 0, 0, 0, 0, 0, 1, 1, 1,
    0, 0, 0, 0, 0, 0, 1, 1, 1,
  ]) };
  assert.deepEqual(samplePuppetTrackFrames(animation, track, 1.5), { left: 1, right: 0, blend: .5 });
  assert.equal(samplePuppetTrack(animation, track, 1.5)[0], 5);
});

test("retains the final authored MDLA frame when a track has no terminal duplicate", () => {
  const animation = { id: 1, name: "loop", mode: "loop" as const, fps: 1, frameCount: 3, tracks: [] };
  const track = { flags: 0, keyframes: Float32Array.from([
    0, 0, 0, 0, 0, 0, 1, 1, 1,
    10, 0, 0, 0, 0, 0, 1, 1, 1,
    20, 0, 0, 0, 0, 0, 1, 1, 1,
  ]) };
  assert.deepEqual(samplePuppetTrackFrames(animation, track, 2), { left: 2, right: 0, blend: 0 });
  assert.equal(samplePuppetTrack(animation, track, 2)[0], 20);
  assert.equal(samplePuppetTrack(animation, track, 2.5)[0], 10);
  assert.deepEqual(inspectPuppetTrackTimeline(animation, track), {
    storedFrameCount: 3,
    playableFrameCount: 3,
    hasTerminalEndpoint: false,
    terminalDuplicatesFirst: false,
  });
});

test("samples MDLA mirror playback with Wallpaper Engine's reflected turn frame", () => {
  const animation = { id: 1, name: "mirror", mode: "mirror" as const, fps: 1, frameCount: 3, tracks: [] };
  const track = { flags: 0, keyframes: Float32Array.from([
    0, 0, 0, 0, 0, 0, 1, 1, 1,
    10, 0, 0, 0, 0, 0, 1, 1, 1,
    20, 0, 0, 0, 0, 0, 1, 1, 1,
  ]) };
  assert.deepEqual(samplePuppetTrackFrames(animation, track, 2.5), { left: 2, right: 2, blend: .5 });
  assert.deepEqual(samplePuppetTrackFrames(animation, track, 3.5), { left: 2, right: 1, blend: .5 });
  assert.equal(samplePuppetTrack(animation, track, 3.5)[0], 15);
});

test("parses the bounded MDLV0013 layout and an MDLS-only static puppet", () => {
  const model = parsePuppetModel(syntheticLegacyStaticPuppet());
  assert.equal(model.version, "MDLV0013");
  assert.equal(model.skeletonVersion, "MDLS0001");
  assert.equal(model.animationVersion, "none");
  assert.equal(model.codecProfile, "legacy-character-sheet");
  assert.deepEqual([...model.positions], [7, 9, 0]);
  assert.deepEqual([...model.normals ?? []], [0, 0, 1]);
  assert.deepEqual([...model.tangents ?? []], [1, 0, 0]);
  assert.deepEqual([...model.uvs], [0.125, 0.875]);
  assert.equal(model.bones.length, 1);
  assert.equal(model.animations.length, 0);
});

test("parses the verified MDLV0016/MDLS0002/MDLA0003 indexed-puppet profile", () => {
  const model = parsePuppetModel(syntheticMdlv16Puppet(), [7]);
  assert.equal(model.version, "MDLV0016");
  assert.equal(model.skeletonVersion, "MDLS0002");
  assert.equal(model.animationVersion, "MDLA0003");
  assert.equal(model.codecProfile, "indexed-puppet-v2");
  assert.deepEqual([...model.positions], [2, 3, 0]);
  assert.deepEqual([...model.uvs], [0.25, 0.75]);
  assert.equal(model.bones.length, 1);
  assert.equal(model.animations[0]?.id, 7);
});

test("older indexed Puppets retain skinning, UVs and animated transforms across both vertex strides", () => {
  for (const version of ["MDLV0014", "MDLV0017", "MDLV0019"] as const) {
    const model = parsePuppetModel(syntheticMdlv16Puppet(version), [7]);
    assert.equal(model.version, version);
    assert.equal(model.effectCoordinateSpace, "atlas");
    assert.equal(model.skeletonVersion, "MDLS0002");
    assert.deepEqual([...model.positions], [2, 3, 0]);
    assert.deepEqual([...model.normals!], [0, 0, 1]);
    assert.deepEqual([...model.tangents!], [1, 0, 0]);
    assert.deepEqual([...model.uvs], [0.25, 0.75]);
    assert.deepEqual([...model.skinWeights], [1, 0, 0, 0]);
    const animation = model.animations[0]!;
    assert.equal(animation.id, 7);
    assert.equal(animation.tracks.length, 1);
    assert.equal(animation.fps, 30);
    assert.deepEqual([...samplePuppetTrack(animation, animation.tracks[0]!, 0)], [0, 0, 0, 0, 0, 0, 1, 1, 1]);
  }
});

test("MDLV0026 accepts single-skin MDLS0004/MDLA0007 meshes and rejects mixed profiles", () => {
  const source = syntheticMdlv16Puppet("MDLV0019", true);
  const bytes = Buffer.from(source);
  bytes.write("MDLV0026");
  bytes.write("MDLS0004", bytes.indexOf("MDLS0002"));
  const animation = bytes.indexOf("MDLA0005");
  assert.throws(() => parsePuppetModel(source), /版本组合/);
  bytes.write("MDLA0007", animation);
  const model = parsePuppetModel(source, [7]);
  assert.equal(model.version, "MDLV0026");
  assert.equal(model.animationVersion, "MDLA0007");
  assert.equal(model.animations[0]?.tracks.length, 1);
  assert.deepEqual([...model.uvs], [0.25, 0.75]);
  assert.equal(model.bones[1].parent, 0);
  bytes.writeUInt32LE(2, 17);
  assert.throws(() => parsePuppetModel(source), /网格配置/);
});

test("MDLV0021 accepts its verified MDLS0003 hierarchy without accepting that tuple for newer meshes", () => {
  const source = syntheticPuppet();
  const bytes = new Uint8Array(source);
  const skeleton = Buffer.from(source).indexOf("MDLS0004");
  bytes.set(new TextEncoder().encode("MDLV0021"));
  bytes.set(new TextEncoder().encode("MDLS0003"), skeleton);
  const model = parsePuppetModel(source, [42]);
  assert.equal(model.skeletonVersion, "MDLS0003");
  assert.equal(model.effectCoordinateSpace, "atlas");
  assert.equal(model.bones[0]!.bindParent, -1);
  assert.equal(model.animations[0]!.id, 42);
  bytes.set(new TextEncoder().encode("MDLV0023"));
  assert.throws(() => parsePuppetModel(source), /版本组合/);

  const hierarchy = syntheticMdlv16Puppet("MDLV0017", true);
  const hierarchyBytes = new Uint8Array(hierarchy);
  hierarchyBytes.set(new TextEncoder().encode("MDLV0021"));
  hierarchyBytes.set(new TextEncoder().encode("MDLS0003"), Buffer.from(hierarchy).indexOf("MDLS0002"));
  hierarchyBytes.set(new TextEncoder().encode("MDLA0006"), Buffer.from(hierarchy).indexOf("MDLA0004"));
  const inherited = parsePuppetModel(hierarchy);
  assert.equal(inherited.bones[1]!.bindParent, 0);
  assert.equal(createPuppetBindPose(inherited).globalBindMatrices[1]!.elements[12], 15);
});

test("indexed Puppet profiles reject unverified header flags and truncated vertex data", () => {
  for (const version of ["MDLV0014", "MDLV0017", "MDLV0019"] as const) {
    const source = syntheticMdlv16Puppet(version);
    assert.throws(() => parsePuppetModel(source.slice(0, 80)), /网格块|版本组合/);
    new DataView(source).setUint32(9, 0x0180000f, true);
    assert.throws(() => parsePuppetModel(source), /网格配置/);
  }
});

function syntheticMdlv14Puppet() {
  const original = Buffer.from(syntheticMdlv16Puppet());
  // v14 precedes the per-mesh flags word. Its 52-byte vertex records,
  // MDLS0002 named bones and MDLA0002 transform tracks are retained.
  const materialEnd = original.indexOf(0, 21) + 1;
  const meshFlags = materialEnd + 4;
  const bytes = Buffer.concat([original.subarray(0, meshFlags), original.subarray(meshFlags + 4)]);
  bytes.write("MDLV0014");
  const skeleton = bytes.indexOf("MDLS0002");
  const animation = bytes.indexOf("MDLA0003");
  bytes.write("MDLA0002", animation);
  bytes.writeUInt32LE(animation, skeleton + 9);
  bytes.writeUInt32LE(bytes.length, animation + 9);
  return Uint8Array.from(bytes).buffer;
}

test("MDLV0014 restores legacy 52-byte mesh and MDLA0002 animated character", () => {
  const model = parsePuppetModel(syntheticMdlv14Puppet(), [7]);
  assert.equal(model.version, "MDLV0014");
  assert.equal(model.skeletonVersion, "MDLS0002");
  assert.equal(model.animationVersion, "MDLA0002");
  assert.deepEqual([...model.positions], [2, 3, 0]);
  assert.deepEqual([...model.uvs], [0.25, 0.75]);
  assert.deepEqual([...model.skinWeights], [1, 0, 0, 0]);
  const animation = model.animations[0]!;
  assert.equal(animation.id, 7);
  assert.equal(samplePuppetTrack(animation, animation.tracks[0]!, 1 / 60)[0], 0.5);
});

test("MDLV0014 rejects mismatched section profiles and multiple meshes", () => {
  const bytes = Buffer.from(syntheticMdlv14Puppet());
  bytes.write("MDLA0003", bytes.indexOf("MDLA0002"));
  assert.throws(() => parsePuppetModel(Uint8Array.from(bytes).buffer), /版本组合/);
  bytes.write("MDLA0002", bytes.indexOf("MDLA0003"));
  bytes.writeUInt32LE(2, 17);
  assert.throws(() => parsePuppetModel(Uint8Array.from(bytes).buffer), /网格配置/);
});

test("MDLV0019 retains modern vertex attributes with MDLS0002 and MDLA0005", () => {
  const original = Buffer.from(syntheticPuppet());
  const header = Buffer.alloc(21);
  header.write("MDLV0019\0");
  header.writeUInt32LE(0x01800009, 9);
  header.writeUInt32LE(1, 13);
  header.writeUInt32LE(1, 17);
  const bytes = Buffer.concat([header, original.subarray(16)]);
  bytes.writeUInt32LE(0x0180000f, 21); // modern 80-byte mesh profile
  const skeleton = bytes.indexOf("MDLS0004");
  const animation = bytes.indexOf("MDLA0006");
  bytes.write("MDLS0002", skeleton);
  bytes.write("MDLA0005", animation);
  bytes.writeUInt32LE(animation, skeleton + 9);
  bytes.writeUInt32LE(bytes.length, animation + 9);
  const model = parsePuppetModel(Uint8Array.from(bytes).buffer, [42]);
  assert.equal(model.version, "MDLV0019");
  assert.equal(model.animationVersion, "MDLA0005");
  assert.deepEqual([...model.positions], [2, 3, 0]);
  assert.deepEqual([...model.normals!], [0, 0, 1]);
  assert.deepEqual([...model.uvs], [0.25, 0.75]);
  assert.equal(model.animations[0]?.id, 42);
});

function syntheticMdlv17Puppet(tail = Buffer.alloc(11)) {
  const original = Buffer.from(syntheticPuppet("root"));
  const header = Buffer.alloc(21);
  header.write("MDLV0017\0");
  header.writeUInt32LE(0x01800009, 9);
  header.writeUInt32LE(1, 13);
  header.writeUInt32LE(1, 17);
  const bytes = Buffer.concat([header, original.subarray(16), tail]);
  bytes.writeUInt32LE(0x0180000f, 21); // modern 80-byte mesh profile
  const skeleton = bytes.indexOf("MDLS0004");
  const animation = bytes.indexOf("MDLA0006");
  bytes.write("MDLS0002", skeleton);
  bytes.write("MDLA0004", animation);
  bytes.writeUInt32LE(animation, skeleton + 9);
  bytes.writeUInt32LE(bytes.length, animation + 9);
  return bytes;
}

test("MDLV0017 decodes modern mesh attributes and MDLA0004 playback with a short trailer", () => {
  const model = parsePuppetModel(Uint8Array.from(syntheticMdlv17Puppet()).buffer, [42]);
  assert.equal(model.version, "MDLV0017");
  assert.equal(model.skeletonVersion, "MDLS0002");
  assert.equal(model.animationVersion, "MDLA0004");
  assert.equal(model.codecProfile, "indexed-puppet-v2");
  assert.deepEqual([...model.positions], [2, 3, 0]);
  assert.deepEqual([...model.normals!], [0, 0, 1]);
  assert.deepEqual([...model.tangents!], [1, 0, 0]);
  assert.deepEqual([...model.uvs], [.25, .75]);
  assert.deepEqual([...model.skinIndices], [0, 0, 0, 0]);
  const animation = model.animations[0]!;
  assert.equal(animation.id, 42);
  assert.equal(samplePuppetTrack(animation, animation.tracks[0], 1 / 60)[0], 5);
  assert.deepEqual(animation.blendCurves, []);
  assert.deepEqual(animation.events, []);
});

test("MDLA0004 retains bone weight curves without requiring a later AABB trailer", () => {
  // Translation flag, curve flag, one reserved/length/sample record, then
  // the v4 event flag and empty named-event table. No v5/v6 AABB follows.
  const tail = Buffer.alloc(22);
  tail[4] = 1;
  tail.writeUInt32LE(4, 9);
  tail.writeFloatLE(.25, 13);
  const model = parsePuppetModel(Uint8Array.from(syntheticMdlv17Puppet(tail)).buffer, [42]);
  assert.deepEqual([...model.animations[0]!.blendCurves[0]!.values], [.25]);
  assert.deepEqual(model.animations[0]!.scalarCurves, []);
});

test("MDLV0017 rejects unaudited container and animation profiles", () => {
  const bytes = syntheticMdlv17Puppet();
  bytes.writeUInt32LE(2, 17);
  assert.throws(() => parsePuppetModel(Uint8Array.from(bytes).buffer), /网格配置/);
  bytes.writeUInt32LE(1, 17);
  bytes.write("MDLA0005", bytes.indexOf("MDLA0004"));
  assert.throws(() => parsePuppetModel(Uint8Array.from(bytes).buffer), /版本组合/);
});

test("MDLV0021/MDLS0003 keeps parent-relative bind matrices", () => {
  const source = Buffer.from(syntheticPuppet());
  const skeleton = source.indexOf("MDLS0004");
  const animation = source.indexOf("MDLA0006");
  const child = Buffer.from(source.subarray(skeleton + 17, animation));
  child.writeInt32LE(0, 5); // empty name, metadata, then parent
  child.writeFloatLE(10, 13 + 12 * 4); // bind translation x
  const bytes = Buffer.concat([source.subarray(0, animation), child]);
  bytes.write("MDLV0021");
  bytes.write("MDLS0003", skeleton);
  bytes.writeUInt32LE(bytes.length, skeleton + 9);
  bytes.writeUInt32LE(2, skeleton + 13);
  const model = parsePuppetModel(Uint8Array.from(bytes).buffer);
  assert.equal(model.bones[1].bindParent, 0);
  assert.equal(model.bones[1].animationParent, 0);
  assert.equal(createPuppetBindPose(model).globalBindMatrices[1].elements[12], 10);
});

test("rejects Puppet data whose weighted bone index is out of range", () => {
  const source = syntheticPuppet();
  new DataView(source).setUint32(16 + 8 + 40, 7, true);
  assert.throws(() => parsePuppetModel(source, [42]), /越界骨骼/);
});

test("preserves unbound Puppet vertices while rejecting partially weighted vertices", () => {
  const source = syntheticPuppet();
  const weightsOffset = 16 + 8 + 56;
  const view = new DataView(source);
  view.setFloat32(weightsOffset, 0, true);
  const model = parsePuppetModel(source);
  assert.deepEqual([...model.skinWeights], [0, 0, 0, 0]);
  assert.deepEqual([...model.positions], [2, 3, 0]);
  view.setFloat32(weightsOffset, 0.5, true);
  assert.throws(() => parsePuppetModel(source), /权重和/);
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

test("keeps MDLV21 world-anchored bind transforms separate from animation inheritance", () => {
  const identityWithTranslation = (x: number) => Float32Array.from([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, 0, 0, 1,
  ]);
  const model: PuppetModel = {
    version: "MDLV0021",
    skeletonVersion: "MDLS0004",
    animationVersion: "none",
    codecProfile: "reference-pose-v2",
    positions: new Float32Array(), uvs: new Float32Array(), skinIndices: new Uint16Array(), skinWeights: new Float32Array(), indices: new Uint16Array(),
    bones: [
      { parent: -1, bindParent: -1, animationParent: -1, bindMatrix: identityWithTranslation(100) },
      // The child is already positioned in puppet-local/world bind space,
      // but its animation still follows bone zero.
      { parent: 0, bindParent: -1, animationParent: 0, bindMatrix: identityWithTranslation(125) },
    ],
    animations: [],
  };
  const pose = createPuppetBindPose(model);
  assert.deepEqual(pose.boneOrder, [0, 1]);
  assert.equal(pose.globalBindMatrices[1].elements[12], 125);
  assert.equal(pose.inverseBindMatrices[1].elements[12], -125);
});

test("topologically orders the animation hierarchy independently from flattened MDLV21 binds", () => {
  const translate = (x: number) => Float32Array.from([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, 0, 0, 1,
  ]);
  const model: PuppetModel = {
    version: "MDLV0021",
    skeletonVersion: "MDLS0004",
    animationVersion: "none",
    codecProfile: "reference-pose-v2",
    positions: new Float32Array(), uvs: new Float32Array(), skinIndices: new Uint16Array(), skinWeights: new Float32Array(), indices: new Uint16Array(),
    // Exporter order is intentionally child first. Both bind transforms are
    // world-anchored, but animation still flows from bone 1 to bone 0.
    bones: [
      { parent: 1, bindParent: -1, animationParent: 1, bindMatrix: translate(125) },
      { parent: -1, bindParent: -1, animationParent: -1, bindMatrix: translate(100) },
    ],
    animations: [],
  };
  const pose = createPuppetBindPose(model);
  assert.deepEqual(pose.boneOrder, [0, 1]);
  assert.deepEqual(pose.animationBoneOrder, [1, 0]);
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

test("composes an MDAT attachment with the complete authored child transform", () => {
  const attachment = new THREE.Matrix4().compose(
    new THREE.Vector3(100, 50, 0),
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2),
    new THREE.Vector3(2, 2, 1),
  );
  const child = new THREE.Matrix4().compose(
    new THREE.Vector3(10, -4, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(3, 4, 1),
  );
  const actual = composePuppetAttachmentLocal(attachment, child);
  const position = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  actual.decompose(position, rotation, scale);
  // The child origin is part of the format contract. An anchor-only path
  // would incorrectly produce (100, 50).
  assert.ok(position.distanceTo(new THREE.Vector3(108, 70, 0)) < 1e-5);
  assert.ok(scale.distanceTo(new THREE.Vector3(6, 8, 1)) < 1e-5);
});

test("keeps eye and nose authored relations invariant while their head bone moves", () => {
  const bodyScene = new THREE.Matrix4().makeTranslation(2505, 1103, 0);
  const mdat = new THREE.Matrix4().makeTranslation(-270.358, -16.0115, 0);
  const headGroupAuthored = new THREE.Matrix4().makeTranslation(130, -443.156, 0);
  const eyeAuthored = new THREE.Matrix4().makeTranslation(269.04883, 395.62219, 0);
  const noseAuthored = new THREE.Matrix4().makeTranslation(355.00464, 369.745, 0);
  const expectedEyeBelowAnchor = headGroupAuthored.clone().multiply(eyeAuthored);
  const expectedNoseBelowAnchor = headGroupAuthored.clone().multiply(noseAuthored);

  const poses = [
    new THREE.Matrix4().makeTranslation(122.4229, 597.611, 0),
    new THREE.Matrix4().compose(
      new THREE.Vector3(190.2018, 596.5669, 0),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.08),
      new THREE.Vector3(1, 1, 1),
    ),
  ];
  const eyeWorldPositions: THREE.Vector3[] = [];

  for (const headPose of poses) {
    const groupResolved = resolvePuppetAttachmentLocal(headPose, mdat, headGroupAuthored);
    const anchorWorld = bodyScene.clone().multiply(headPose).multiply(mdat);
    const eyeWorld = bodyScene.clone().multiply(groupResolved).multiply(eyeAuthored);
    const noseWorld = bodyScene.clone().multiply(groupResolved).multiply(noseAuthored);
    const eyeBelowAnchor = anchorWorld.clone().invert().multiply(eyeWorld);
    const noseBelowAnchor = anchorWorld.clone().invert().multiply(noseWorld);
    assert.ok(matrixMaxDelta(eyeBelowAnchor, expectedEyeBelowAnchor) < 1e-5);
    assert.ok(matrixMaxDelta(noseBelowAnchor, expectedNoseBelowAnchor) < 1e-5);
    eyeWorldPositions.push(new THREE.Vector3().setFromMatrixPosition(eyeWorld));
  }

  assert.ok(eyeWorldPositions[0]!.distanceTo(eyeWorldPositions[1]!) > 1, "the attachment follows the animated head pose");
});

test("composes nested Puppet attachment parent chains without reusing an attached local matrix", () => {
  const bodyHeadPose = new THREE.Matrix4().makeTranslation(122, 598, 0);
  const bodyMdat = new THREE.Matrix4().makeTranslation(-270, -16, 0);
  const hairAuthored = new THREE.Matrix4().makeTranslation(-1515, -940, 0);
  const hairResolved = resolvePuppetAttachmentLocal(bodyHeadPose, bodyMdat, hairAuthored);

  const hairBonePose = new THREE.Matrix4().makeTranslation(1256, 970, 0);
  const hairMdat = new THREE.Matrix4().makeTranslation(-191, 122, 0);
  const ornamentAuthored = new THREE.Matrix4().makeTranslation(84, -145, 0);
  const ornamentBelowHair = resolvePuppetAttachmentLocal(hairBonePose, hairMdat, ornamentAuthored);
  const actual = hairResolved.clone().multiply(ornamentBelowHair);
  const expected = bodyHeadPose.clone()
    .multiply(bodyMdat)
    .multiply(hairAuthored)
    .multiply(hairBonePose)
    .multiply(hairMdat)
    .multiply(ornamentAuthored);

  assert.ok(matrixMaxDelta(actual, expected) < 1e-5);
  const repeated = resolvePuppetAttachmentLocal(bodyHeadPose, bodyMdat, hairAuthored);
  assert.ok(matrixMaxDelta(repeated, hairResolved) < 1e-5, "a later frame starts from authored local state, not last frame's attached state");
});

test("advances Puppet animation clocks independently from the Scene clock", () => {
  assert.deepEqual(advancePuppetLayerClock({ playback: "running", elapsedSeconds: 2 }, 0.5, 1.5), { playback: "running", elapsedSeconds: 2.75 });
  assert.deepEqual(advancePuppetLayerClock({ playback: "paused", elapsedSeconds: 2 }, 0.5, 1.5), { playback: "paused", elapsedSeconds: 2 });
  assert.deepEqual(advancePuppetLayerClock({ playback: "stopped", elapsedSeconds: 0 }, 4, 1), { playback: "stopped", elapsedSeconds: 0 });
});

test("starts and resets an authored phase relative to the selected clip length and fps", () => {
  const layer = { initialFrameFraction: 0.93 };
  const animation = { frameCount: 360, fps: 30 };
  const initial = initialPuppetLayerClock(layer, animation);
  assert.deepEqual(initial, { playback: "running", elapsedSeconds: 11.16 });
  assert.deepEqual(advancePuppetLayerClock(initial, 2, 1), { playback: "running", elapsedSeconds: 13.16 });
  assert.deepEqual(initialPuppetLayerClock(layer, animation), initial);
  assert.deepEqual(initialPuppetLayerClock({ initialPlayback: "stopped" }, animation), { playback: "stopped", elapsedSeconds: 0 });
});

test("independent MDLA0006 scalar tracks cannot freeze or amplify a bone transform", () => {
  const [animation] = parsePuppetModel(syntheticPuppet(), [42]).animations;
  const frame = { left: 0, right: 1, blend: 0.5 };
  for (const value of [0, 133, 247]) {
    animation.scalarCurves = [{ values: Float32Array.of(value, value) }];
    animation.blendCurves = [];
    assert.equal(puppetPoseWeight(animation, 0, frame, 1.3), 1.3);
    animation.blendCurves = [{ values: Float32Array.of(0, 1) }];
    assert.equal(puppetPoseWeight(animation, 0, frame, 1.3), 0.65);
  }
});

test("MDLV0023 overlays clipped groups immediately after their last host", () => {
  const model = parsePuppetModel(syntheticPuppet("", false, { hosts: [1] }));
  assert.deepEqual(model.clipping, {
    drawOrder: [1, 0, 2],
    groups: [{ start: 3, count: 3 }, { start: 0, count: 3 }, { start: 6, count: 3 }],
    masks: [{ texture: "materials/masks/clipping_mask_test.tex", subjects: [0], hosts: [1] }],
  });
  for (const clipping of [{ hosts: [3] }, { hosts: [0] }, { hosts: [1, 1] }, { hosts: [1], texture: "../bad" }]) {
    const other = parsePuppetModel(syntheticPuppet("", false, clipping));
    assert.equal(other.clipping, undefined);
    assert.equal(other.indices.length, 9);
  }
});

test("applies documented Puppet layer play, pause, stop and explicit frame cursor semantics", () => {
  assert.deepEqual(setPuppetLayerClockPlayback({ playback: "running", elapsedSeconds: 3 }, "paused"), { playback: "paused", elapsedSeconds: 3 });
  assert.deepEqual(setPuppetLayerClockPlayback({ playback: "paused", elapsedSeconds: 3 }, "running"), { playback: "running", elapsedSeconds: 3 });
  assert.deepEqual(setPuppetLayerClockPlayback({ playback: "paused", elapsedSeconds: 3 }, "stopped"), { playback: "stopped", elapsedSeconds: 0 });
  assert.deepEqual(setPuppetLayerClockPlayback({ playback: "stopped", elapsedSeconds: 0 }, "paused", 1.25), { playback: "paused", elapsedSeconds: 1.25 });
});
