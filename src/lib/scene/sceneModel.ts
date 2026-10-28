/** Bounded independent static model decoder. No Puppet/atlas heuristics. */
export type SceneModelGeometry = {
  version: "MDLV0016" | "MDLV0023";
  material: string;
  positions: Float32Array;
  normals: Float32Array;
  tangents: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array | Uint32Array;
  bounds: readonly [number, number, number, number, number, number];
};
const fail = (reason: string): never => { throw new Error(`Scene MDL: ${reason}`); };
export function parseSceneModel(source: ArrayBuffer): SceneModelGeometry {
  const bytes = new Uint8Array(source), view = new DataView(source);
  if (bytes.length < 80 || bytes.length > 128 * 1024 * 1024) fail("invalid file length");
  const ascii = (start: number, end: number) => new TextDecoder().decode(bytes.subarray(start, end));
  const version = ascii(0, 8);
  if (!["MDLV0016", "MDLV0023"].includes(version) || bytes[8] !== 0 || view.getUint32(9, true) !== 15 || view.getUint32(13, true) !== 1 || view.getUint32(17, true) !== 1) fail("unverified model profile");
  let end = 21; while (end < Math.min(bytes.length, 4096) && bytes[end]) end++;
  if (end >= Math.min(bytes.length, 4096)) fail("unterminated material path");
  const material = ascii(21, end);
  if (!/^materials\/.+\.json$/i.test(material) || material.split(/[\\/]/).some(p => p === "..") || material.includes("\\")) fail("unsafe material path");
  let offset = end + 1;
  if (offset + (version === "MDLV0023" ? 36 : 12) > bytes.length) fail("truncated mesh header");
  const indexFormat = view.getUint32(offset, true); offset += 4;
  if (indexFormat !== 0 && indexFormat !== 1) fail("unknown index format");
  // v23 adds an AABB; v16 proceeds to its vertex descriptor. Never byte-scan.
  if (version === "MDLV0023") offset += 24;
  if (offset + 8 > bytes.length || view.getUint32(offset, true) !== 15) fail("unsupported vertex attributes");
  const vertexBytes = view.getUint32(offset + 4, true), verticesOffset = offset + 8;
  const count = vertexBytes / 48;
  if (!Number.isInteger(count) || count < 3 || count > 2_000_000 || vertexBytes > bytes.length - verticesOffset - 4) fail("invalid vertex block");
  const indexOffset = verticesOffset + vertexBytes, indexBytes = view.getUint32(indexOffset, true), indexWidth = indexFormat ? 4 : 2;
  if (!indexBytes || indexBytes % (3 * indexWidth) || indexBytes > bytes.length - indexOffset - 4) fail("invalid triangle block");
  const tail = indexOffset + 4 + indexBytes;
  if (![1, 7].includes(bytes.length - tail)) fail("unverified mesh trailer");
  if (bytes.subarray(tail).some(byte => byte !== 0)) fail("unsupported mesh extension");
  const positions = new Float32Array(count * 3), normals = new Float32Array(count * 3), tangents = new Float32Array(count * 4), uvs = new Float32Array(count * 2);
  const bounds: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const v = verticesOffset + i * 48;
    for (let c = 0; c < 12; c++) {
      const value = view.getFloat32(v + c * 4, true);
      if (!Number.isFinite(value)) fail(`nonfinite vertex ${i}`);
      if (c < 3) { positions[i * 3 + c] = value; bounds[c] = Math.min(bounds[c], value); bounds[c + 3] = Math.max(bounds[c + 3], value); }
      else if (c < 6) normals[i * 3 + c - 3] = value;
      else if (c < 10) tangents[i * 4 + c - 6] = value;
      else uvs[i * 2 + c - 10] = value;
    }
  }
  const indices = indexFormat ? new Uint32Array(indexBytes / 4) : new Uint16Array(indexBytes / 2);
  for (let i = 0; i < indices.length; i++) {
    const index = indexFormat ? view.getUint32(indexOffset + 4 + i * 4, true) : view.getUint16(indexOffset + 4 + i * 2, true);
    if (index >= count) fail(`index ${index} outside ${count} vertices`);
    indices[i] = index;
  }
  return { version: version as SceneModelGeometry["version"], material, positions, normals, tangents, uvs, indices, bounds };
}
