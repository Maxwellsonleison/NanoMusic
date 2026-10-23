import * as THREE from "three";

type NumericArray = THREE.BufferAttribute["array"];
export type SceneAttributeResource = Readonly<{
  id: string; version: number; values: NumericArray; itemSize: number; normalized: boolean;
  usage: THREE.Usage; gpuType: THREE.AttributeGPUType; meshPerAttribute?: number;
}>;
export type SceneGeometryResource = Readonly<{
  id: string; instanced: boolean; instanceCount: number;
  attributes: Readonly<Record<string, SceneAttributeResource>>;
  index: SceneAttributeResource | null;
  morphAttributes: Readonly<Record<string, readonly SceneAttributeResource[]>>;
  morphTargetsRelative: boolean;
  groups: ReadonlyArray<Readonly<{ start: number; count: number; materialIndex?: number }>>;
  drawRange: Readonly<{ start: number; count: number }>;
  boundingBox: THREE.Box3 | null; boundingSphere: THREE.Sphere | null;
}>;

/** Evaluator-owned CPU resources. Unchanged upload versions share one owned
 * array; a changed version gets new storage so retained frames stay valid.
 * Source keys are weak and never retain retired runtime geometry. */
export class SceneGeometryResourceTable {
  private serial = 0;
  private attributes = new WeakMap<THREE.BufferAttribute | THREE.InterleavedBufferAttribute, {
    sourceArray: NumericArray; stamp: string; resource: SceneAttributeResource;
  }>();
  private geometries = new WeakMap<THREE.BufferGeometry, string>();

  attribute(source: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): SceneAttributeResource {
    const interleaved = source instanceof THREE.InterleavedBufferAttribute;
    const buffer = interleaved ? source.data : source;
    const array = buffer.array;
    const gpuType = interleaved ? THREE.FloatType : source.gpuType;
    const meshPerAttribute = source instanceof THREE.InstancedBufferAttribute ? source.meshPerAttribute : undefined;
    const stamp = [buffer.version, array.length, source.itemSize, source.normalized, buffer.usage, gpuType,
      meshPerAttribute, interleaved ? source.offset : "", interleaved ? source.data.stride : ""].join(":");
    const previous = this.attributes.get(source);
    if (previous?.stamp === stamp && previous.sourceArray === array) return previous.resource;
    let values: NumericArray = array.slice();
    if (interleaved) {
      values = new (array.constructor as { new(length: number): NumericArray })(source.count * source.itemSize);
      for (let i = 0; i < source.count; i++) for (let c = 0; c < source.itemSize; c++) {
        values[i * source.itemSize + c] = array[i * source.data.stride + source.offset + c]!;
      }
    }
    const resource = Object.freeze({ id: previous?.resource.id ?? `attribute:${++this.serial}`,
      version: (previous?.resource.version ?? 0) + 1, values, itemSize: source.itemSize,
      normalized: source.normalized, usage: buffer.usage, gpuType, meshPerAttribute });
    this.attributes.set(source, { sourceArray: array, stamp, resource });
    return resource;
  }

  geometry(source: THREE.BufferGeometry): SceneGeometryResource {
    let id = this.geometries.get(source);
    if (!id) { id = `geometry:${++this.serial}`; this.geometries.set(source, id); }
    return Object.freeze({ id, instanced: source instanceof THREE.InstancedBufferGeometry,
      instanceCount: source instanceof THREE.InstancedBufferGeometry ? source.instanceCount : 0,
      attributes: Object.freeze(Object.fromEntries(Object.entries(source.attributes).map(([name, attribute]) => [name, this.attribute(attribute)]))),
      index: source.index ? this.attribute(source.index) : null,
      morphAttributes: Object.freeze(Object.fromEntries(Object.entries(source.morphAttributes).map(([name, attributes]) => [name, Object.freeze(attributes!.map(attribute => this.attribute(attribute)))]))),
      morphTargetsRelative: source.morphTargetsRelative,
      groups: Object.freeze(source.groups.map(group => Object.freeze({ ...group }))),
      drawRange: Object.freeze({ ...source.drawRange }),
      boundingBox: source.boundingBox?.clone() ?? null, boundingSphere: source.boundingSphere?.clone() ?? null,
    });
  }

