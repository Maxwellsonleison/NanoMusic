const MDL_MARKER_BYTES = 9;
type PuppetVertexLayout = {
  stride: number;
  positionOffset: number;
  /** Modern MDL meshes carry the same 2D-surface normal/tangent basis that
   * genericimage2 transforms with the Puppet skin matrices. */
  normalOffset?: number;
  tangentOffset?: number;
  skinIndexOffset?: number;
  skinWeightOffset?: number;
  meshFlags?: number;
  uvOffset: number;
};

const MODERN_VERTEX_LAYOUT: PuppetVertexLayout = {
  stride: 80,
  positionOffset: 0,
  normalOffset: 12,
  tangentOffset: 24,
  skinIndexOffset: 40,
  skinWeightOffset: 56,
  uvOffset: 72,
};
/**
 * A second MDLV0023 vertex profile seen in real Workshop Puppets.  It keeps
 * a four-byte exporter field before the skin-index quartet. Its two UV
 * components remain at the end of the record. In particular, treating this
 * as the 80-byte layout makes the exporter field look like a bone index and
 * shifts every following vertex by four bytes.
 *
 * The first audited sample has the per-mesh marker 0x0181000e.  The extra
 * scalar is intentionally not given a rendering meaning. Retaining the
 * verified skin/UV offsets is sufficient for the mesh attributes that
 * Wallpaper Engine's genericimage2 path consumes.
 */
const MODERN_VERTEX_LAYOUT_WITH_AUXILIARY_SCALAR: PuppetVertexLayout = {
  stride: 84,
  positionOffset: 0,
  normalOffset: 12,
  tangentOffset: 24,
  skinIndexOffset: 44,
  skinWeightOffset: 60,
  uvOffset: 76,
};
const LEGACY_VERTEX_LAYOUT: PuppetVertexLayout = { stride: 52, positionOffset: 0, skinIndexOffset: 12, skinWeightOffset: 28, uvOffset: 44 };
// Audited MDLV0023 unskinned profile: position, normal, signed tangent, UV.
// Keep the authored geometry; one identity bone adapts it to our mesh renderer.
const STATIC_VERTEX_LAYOUT: PuppetVertexLayout = { stride: 48, positionOffset: 0, normalOffset: 12, tangentOffset: 24, uvOffset: 40, meshFlags: 0x0f };
const PUPPET_TRANSFORM_FLOATS = 9;
const PUPPET_TRANSFORM_BYTES = PUPPET_TRANSFORM_FLOATS * 4;

const MAX_PUPPET_BYTES = 128 * 1024 * 1024;
const MAX_PUPPET_VERTICES = 250_000;
const MAX_PUPPET_INDICES = 1_500_000;
const MAX_PUPPET_BONES = 256;
const MAX_PUPPET_ANIMATIONS = 32;
const MAX_PUPPET_KEYFRAMES = 36_001;
const MAX_PUPPET_STRING_BYTES = 4_096;

// Wallpaper Engine's card mesh and MDL Puppet attributes both pair the top
// edge with v=0. Its renderer uploads decoded image rows without a browser
// upload flip. Three's default image upload flips rows, so Puppet textures
// must explicitly disable that default to preserve the same UV convention.
// Flipping the atlas here still produces recognisable body parts, but samples
// every mesh island from its mirrored vertical atlas location.
export const PUPPET_ATLAS_FLIP_Y = false;

export type PuppetBone = {
  /** Original MDLS hierarchy, retained for diagnostics and legacy files. */
  parent: number;
  /** Hierarchy used to compose the reference/bind pose. */
  bindParent?: number;
  /** Hierarchy used to compose animated local transforms. */
  animationParent?: number;
  bindMatrix: Float32Array;
};

export type PuppetClipping = {
  groups: { start: number; count: number }[];
  masks: { texture: string; subjects: number[]; hosts: number[] }[];
  drawOrder: number[];
};

/** A named MDAT anchor exported by the Puppet authoring tool. */
export type PuppetAttachment = {
  name: string;
  boneIndex: number;
  matrix: Float32Array;
};

/**
 * MDLS records may contain version-specific data after the named bone
 * records.  It is retained as structural evidence until its runtime semantics
 * are independently verified; the renderer must not silently apply guessed
 * transforms from this region.
 */
export type PuppetSkeletonAudit = {
  recordsEndOffset: number;
  declaredEndOffset: number;
  trailingByteLength: number;
  layout?: "mdls0004-observed" | "opaque";
  prefix?: number;
  referenceTransformCount?: number;
  unknownTripletCount?: number;
  offsetTransformCount?: number;
  boneIndexMapCount?: number;
  /**
   * MDLS0004 stores one additional flag-prefixed u32 value per bone after
   * the first index map in every currently audited real asset.  Its meaning
   * is intentionally not guessed by the renderer.
   */
  secondaryBoneValueCount?: number;
  unclassifiedTrailingByteLength?: number;
};

export type PuppetAnimationTrack = {
  flags: number;
  keyframes: Float32Array;
};

/** Per-bone MDLA weight envelope. Empty means the layer is fully weighted. */
export type PuppetAnimationCurve = {
  values: Float32Array;
};

/** Named event delivered from an MDLA timeline independently of bone transforms. */
export type PuppetAnimationEvent = {
  name: string;
  timeSeconds: number;
  frame?: number;
};

export type PuppetAnimation = {
  id: number;
  name: string;
  mode: "loop" | "single" | "mirror";
  fps: number;
  frameCount: number;
  tracks: PuppetAnimationTrack[];
  /** MDLA >= 3 per-bone layer weights. */
  blendCurves: PuppetAnimationCurve[];
  /** Separate MDLA0006 per-bone scalar table following the animation AABB. */
  scalarCurves: PuppetAnimationCurve[];
  events: PuppetAnimationEvent[];
};

