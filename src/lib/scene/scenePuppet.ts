const MDL_MARKER_BYTES = 9;
type PuppetVertexLayout = {
  stride: number;
  positionOffset: number;
  skinIndexOffset: number;
  skinWeightOffset: number;
  uvOffset: number;
};

const MODERN_VERTEX_LAYOUT: PuppetVertexLayout = { stride: 80, positionOffset: 0, skinIndexOffset: 40, skinWeightOffset: 56, uvOffset: 72 };
const LEGACY_VERTEX_LAYOUT: PuppetVertexLayout = { stride: 52, positionOffset: 0, skinIndexOffset: 12, skinWeightOffset: 28, uvOffset: 44 };
const PUPPET_TRANSFORM_FLOATS = 9;
const PUPPET_TRANSFORM_BYTES = PUPPET_TRANSFORM_FLOATS * 4;

const MAX_PUPPET_BYTES = 128 * 1024 * 1024;
const MAX_PUPPET_VERTICES = 250_000;
const MAX_PUPPET_INDICES = 1_500_000;
const MAX_PUPPET_BONES = 256;
const MAX_PUPPET_ANIMATIONS = 32;
const MAX_PUPPET_KEYFRAMES = 36_001;
const MAX_PUPPET_STRING_BYTES = 4_096;

// MDL texture coordinates use an OpenGL-style bottom-left origin. Sources
// decoded from PNG/JPEG use top-left rows, so Three must keep its upload flip.
export const PUPPET_ATLAS_FLIP_Y = true;

export type PuppetBone = {
  parent: number;
  bindMatrix: Float32Array;
};

export type PuppetAnimationTrack = {
  flags: number;
  keyframes: Float32Array;
};

export type PuppetAnimation = {
  id: number;
  name: string;
  mode: "loop" | "single";
  fps: number;
  frameCount: number;
  tracks: PuppetAnimationTrack[];
};

export type PuppetModel = {
  version: "MDLV0013" | "MDLV0021" | "MDLV0023";
  skeletonVersion: "MDLS0001" | "MDLS0004" | "none";
  animationVersion: "MDLA0001" | "MDLA0006" | "none";
  codecProfile: "legacy-character-sheet" | "reference-pose-v2" | "static-mesh";
  positions: Float32Array;
  uvs: Float32Array;
  skinIndices: Uint16Array;
  skinWeights: Float32Array;
  indices: Uint16Array;
  bones: PuppetBone[];
  animations: PuppetAnimation[];
};

function fail(message: string): never {
  throw new Error(`Puppet MDL 无效：${message}`);
}

function checkedEnd(offset: number, length: number, limit: number, label: string) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset > limit || length > limit - offset) {
    fail(`${label} 越界`);
  }
  return offset + length;
}

