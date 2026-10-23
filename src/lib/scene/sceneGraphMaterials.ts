import * as THREE from "three";

/** Copy evaluated uniform data into graph-owned storage. Textures are borrowed
 * GPU handles: cloning one would duplicate sampler state (and Three refuses to
 * clone render-target textures). Their lifetime remains with the resource owner. */
function copyUniformValue(source: unknown, previous?: unknown): unknown {
  if (source instanceof THREE.Texture) return source;
  if (source instanceof THREE.Color || source instanceof THREE.Vector2 || source instanceof THREE.Vector3
    || source instanceof THREE.Vector4 || source instanceof THREE.Matrix3 || source instanceof THREE.Matrix4) {
    if (previous && previous.constructor === source.constructor) {
      // The constructor check keeps math types aligned; each type has copy().
      (previous as THREE.Vector2).copy(source as THREE.Vector2);
      return previous;
    }
    return source.clone();
  }
  if (Array.isArray(source)) {
    const result: unknown[] = Array.isArray(previous) ? previous : [];
    result.length = source.length;
    for (let index = 0; index < source.length; index++) result[index] = copyUniformValue(source[index], result[index]);
    return result;
  }
  if (ArrayBuffer.isView(source) && !(source instanceof DataView)) {
    const values = source as Float32Array;
    if (previous && previous.constructor === source.constructor && (previous as Float32Array).length === values.length) {
      (previous as Float32Array).set(values);
      return previous;
    }
    return values.slice();
  }
  if (source && typeof source === "object" && Object.getPrototypeOf(source) === Object.prototype) {
    const result = previous && typeof previous === "object" && Object.getPrototypeOf(previous) === Object.prototype
      ? previous as Record<string, unknown> : {};
    const values = source as Record<string, unknown>;
    for (const key of Object.keys(result)) if (!Object.hasOwn(values, key)) delete result[key];
    for (const [key, value] of Object.entries(values)) result[key] = copyUniformValue(value, result[key]);
    return result;
  }
  return source;
}

/** One material per graph draw role/node, regardless of frame count. This owns
 * uniforms and shader programs, but never disposes borrowed textures/geometry.
 * SceneRuntime remains the evaluator until the node-state migration is complete. */
export class GraphMaterialCache {
  private readonly entries = new Map<string, { source: THREE.ShaderMaterial; version: number; material: THREE.ShaderMaterial }>();

  private release(material: THREE.ShaderMaterial) {
    for (const group of material.uniformsGroups) group.dispose();
    material.dispose();
  }

  acquire(key: string, source: THREE.ShaderMaterial): THREE.ShaderMaterial {
    let entry = this.entries.get(key);
    if (!entry || entry.source !== source || entry.version !== source.version) {
      if (entry) this.release(entry.material);
      const material = source instanceof THREE.RawShaderMaterial ? new THREE.RawShaderMaterial() : new THREE.ShaderMaterial();
      // ShaderMaterial.copy/clone uses UniformsUtils, which drops render-target
      // texture uniforms. Copy the base state and this explicit shader ABI.
      THREE.Material.prototype.copy.call(material, source);
      material.vertexShader = source.vertexShader;
      material.fragmentShader = source.fragmentShader;
      material.defines = { ...source.defines };
      material.extensions = { ...source.extensions };
      material.glslVersion = source.glslVersion;
      material.wireframe = source.wireframe;
      material.wireframeLinewidth = source.wireframeLinewidth;
      material.fog = source.fog;
      material.lights = source.lights;
      material.clipping = source.clipping;
      material.defaultAttributeValues = copyUniformValue(source.defaultAttributeValues) as typeof source.defaultAttributeValues;
      material.index0AttributeName = source.index0AttributeName;
      material.uniformsGroups = source.uniformsGroups.map(group => group.clone());
      entry = { source, version: source.version, material };
      this.entries.set(key, entry);
    }
    const { material } = entry;
    for (const name of Object.keys(material.uniforms)) if (!Object.hasOwn(source.uniforms, name)) delete material.uniforms[name];
    for (const [name, uniform] of Object.entries(source.uniforms)) {
      const destination = material.uniforms[name] ?? (material.uniforms[name] = { value: undefined });
      destination.value = copyUniformValue(uniform.value, destination.value);
    }
    material.uniformsNeedUpdate = true;
    return material;
  }

  dispose() {
    for (const { material } of this.entries.values()) this.release(material);
    this.entries.clear();
  }
}