export type PuppetTrackTimelineAudit = {
  storedFrameCount: number;
  playableFrameCount: number;
  hasTerminalEndpoint: boolean;
  terminalDuplicatesFirst: boolean;
};

export type PuppetModel = {
  version: "MDLV0013" | "MDLV0014" | "MDLV0016" | "MDLV0017" | "MDLV0019" | "MDLV0021" | "MDLV0023" | "MDLV0026";
  skeletonVersion: "MDLS0001" | "MDLS0002" | "MDLS0003" | "MDLS0004" | "none";
  animationVersion: "MDLA0001" | "MDLA0002" | "MDLA0003" | "MDLA0004" | "MDLA0005" | "MDLA0006" | "MDLA0007" | "none";
  codecProfile: "legacy-character-sheet" | "indexed-puppet-v2" | "reference-pose-v2" | "static-mesh";
  /** Verified packed character sheets keep author masks/effects in atlas UVs
   * until the final skinned draw; raster-space masks would cut limbs away. */
  effectCoordinateSpace?: "atlas";
  positions: Float32Array;
  /** Authored object-space normals when the MDL profile supplies them.
   * Legacy character-sheet MDLs omit them and use the canonical 2D basis. */
  normals?: Float32Array;
  /** Authored object-space tangent directions retained for material profiles
   * that explicitly consume them. genericimage2 uses its own canonical 2D
   * basis, per the builtin vertex shader. */
  tangents?: Float32Array;
  uvs: Float32Array;
  skinIndices: Uint16Array;
  skinWeights: Float32Array;
  indices: Uint16Array;
  clipping?: PuppetClipping;
  bones: PuppetBone[];
  skeletonAudit?: PuppetSkeletonAudit;
  attachments: PuppetAttachment[];
  animations: PuppetAnimation[];
};

type PuppetAnimationVersion = Exclude<PuppetModel["animationVersion"], "none">;

/**
 * genericimage2.vert starts every Puppet with this 2D surface basis before
 * applying skin matrices. This is a material ABI rule, not a claim that
 * modern MDL files lack authored normals/tangents; other model profiles may
 * opt into those attributes later.
 */
export function genericImage2PuppetSurfaceBasis() {
  return { normal: [0, 0, 1] as const, tangent: [1, 0, 0] as const, bitangentSign: 1 as const };
}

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

/** MDLV0023 writes per-limb draw ranges and clipping dependencies after its
 * index buffer. A clipped limb is overlaid on its hosts before later limbs
 * (for example an eyelid) cover them. Preserve the order of unrelated limbs. */
function readPuppetClipping(view: DataView, bytes: Uint8Array, start: number, end: number, vertexCount: number, indices: Uint16Array) {
  if (start >= end) return;
  let offset = start;
  const readU32 = () => {
    offset = checkedEnd(offset, 4, end, "MDLV clipping");
    return view.getUint32(offset - 4, true);
  };
  try {
    const hasOriginalPositions = view.getUint8(offset++);
    if (hasOriginalPositions === 1) {
      if (readU32() !== 1 || readU32() !== vertexCount * 12) return;
      offset = checkedEnd(offset, vertexCount * 12, end, "MDLV original positions");
    } else if (hasOriginalPositions !== 0) return;
    if (offset >= end || view.getUint8(offset++) !== 1) return;
    const groupBytes = readU32();
    if (groupBytes === 0 || groupBytes % 16 !== 0 || groupBytes / 16 > MAX_PUPPET_BONES) return;
    const groups: PuppetClipping["groups"] = [];
    let covered = 0;
    for (let i = 0; i < groupBytes / 16; i++) {
      readU32(); // bone id
      if (readU32() !== 0) return;
      const first = readU32();
      const count = readU32();
      if (first !== covered || count === 0 || count % 3 !== 0 || count > indices.length - first) return;
      groups.push({ start: first, count });
      covered += count;
    }
    if (covered !== indices.length) return;
    const maskCount = readU32();
    if (maskCount === 0 || maskCount > groups.length) return;
    const readGroupList = () => {
      const length = readU32();
      if (length === 0 || length > groups.length) return;
      const list = Array.from({ length }, readU32);
      if (list.every(id => id < groups.length) && new Set(list).size === length) return list;
    };
    const masks: PuppetClipping["masks"] = [];
    const dependencies = groups.map(() => new Set<number>());
    for (let i = 0; i < maskCount; i++) {
      readU32(); // authored mask id
      if (readU32() !== 0) return;
      const name = readCString(bytes, offset, end);
      offset = name.next;
      const parts = name.value.split("/");
      if (parts.some(part => !part || part === "." || part === ".." || /[:\\\x00-\x1f]/.test(part))) return;
      if (readU32() !== 0) return;
      const subjects = readGroupList();
      const hosts = readGroupList();
      if (!subjects || !hosts) return;
      const texture = `materials/${name.value}.tex`;
      masks.push({ texture, subjects, hosts });
      for (const subject of subjects) for (const host of hosts) dependencies[subject].add(host);
    }
    if (offset !== end) return;

    // Emit ready limbs in authored order. A blocked limb only moves as far
    // as its last host, and becomes eligible before later overlays.
    const drawOrder: number[] = [];
    const drawn = new Set<number>();
    while (drawOrder.length < groups.length) {
      const next = dependencies.findIndex((hosts, i) => !drawn.has(i) && [...hosts].every(host => drawn.has(host)));
      if (next < 0) return;
      drawOrder.push(next);
      drawn.add(next);
    }
    const original = indices.slice();
    let cursor = 0;
    for (const id of drawOrder) {
      const group = groups[id];
      indices.set(original.subarray(group.start, group.start + group.count), cursor);
      group.start = cursor;
      cursor += group.count;
    }
    return { groups, masks, drawOrder } satisfies PuppetClipping;
  } catch {
    // Other optional exporter revisions retain their original mesh and order.
    return;
  }
}