function readAscii(bytes: Uint8Array, offset: number, length: number) {
  checkedEnd(offset, length, bytes.byteLength, "ASCII 字段");
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

function findMarker(bytes: Uint8Array, marker: string, start: number) {
  const encoded = [...marker].map((character) => character.charCodeAt(0));
  const maximum = bytes.byteLength - encoded.length;
  for (let offset = Math.max(0, start); offset <= maximum; offset += 1) {
    let matches = true;
    for (let index = 0; index < encoded.length; index += 1) {
      if (bytes[offset + index] !== encoded[index]) {
        matches = false;
        break;
      }
    }
    if (matches) return offset;
  }
  return -1;
}

function readCString(bytes: Uint8Array, offset: number, limit: number) {
  const maximum = Math.min(limit, checkedEnd(offset, MAX_PUPPET_STRING_BYTES, Math.max(limit, offset + MAX_PUPPET_STRING_BYTES), "字符串"));
  let end = offset;
  while (end < maximum && bytes[end] !== 0) end += 1;
  if (end >= maximum || bytes[end] !== 0) fail("字符串未终止或超过上限");
  return {
    value: new TextDecoder().decode(bytes.subarray(offset, end)),
    next: end + 1,
  };
}

function finiteFloat(view: DataView, offset: number, label: string) {
  const value = view.getFloat32(offset, true);
  if (!Number.isFinite(value)) fail(`${label} 包含非有限浮点数`);
  return value;
}

function findMeshBlock(view: DataView, bytes: Uint8Array, meshLimit: number, layout: PuppetVertexLayout) {
  for (let headerOffset = MDL_MARKER_BYTES; headerOffset + 12 <= meshLimit; headerOffset += 1) {
    const vertexBytes = view.getUint32(headerOffset + 4, true);
    if (vertexBytes === 0 || vertexBytes % layout.stride !== 0) continue;
    const vertexCount = vertexBytes / layout.stride;
    if (vertexCount > MAX_PUPPET_VERTICES) continue;
    const verticesOffset = headerOffset + 8;
    const indexLengthOffset = verticesOffset + vertexBytes;
    if (indexLengthOffset + 4 > meshLimit) continue;
    const indexBytes = view.getUint32(indexLengthOffset, true);
    if (indexBytes === 0 || indexBytes % 6 !== 0) continue;
    const indexCount = indexBytes / 2;
    if (indexCount > MAX_PUPPET_INDICES || indexLengthOffset + 4 + indexBytes > meshLimit) continue;
    const indicesOffset = indexLengthOffset + 4;
    let indicesValid = true;
    for (let index = 0; index < indexCount; index += 1) {
      if (view.getUint16(indicesOffset + index * 2, true) >= vertexCount) {
        indicesValid = false;
        break;
      }
    }
    if (indicesValid) return { headerOffset, verticesOffset, vertexCount, indicesOffset, indexCount };
  }
  fail(`未找到可用的 MDLV 网格块（${bytes.byteLength} 字节）`);
}

function parseBones(view: DataView, bytes: Uint8Array, mdlsOffset: number, sectionLimit: number) {
  const sectionVersion = readAscii(bytes, mdlsOffset, 8);
  if (sectionVersion !== "MDLS0001" && sectionVersion !== "MDLS0004") fail(`不支持骨骼段 ${sectionVersion}`);
  let offset = mdlsOffset + MDL_MARKER_BYTES;
  checkedEnd(offset, 8, sectionLimit, "MDLS 头");
  const declaredEnd = view.getUint32(offset, true);
  const boneCount = view.getUint32(offset + 4, true);
  offset += 8;
  if (declaredEnd < offset || declaredEnd > sectionLimit) fail("MDLS 结束偏移无效");
  const structuredEnd = declaredEnd;
  if (boneCount === 0 || boneCount > MAX_PUPPET_BONES) fail(`骨骼数量 ${boneCount} 超过上限`);
  const bones: PuppetBone[] = [];
  for (let boneIndex = 0; boneIndex < boneCount; boneIndex += 1) {
    checkedEnd(offset, 13, structuredEnd, `骨骼 ${boneIndex} 头`);
    const parent = view.getInt32(offset + 5, true);
    const matrixBytes = view.getUint32(offset + 9, true);
    offset += 13;
    if (parent < -1 || parent >= boneCount) fail(`骨骼 ${boneIndex} 的父索引 ${parent} 无效`);
    if (matrixBytes < 64 || matrixBytes > 4_096 || matrixBytes % 4 !== 0) fail(`骨骼 ${boneIndex} 的矩阵长度 ${matrixBytes} 无效`);
    checkedEnd(offset, matrixBytes, structuredEnd, `骨骼 ${boneIndex} 矩阵`);
    const bindMatrix = new Float32Array(16);
    for (let component = 0; component < 16; component += 1) {
      bindMatrix[component] = finiteFloat(view, offset + component * 4, `骨骼 ${boneIndex} 矩阵`);
    }
    offset += matrixBytes;
    // MDLS0001 stores an empty info string while MDLS0004 stores bounded JSON.
    // Both variants include the terminating byte in the bone record.
    offset = readCString(bytes, offset, structuredEnd).next;
    bones.push({ parent, bindMatrix });
  }
  return bones;
}

function parseAnimationAt(view: DataView, bytes: Uint8Array, offset: number, limit: number, boneCount: number) {
  const start = offset;
  checkedEnd(offset, 8, limit, "MDLA 动画头");
  const id = view.getUint32(offset, true);
  offset += 8; // animation id + reserved field
  const name = readCString(bytes, offset, limit);
  offset = name.next;
  const mode = readCString(bytes, offset, limit);
  offset = mode.next;
  checkedEnd(offset, 16, limit, "MDLA 动画属性");
  const fps = finiteFloat(view, offset, "动画 FPS");
  const frameCount = view.getUint32(offset + 4, true);
  const trackCount = view.getUint32(offset + 12, true);
  offset += 16;
  if ((mode.value !== "loop" && mode.value !== "single") || fps <= 0 || fps > 240 || frameCount === 0 || frameCount >= MAX_PUPPET_KEYFRAMES) {
    fail(`动画 ${id} 的播放属性无效`);
  }
  if (trackCount === 0 || trackCount > boneCount) fail(`动画 ${id} 的轨道数量 ${trackCount} 无效`);
  const tracks: PuppetAnimationTrack[] = [];
  for (let trackIndex = 0; trackIndex < trackCount; trackIndex += 1) {
    checkedEnd(offset, 8, limit, `动画 ${id} 轨道 ${trackIndex} 头`);
    const flags = view.getUint32(offset, true);
    const trackBytes = view.getUint32(offset + 4, true);
    offset += 8;
    if (trackBytes === 0 || trackBytes % PUPPET_TRANSFORM_BYTES !== 0) fail(`动画 ${id} 轨道 ${trackIndex} 长度无效`);
    const keyframeCount = trackBytes / PUPPET_TRANSFORM_BYTES;
    if (keyframeCount > MAX_PUPPET_KEYFRAMES || Math.abs(keyframeCount - (frameCount + 1)) > 1) {
      fail(`动画 ${id} 轨道 ${trackIndex} 的关键帧数量 ${keyframeCount} 无效`);
    }
    checkedEnd(offset, trackBytes, limit, `动画 ${id} 轨道 ${trackIndex}`);
    const keyframes = new Float32Array(keyframeCount * PUPPET_TRANSFORM_FLOATS);
    for (let component = 0; component < keyframes.length; component += 1) {
      keyframes[component] = finiteFloat(view, offset + component * 4, `动画 ${id} 轨道 ${trackIndex}`);
    }
    offset += trackBytes;
    tracks.push({ flags, keyframes });
  }
  return {
    animation: { id, name: name.value, mode: mode.value, fps, frameCount, tracks } satisfies PuppetAnimation,
    start,
    end: offset,
  };
}

function findRequestedAnimations(view: DataView, bytes: Uint8Array, mdlaOffset: number, boneCount: number, requestedIds: readonly number[]) {
  const declaredEnd = view.getUint32(mdlaOffset + MDL_MARKER_BYTES, true);
  const limit = declaredEnd > mdlaOffset && declaredEnd <= bytes.byteLength ? declaredEnd : bytes.byteLength;
  const declaredCount = view.getUint32(mdlaOffset + MDL_MARKER_BYTES + 4, true);
  if (declaredCount > MAX_PUPPET_ANIMATIONS) fail(`动画数量 ${declaredCount} 超过上限`);
  const ids = [...new Set(requestedIds.filter((id) => Number.isInteger(id) && id >= 0))].slice(0, MAX_PUPPET_ANIMATIONS);
  if (ids.length === 0) {
    const firstIdOffset = mdlaOffset + MDL_MARKER_BYTES + 8;
    if (declaredCount === 0 || firstIdOffset + 4 > limit) return [];
    ids.push(view.getUint32(firstIdOffset, true));
  }
  const animations: PuppetAnimation[] = [];
  for (const requestedId of ids) {
    let parsed: PuppetAnimation | undefined;
    for (let offset = mdlaOffset + MDL_MARKER_BYTES + 8; offset + 8 <= limit; offset += 1) {
      if (view.getUint32(offset, true) !== requestedId) continue;
      try {
        const candidate = parseAnimationAt(view, bytes, offset, limit, boneCount).animation;
        if (candidate.id === requestedId) {
          parsed = candidate;
          break;
        }
      } catch {
        // The same integer may occur in dense transform data; continue looking for a valid animation header.
      }
    }
    if (parsed) animations.push(parsed);
  }
  return animations;
}

export function parsePuppetModel(source: ArrayBuffer, requestedAnimationIds: readonly number[] = []): PuppetModel {
  if (source.byteLength < 64 || source.byteLength > MAX_PUPPET_BYTES) fail(`文件大小 ${source.byteLength} 不在允许范围内`);
  const bytes = new Uint8Array(source);
  const view = new DataView(source);
  const version = readAscii(bytes, 0, 8);
  if (version !== "MDLV0013" && version !== "MDLV0021" && version !== "MDLV0023") fail(`不支持版本 ${version}`);
  if (bytes[8] !== 0) fail("MDLV 标记未终止");
  const mdlsOffset = findMarker(bytes, "MDLS", MDL_MARKER_BYTES);
  const mdlaOffset = mdlsOffset >= 0 ? findMarker(bytes, "MDLA", mdlsOffset + 4) : -1;
  if (mdlaOffset >= 0 && (mdlsOffset < 0 || mdlsOffset >= mdlaOffset)) fail("MDLS/MDLA 数据段顺序无效");
  const skeletonVersion = mdlsOffset >= 0 ? readAscii(bytes, mdlsOffset, 8) : "none";
  const animationVersion = mdlaOffset >= 0 ? readAscii(bytes, mdlaOffset, 8) : "none";
  const codecProfile = version === "MDLV0013"
    ? "legacy-character-sheet"
    : mdlsOffset >= 0
      ? "reference-pose-v2"
      : "static-mesh";
  if (version === "MDLV0013" && skeletonVersion !== "MDLS0001") fail(`版本组合 ${version}/${skeletonVersion} 未经验证`);
  if (version === "MDLV0013" && animationVersion !== "none" && animationVersion !== "MDLA0001") fail(`版本组合 ${version}/${animationVersion} 未经验证`);
  if (version !== "MDLV0013" && skeletonVersion !== "none" && skeletonVersion !== "MDLS0004") fail(`版本组合 ${version}/${skeletonVersion} 未经验证`);
  if (version !== "MDLV0013" && animationVersion !== "none" && animationVersion !== "MDLA0006") fail(`版本组合 ${version}/${animationVersion} 未经验证`);
  const layout = version === "MDLV0013" ? LEGACY_VERTEX_LAYOUT : MODERN_VERTEX_LAYOUT;
  const mesh = findMeshBlock(view, bytes, mdlsOffset >= 0 ? mdlsOffset : bytes.byteLength, layout);
  const bones = mdlsOffset >= 0
    ? parseBones(view, bytes, mdlsOffset, mdlaOffset >= 0 ? mdlaOffset : bytes.byteLength)
    : [{ parent: -1, bindMatrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }];
  const positions = new Float32Array(mesh.vertexCount * 3);
  const uvs = new Float32Array(mesh.vertexCount * 2);
  const skinIndices = new Uint16Array(mesh.vertexCount * 4);
  const skinWeights = new Float32Array(mesh.vertexCount * 4);
  for (let vertexIndex = 0; vertexIndex < mesh.vertexCount; vertexIndex += 1) {
    const vertexOffset = mesh.verticesOffset + vertexIndex * layout.stride;
    for (let component = 0; component < 3; component += 1) {
      positions[vertexIndex * 3 + component] = finiteFloat(view, vertexOffset + layout.positionOffset + component * 4, `顶点 ${vertexIndex} 位置`);
    }
    let weightSum = 0;
    for (let influence = 0; influence < 4; influence += 1) {
      const boneIndex = view.getUint32(vertexOffset + layout.skinIndexOffset + influence * 4, true);
      const weight = finiteFloat(view, vertexOffset + layout.skinWeightOffset + influence * 4, `顶点 ${vertexIndex} 权重`);
      if (boneIndex >= bones.length && Math.abs(weight) > 1e-6) fail(`顶点 ${vertexIndex} 引用了越界骨骼 ${boneIndex}`);
      if (boneIndex > 0xffff || weight < -1e-5 || weight > 1.00001) fail(`顶点 ${vertexIndex} 的蒙皮数据无效`);
      skinIndices[vertexIndex * 4 + influence] = boneIndex;
      skinWeights[vertexIndex * 4 + influence] = weight;
      weightSum += weight;
    }
    if (weightSum < 0.999 || weightSum > 1.001) fail(`顶点 ${vertexIndex} 的权重和为 ${weightSum}`);
    for (let component = 0; component < 2; component += 1) {
      uvs[vertexIndex * 2 + component] = finiteFloat(view, vertexOffset + layout.uvOffset + component * 4, `顶点 ${vertexIndex} UV`);
    }
  }
  const indices = new Uint16Array(mesh.indexCount);
  for (let index = 0; index < mesh.indexCount; index += 1) indices[index] = view.getUint16(mesh.indicesOffset + index * 2, true);
  const animations = mdlaOffset >= 0 ? findRequestedAnimations(view, bytes, mdlaOffset, bones.length, requestedAnimationIds) : [];
  return {
    version,
    skeletonVersion: skeletonVersion as PuppetModel["skeletonVersion"],
    animationVersion: animationVersion as PuppetModel["animationVersion"],
    codecProfile,
    positions,
    uvs,
    skinIndices,
    skinWeights,
    indices,
    bones,
    animations,
  };
}

export function samplePuppetTrackFrames(animation: PuppetAnimation, track: PuppetAnimationTrack, elapsedSeconds: number, rate = 1) {
  const keyframeCount = track.keyframes.length / PUPPET_TRANSFORM_FLOATS;
  const durationFrames = Math.min(animation.frameCount, keyframeCount - 1);
  const rawFrame = Math.max(0, elapsedSeconds * Math.max(0, rate) * animation.fps);
  const frame = animation.mode === "loop" && durationFrames > 0 ? rawFrame % durationFrames : Math.min(durationFrames, rawFrame);
  const left = Math.min(durationFrames, Math.floor(frame));
  const right = Math.min(durationFrames, left + 1);
  const blend = frame - left;
  return { left, right, blend };
}

export function samplePuppetTrack(animation: PuppetAnimation, track: PuppetAnimationTrack, elapsedSeconds: number, rate = 1) {
  const { left, right, blend } = samplePuppetTrackFrames(animation, track, elapsedSeconds, rate);
  const result = new Float32Array(PUPPET_TRANSFORM_FLOATS);
  for (let component = 0; component < PUPPET_TRANSFORM_FLOATS; component += 1) {
    const a = track.keyframes[left * PUPPET_TRANSFORM_FLOATS + component];
    const b = track.keyframes[right * PUPPET_TRANSFORM_FLOATS + component];
    result[component] = a + (b - a) * blend;
  }
  return result;
}
