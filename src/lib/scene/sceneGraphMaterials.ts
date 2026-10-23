import * as THREE from "three";

/** Copy evaluated uniform data into graph-owned storage. Textures are borrowed
 * GPU handles: cloning one would duplicate sampler state (and Three refuses to
 * clone render-target textures). Their lifetime remains with the resource owner. */
export function copySceneUniformValue(source: unknown, previous?: unknown): unknown {
  if (source instanceof THREE.Texture) return source;
  if (source instanceof THREE.Color || source instanceof THREE.Vector2 || source instanceof THREE.Vector3
    || source instanceof THREE.Vector4 || source instanceof THREE.Matrix3 || source instanceof THREE.Matrix4 || source instanceof THREE.Plane) {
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
    for (let index = 0; index < source.length; index++) result[index] = copySceneUniformValue(source[index], result[index]);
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
    for (const [key, value] of Object.entries(values)) result[key] = copySceneUniformValue(value, result[key]);
    return result;
  }
  return source;
}

/** Static program metadata is independent of its runtime Material instance.
 * Weak source keys keep the compatibility adapter from retaining retired scenes. */
type GraphShaderProgram = Readonly<{
  raw: boolean;
  parameters: THREE.ShaderMaterialParameters;
  groups: ReadonlyArray<Readonly<{ name: string; usage: THREE.Usage; uniforms: Array<{ value: unknown } | Array<{ value: unknown }>> }>>;
}>;

type MaterialCommon = Readonly<{ type: string; userData: Readonly<Record<string, unknown>> }>;
export type GraphShaderMaterialState = MaterialCommon & Readonly<{
  kind: "shader"; program: GraphShaderProgram; uniforms: Readonly<Record<string, Readonly<THREE.IUniform>>>;
}>;
export type GraphMaterialState = GraphShaderMaterialState
  | (MaterialCommon & Readonly<{ kind: "basic"; color: THREE.Color; opacity: number }>)
  | (MaterialCommon & Readonly<{ kind: "unsupported" }>);

const programs = new WeakMap<THREE.ShaderMaterial, { version: number; program: GraphShaderProgram }>();
const programKeys = [
  "name", "blending", "side", "vertexColors", "opacity", "transparent", "blendSrc", "blendDst", "blendEquation",
  "blendSrcAlpha", "blendDstAlpha", "blendEquationAlpha", "blendColor", "blendAlpha", "depthFunc", "depthTest", "depthWrite",
  "stencilWriteMask", "stencilFunc", "stencilRef", "stencilFuncMask", "stencilFail", "stencilZFail", "stencilZPass", "stencilWrite",
  "clippingPlanes", "clipIntersection", "clipShadows", "shadowSide", "colorWrite", "precision", "polygonOffset",
  "polygonOffsetFactor", "polygonOffsetUnits", "dithering", "alphaTest", "alphaHash", "alphaToCoverage", "premultipliedAlpha",
  "forceSinglePass", "allowOverride", "visible", "toneMapped", "vertexShader", "fragmentShader", "defines", "extensions",
  "glslVersion", "wireframe", "wireframeLinewidth", "fog", "lights", "clipping", "defaultAttributeValues", "index0AttributeName",
] as const satisfies ReadonlyArray<keyof THREE.ShaderMaterial>;

export function captureGraphMaterialState(source: THREE.ShaderMaterial): GraphShaderMaterialState;
export function captureGraphMaterialState(source: THREE.Material | THREE.Material[]): GraphMaterialState;
export function captureGraphMaterialState(source: THREE.Material | THREE.Material[]): GraphMaterialState {
  if (Array.isArray(source)) return Object.freeze({ kind: "unsupported", type: "Material[]", userData: Object.freeze({}) });
  const userData = Object.freeze(copySceneUniformValue(source.userData) as Record<string, unknown>);
  const common = { type: source.type, userData };
  if (source instanceof THREE.MeshBasicMaterial) return Object.freeze({ ...common, kind: "basic", color: source.color.clone(), opacity: source.opacity });
  if (!(source instanceof THREE.ShaderMaterial)) return Object.freeze({ ...common, kind: "unsupported" });
  let cached = programs.get(source);
  if (!cached || cached.version !== source.version
    || cached.program.parameters.vertexShader !== source.vertexShader || cached.program.parameters.fragmentShader !== source.fragmentShader) {
    const parameters = Object.fromEntries(programKeys.filter(key => source[key] !== undefined).map(key => [key, copySceneUniformValue(source[key])])) as THREE.ShaderMaterialParameters;
    cached = { version: source.version, program: Object.freeze({
      raw: source instanceof THREE.RawShaderMaterial,
      parameters: Object.freeze(parameters),
      groups: source.uniformsGroups.map(group => Object.freeze({
        name: (group as unknown as { name?: string }).name ?? "", usage: group.usage,
        uniforms: group.uniforms.map(uniform => Array.isArray(uniform)
          ? uniform.map(value => ({ value: copySceneUniformValue(value.value) }))
          : { value: copySceneUniformValue(uniform.value) }),
      })),
    }) };
    programs.set(source, cached);
  }
  const uniforms = Object.fromEntries(Object.entries(source.uniforms).map(([name, uniform]) => [name,
    Object.freeze({ value: copySceneUniformValue(uniform.value) }),
  ]));
  return Object.freeze({ ...common, kind: "shader", program: cached.program, uniforms: Object.freeze(uniforms) });
}

/** One program per graph draw role/node. Its input is an evaluated descriptor,
 * never a live Material. GPU texture handles remain with their resource owner. */
export class GraphMaterialCache {
  private readonly entries = new Map<string, { program: GraphShaderProgram; material: THREE.ShaderMaterial }>();

  private release(material: THREE.ShaderMaterial) {
    for (const group of material.uniformsGroups) group.dispose();
    material.dispose();
  }

  acquire(key: string, source: GraphShaderMaterialState): THREE.ShaderMaterial {
    let entry = this.entries.get(key);
    if (!entry || entry.program !== source.program) {
      if (entry) this.release(entry.material);
      const parameters = copySceneUniformValue(source.program.parameters) as THREE.ShaderMaterialParameters;
      const material = source.program.raw ? new THREE.RawShaderMaterial(parameters) : new THREE.ShaderMaterial(parameters);
      material.uniformsGroups = source.program.groups.map(descriptor => {
        const group = new THREE.UniformsGroup().setName(descriptor.name).setUsage(descriptor.usage);
        for (const uniform of descriptor.uniforms) group.add(Array.isArray(uniform)
          ? uniform.map(value => new THREE.Uniform(copySceneUniformValue(value.value)))
          : new THREE.Uniform(copySceneUniformValue(uniform.value)));
        return group;
      });
      entry = { program: source.program, material };
      this.entries.set(key, entry);
    }
    const { material } = entry;
    material.userData = copySceneUniformValue(source.userData, material.userData) as Record<string, unknown>;
    for (const name of Object.keys(material.uniforms)) if (!Object.hasOwn(source.uniforms, name)) delete material.uniforms[name];
    for (const [name, uniform] of Object.entries(source.uniforms)) {
      const destination = material.uniforms[name] ?? (material.uniforms[name] = { value: undefined });
      destination.value = copySceneUniformValue(uniform.value, destination.value);
    }
    material.uniformsNeedUpdate = true;
    return material;
  }

  dispose() {
    for (const { material } of this.entries.values()) this.release(material);
    this.entries.clear();
  }
}