function findMeshBlock(view: DataView, bytes: Uint8Array, meshLimit: number, layouts: readonly PuppetVertexLayout[]) {
  // Prefer the historic 80-byte profile when a file is structurally valid
  // under more than one layout. This preserves already-audited exports while
  // accepting the modern 84-byte profile below.
  for (const layout of layouts) {
    for (let headerOffset = MDL_MARKER_BYTES; headerOffset + 12 <= meshLimit; headerOffset += 1) {
      if (layout.meshFlags !== undefined && view.getUint32(headerOffset, true) !== layout.meshFlags) continue;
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
      if (indicesValid) return { headerOffset, verticesOffset, vertexCount, indicesOffset, indexCount, layout };
    }
  }
  fail(`未找到可用的 MDLV 网格块（${bytes.byteLength} 字节）`);
}

function inspectMdlsExtension(view: DataView, recordsEndOffset: number, declaredEndOffset: number, skeletonVersion: string, boneCount: number): PuppetSkeletonAudit {
  const base = {
    recordsEndOffset,
    declaredEndOffset,
    trailingByteLength: declaredEndOffset - recordsEndOffset,
  } satisfies PuppetSkeletonAudit;
  if (skeletonVersion !== "MDLS0004" || base.trailingByteLength === 0) return base;
  // This is a structural reader only. The known open implementation observes
  // this layout but does not assign transform semantics to its fields either.
  // Preserve counts/lengths so a later conformance implementation can prove a
  // meaning before any value reaches skinning or attachment composition.
  try {
    let offset = recordsEndOffset;
    checkedEnd(offset, 3, declaredEndOffset, "MDLS0004 扩展头");
    const prefix = view.getInt16(offset, true);
    offset += 2;
    const hasReferenceTransforms = view.getUint8(offset) !== 0;
    offset += 1;
    const referenceTransformCount = hasReferenceTransforms ? boneCount : 0;
    checkedEnd(offset, referenceTransformCount * 64, declaredEndOffset, "MDLS0004 reference transforms");
    offset += referenceTransformCount * 64;
    checkedEnd(offset, 4, declaredEndOffset, "MDLS0004 triplet count");
    const unknownTripletCount = view.getUint32(offset, true);
    offset += 4;
    if (unknownTripletCount > MAX_PUPPET_BONES * 16) throw new Error("triplet count exceeds audit bound");
    checkedEnd(offset, unknownTripletCount * 12, declaredEndOffset, "MDLS0004 triplets");
    offset += unknownTripletCount * 12;
    checkedEnd(offset, 5, declaredEndOffset, "MDLS0004 offset header");
    offset += 4; // opaque u32, preserved by byte accounting only
    const hasOffsetTransforms = view.getUint8(offset) !== 0;
    offset += 1;
    const offsetTransformCount = hasOffsetTransforms ? boneCount : 0;
    // Each observed entry is one vec3 plus one mat4. Its meaning remains
    // explicitly unclassified until native/runtime conformance proves it.
    checkedEnd(offset, offsetTransformCount * 76, declaredEndOffset, "MDLS0004 offset transforms");
    offset += offsetTransformCount * 76;
    checkedEnd(offset, 1, declaredEndOffset, "MDLS0004 index-map flag");
    const hasBoneIndexMap = view.getUint8(offset) !== 0;
    offset += 1;
    const boneIndexMapCount = hasBoneIndexMap ? boneCount : 0;
    checkedEnd(offset, boneIndexMapCount * 4, declaredEndOffset, "MDLS0004 index map");
    offset += boneIndexMapCount * 4;
    // All audited MDLS0004 Puppets have a second flag-prefixed per-bone u32
    // table and the declared MDLS end lands exactly after it.  The values are
    // not a bone permutation, so retaining the table structurally is safer
    // than accidentally feeding opaque authoring metadata into skinning.
    checkedEnd(offset, 1, declaredEndOffset, "MDLS0004 secondary per-bone flag");
    const hasSecondaryBoneValues = view.getUint8(offset) !== 0;
    offset += 1;
    const secondaryBoneValueCount = hasSecondaryBoneValues ? boneCount : 0;
    checkedEnd(offset, secondaryBoneValueCount * 4, declaredEndOffset, "MDLS0004 secondary per-bone values");
    offset += secondaryBoneValueCount * 4;
    return {
      ...base,
      layout: "mdls0004-observed",
      prefix,
      referenceTransformCount,
      unknownTripletCount,
      offsetTransformCount,
      boneIndexMapCount,
      secondaryBoneValueCount,
      unclassifiedTrailingByteLength: declaredEndOffset - offset,
    };
  } catch {
    return { ...base, layout: "opaque", unclassifiedTrailingByteLength: base.trailingByteLength };
  }
}