  reset() {
    this.attributes = new WeakMap(); this.geometries = new WeakMap();
    // IDs stay unique across scene epochs in case a backend still holds a frame.
  }
}

/** Renderer-owned uploads. CPU descriptors never become GPU backing arrays.
 * Attribute updates reuse storage until topology changes; retired geometry is
 * explicitly disposed at prepare/dispose and when no current frame uses it. */
export class GraphGeometryCache {
  private readonly entries = new Map<string, { geometry: THREE.BufferGeometry; shape: string; versions: Map<string, SceneAttributeResource> }>();
  private shape(resource: SceneGeometryResource) {
    const attr = (a: SceneAttributeResource | null) => a && [a.id, a.values.constructor.name, a.values.length, a.itemSize, a.normalized, a.usage, a.gpuType, a.meshPerAttribute];
    return JSON.stringify([resource.instanced, Object.entries(resource.attributes).map(([n, a]) => [n, attr(a)]), attr(resource.index),
      Object.entries(resource.morphAttributes).map(([n, list]) => [n, list.map(attr)])]);
  }
  acquire(resource: SceneGeometryResource): THREE.BufferGeometry {
    const shape = this.shape(resource);
    let entry = this.entries.get(resource.id);
    if (entry?.shape !== shape) {
      entry?.geometry.dispose();
      entry = { geometry: resource.instanced ? new THREE.InstancedBufferGeometry() : new THREE.BufferGeometry(), shape, versions: new Map() };
      this.entries.set(resource.id, entry);
    }
    const upload = (key: string, source: SceneAttributeResource, existing?: THREE.BufferAttribute) => {
      if (existing && entry!.versions.get(key) === source) return existing;
      let attribute = existing;
      if (!attribute) {
        const values = source.values.slice();
        attribute = source.meshPerAttribute === undefined
          ? new THREE.BufferAttribute(values, source.itemSize, source.normalized)
          : new THREE.InstancedBufferAttribute(values, source.itemSize, source.normalized, source.meshPerAttribute);
        attribute.setUsage(source.usage); attribute.gpuType = source.gpuType;
      } else { attribute.array.set(source.values); attribute.needsUpdate = true; }
      entry!.versions.set(key, source);
      return attribute;
    };
    const geometry = entry.geometry;
    for (const [name, source] of Object.entries(resource.attributes)) geometry.setAttribute(name, upload(name, source, geometry.getAttribute(name) as THREE.BufferAttribute | undefined));
    if (resource.index) geometry.setIndex(upload("$index", resource.index, geometry.index ?? undefined));
    for (const [name, sources] of Object.entries(resource.morphAttributes)) {
      (geometry.morphAttributes as Record<string, THREE.BufferAttribute[]>)[name] = sources.map((source, i) => upload(`$morph:${name}:${i}`, source,
        (geometry.morphAttributes as Record<string, THREE.BufferAttribute[]>)[name]?.[i]));
    }
    geometry.morphTargetsRelative = resource.morphTargetsRelative;
    geometry.groups = resource.groups.map(group => ({ ...group }));
    geometry.setDrawRange(resource.drawRange.start, resource.drawRange.count);
    geometry.boundingBox = resource.boundingBox?.clone() ?? null; geometry.boundingSphere = resource.boundingSphere?.clone() ?? null;
    if (geometry instanceof THREE.InstancedBufferGeometry) geometry.instanceCount = resource.instanceCount;
    return geometry;
  }
  retain(ids: ReadonlySet<string>) {
    for (const [id, entry] of this.entries) if (!ids.has(id)) { entry.geometry.dispose(); this.entries.delete(id); }
  }
  get size() { return this.entries.size; }
  dispose() { for (const entry of this.entries.values()) entry.geometry.dispose(); this.entries.clear(); }
}
