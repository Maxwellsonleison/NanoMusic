import * as THREE from "three";
import { evaluateProperty, runtimeProperty } from "./sceneIr.ts";
import type { ModelNodeIR, ModelLightIR, ModelCameraIR, RuntimeProperty, SceneIR } from "./sceneIr.ts";
import type { SceneMaterialDependency } from "../visualLibrary.ts";
import type { SceneScriptCoreRuntime } from "./sceneScriptCore.ts";
import type { WpeUniformBinding } from "./sceneShaderProcess.ts";
import { parseSceneModel } from "./sceneModel.ts";
import { MODEL_MAX_LIGHTS, processModelShaders } from "./sceneModelShader.ts";
import { graphColorTargetType, supportsGraphHalfFloat, readGraphTargetRgba8 } from "./sceneColorBoundary.ts";
import type { DynamicModelLayer } from "./sceneModelScripts.ts";

type Artifact = { id: string; url: string; colorSpace: string; channelLayout?: string };
type Transform = { id: string; parentId?: string; visible: RuntimeProperty<boolean>; position: RuntimeProperty<[number, number, number]>; rotation: RuntimeProperty<[number, number, number]>; scale?: RuntimeProperty<[number, number, number]> };
type UniformProperty = { uniform: WpeUniformBinding; property: RuntimeProperty<unknown> };
type ModelDraw = { source: ModelNodeIR; mesh: THREE.Mesh<THREE.BufferGeometry, THREE.RawShaderMaterial>; depth: THREE.RawShaderMaterial; properties: UniformProperty[]; samplers: Map<string, string>; opaque: boolean; world: THREE.Matrix4; visible: boolean; drawCalls: number; sha256: string; materialPath: string };
export type ModelLayerResult = { texture?: THREE.Texture; hidden?: boolean; id: string; triangles: number; drawCalls: number; error?: string };
type Host = {
  renderer: THREE.WebGLRenderer; ir: SceneIR; artifacts: Map<string, Artifact>; core: SceneScriptCoreRuntime;
  userPropertyValues(): Readonly<Record<string, unknown>>;
  dynamicLayers(): readonly DynamicModelLayer[];
  shaderUrls(path: string): string[]; outputSize(): [number, number];
  parent(id: string): { matrix: THREE.Matrix4; visible: boolean } | undefined;
  registerTexture(texture: THREE.Texture): void;
};
const values = (input: unknown): number[] => Array.isArray(input) ? input.map(Number) : typeof input === "string" ? input.trim().split(/\s+/).map(Number) : typeof input === "number" ? [input] : [];
const record = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === "object" && !Array.isArray(v));
const uniformValue = (type: string, value: unknown) => {
  const n = values(value);
  if (type === "mat4") return new THREE.Matrix4();
  if (type === "mat3") return new THREE.Matrix3();
  if (type === "vec2") return new THREE.Vector2(n[0] ?? 0, n[1] ?? 0);
  if (type === "vec3") return new THREE.Vector3(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0);
  if (type === "vec4") return new THREE.Vector4(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, n[3] ?? 0);
  if (/sampler/.test(type)) return null;
  return Number.isFinite(n[0]) ? n[0] : 0;
};
function createModelLightUniforms(): Record<string, THREE.IUniform> {
  const uniforms: Record<string, THREE.IUniform> = { nm_ModelLightCount: { value: 0 } };
  for (const name of ["Position", "Color", "Direction", "Params"]) {
    uniforms["nm_ModelLight" + name] = { value: Array.from({ length: MODEL_MAX_LIGHTS }, () => new THREE.Vector4()) };
  }
  return uniforms;
}
const stripVersion = (source: string) => source.replace(/^\s*#version\s+300\s+es\s*\n/, "");

/** A graph-owned model renderer. No preview/atlas surrogate or alternate scene loop. */
export class SceneModelRuntime {
  private readonly abort = new AbortController();
  private readonly scene = new THREE.Scene();
  private readonly draws = new Map<string, ModelDraw>();
  private readonly geometry = new Map<string, Promise<{ geometry: THREE.BufferGeometry; material: string; sha256: string }>>();
  private readonly textures = new Map<string, Promise<THREE.Texture>>();
  private readonly loadedTextures = new Map<string, THREE.Texture>();
  private readonly sources = new Map<string, string>();
  private readonly bitmaps = new Set<ImageBitmap>();
  private readonly groups = new Map<string, { target: THREE.WebGLRenderTarget; preparedAt: number }>();
  private readonly transforms = new Map<string, { matrix: THREE.Matrix4; visible: boolean }>();
  private readonly perspective = new THREE.PerspectiveCamera();
  private readonly orthographic = new THREE.OrthographicCamera();
  private readonly properties: { source: Transform; properties: [string, RuntimeProperty<unknown>][] }[] = [];
  private time = 0;
  private delta = 0;
  private disposed = false;
  private readonly failures: string[] = [];
  private readonly probes = new Map<string, unknown>();
  private readonly probeRequests = new Set<string>();
  requestProbes() { for (const id of this.draws.keys()) this.probeRequests.add(id); }
  private readonly registrations: unknown[] = [];
  private readonly point = new THREE.Vector3();
  private trails?: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.RawShaderMaterial>;
  private readonly trailScene = new THREE.Scene();
  private trailDraws = 0;
  private readonly host: Host;
  constructor(host: Host) {
    this.host = host;
    const inputs = [...host.ir.nodes.filter((n): n is ModelNodeIR => n.kind === "model"), ...host.ir.modelScene!.lights, ...host.ir.modelScene!.cameras];
    const angleIds = new Set(inputs.map(n => n.id));
    for (const node of inputs) {
      let parentId = node.parentId; const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) { visited.add(parentId); angleIds.add(parentId); const parent = host.ir.nodes.find(n => n.id === parentId); parentId = parent && "parentId" in parent ? parent.parentId : undefined; }
    }
    host.core.useDegreeAngles(angleIds);
    for (const source of inputs) {
      const properties: [string, RuntimeProperty<unknown>][] = [["visible", source.visible], ["origin", source.position], ["angles", source.rotation]];
      if ("scale" in source) properties.push(["scale", source.scale!]);
      for (const key of ["color", "opacity", "brightness", "intensity", "radius", "exponent", "innerCone", "outerCone", "fov", "zoom"]) {
        const property = (source as unknown as Record<string, RuntimeProperty<unknown>>)[key]; if (property) properties.push([key === "opacity" ? "alpha" : key, property]);
      }
      this.properties.push({ source, properties });
      this.syncIdentity(source, properties);
    }
  }
  registerBindings() {
    for (const { source, properties } of this.properties) for (const [path, property] of properties) this.registrations.push(this.host.core.register(source.id, path === "origin" ? ["origin", "position"] : path === "angles" ? ["angles", "rotation"] : [path], property));
  }
  private value<T>(property: RuntimeProperty<T>) { return evaluateProperty(property, this.time, this.host.userPropertyValues()); }
  private syncIdentity(source: Transform, properties: [string, RuntimeProperty<unknown>][]) {
    this.host.core.registerNodeIdentity(source.id, "name" in source ? String(source.name ?? "") : undefined,
      Object.fromEntries(properties.map(([name, property]) => [name, this.value(property)])), "model");
  }
  syncScriptHosts() { for (const { source, properties } of this.properties) this.syncIdentity(source, properties); }
  private async fetchBytes(url: string, limit: number) {
    const response = await fetch(url, { signal: this.abort.signal });
    if (!response.ok) throw new Error(`Model resource HTTP ${response.status}: ${url}`);
    if (Number(response.headers.get("content-length")) > limit) throw new Error("Model resource exceeds size limit");
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > limit) throw new Error("Model resource exceeds size limit");
    if (this.disposed) throw new DOMException("Model load cancelled", "AbortError");
    return bytes;
  }
  private artifact(path: string) { return this.host.artifacts.get(path.replaceAll("\\", "/").toLowerCase()); }
  private async source(path: string): Promise<string> {
    const key = path.replaceAll("\\", "/").toLowerCase(); const cached = this.sources.get(key); if (cached !== undefined) return cached;
    if (!/^[\w ./-]+$/.test(path) || path.split("/").includes("..")) throw new Error(`Unsafe model shader include: ${path}`);
    const candidates = this.artifact(path) ? [this.artifact(path)!.url] : this.host.shaderUrls(path);
    let source: string | undefined;
    for (const url of candidates) { try { source = new TextDecoder().decode(await this.fetchBytes(url, 4 * 1024 * 1024)); break; } catch (error) { if (this.disposed) throw error; } }
    if (source === undefined) throw new Error(`Missing model shader: ${path}`);
    this.sources.set(key, source);
    for (const match of source.matchAll(/#include\s+"([^"]+)"/g)) await this.source(`shaders/${match[1]}`);
    return source;
  }
  private async mesh(path: string) {
    const key = path.toLowerCase(); let pending = this.geometry.get(key); if (pending) return pending;
    pending = (async () => {
      const artifact = this.artifact(path); if (!artifact) throw new Error(`Missing MDL artifact: ${path}`);
      const bytes = await this.fetchBytes(artifact.url, 128 * 1024 * 1024);
      const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), n => n.toString(16).padStart(2, "0")).join("");
      const model = parseSceneModel(bytes); const geometry = new THREE.BufferGeometry();
      const position = new THREE.BufferAttribute(model.positions, 3), normal = new THREE.BufferAttribute(model.normals, 3), tangent = new THREE.BufferAttribute(model.tangents, 4), uv = new THREE.BufferAttribute(model.uvs, 2);
      geometry.setAttribute("position", position); geometry.setAttribute("normal", normal); geometry.setAttribute("uv", uv);
      geometry.setAttribute("a_Position", position); geometry.setAttribute("a_Normal", normal); geometry.setAttribute("a_Tangent4", tangent); geometry.setAttribute("a_TexCoord", uv);
      geometry.setIndex(new THREE.BufferAttribute(model.indices, 1)); geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      return { geometry, material: model.material, sha256 };
    })(); this.geometry.set(key, pending); return pending;
  }
  private async texture(path: string, data: boolean) {
    const key = `${path.toLowerCase()}:${data ? "data" : "color"}`; let pending = this.textures.get(key); if (pending) return pending;
    pending = (async () => {
      const artifact = this.artifact(path); if (!artifact) throw new Error(`Missing model texture: ${path}`);
      const bytes = await this.fetchBytes(artifact.url, 128 * 1024 * 1024);
      const bitmap = await createImageBitmap(new Blob([bytes]), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      if (this.disposed) { bitmap.close(); throw new DOMException("Model load cancelled", "AbortError"); }
      if (bitmap.width > this.host.renderer.capabilities.maxTextureSize || bitmap.height > this.host.renderer.capabilities.maxTextureSize) { bitmap.close(); throw new Error(`Model texture exceeds GPU dimensions: ${path}`); }
      const texture = new THREE.Texture(bitmap); texture.name = path; texture.flipY = false;
      texture.colorSpace = !data && artifact.colorSpace === "srgb" ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.minFilter = THREE.LinearMipmapLinearFilter; texture.magFilter = THREE.LinearFilter;
      texture.needsUpdate = true; this.bitmaps.add(bitmap); this.host.registerTexture(texture); this.loadedTextures.set(path.toLowerCase(), texture); return texture;
    })(); this.textures.set(key, pending); return pending;
  }
  textureForPath(path: string) { return this.loadedTextures.get(path.toLowerCase()); }
  private async loadDynamicImages() {
    if (!this.host.ir.modelScene!.scriptObjects?.some(object => JSON.stringify(object).includes('thisScene.createLayer'))) return;
    const image = this.artifact("models/ta.json"), material = this.artifact("materials/ta.json");
    if (!image || !material) throw new Error("Missing authored dynamic trail image/material");
    const imageData = JSON.parse(new TextDecoder().decode(await this.fetchBytes(image.url, 1024 * 1024)));
    const materialData = JSON.parse(new TextDecoder().decode(await this.fetchBytes(material.url, 1024 * 1024)));
    const pass = materialData.passes?.[0];
    if (imageData.material !== "materials/ta.json" || materialData.passes.length !== 1 || pass.shader !== "genericimage3" || pass.combos?.LIGHTING !== 0 || pass.combos?.FOG !== 0 || pass.blending !== "normal") throw new Error("Unimplemented dynamic image material ABI");
    const path = `materials/${pass.textures[0]}.tex`, texture = await this.texture(path, false);
    const [vertex, fragment] = await Promise.all([this.source("shaders/genericimage3.vert"), this.source("shaders/genericimage3.frag")]);
    // The original image shader owns sampling, tint, alpha and blend semantics.
    // Add per-instance world transforms; native VERTEXCOLOR supplies RGBA.
    const adapted = vertex.replace("attribute vec3 a_Position;", "attribute vec3 a_Position;\nattribute mat4 instanceMatrix;")
      .replace("vec3 localPos = position;", "vec3 localPos = (instanceMatrix * vec4(position, 1.0)).xyz;");
    const processed = processModelShaders(adapted, fragment, { ...pass.combos, VERTEXCOLOR: 1, HDR: 0, REFLECTION: 0, SPRITESHEET: 0, PBRMASKS: 0, SKINNING: 0, MORPHING: 0, FOG_DIST: 0, FOG_HEIGHT: 0, BLENDMODE: 0 }, name => this.sources.get(`shaders/${name}`.toLowerCase()) ?? null);
    const size = texture.image as { width: number; height: number };
    const geometry = new THREE.PlaneGeometry(size.width, size.height);
    geometry.setAttribute("a_Position", geometry.getAttribute("position"));
    const uv = geometry.getAttribute("uv").clone(); for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    geometry.setAttribute("a_TexCoord", uv); geometry.setAttribute("a_Color", new THREE.InstancedBufferAttribute(new Float32Array(2048 * 4), 4));
    const shader = new THREE.RawShaderMaterial({ vertexShader: stripVersion(processed.vertex.source), fragmentShader: stripVersion(processed.fragment.source), glslVersion: THREE.GLSL3,
      uniforms: { g_Texture0: { value: texture }, g_Color4: { value: new THREE.Vector4(1,1,1,1) }, g_ModelViewProjectionMatrix: { value: new THREE.Matrix4() }, g_ModelMatrix: { value: new THREE.Matrix4() } },
      transparent: true, blending: THREE.NormalBlending, depthTest: pass.depthtest === "enabled", depthWrite: pass.depthwrite === "enabled", side: THREE.DoubleSide, toneMapped: false,
    });
    this.trails = new THREE.InstancedMesh(geometry, shader, 2048); this.trails.count = 0; this.trails.frustumCulled = false; this.trailScene.add(this.trails);
  }
  private renderDynamicImages(camera: THREE.Camera) {
    if (!this.trails) return;
    const points = this.host.dynamicLayers().filter(point => point.visible && point.alpha > 0);
    if (points.length > 2048) throw new Error("Dynamic image capacity exceeded");
    const colors = this.trails.geometry.getAttribute("a_Color") as THREE.InstancedBufferAttribute;
    points.forEach((point, i) => {
      if (point.image !== "models/ta.json") throw new Error(`Unloaded dynamic image ${point.image}`);
      this.trails!.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(...point.origin as [number,number,number]), new THREE.Quaternion().setFromEuler(new THREE.Euler(...point.angles.map(x=>x*Math.PI/180) as [number,number,number])), new THREE.Vector3(...point.scale as [number,number,number])));
      colors.setXYZW(i, point.color[0]!, point.color[1]!, point.color[2]!, point.alpha);
    });
    this.trails.count = points.length; this.trails.instanceMatrix.needsUpdate = true; colors.needsUpdate = true;
    (this.trails.material.uniforms.g_ModelViewProjectionMatrix!.value as THREE.Matrix4).multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (points.length) { this.host.renderer.render(this.trailScene, camera); this.trailDraws++; }
  }
  async prepareFlatImageLighting(hdr: boolean): Promise<THREE.RawShaderMaterial> {
    if (this.host.ir.modelScene!.full3D) throw new Error("Flat image lighting requires an orthographic scene");
    const [vertex, fragment] = await Promise.all([
      this.source("shaders/genericimage4.vert"),
      this.source("shaders/genericimage4.frag"),
    ]);
    // Slot 2 in this plate profile carries the emissive channel. Roughness
    // and metallic use the scalar material inputs, with no normal map.
    const processed = processModelShaders(vertex, fragment, {
      LIGHTING: 1, NORMALMAP: 0, PBRMASKS: 1, EMISSIVE_MAP: 1, METALLIC_MAP: 0, ROUGHNESS_MAP: 0,
      REFLECTION: 0, SCENE_ORTHO: 1, HDR: Number(hdr), HLSL: 0, GLSL: 1,
      FOG: 0, FOG_DIST: 0, FOG_HEIGHT: 0, LIGHTS_SHADOW_MAPPING: 0, LIGHTS_COOKIE: 0,
      // The stock vertex uses these uniforms for the graph's albedo UV window.
      SPRITESHEET: 1,
    }, name => this.sources.get("shaders/" + name.toLowerCase()) ?? null);
    const material = new THREE.RawShaderMaterial({
      name: "genericimage4:LightingV1",
      vertexShader: stripVersion(processed.vertex.source),
      fragmentShader: stripVersion(processed.fragment.source),
      glslVersion: THREE.GLSL3,
      uniforms: {
        ...createModelLightUniforms(),
        g_Texture0: { value: null }, g_Texture2: { value: null },
        g_Texture0Rotation: { value: new THREE.Vector4(1, 0, 0, 1) },
        g_Texture0Translation: { value: new THREE.Vector2() },
        g_Texture2Resolution: { value: new THREE.Vector4(1, 1, 1, 1) },
        g_ModelMatrix: { value: new THREE.Matrix4() },
        g_NormalModelMatrix: { value: new THREE.Matrix3() },
        g_ViewProjectionMatrix: { value: new THREE.Matrix4() },
        g_EyePosition: { value: new THREE.Vector3() },
        g_Color4: { value: new THREE.Vector4(1, 1, 1, 1) },
        g_LightAmbientColor: { value: new THREE.Vector3() },
        g_EmissiveColor: { value: new THREE.Vector3(1, 1, 1) },
        g_EmissiveBrightness: { value: 1 },
        // An additive matte emissive plate must not lift its opaque black
        // texels through dielectric specular. Keep its direct diffuse term.
        g_SpecularTint: { value: new THREE.Vector3() },
        g_Roughness: { value: 1 }, g_Metallic: { value: 0 },
      },
      side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
    });
    const geometry = new THREE.PlaneGeometry();
    const scene = new THREE.Scene();
    scene.add(new THREE.Mesh(geometry, material));
    try {
      this.assertProgramsLink(() => this.host.renderer.compile(scene, this.orthographic));
      return material;
    } catch (error) {
      material.dispose();
      throw error;
    } finally {
      geometry.dispose();
    }
  }

  async load() {
    const modelNodes = this.host.ir.nodes.filter((n): n is ModelNodeIR => n.kind === "model");
    // The audited scenes request no model shadow receivers/casters pair. Do
    // not silently accept a future scene requiring an unimplemented shadow ABI.
    if (modelNodes.some(node => node.castShadow) && this.host.ir.modelScene!.lights.some(light => light.castShadow)) throw new Error("Standalone model shadow maps require an implemented shadow consumer");
    for (const camera of this.host.ir.modelScene!.cameras) if (camera.path) {
      const path = this.artifact(camera.path); if (!path) throw new Error(`Missing model camera path: ${camera.path}`);
      const data = JSON.parse(new TextDecoder().decode(await this.fetchBytes(path.url, 1024 * 1024)));
      if (!Array.isArray(data.paths) || data.paths.length) throw new Error(`Animated camera path requires a verified evaluator: ${camera.path}`);
    }
    // Sequential model ownership bounds peak decoder memory; geometry/texture
    // promises still deduplicate all instances of a shared asset.
    for (const node of modelNodes) {
      const decoded = await this.mesh(node.modelPath);
      const dependency = node.materials.find(m => m.path.toLowerCase() === decoded.material.toLowerCase());
      if (!dependency || dependency.passes?.length !== 1) throw new Error(`Unresolved model material: ${decoded.material}`);
      const pass = dependency.passes[0]!;
      if (!["generic4", "chroma4"].includes(pass.shader ?? "")) throw new Error(`Unsupported standalone shader: ${pass.shader}`);
      const materialArtifact = this.artifact(dependency.path);
      if (!materialArtifact) throw new Error(`Missing model material state: ${dependency.path}`);
      const document = JSON.parse(new TextDecoder().decode(await this.fetchBytes(materialArtifact.url, 1024 * 1024)));
      const state = document.passes?.[0] ?? {};
      const [vertex, fragment] = await Promise.all([this.source(`shaders/${pass.shader}.vert`), this.source(`shaders/${pass.shader}.frag`)]);
      const slots = new Map(pass.textures.map(t => [Number(/\[(\d+)\]$/.exec(t.slot)?.[1] ?? -1), t.path]));
      const flags: Record<string, unknown> = { HDR: Number(this.host.ir.modelScene!.hdr), HLSL: 0, GLSL: 1, PLATFORM_ANDROID: 1, SKINNING: 0, MORPHING: 0, FOG_DIST: 0, FOG_HEIGHT: 0, LIGHTS_SHADOW_MAPPING: 0, LIGHTS_COOKIE: 0,
        ...(slots.has(1) ? { NORMALMAP: 1 } : {}), ...(slots.has(2) ? { PBRMASKS: 1, METALLIC_MAP: 1, ROUGHNESS_MAP: 1, REFLECTION_MAP: 1, EMISSIVE_MAP: 1 } : {}),
        ...(Array.isArray(pass.combos) ? {} : pass.combos),
      };
      const processed = processModelShaders(vertex, fragment, flags, name => this.sources.get(`shaders/${name}`.toLowerCase()) ?? null);
      const uniforms: Record<string, THREE.IUniform> = {}, properties: UniformProperty[] = [], samplers = new Map<string, string>();
      const materialIndex = node.materials.indexOf(dependency);
      const declarations = new Map([...processed.vertex.uniforms, ...processed.fragment.uniforms].map(u => [u.name, u]));
      for (const u of declarations.values()) {

        const constant = u.property ? pass.constants?.[u.property] : undefined;
        const fallback = uniformValue(u.type, u.defaultValue);
        uniforms[u.name] = { value: fallback };
        if (u.property && !u.type.includes("sampler")) {
          const decode = (value: unknown, original: unknown) => {
            const n = values(value); if (!n.length || n.some(v => !Number.isFinite(v))) return original;
            return u.type.startsWith("vec") ? n.slice(0, Number(u.type.slice(3))) : n[0];
          };
          const initial = u.type.startsWith("vec") ? values(u.defaultValue).length ? values(u.defaultValue) : [0, 0, 0].slice(0, Number(u.type.slice(3))) : Number(u.defaultValue ?? 0);
          const property = runtimeProperty(constant, initial as unknown, decode);
          properties.push({ uniform: u, property });
          this.registrations.push(this.host.core.register(node.id, [`modelmaterials[${materialIndex}].passes[0].constants.${u.property}`], property));
        }
        if (u.type.includes("sampler") && /^g_Texture\d+$/.test(u.name)) {
          const slot = Number(u.name.slice(9)); let path = slots.get(slot);
          if (!path && u.textureDefault && !u.textureDefault.startsWith("_")) path = `materials/${u.textureDefault}.tex`;
          if (!path) continue;
          samplers.set(u.name, path);
          if (!path.includes("_rt_")) uniforms[u.name]!.value = await this.texture(path, slot !== 0);
        }
      }
      Object.assign(uniforms, createModelLightUniforms());
      const cull = String(state.cullmode ?? "back").toLowerCase();
      const side = cull === "none" || cull === "nocull" || cull === "disabled" ? THREE.DoubleSide : cull === "front" ? THREE.BackSide : THREE.FrontSide;
      const material = new THREE.RawShaderMaterial({ vertexShader: stripVersion(processed.vertex.source), fragmentShader: stripVersion(processed.fragment.source), glslVersion: THREE.GLSL3, uniforms,
        side, transparent: pass.blendMode !== "normal", blending: THREE.NoBlending, depthTest: true, depthWrite: false, toneMapped: false,
      });
      material.name = dependency.path;
      const depth = new THREE.RawShaderMaterial({ vertexShader: material.vertexShader, fragmentShader: "precision highp float; out vec4 depthColor; void main(){depthColor=vec4(0.0);}", glslVersion: THREE.GLSL3, uniforms, side, depthTest: true, depthWrite: true, colorWrite: false });
      const mesh = new THREE.Mesh(decoded.geometry, material); mesh.userData.colorMaterial = material; mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.matrixWorldAutoUpdate = false; this.scene.add(mesh);
      // TINTMASKALPHA consumes alpha as a tint mask and writes opaque alpha.
      const opaque = pass.blendMode === "normal" || Number(flags.TINTMASKALPHA) === 1;
      this.draws.set(node.id, { source: node, mesh, depth, properties, samplers, opaque, world: new THREE.Matrix4(), visible: false, drawCalls: 0, sha256: decoded.sha256, materialPath: dependency.path });
    }
    await this.loadDynamicImages();
    this.update(0, 0);
    try {
      this.assertProgramsLink(() => {
        for (const draw of this.draws.values()) draw.mesh.visible = true;
        this.host.renderer.compile(this.scene, this.perspective);
        if (this.trails) this.host.renderer.compile(this.trailScene, this.perspective);
        for (const draw of this.draws.values()) draw.mesh.material = draw.depth;
        this.host.renderer.compile(this.scene, this.perspective);
      });
    } finally {
      for (const draw of this.draws.values()) { draw.mesh.material = this.colorMaterial(draw); draw.mesh.visible = draw.visible; }
    }
  }

  private assertProgramsLink(compile: () => void) {
    const renderer = this.host.renderer;
    const errors: string[] = [];
    const previousPrograms = new Set(renderer.info.programs ?? []);
    const prior = renderer.debug.onShaderError;
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
      errors.push([gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].filter(Boolean).join("\n"));
    };
    try {
      compile();
      // Three defers link diagnostics until the uniform table is requested.
      for (const program of renderer.info.programs ?? []) if (!previousPrograms.has(program)) program.getUniforms();
      if (errors.length) throw new Error("Model GPU program: " + errors.join("\n"));
    } finally {
      renderer.debug.onShaderError = prior;
    }
  }

  private colorMaterial(draw: ModelDraw) {
    // Depth and colour keep the same uniform bag. The original colour material
    // is stored before any temporary depth-only draw replaces the mesh material.
    return (draw.mesh.userData.colorMaterial ??= draw.mesh.material) as THREE.RawShaderMaterial;
  }
  private transform(source: Transform, visiting = new Set<string>()): { matrix: THREE.Matrix4; visible: boolean } {
    const known = this.transforms.get(source.id); if (known) return known;
    if (visiting.has(source.id)) throw new Error(`Cyclic model parent: ${source.id}`); visiting.add(source.id);
    const read = <T,>(name: string, property: RuntimeProperty<T>): T => this.host.core.sceneLayerPropertyValue(source.id, name, this.value(property));
    const p = read("origin", source.position), r = read("angles", source.rotation), s = source.scale ? read("scale", source.scale) : [1, 1, 1];
    const result = { matrix: new THREE.Matrix4().compose(new THREE.Vector3(...p), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), new THREE.Vector3(...s)), visible: read("visible", source.visible) };
    if (source.parentId) {
      const own = this.properties.find(n => n.source.id === source.parentId)?.source;
      const parent = own ? this.transform(own, visiting) : this.host.parent(source.parentId);
      if (!parent) throw new Error(`Missing model parent ${source.parentId}`);
      result.matrix.premultiply(parent.matrix); result.visible &&= parent.visible;
    }
    visiting.delete(source.id); this.transforms.set(source.id, result); return result;
  }
  update(time: number, delta: number) {
    this.time = time; this.delta = delta; this.transforms.clear();
    for (const draw of this.draws.values()) {
      const pose = this.transform(draw.source); draw.world.copy(pose.matrix); draw.visible = pose.visible;
      draw.mesh.matrix.copy(pose.matrix); draw.mesh.matrixWorld.copy(pose.matrix); draw.mesh.visible = pose.visible;
    }
    for (const group of this.groups.values()) group.preparedAt = NaN;
  }
  private camera(node: ModelNodeIR): THREE.Camera {
    const scene = this.host.ir.modelScene!, [w, h] = this.host.ir.designSize;
    if (!scene.full3D && !node.perspective) {
      this.orthographic.left = 0; this.orthographic.right = w; this.orthographic.top = h; this.orthographic.bottom = 0; this.orthographic.near = scene.near; this.orthographic.far = Math.max(scene.far, 20000);
      this.orthographic.position.set(w / 2, h / 2, 10000); this.orthographic.lookAt(w / 2, h / 2, 0);
      // Orthographic bounds are world-space already; center them at the camera.
      this.orthographic.left = -w / 2; this.orthographic.right = w / 2; this.orthographic.top = h / 2; this.orthographic.bottom = -h / 2;
      this.orthographic.updateProjectionMatrix(); this.orthographic.updateMatrixWorld(true); return this.orthographic;
    }
    const camera = this.perspective; let fov = scene.fov;
    if (scene.full3D) {
      const active = scene.cameras.filter(c => this.transform(c).visible).at(-1);
      if (active) { const pose = this.transform(active); pose.matrix.decompose(camera.position, camera.quaternion, this.point); fov = this.value(active.fov); camera.zoom = Math.max(.01, this.value(active.zoom)); }
      else { camera.position.fromArray(scene.eye); camera.up.fromArray(scene.up); camera.lookAt(new THREE.Vector3(...scene.center)); camera.zoom = 1; }
      const [outW, outH] = this.host.outputSize();
      fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * Math.max(1, (outW / outH) / (w / h))));
    } else {
      const distance = h * .5 / Math.tan(THREE.MathUtils.degToRad(fov) * .5);
      camera.position.set(w / 2, h / 2, distance); camera.up.set(0, 1, 0); camera.lookAt(w / 2, h / 2, 0); camera.zoom = 1;
    }
    camera.fov = THREE.MathUtils.clamp(fov, 1, 175); camera.aspect = w / h; camera.near = scene.near; camera.far = Math.max(scene.far, camera.position.length() * 4);
    // Embedded models use desktop-sized world units (Earth spans 13000).
    // A particle-default near plane of .01 loses the Earth/cloud separation
    // in WebGL's depth buffer. Fit this model-only frustum to real bounds.
    if (!scene.full3D) {
      camera.updateMatrixWorld(true);
      let front = Infinity, back = 0;
      for (const draw of this.draws.values()) if (draw.visible && draw.source.perspective === node.perspective) {
        const sphere = draw.mesh.geometry.boundingSphere?.clone().applyMatrix4(draw.world);
        if (!sphere) continue;
        const center = sphere.center.applyMatrix4(camera.matrixWorldInverse);
        if (-center.z - sphere.radius <= 0) { front = scene.near; break; }
        front = Math.min(front, -center.z - sphere.radius); back = Math.max(back, -center.z + sphere.radius);
      }
      if (Number.isFinite(front) && back > front) { camera.near = Math.max(scene.near, front * .25); camera.far = Math.max(camera.near + 1, back * 1.25); }
    }
    camera.updateProjectionMatrix(); camera.updateMatrixWorld(true); return camera;
  }
  private uniforms(draw: ModelDraw, camera: THREE.Camera, textures: ReadonlyMap<string, THREE.Texture>, depthOnly = false) {
    const material = this.colorMaterial(draw), u = material.uniforms;
    for (const binding of draw.properties) {
      const value = this.value(binding.property); const old = u[binding.uniform.name]?.value;
      if (old?.isVector2 || old?.isVector3 || old?.isVector4) old.fromArray(values(value));
      else if (u[binding.uniform.name]) u[binding.uniform.name]!.value = value;
    }
    const put = (name: string, value: unknown) => { if (u[name]) u[name]!.value = value; };
    put("g_ModelMatrix", draw.world); put("g_NormalModelMatrix", new THREE.Matrix3().getNormalMatrix(draw.world));
    put("g_ViewProjectionMatrix", new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    put("g_ModelViewProjectionMatrix", new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).multiply(draw.world));
    put("g_EyePosition", camera.position); put("g_Time", this.time); put("g_DeltaTime", this.delta);
    put("g_LightAmbientColor", new THREE.Vector3(...this.host.ir.ambientColor)); put("g_LightSkylightColor", new THREE.Vector3(...this.host.ir.modelScene!.skylightColor));
    put("g_Screen", new THREE.Vector3(this.host.ir.designSize[0], this.host.ir.designSize[1], this.host.ir.designSize[0] / this.host.ir.designSize[1]));
    const tint = u.g_TintColor?.value; if (tint?.isVector3) tint.multiply(new THREE.Vector3(...this.value(draw.source.color)));
    if (u.g_TintAlpha) u.g_TintAlpha.value *= this.value(draw.source.opacity);
    if (u.g_Brightness) u.g_Brightness.value *= this.value(draw.source.brightness);
    for (const [name, path] of draw.samplers) {
      const texture = path.includes("_rt_") ? textures.get(path.toLowerCase()) : u[name]?.value as THREE.Texture | undefined;
      if (!texture) { if (depthOnly) continue; throw new Error(`Model sampler unavailable: ${path}`); }
      u[name]!.value = texture; const image = texture.image as { width?: number; height?: number } | undefined;
      put(`${name}Resolution`, new THREE.Vector4(image?.width ?? 1, image?.height ?? 1, image?.width ?? 1, image?.height ?? 1));
    }
    this.writeLightUniforms(u);
  }

  writeLightUniforms(u: Record<string, THREE.IUniform>) {
    const lights = this.host.ir.modelScene!.lights.filter(light => this.transform(light).visible && this.value(light.intensity) > 0);
    if (lights.length > MODEL_MAX_LIGHTS) throw new Error(`Model light capacity exceeded: ${lights.length}`);
    u.nm_ModelLightCount!.value = lights.length;
    lights.forEach((light, i) => {
      const world = this.transform(light).matrix, p = new THREE.Vector3().setFromMatrixPosition(world), direction = new THREE.Vector3(0, 0, -1).transformDirection(world), color = this.value(light.color), intensity = this.value(light.intensity);
      (u.nm_ModelLightPosition!.value as THREE.Vector4[])[i]!.set(p.x, p.y, p.z, light.kind === "directional" ? 0 : light.kind === "spot" ? 2 : 1);
      (u.nm_ModelLightColor!.value as THREE.Vector4[])[i]!.set(color[0] * intensity, color[1] * intensity, color[2] * intensity, 1);
      (u.nm_ModelLightDirection!.value as THREE.Vector4[])[i]!.set(direction.x, direction.y, direction.z, 0);
      (u.nm_ModelLightParams!.value as THREE.Vector4[])[i]!.set(this.value(light.radius), this.value(light.exponent), Math.cos(THREE.MathUtils.degToRad(this.value(light.innerCone)) * .5), Math.cos(THREE.MathUtils.degToRad(this.value(light.outerCone)) * .5));
    });
    return lights;
  }
  renderLayer(id: string, width: number, height: number, textures: ReadonlyMap<string, THREE.Texture>): ModelLayerResult {
    const draw = this.draws.get(id); if (!draw) return { id, error: "Model not loaded", triangles: 0, drawCalls: 0 };
    const triangles = (draw.mesh.geometry.index?.count ?? 0) / 3;
    if (!draw.visible) return { id, hidden: true, triangles, drawCalls: 0 };
    const camera = this.camera(draw.source), groupKey = `${draw.source.perspective ? "perspective" : "orthographic"}:${width}x${height}`;
    for (const [key, group] of this.groups) if (!key.endsWith(`:${width}x${height}`)) { group.target.dispose(); this.groups.delete(key); }
    let group = this.groups.get(groupKey);
    if (!group) {
      const target = new THREE.WebGLRenderTarget(width, height, { type: graphColorTargetType({ colorSpace: "linear" }, supportsGraphHalfFloat(this.host.renderer)), depthBuffer: true, stencilBuffer: false });
      target.texture.name = `model-layer:${groupKey}`; group = { target, preparedAt: NaN }; this.groups.set(groupKey, group);
    }
    const renderer = this.host.renderer, previous = renderer.getRenderTarget(), clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), autoClear = renderer.autoClear;
    renderer.autoClear = false;
    try {
      renderer.setRenderTarget(group.target); renderer.setClearColor(0, 0);
      if (!Object.is(group.preparedAt, this.time)) {
        renderer.clear(true, true, false);
        for (const other of this.draws.values()) {
          this.colorMaterial(other); other.mesh.visible = other.visible && other.opaque && other.source.perspective === draw.source.perspective;
          if (other.mesh.visible) this.uniforms(other, camera, textures, true);
          other.mesh.material = other.depth;
        }
        renderer.render(this.scene, camera); group.preparedAt = this.time;
      }
      renderer.clear(true, false, false);
      for (const other of this.draws.values()) { other.mesh.visible = other === draw; other.mesh.material = this.colorMaterial(other); }
      this.uniforms(draw, camera, textures);
      const before = renderer.info.render.calls; renderer.render(this.scene, camera);
      const calls = renderer.info.autoReset ? renderer.info.render.calls : renderer.info.render.calls - before;
      if (!calls) throw new Error(`Model draw submitted no primitives: ${id}`);
      draw.drawCalls += calls;
      if (this.probeRequests.delete(id)) {
        const pixels = readGraphTargetRgba8(renderer, group.target); let covered = 0, lit = 0, max = 0;
        for (let i = 0; i < pixels.length; i += 4) { if (pixels[i+3]! > 0) covered++; const v = Math.max(pixels[i]!, pixels[i+1]!, pixels[i+2]!); if (v > 0) lit++; max = Math.max(max,v); }
        this.probes.set(id,{ time: this.time, width, height, covered, lit, max, side: this.colorMaterial(draw).side, uniforms: Object.fromEntries(Object.entries(this.colorMaterial(draw).uniforms).filter(([k])=>/Matrix|Brightness|Tint|Alpha/.test(k)).map(([k,v])=>[k, v.value?.toArray?.() ?? v.value])), bounds: draw.mesh.geometry.boundingBox?.min.toArray().concat(draw.mesh.geometry.boundingBox.max.toArray()) });
      }
      if (draw === [...this.draws.values()].filter(draw => draw.visible).at(-1)) this.renderDynamicImages(camera);
      return { id, texture: group.target.texture, triangles, drawCalls: calls };
    } catch (error) { const message = String(error); this.failures.push(message); return { id, triangles, drawCalls: 0, error: message }; }
    finally { renderer.autoClear = autoClear; renderer.setRenderTarget(previous); renderer.setClearColor(clear, alpha); for (const other of this.draws.values()) other.mesh.visible = other.visible; }
  }
  get count() { return this.draws.size; }
  snapshot() {
    return { memory: { targets: this.groups.size, targetBytes: [...this.groups.values()].reduce((sum,g)=>sum+g.target.width*g.target.height*(g.target.texture.type===THREE.HalfFloatType?12:8),0), geometries: this.geometry.size }, trails: { instances: this.trails?.count ?? 0, drawCalls: this.trailDraws }, probes: Object.fromEntries(this.probes), loaded: this.draws.size, geometryCount: this.geometry.size, failures: [...this.failures], registrations: this.registrations.filter(Boolean),
      camera: { position: this.perspective.position.toArray(), fov: this.perspective.fov, near: this.perspective.near, far: this.perspective.far },
      lights: this.host.ir.modelScene!.lights.map(light => ({ id: light.id, kind: light.kind, intensity: this.value(light.intensity), visible: this.transform(light).visible })),
      nodes: [...this.draws.values()].map(draw => ({ id: draw.source.id, path: draw.source.modelPath, material: draw.materialPath, sha256: draw.sha256,
        vertices: draw.mesh.geometry.attributes.position!.count, triangles: (draw.mesh.geometry.index?.count ?? 0) / 3, indexType: draw.mesh.geometry.index?.array.constructor.name,
        visible: draw.visible, worldMatrix: draw.world.toArray(), drawCalls: draw.drawCalls,
      })),
    };
  }
  dispose() {
    this.disposed = true; this.abort.abort();
    if (this.trails) { this.trails.geometry.dispose(); this.trails.material.dispose(); this.trails.removeFromParent(); }
    for (const draw of this.draws.values()) { this.colorMaterial(draw).dispose(); draw.depth.dispose(); draw.mesh.removeFromParent(); }
    for (const promise of this.geometry.values()) void promise.then(value => value.geometry.dispose()).catch(() => undefined);
    for (const group of this.groups.values()) group.target.dispose();
    for (const bitmap of this.bitmaps) bitmap.close();
    this.draws.clear(); this.geometry.clear(); this.groups.clear(); this.textures.clear(); this.loadedTextures.clear(); this.bitmaps.clear(); this.sources.clear();
  }
}