function parseBones(view: DataView, bytes: Uint8Array, mdlsOffset: number, sectionLimit: number) {
  const sectionVersion = readAscii(bytes, mdlsOffset, 8);
  if (sectionVersion !== "MDLS0001" && sectionVersion !== "MDLS0002" && sectionVersion !== "MDLS0003" && sectionVersion !== "MDLS0004") fail(`不支持骨骼段 ${sectionVersion}`);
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
    // An MDLS record begins with a variable-length bone name.  Empty names
    // made the previous fixed 13-byte header appear valid for a subset of
    // exports, but named bones shift every subsequent parent/matrix field and
    // corrupt the hierarchy.  This is format parsing, not a scene-specific
    // exception.
    const boneName = readCString(bytes, offset, structuredEnd);
    offset = boneName.next;
    checkedEnd(offset, 12, structuredEnd, `骨骼 ${boneIndex} 头`);
    // Four bytes of exporter metadata precede the animation parent.
    const parent = view.getInt32(offset + 4, true);
    const matrixBytes = view.getUint32(offset + 8, true);
    offset += 12;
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
  return {
    bones,
    audit: inspectMdlsExtension(view, offset, structuredEnd, sectionVersion, boneCount),
  };
}

function parseAttachments(view: DataView, bytes: Uint8Array, start: number, limit: number, boneCount: number) {
  const attachments: PuppetAttachment[] = [];
  let cursor = start;
  while (cursor < limit) {
    const marker = findMarker(bytes, "MDAT", cursor);
    if (marker < 0 || marker + MDL_MARKER_BYTES > limit) break;
    const version = readAscii(bytes, marker, 8);
    // A marker occurring in opaque data is not an attachment section. Do not
    // reinterpret it unless it has the self-contained MDAT header.
    if (!/^MDAT\d{4}$/.test(version)) {
      cursor = marker + 4;
      continue;
    }
    let offset = marker + MDL_MARKER_BYTES;
    checkedEnd(offset, 6, limit, "MDAT 头");
    const declaredEnd = view.getUint32(offset, true);
    const count = view.getUint16(offset + 4, true);
    offset += 6;
    if (count > MAX_PUPPET_BONES) fail(`MDAT attachment 数量 ${count} 超过上限`);
    // The end offset is absolute in known MDAT versions. Older exporters can
    // leave it zero, so bounded records remain the authoritative structure.
    const sectionEnd = declaredEnd > offset && declaredEnd <= limit ? declaredEnd : limit;
    for (let index = 0; index < count; index += 1) {
      checkedEnd(offset, 2, sectionEnd, `MDAT attachment ${index} 骨骼索引`);
      const boneIndex = view.getUint16(offset, true);
      offset += 2;
      if (boneIndex >= boneCount) fail(`MDAT attachment ${index} 引用了越界骨骼 ${boneIndex}`);
      const name = readCString(bytes, offset, sectionEnd);
      offset = name.next;
      checkedEnd(offset, 64, sectionEnd, `MDAT attachment ${index} 矩阵`);
      const matrix = new Float32Array(16);
      for (let component = 0; component < 16; component += 1) matrix[component] = finiteFloat(view, offset + component * 4, `MDAT attachment ${index} 矩阵`);
      offset += 64;
      if (name.value) attachments.push({ name: name.value, boneIndex, matrix });
    }
    cursor = Math.max(offset, marker + MDL_MARKER_BYTES);
  }
  return attachments;
}

function parseAnimationCurves(view: DataView, offset: number, limit: number, boneCount: number) {
  if (offset >= limit) return undefined;
  const hasCurves = view.getUint8(offset);
  offset += 1;
  if (hasCurves === 0) return { curves: [] as PuppetAnimationCurve[], offset };
  if (hasCurves !== 1) return undefined;
  const curves: PuppetAnimationCurve[] = [];
  for (let boneIndex = 0; boneIndex < boneCount; boneIndex += 1) {
    checkedEnd(offset, 8, limit, `MDLA 曲线 ${boneIndex} 头`);
    const reserved = view.getUint32(offset, true);
    const byteSize = view.getUint32(offset + 4, true);
    offset += 8;
    if (reserved !== 0 || byteSize === 0 || byteSize % 4 !== 0 || byteSize > MAX_PUPPET_KEYFRAMES * 4) return undefined;
    checkedEnd(offset, byteSize, limit, `MDLA 曲线 ${boneIndex}`);
    const values = new Float32Array(byteSize / 4);
    for (let index = 0; index < values.length; index += 1) values[index] = finiteFloat(view, offset + index * 4, `MDLA 曲线 ${boneIndex}`);
    offset += byteSize;
    curves.push({ values });
  }
  return { curves, offset };
}

function isAnimationTranslationTrackSize(byteSize: number, frameCount: number) {
  const samples = frameCount + 1;
  return byteSize > 0 && byteSize % 4 === 0 && (byteSize === samples * PUPPET_TRANSFORM_BYTES || byteSize === samples * 4);
}

function skipAnimationTranslationBlock(view: DataView, offset: number, limit: number, frameCount: number) {
  checkedEnd(offset, 4, limit, "MDLA 平移标志");
  const flag = view.getUint32(offset, true);
  offset += 4;
  if (flag === 1) {
    checkedEnd(offset, 4, limit, "MDLA 平移扩展长度");
    const extraSize = view.getUint32(offset, true);
    offset += 4;
    if (extraSize % 4 !== 0) return undefined;
    checkedEnd(offset, extraSize, limit, "MDLA 平移扩展");
    offset += extraSize;
    if (extraSize > 0) {
      checkedEnd(offset, 4, limit, "MDLA 平移扩展保留字段");
      offset += 4;
    }
    checkedEnd(offset, 4, limit, "MDLA 平移主轨长度");
    const mainSize = view.getUint32(offset, true);
    offset += 4;
    if (!isAnimationTranslationTrackSize(mainSize, frameCount)) return undefined;
    checkedEnd(offset, mainSize, limit, "MDLA 平移主轨");
    offset += mainSize;
    if (extraSize > 0) {
      checkedEnd(offset, 4, limit, "MDLA 平移尾部保留字段");
      offset += 4;
    }
    return offset;
  }
  if (flag !== 0) return undefined;
  while (offset + 4 <= limit) {
    const byteSize = view.getUint32(offset, true);
    if (!isAnimationTranslationTrackSize(byteSize, frameCount)) break;
    offset += 4 + byteSize;
    if (offset + 8 > limit || view.getUint32(offset, true) !== 0 || !isAnimationTranslationTrackSize(view.getUint32(offset + 4, true), frameCount)) break;
    offset += 4;
  }
  return offset;
}

function parseAnimationTail(view: DataView, bytes: Uint8Array, offset: number, limit: number, boneCount: number, frameCount: number, version: PuppetAnimationVersion) {
  // Older valid fixtures intentionally omit the MDLA0006 extension fields.
  // Return undefined in that case so the strict event fallback below keeps
  // parsing them without guessing a newer layout.
  if (version === "MDLA0001") return undefined;
  try {
    let cursor = skipAnimationTranslationBlock(view, offset, limit, frameCount);
    if (cursor === undefined) return undefined;
    const blend = parseAnimationCurves(view, cursor, limit, boneCount);
    if (!blend) return undefined;
    cursor = blend.offset;
    // MDLA0002/0003 end their extension with the common event table. Later
    // revisions insert v4 events, an AABB and (for v6) scalar curves first.
    // Event delivery is orthogonal to skinning, so v2/v3 keep the verified
    // blend curves and leaves event decoding to the bounded fallback.
    if (version === "MDLA0002" || version === "MDLA0003") {
      return { blendCurves: blend.curves, scalarCurves: [], events: [] };
    }
    // v4 predates the AABB/scalar trailer consumed below. Preserve its
    // verified blend curves; only recognize named JSON delivery events with
    // the existing bounded scanner, without guessing opaque curve events.
    if (version === "MDLA0004") {
      return { blendCurves: blend.curves, scalarCurves: [], events: findAnimationEventTrailer(view, bytes, cursor, limit) };
    }
    checkedEnd(cursor, 1, limit, "MDLA v4 事件标志");
    const hasV4Events = view.getUint8(cursor);
    cursor += 1;
    if (hasV4Events === 1) {
      checkedEnd(cursor, 4, limit, "MDLA v4 事件数量");
      const count = view.getUint32(cursor, true);
      cursor += 4;
      if (count > 128) return undefined;
      for (let index = 0; index < count; index += 1) {
        checkedEnd(cursor, 12, limit, `MDLA v4 事件 ${index}`);
        const byteSize = view.getUint32(cursor + 8, true);
        cursor += 12;
        if (byteSize % 4 !== 0) return undefined;
        checkedEnd(cursor, byteSize, limit, `MDLA v4 事件 ${index} 曲线`);
        cursor += byteSize;
      }
    } else if (hasV4Events !== 0) return undefined;
    checkedEnd(cursor, 24, limit, "MDLA AABB");
    cursor += 24;
    let scalarCurves: PuppetAnimationCurve[] = [];
    const scalar = version === "MDLA0006" || version === "MDLA0007" ? parseAnimationCurves(view, cursor, limit, boneCount) : undefined;
    if (scalar) {
      scalarCurves = scalar.curves;
      cursor = scalar.offset;
    }
    checkedEnd(cursor, 4, limit, "MDLA 事件数量");
    const eventCount = view.getUint32(cursor, true);
    cursor += 4;
    if (eventCount > 128) return undefined;
    const events: PuppetAnimationEvent[] = [];
    for (let index = 0; index < eventCount; index += 1) {
      checkedEnd(cursor, 4, limit, `MDLA 事件 ${index} 时间`);
      const timeSeconds = finiteFloat(view, cursor, `MDLA 事件 ${index} 时间`);
      cursor += 4;
      const payload = readCString(bytes, cursor, limit);
      cursor = payload.next;
      const parsed = JSON.parse(payload.value) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
      const record = parsed as Record<string, unknown>;
      const name = typeof record.name === "string" ? record.name : undefined;
      if (!name || name.length > 256) return undefined;
      const frame = typeof record.frame === "number" && Number.isFinite(record.frame) && record.frame >= 0 ? Math.floor(record.frame) : undefined;
      events.push({ name, timeSeconds, ...(frame === undefined ? {} : { frame }) });
    }
    return { blendCurves: blend.curves, scalarCurves, events };
  } catch {
    return undefined;
  }
}

function parseAnimationAt(view: DataView, bytes: Uint8Array, offset: number, limit: number, boneCount: number, version: PuppetAnimationVersion) {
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
  if ((mode.value !== "loop" && mode.value !== "single" && mode.value !== "mirror") || fps <= 0 || fps > 240 || frameCount === 0 || frameCount >= MAX_PUPPET_KEYFRAMES) {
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
  const tail = parseAnimationTail(view, bytes, offset, limit, boneCount, frameCount, version);
  const events = tail?.events ?? findAnimationEventTrailer(view, bytes, offset, limit);
  return {
    animation: {
      id, name: name.value, mode: mode.value, fps, frameCount, tracks,
      blendCurves: tail?.blendCurves ?? [], scalarCurves: tail?.scalarCurves ?? [], events,
    } satisfies PuppetAnimation,
    start,
    end: offset,
  };
}

/**
 * MDLA0006 appends a compact event table after an animation's bone tracks.
 * Each record is a delivery time followed by a NUL-terminated JSON payload,
 * for example `{\"frame\":7,\"name\":\"blink-start\"}`. Recognition is strict:
 * an adjacent animation header must never be mistaken for an event table.
 */
function parseAnimationEventTrailer(view: DataView, bytes: Uint8Array, offset: number, limit: number): PuppetAnimationEvent[] {
  if (offset + 4 > limit) return [];
  const eventCount = view.getUint32(offset, true);
  if (eventCount > 128) return [];
  let cursor = offset + 4;
  const events: PuppetAnimationEvent[] = [];
  for (let index = 0; index < eventCount; index += 1) {
    if (cursor + 4 > limit) return [];
    const timeSeconds = finiteFloat(view, cursor, `MDLA 事件 ${index} 时间`);
    cursor += 4;
    let payload: ReturnType<typeof readCString>;
    try {
      payload = readCString(bytes, cursor, limit);
    } catch {
      return [];
    }
    cursor = payload.next;
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload.value);
    } catch {
      return [];
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    const record = parsed as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name : undefined;
    if (!name || name.length > 256) return [];
    const frame = typeof record.frame === "number" && Number.isFinite(record.frame) && record.frame >= 0
      ? Math.floor(record.frame)
      : undefined;
    events.push({ name, timeSeconds, ...(frame === undefined ? {} : { frame }) });
  }
  return events;
}

function findAnimationEventTrailer(view: DataView, bytes: Uint8Array, offset: number, limit: number) {
  // MDLA0006 exports reserve a small, version-specific metadata area between
  // transform tracks and the event table. Its fields are not transforms and
  // have not been assigned a rendering meaning. Locate only a structurally
  // valid event table in that bounded area instead of guessing those fields.
  const maximum = Math.min(limit - 4, offset + 4_096);
  for (let candidate = offset; candidate <= maximum; candidate += 1) {
    const events = parseAnimationEventTrailer(view, bytes, candidate, limit);
    if (events.length > 0) return events;
  }
  return [] as PuppetAnimationEvent[];
}

function findRequestedAnimations(view: DataView, bytes: Uint8Array, mdlaOffset: number, boneCount: number, requestedIds: readonly number[], version: PuppetAnimationVersion) {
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
        const candidate = parseAnimationAt(view, bytes, offset, limit, boneCount, version).animation;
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
  if (version !== "MDLV0013" && version !== "MDLV0014" && version !== "MDLV0016" && version !== "MDLV0017" && version !== "MDLV0019" && version !== "MDLV0021" && version !== "MDLV0023" && version !== "MDLV0026") fail(`不支持版本 ${version}`);
  if (bytes[8] !== 0) fail("MDLV 标记未终止");
  const indexedProfile = version === "MDLV0014" || version === "MDLV0016" || version === "MDLV0017" || version === "MDLV0019";
  if (indexedProfile || version === "MDLV0026") {
    checkedEnd(9, 12, bytes.byteLength, `${version} 头`);
    const meshFlags = view.getUint32(9, true);
    const skinCount = view.getUint32(13, true);
    const meshCount = view.getUint32(17, true);
    // The top-level flags describe the skin, not the per-mesh vertex stride.
    // Verified v14/v16 exports use 52 bytes; v17/v19 exports in the same
    // profile add the normal/tangent basis and use 80 bytes per vertex.
    if (meshFlags !== 0x01800009 || skinCount !== 1 || meshCount !== 1) {
      fail(`${version} 网格配置 0x${meshFlags.toString(16)}/${skinCount}/${meshCount} 未经验证`);
    }
  }
  const mdlsOffset = findMarker(bytes, "MDLS", MDL_MARKER_BYTES);
  const mdlaOffset = mdlsOffset >= 0 ? findMarker(bytes, "MDLA", mdlsOffset + 4) : -1;
  if (mdlaOffset >= 0 && (mdlsOffset < 0 || mdlsOffset >= mdlaOffset)) fail("MDLS/MDLA 数据段顺序无效");
  const skeletonVersion = mdlsOffset >= 0 ? readAscii(bytes, mdlsOffset, 8) : "none";
  const animationVersion = mdlaOffset >= 0 ? readAscii(bytes, mdlaOffset, 8) : "none";
  const codecProfile = version === "MDLV0013"
    ? "legacy-character-sheet"
    : indexedProfile
      ? "indexed-puppet-v2"
    : mdlsOffset >= 0
      ? "reference-pose-v2"
      : "static-mesh";
  if (version === "MDLV0013" && skeletonVersion !== "MDLS0001") fail(`版本组合 ${version}/${skeletonVersion} 未经验证`);
  if (version === "MDLV0013" && animationVersion !== "none" && animationVersion !== "MDLA0001") fail(`版本组合 ${version}/${animationVersion} 未经验证`);
  const indexedAnimationVersion = { MDLV0014: "MDLA0002", MDLV0016: "MDLA0003", MDLV0017: "MDLA0004", MDLV0019: "MDLA0005" };
  if (indexedProfile && skeletonVersion !== "MDLS0002") fail(`版本组合 ${version}/${skeletonVersion} 未经验证`);
  if (indexedProfile && animationVersion !== "none" && animationVersion !== indexedAnimationVersion[version]) fail(`版本组合 ${version}/${animationVersion} 未经验证`);
  const referenceProfile = version === "MDLV0021" || version === "MDLV0023";
  // The single-skin v26 profile retains v23 mesh and bind layouts. Its
  // v7 animation section ends before the separate MDLE extension.
  if (version === "MDLV0026" && (skeletonVersion !== "MDLS0004" || animationVersion !== "MDLA0007")) fail(`版本组合 ${version}/${skeletonVersion}/${animationVersion} 未经验证`);
  if (referenceProfile && skeletonVersion !== "none" && skeletonVersion !== "MDLS0004" && !(version === "MDLV0021" && skeletonVersion === "MDLS0003")) fail(`版本组合 ${version}/${skeletonVersion} 未经验证`);
  if (referenceProfile && animationVersion !== "none" && animationVersion !== "MDLA0006") fail(`版本组合 ${version}/${animationVersion} 未经验证`);
  const staticMesh = version === "MDLV0023" && skeletonVersion === "none" && animationVersion === "none"
    && view.getUint32(9, true) === 9 && view.getUint32(13, true) === 1 && view.getUint32(17, true) === 1;
  const layouts = version === "MDLV0013" || version === "MDLV0014" || version === "MDLV0016"
    ? [LEGACY_VERTEX_LAYOUT]
    : indexedProfile || version === "MDLV0026" ? [MODERN_VERTEX_LAYOUT]
    : [MODERN_VERTEX_LAYOUT, MODERN_VERTEX_LAYOUT_WITH_AUXILIARY_SCALAR, ...(staticMesh ? [STATIC_VERTEX_LAYOUT] : [])];
  const mesh = findMeshBlock(view, bytes, mdlsOffset >= 0 ? mdlsOffset : bytes.byteLength, layouts);
  if (indexedProfile || version === "MDLV0026") {
    const expectedFlags = version === "MDLV0014" ? 0 : version === "MDLV0016" ? 0x01800009 : 0x0180000f;
    if (view.getUint32(mesh.headerOffset, true) !== expectedFlags) fail(`${version} 顶点布局标志未经验证`);
  }
  const layout = mesh.layout;
  const parsedSkeleton = mdlsOffset >= 0
    ? parseBones(view, bytes, mdlsOffset, mdlaOffset >= 0 ? mdlaOffset : bytes.byteLength)
    : {
      bones: [{ parent: -1, bindMatrix: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]) }],
      audit: undefined,
    };
  // The audited MDLV0021/MDLS0004 profile stores sprite parts in
  // puppet-local/world-anchored bind space. MDLS0003 retains local parents,
  // like MDLS0002; flattening it disconnects the torso and limb chains. The
  // MDLS0004 profile still uses its file parents for animated inheritance
  // (eyes and lashes must follow a blinking head), so its two chains remain
  // separate to avoid double-applying the bind transform.
  const bones = version === "MDLV0021" && skeletonVersion === "MDLS0004"
    ? parsedSkeleton.bones.map((bone) => ({ ...bone, bindParent: -1, animationParent: bone.parent }))
    : parsedSkeleton.bones.map((bone) => ({ ...bone, bindParent: bone.parent, animationParent: bone.parent }));
  const attachments = mdlsOffset >= 0
    ? parseAttachments(view, bytes, mdlsOffset + MDL_MARKER_BYTES, mdlaOffset >= 0 ? mdlaOffset : bytes.byteLength, bones.length)
    : [];
  const positions = new Float32Array(mesh.vertexCount * 3);
  const normals = new Float32Array(mesh.vertexCount * 3);
  const tangents = new Float32Array(mesh.vertexCount * 3);
  const uvs = new Float32Array(mesh.vertexCount * 2);
  const skinIndices = new Uint16Array(mesh.vertexCount * 4);
  const skinWeights = new Float32Array(mesh.vertexCount * 4);
  for (let vertexIndex = 0; vertexIndex < mesh.vertexCount; vertexIndex += 1) {
    const vertexOffset = mesh.verticesOffset + vertexIndex * layout.stride;
    for (let component = 0; component < 3; component += 1) {
      positions[vertexIndex * 3 + component] = finiteFloat(view, vertexOffset + layout.positionOffset + component * 4, `顶点 ${vertexIndex} 位置`);
      // MDLV13/16 have no stored surface basis. Wallpaper Engine's
      // genericimage2 uses this canonical 2D basis for those files before it
      // applies bone matrices, so use it as the compatibility default.
      normals[vertexIndex * 3 + component] = component === 2 ? 1 : 0;
      tangents[vertexIndex * 3 + component] = component === 0 ? 1 : 0;
      if (layout.normalOffset !== undefined) {
        normals[vertexIndex * 3 + component] = finiteFloat(view, vertexOffset + layout.normalOffset + component * 4, `顶点 ${vertexIndex} 法线`);
      }
      if (layout.tangentOffset !== undefined) {
        tangents[vertexIndex * 3 + component] = finiteFloat(view, vertexOffset + layout.tangentOffset + component * 4, `顶点 ${vertexIndex} 切线`);
      }
    }
    let weightSum = 0;
    if (layout.skinIndexOffset === undefined || layout.skinWeightOffset === undefined) {
      skinWeights[vertexIndex * 4] = 1;
      weightSum = 1;
    } else {
      for (let influence = 0; influence < 4; influence += 1) {
        const boneIndex = view.getUint32(vertexOffset + layout.skinIndexOffset + influence * 4, true);
        const weight = finiteFloat(view, vertexOffset + layout.skinWeightOffset + influence * 4, `顶点 ${vertexIndex} 权重`);
        if (boneIndex >= bones.length && Math.abs(weight) > 1e-6) fail(`顶点 ${vertexIndex} 引用了越界骨骼 ${boneIndex}`);
        if (boneIndex > 0xffff || weight < -1e-5 || weight > 1.00001) fail(`顶点 ${vertexIndex} 的蒙皮数据无效`);
        skinIndices[vertexIndex * 4 + influence] = boneIndex;
        skinWeights[vertexIndex * 4 + influence] = weight;
        weightSum += weight;
      }
    }
    // A vertex may have no bone assigned. Its authored position is already
    // in mesh space. Weighted vertices still require normalized influences.
    if (weightSum !== 0 && (weightSum < 0.999 || weightSum > 1.001)) fail(`顶点 ${vertexIndex} 的权重和为 ${weightSum}`);
    for (let component = 0; component < 2; component += 1) {
      uvs[vertexIndex * 2 + component] = finiteFloat(view, vertexOffset + layout.uvOffset + component * 4, `顶点 ${vertexIndex} UV`);
    }
  }
  const indices = new Uint16Array(mesh.indexCount);
  for (let index = 0; index < mesh.indexCount; index += 1) indices[index] = view.getUint16(mesh.indicesOffset + index * 2, true);
  const clipping = (version === "MDLV0023" || version === "MDLV0026") && mdlsOffset >= 0
    ? readPuppetClipping(view, bytes, mesh.indicesOffset + mesh.indexCount * 2, mdlsOffset, mesh.vertexCount, indices)
    : undefined;
  const animations = mdlaOffset >= 0 ? findRequestedAnimations(view, bytes, mdlaOffset, bones.length, requestedAnimationIds, animationVersion as PuppetAnimationVersion) : [];
  return {
    version,
    skeletonVersion: skeletonVersion as PuppetModel["skeletonVersion"],
    animationVersion: animationVersion as PuppetModel["animationVersion"],
    codecProfile,
    ...((version === "MDLV0014" || version === "MDLV0017" || version === "MDLV0019" || (version === "MDLV0021" && skeletonVersion === "MDLS0003"))
      ? { effectCoordinateSpace: "atlas" as const } : {}),
    positions,
    normals,
    tangents,
    uvs,
    skinIndices,
    skinWeights,
    indices,
    ...(clipping ? { clipping } : {}),
    bones,
    ...(parsedSkeleton.audit ? { skeletonAudit: parsedSkeleton.audit } : {}),
    attachments,
    animations,
  };
}

export function inspectPuppetTrackTimeline(animation: PuppetAnimation, track: PuppetAnimationTrack): PuppetTrackTimelineAudit {
  const keyframeCount = track.keyframes.length / PUPPET_TRANSFORM_FLOATS;
  // `frameCount` is the declared MDLA playback period. Most exports carry
  // one additional endpoint sample (N + 1 stored samples for N frames): it
  // may be a duplicate of frame zero, or it may be an authored endpoint used
  // for the final interpolation interval. Other valid exports contain only N
  // samples. In both cases the period is `frameCount`; use an endpoint when
  // present and otherwise wrap from the final stored frame to frame zero.
  const playableFrameCount = Math.min(animation.frameCount, keyframeCount);
  const hasTerminalEndpoint = keyframeCount > playableFrameCount;
  const terminalDuplicatesFirst = hasTerminalEndpoint
    && Array.from({ length: PUPPET_TRANSFORM_FLOATS }, (_, component) => Math.abs(
      track.keyframes[component] - track.keyframes[(keyframeCount - 1) * PUPPET_TRANSFORM_FLOATS + component],
    ) <= 1e-6).every(Boolean);
  return { storedFrameCount: keyframeCount, playableFrameCount, hasTerminalEndpoint, terminalDuplicatesFirst };
}

export function samplePuppetTrackFrames(animation: PuppetAnimation, track: PuppetAnimationTrack, elapsedSeconds: number, rate = 1) {
  const timeline = inspectPuppetTrackTimeline(animation, track);
  const { playableFrameCount, hasTerminalEndpoint, terminalDuplicatesFirst } = timeline;
  if (playableFrameCount <= 0) return { left: 0, right: 0, blend: 0 };
  const rawFrame = Math.max(0, elapsedSeconds * Math.max(0, rate) * animation.fps);
  if (animation.mode === "mirror") {
    // MDLA mirror playback follows Wallpaper Engine's reflected index period:
    // 0..N-1, N-1..0. The turn frame is intentionally present on both sides
    // of the reflection, matching the native interpolation convention.
    const period = playableFrameCount * 2;
    const mirroredFrame = rawFrame % period;
    const mapMirroredIndex = (index: number) => index < playableFrameCount
      ? index
      : (playableFrameCount - 1) - (index - playableFrameCount);
    const linearLeft = Math.floor(mirroredFrame);
    const linearRight = (linearLeft + 1) % period;
    return {
      left: mapMirroredIndex(linearLeft),
      right: mapMirroredIndex(linearRight),
      blend: mirroredFrame - linearLeft,
    };
  }
  const frame = animation.mode === "loop"
    ? rawFrame % playableFrameCount
    : Math.min(playableFrameCount - 1, rawFrame);
  const left = Math.min(playableFrameCount - 1, Math.floor(frame));
  // MDLA stores a duplicate terminal frame for bounds/authoring. Wallpaper
  // Engine's looping sampler does not interpolate into that terminal value:
  // it wraps the final playable frame straight back to frame zero. Sampling
  // the duplicate here produces a one-frame skinning seam at every loop.
  const next = left + 1;
  const right = animation.mode === "loop"
    ? (next < playableFrameCount ? next : hasTerminalEndpoint && !terminalDuplicatesFirst ? next : 0)
    : Math.min(playableFrameCount - 1, left + 1);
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
