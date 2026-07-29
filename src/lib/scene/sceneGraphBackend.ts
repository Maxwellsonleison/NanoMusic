import * as THREE from "three";

import { evaluateProperty } from "./sceneIr.ts";
import type { RuntimeProperty } from "./sceneIr";
import type { RenderExecutionEvent, RenderPassAdapter, SceneRenderExecutor } from "./sceneRenderExecutor.ts";
import type { RenderGraphIR, RenderPassIR, RenderResourceIR } from "./sceneRenderGraph.ts";
import { processWpeShader } from "./sceneShaderProcess.ts";
import type { WpeUniformBinding } from "./sceneShaderProcess.ts";

export type SceneRenderBackendId = "legacy-node-pipeline" | "resource-graph";

/**
 * Batch-1 scope of the resource-graph backend: static layer passes only.
 * Every other kind is skipped in-graph (its output stays an empty target) and
 * reported through `unimplementedKinds` — the backend never falls back to the
 * legacy effect-name pipeline.
 */
export const GRAPH_BACKEND_PASS_KINDS = new Set(["copy", "base-texture", "tint", "opacity", "solid-color", "final-composite", "lut-color-grade", "scene-capture", "wpe-shader"]);

export type ResourceGraphBackendHost = {
  renderer: THREE.WebGLRenderer;
  designSize(): [number, number];
  nodeTexture(nodeId: string): THREE.Texture | undefined;
  nodeMesh(nodeId: string): THREE.Mesh | undefined;
  registerTarget(target: THREE.WebGLRenderTarget): void;
  userPropertyValues(): Readonly<Record<string, unknown>>;
  updateTransforms(): void;
  /** Converted-asset URL for a package path (materials/lut.tex etc.). */
  artifactUrl(path: string): string | undefined;
  registerTexture(texture: THREE.Texture): void;
};

type Handle = { kind: "texture"; texture: THREE.Texture } | { kind: "target"; target: THREE.WebGLRenderTarget };

const handleTexture = (handle: Handle | undefined): THREE.Texture | undefined => handle === undefined
  ? undefined
  : handle.kind === "texture" ? handle.texture : handle.target.texture;

const combosEnabled = (value: unknown) => value === true || (typeof value === "number" && value !== 0);

/**
 * Node-local chain state. Static base/copy/tint/opacity passes are pointwise
 * operations over the source texture, so the backend aliases them and applies
 * the accumulated tint/alpha at composite time — this preserves texture
 * transforms (sprite sequences, scroll wrapping) and authored UVs (puppet
 * atlases, crop quads) that a blit into a node-sized target would destroy.
 */
type ChainState = {
  texture: THREE.Texture;
  color: [number, number, number];
  alpha: number;
};

type WpeProgram = {
  material: THREE.RawShaderMaterial;
  uniforms: WpeUniformBinding[];
};

type WpeExecutionResult = {
  error?: string;
  /** Data-only binding trace for acceptance reports; no shader source leaks. */
  bindings: {
    samplers: Record<string, Record<string, unknown> | undefined>;
    uniforms: Record<string, unknown>;
  };
};

/**
 * Executes the compiled render graph one pass at a time through
 * `SceneRenderExecutor.executeResources`. This is the B3a batch-1 backend:
 * static layer kinds (copy / base-texture / tint / opacity / solid-color /
 * final-composite) with graph-owned materials; scene accumulation follows the
 * graph's versioned scene:color resources in design space, with the
 * cover-fit crop applied only at the final present blit (matching the legacy
 * camera fit in resize()).
 */
export class ResourceGraphBackend {
  readonly id = "resource-graph" as const;
  private readonly quad = (() => {
    const geometry = new THREE.PlaneGeometry(2, 2);
    // WPE effect vertices use explicit a_Position/a_TexCoord attributes,
    // whereas Three's stock plane exposes position/uv. Alias the same buffers
    // so an effect quad needs no shader-name-specific vertex adapter.
    geometry.setAttribute("a_Position", geometry.getAttribute("position"));
    geometry.setAttribute("a_TexCoord", geometry.getAttribute("uv"));
    return geometry;
  })();
  private readonly fullscreenScene = new THREE.Scene();
  private readonly fullscreenCamera = new THREE.Camera();
  private readonly designCamera = new THREE.OrthographicCamera(0, 1, 1, 0, 0.1, 20_000);
  private readonly layerScene = new THREE.Scene();
  private readonly layerMeshes = new Map<string, THREE.Mesh>();
  private readonly targetPool = new Map<string, THREE.WebGLRenderTarget[]>();
  private readonly targetsByResource = new Map<string, THREE.WebGLRenderTarget>();
  private readonly chainByResource = new Map<string, ChainState>();
  private readonly externalTextureByResource = new Map<string, THREE.Texture>();
  private readonly blitMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: null },
      uUvScale: { value: new THREE.Vector2(1, 1) },
      uUvOffset: { value: new THREE.Vector2(0, 0) },
    },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: "varying vec2 vUv; uniform sampler2D uMap; uniform vec2 uUvScale; uniform vec2 uUvOffset; void main() { gl_FragColor = texture2D(uMap, vUv * uUvScale + uUvOffset); }",
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly solidMaterial = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Vector4(1, 1, 1, 1) } },
    vertexShader: "void main() { gl_Position = vec4(position, 1.0); }",
    fragmentShader: "uniform vec4 uColor; void main() { gl_FragColor = uColor; }",
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly layerMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  /**
   * Tiled-LUT color grade, mirrored from the compiler-allow-listed lut_loader
   * profile (QUAD_SIZE/CLAMP/LUT_FLIP_Y/BLENDMODE verified there). Same math
   * as the runtime's createSceneLutMaterial, sampled over the effect quad.
   */
  private readonly lutMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: null },
      uLut: { value: null },
      uMultiply: { value: 1 },
      uTranslucentCompensation: { value: 0 },
      uQuadSize: { value: 64 },
    },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: `
      varying vec2 vUv;
      uniform sampler2D uMap;
      uniform sampler2D uLut;
      uniform float uMultiply;
      uniform float uTranslucentCompensation;
      uniform float uQuadSize;
      vec3 sampleTiledLut(vec3 source) {
        float blue = source.b * (uQuadSize - 1.0);
        float grid = sqrt(uQuadSize);
        float tileSize = 1.0 / grid;
        float texelSize = 1.0 / (uQuadSize * grid);
        float halfTexel = texelSize * 0.5;
        float lowSlice = floor(blue);
        float highSlice = ceil(blue);
        vec2 lowTile = vec2(mod(lowSlice, grid), floor(lowSlice / grid));
        vec2 highTile = vec2(mod(highSlice, grid), floor(highSlice / grid));
        vec2 inset = vec2(halfTexel) + source.rg * (tileSize - texelSize);
        vec2 lowUv = lowTile * tileSize + inset;
        vec2 highUv = highTile * tileSize + inset;
        return mix(texture2D(uLut, lowUv).rgb, texture2D(uLut, highUv).rgb, fract(blue));
      }
      void main() {
        vec4 source = clamp(texture2D(uMap, vUv), 0.0, 1.0);
        vec3 graded = sampleTiledLut(source.rgb);
        float amount = clamp(uMultiply + uTranslucentCompensation * (1.0 - source.a), 0.0, 1.5);
        gl_FragColor = vec4(mix(source.rgb, graded, amount), source.a);
      }
    `,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly samplerTextures = new Map<string, THREE.Texture>();
  private readonly wpeProgramsByKey = new Map<string, WpeProgram>();
  private readonly wpeProgramByPass = new Map<string, WpeProgram>();
  private readonly wpeProgramErrors = new Map<string, string>();
  private executor?: SceneRenderExecutor;
  private finalSceneResourceId?: string;
  private lastSceneTarget?: THREE.WebGLRenderTarget;
  private readonly resourceKindById = new Map<string, RenderResourceIR["kind"]>();
  private readonly passByOutput = new Map<string, RenderPassIR>();
  private lastEvents: RenderExecutionEvent[] = [];
  private readonly skippedKinds = new Set<string>();
  private readonly host: ResourceGraphBackendHost;

  constructor(host: ResourceGraphBackendHost) {
    this.host = host;
    this.fullscreenScene.add(new THREE.Mesh(this.quad, this.blitMaterial));
    this.designCamera.position.z = 10_000;
    this.designCamera.lookAt(0, 0, 0);
  }

  prepare(executor: SceneRenderExecutor, graph: RenderGraphIR) {
    this.executor = executor;
    this.externalTextureByResource.clear();
    this.skippedKinds.clear();
    this.finalSceneResourceId = undefined;
    this.resourceKindById.clear();
    this.passByOutput.clear();
    this.wpeProgramByPass.clear();
    this.wpeProgramErrors.clear();
    for (const resource of graph.resources) this.resourceKindById.set(resource.id, resource.kind);
    for (const pass of graph.passes) if (pass.output) this.passByOutput.set(pass.output, pass);
    const [designWidth, designHeight] = this.host.designSize();
    this.designCamera.left = 0;
    this.designCamera.right = designWidth;
    this.designCamera.top = designHeight;
    this.designCamera.bottom = 0;
    this.designCamera.updateProjectionMatrix();
    for (const pass of graph.passes) {
      if (pass.kind === "base-texture" && pass.nodeId) {
        const texture = this.host.nodeTexture(pass.nodeId);
        if (texture) this.externalTextureByResource.set(pass.inputs[0] ?? "", texture);
      }
      // The scene accumulator's last writer owns the presented frame.
      if (pass.kind === "final-composite" && pass.output) this.finalSceneResourceId = pass.output;
    }
  }

  /**
   * Preloads sampler textures referenced by implemented pass kinds (LUT
   * atlases and the like). Called once after load; textures come from the
   * converted-asset cache, never from effect-name side channels.
   */
  async prepareSamplers(graph: RenderGraphIR): Promise<void> {
    const loader = new THREE.TextureLoader();
    const paths = new Map<string, { flipY: boolean }>();
    for (const pass of graph.passes) {
      if (!GRAPH_BACKEND_PASS_KINDS.has(pass.kind)) continue;
      for (const sampler of pass.samplers) {
        if (!sampler.textureId) continue;
        // LUT atlases are data tables: the shader's tile rows start at the
        // image's top row (verified against the CPU reference on fixture-3),
        // so they must not be flipped at upload.
        paths.set(sampler.textureId, { flipY: pass.kind !== "lut-color-grade" });
      }
    }
    await Promise.all([...paths].map(async ([path, { flipY }]) => {
      if (this.samplerTextures.has(path.toLowerCase())) return;
      const url = this.host.artifactUrl(path);
      if (!url) return;
      try {
        const texture = await loader.loadAsync(url);
        texture.flipY = flipY;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        this.samplerTextures.set(path.toLowerCase(), texture);
        this.host.registerTexture(texture);
      } catch { /* missing samplers surface as pass debug errors */ }
    }));
    await this.prepareWpePrograms(graph);
  }

  /**
   * Prepares generic package-shader permutations before the first frame. The
   * cache key deliberately contains only shader paths and compile-time combos;
   * runtime constants are assigned to uniforms at draw time. A preprocessing
   * failure remains attached to the affected pass and never selects a legacy
   * effect-name path.
   */
  private async prepareWpePrograms(graph: RenderGraphIR): Promise<void> {
    const sourceCache = new Map<string, string>();
    const load = async (path: string) => {
      const key = path.replaceAll("\\", "/").toLowerCase();
      const existing = sourceCache.get(key);
      if (existing !== undefined) return existing;
      const url = this.host.artifactUrl(path);
      if (!url) return undefined;
      try {
        const response = await fetch(url);
        if (!response.ok) return undefined;
        const source = await response.text();
        sourceCache.set(key, source);
        return source;
      } catch {
        return undefined;
      }
    };
    for (const pass of graph.passes) {
      if (pass.kind !== "wpe-shader" || !pass.sourceShaderPaths) continue;
      const { vertex, fragment } = pass.sourceShaderPaths;
      const key = `${vertex}\u0000${fragment}\u0000${JSON.stringify(pass.combos)}`;
      const cached = this.wpeProgramsByKey.get(key);
      if (cached) {
        this.wpeProgramByPass.set(pass.id, cached);
        continue;
      }
      const [vertexSource, fragmentSource] = await Promise.all([load(vertex), load(fragment)]);
      if (!vertexSource || !fragmentSource) {
        this.wpeProgramErrors.set(pass.id, `shader-source-missing:${!vertexSource ? vertex : fragment}`);
        continue;
      }
      const resolveInclude = (name: string) => sourceCache.get(name.replaceAll("\\", "/").toLowerCase()) ?? null;
      const processedVertex = processWpeShader(vertexSource, { stage: "vertex", combos: Array.isArray(pass.combos) ? {} : pass.combos, resolveInclude });
      const processedFragment = processWpeShader(fragmentSource, { stage: "fragment", combos: Array.isArray(pass.combos) ? {} : pass.combos, resolveInclude });
      const diagnostics = [...processedVertex.diagnostics, ...processedFragment.diagnostics];
      if (diagnostics.length > 0 || !processedVertex.source || !processedFragment.source) {
        this.wpeProgramErrors.set(pass.id, `shader-preprocess-failed:${diagnostics.join(" | ") || "empty-source"}`);
        continue;
      }
      const uniforms = new Map<string, WpeUniformBinding>();
      for (const uniform of [...processedVertex.uniforms, ...processedFragment.uniforms]) uniforms.set(uniform.name, uniform);
      const material = new THREE.RawShaderMaterial({
        uniforms: Object.fromEntries([...uniforms.values()].map((uniform) => [uniform.name, { value: this.wpeUniformDefault(uniform) }])),
        vertexShader: processedVertex.source.replace(/^\s*#version\s+300\s+es\s*/i, ""),
        fragmentShader: processedFragment.source.replace(/^\s*#version\s+300\s+es\s*/i, ""),
        glslVersion: THREE.GLSL3,
        blending: THREE.NoBlending,
        depthTest: false,
        depthWrite: false,
        transparent: false,
        toneMapped: false,
      });
      material.name = `wpe:${pass.sourceShader ?? pass.id}`;
      const program = { material, uniforms: [...uniforms.values()] };
      this.wpeProgramsByKey.set(key, program);
      this.wpeProgramByPass.set(pass.id, program);
    }
  }

  private wpeUniformDefault(uniform: WpeUniformBinding): unknown {
    if (uniform.type === "sampler2D") return null;
    if (uniform.arraySize) {
      const components = uniform.type === "vec2" ? 2 : uniform.type === "vec3" ? 3 : uniform.type === "vec4" ? 4 : 1;
      const length = uniform.arraySize * components;
      return uniform.type === "int" || uniform.type === "bool" ? new Int32Array(length) : new Float32Array(length);
    }
    const raw = uniform.defaultValue;
    const values = Array.isArray(raw)
      ? raw.map(Number)
      : typeof raw === "string" ? raw.trim().split(/[\s,]+/).map(Number) : [Number(raw)];
    const number = Number.isFinite(values[0]) ? values[0] : 0;
    if (uniform.type === "vec2") return new THREE.Vector2(number, Number.isFinite(values[1]) ? values[1] : number);
    if (uniform.type === "vec3") return new THREE.Vector3(number, Number.isFinite(values[1]) ? values[1] : number, Number.isFinite(values[2]) ? values[2] : number);
    if (uniform.type === "vec4") return new THREE.Vector4(number, Number.isFinite(values[1]) ? values[1] : number, Number.isFinite(values[2]) ? values[2] : number, Number.isFinite(values[3]) ? values[3] : number);
    if (uniform.type === "mat4") return new THREE.Matrix4();
    return number;
  }

  get unimplementedKinds(): string[] {
    return [...this.skippedKinds].sort();
  }

  get executionEvents(): RenderExecutionEvent[] {
    return this.lastEvents;
  }

  /**
   * Per-pass chain state from the last executed frame: which texture each
   * pass output actually resolves to, whether the layer mesh was found and
   * drawn, and the accumulated tint/alpha. Written for acceptance reports so
   * a black frame can be attributed to the first pass whose state is wrong
   * without a GPU-side human inspection.
   */
  get passDebugStates(): Record<string, unknown>[] {
    return this.debugStates;
  }

  private debugStates: Record<string, unknown>[] = [];

  private evaluateConstant<T>(value: unknown, fallback: T): T {
    if (value && typeof value === "object") {
      if ("kind" in (value as Record<string, unknown>)) {
        return evaluateProperty(value as RuntimeProperty<T>, 0, this.host.userPropertyValues());
      }
      // Raw Wallpaper Engine binding objects ({"user": prop, "value": x}) ride
      // the effect pass constants; resolve them against the same snapshot.
      if ("user" in (value as Record<string, unknown>) || "value" in (value as Record<string, unknown>)) {
        const binding = value as { user?: string; value?: T };
        if (binding.user && Object.prototype.hasOwnProperty.call(this.host.userPropertyValues(), binding.user)) {
          const overridden = this.host.userPropertyValues()[binding.user];
          if (overridden !== undefined) return overridden as T;
        }
        return binding.value ?? fallback;
      }
    }
    return (value as T | undefined) ?? fallback;
  }

  /**
   * Resolves a resource to the last actually-produced chain state. A pass
   * that never ran — unsupported or not yet implemented in this backend — is
   * an identity bypass: its output resolves to the last valid chain upstream
   * of it. Two guardrails keep the bypass honest:
   * - scene-capture is NOT identity (region resample); it never bypasses.
   * - a multi-input producer (final-composite, color-blend) resolves through
   *   the input matching the target's own resource kind first, so a
   *   scene:color always resolves through the scene accumulator, never
   *   through a sibling layer texture.
   */
  private resolveChain(resourceId: string | undefined, visited = new Set<string>()): ChainState | undefined {
    if (!resourceId) return undefined;
    const chain = this.chainByResource.get(resourceId);
    if (chain) return chain;
    if (visited.has(resourceId)) return undefined;
    visited.add(resourceId);
    const producer = this.passByOutput.get(resourceId);
    if (!producer || producer.kind === "scene-capture") return undefined;
    const targetKind = this.resourceKindById.get(resourceId);
    const orderedInputs = [...producer.inputs].sort((left, right) => {
      const leftMatch = this.resourceKindById.get(left) === targetKind ? 0 : 1;
      const rightMatch = this.resourceKindById.get(right) === targetKind ? 0 : 1;
      return leftMatch - rightMatch;
    });
    for (const input of orderedInputs) {
      const resolved = this.resolveChain(input, visited);
      if (resolved) {
        this.debugStates.push({ passId: producer.id, kind: producer.kind, bypassedTo: input, unresolvedOutput: resourceId });
        return resolved;
      }
    }
    return undefined;
  }

  private acquireTarget(resource: RenderResourceIR): THREE.WebGLRenderTarget {
    const key = `${resource.width}x${resource.height}`;
    const pooled = this.targetPool.get(key)?.pop();
    if (pooled) return pooled;
    const target = new THREE.WebGLRenderTarget(resource.width, resource.height, {
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    target.texture.name = `graph-${resource.id}`;
    this.host.registerTarget(target);
    return target;
  }

  private readonly adapter: RenderPassAdapter<Handle> = {
    resolveExternal: (resource) => {
      const texture = this.externalTextureByResource.get(resource.id);
      return texture ? { kind: "texture", texture } : undefined;
    },
    createTarget: (resource) => ({ kind: "target", target: this.acquireTarget(resource) }),
    execute: ({ pass, inputs, output }) => this.executePass(pass, inputs.map((input) => input.handle), output?.handle),
    disposeTarget: (handle) => {
      if (handle.kind !== "target") return;
      const key = `${handle.target.width}x${handle.target.height}`;
      const pool = this.targetPool.get(key) ?? [];
      pool.push(handle.target);
      this.targetPool.set(key, pool);
    },
  };

  private drawFullscreen(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget, clear: unknown) {
    const renderer = this.host.renderer;
    const quad = this.fullscreenScene.children[0] as THREE.Mesh;
    quad.material = material;
    renderer.setRenderTarget(target);
    if (Array.isArray(clear)) {
      const [r, g, b, a] = clear as [number, number, number, number];
      renderer.setClearColor(new THREE.Color(r, g, b), a);
      renderer.clear(true, false, false);
    } else if (clear !== false) {
      renderer.clear(true, false, false);
    }
    renderer.render(this.fullscreenScene, this.fullscreenCamera);
  }

  private textureInfo(texture: THREE.Texture | undefined): Record<string, unknown> | undefined {
    if (!texture) return undefined;
    const image = texture.image as { width?: number; height?: number; src?: string } | undefined;
    return {
      name: texture.name || undefined,
      width: image?.width ?? texture.width,
      height: image?.height ?? texture.height,
      source: image?.src ? String(image.src).split("/").pop() : "render-target",
      uuid: texture.uuid.slice(0, 8),
    };
  }

  private wpeComboEnabled(pass: RenderPassIR, name: string) {
    if (Array.isArray(pass.combos)) return pass.combos.includes(name);
    return combosEnabled(pass.combos[name]);
  }

  private textureForWpeSampler(pass: RenderPassIR, index: number, inputChain: ChainState | undefined): THREE.Texture | undefined {
    const boundResource = pass.binds?.find((bind) => bind.index === index)?.resourceId;
    if (boundResource) {
      const boundChain = this.resolveChain(boundResource);
      return boundChain?.texture ?? this.targetsByResource.get(boundResource)?.texture;
    }
    const sampler = pass.samplers.find((candidate) => candidate.name === `g_Texture${index}`)
      ?? pass.samplers[index];
    if (sampler) return this.samplerTextures.get(sampler.textureId.toLowerCase());
    return index === 0 ? inputChain?.texture : undefined;
  }

  private setWpeUniform(uniform: WpeUniformBinding, destination: THREE.IUniform<unknown>, value: unknown) {
    if (value === undefined) return;
    if (uniform.arraySize) {
      const components = uniform.type === "vec2" ? 2 : uniform.type === "vec3" ? 3 : uniform.type === "vec4" ? 4 : 1;
      const length = uniform.arraySize * components;
      const integer = uniform.type === "int" || uniform.type === "bool";
      const result = integer ? new Int32Array(length) : new Float32Array(length);
      const source = ArrayBuffer.isView(value)
        ? Array.from(value as unknown as ArrayLike<number>)
        : Array.isArray(value) ? value.map(Number) : [Number(value)];
      for (let index = 0; index < Math.min(length, source.length); index += 1) {
        const number = Number(source[index]);
        result[index] = Number.isFinite(number) ? (integer ? Math.round(number) : number) : 0;
      }
      destination.value = result;
      return;
    }
    const values = Array.isArray(value)
      ? value.map(Number)
      : typeof value === "string" ? value.trim().split(/[\s,]+/).map(Number) : [Number(value)];
    const number = Number.isFinite(values[0]) ? values[0] : 0;
    if (uniform.type === "vec2") destination.value = new THREE.Vector2(number, Number.isFinite(values[1]) ? values[1] : number);
    else if (uniform.type === "vec3") destination.value = new THREE.Vector3(number, Number.isFinite(values[1]) ? values[1] : number, Number.isFinite(values[2]) ? values[2] : number);
    else if (uniform.type === "vec4") destination.value = new THREE.Vector4(number, Number.isFinite(values[1]) ? values[1] : number, Number.isFinite(values[2]) ? values[2] : number, Number.isFinite(values[3]) ? values[3] : number);
    else if (uniform.type !== "sampler2D" && uniform.type !== "mat4") destination.value = uniform.type === "int" || uniform.type === "bool" ? Math.round(number) : number;
  }

  private executeWpeShader(pass: RenderPassIR, target: THREE.WebGLRenderTarget, inputChain: ChainState | undefined): WpeExecutionResult {
    const program = this.wpeProgramByPass.get(pass.id);
    const bindings: WpeExecutionResult["bindings"] = { samplers: {}, uniforms: {} };
    if (!program) return { error: this.wpeProgramErrors.get(pass.id) ?? "shader-program-unavailable", bindings };
    const samplerTextures = new Map<number, THREE.Texture>();
    for (const uniform of program.uniforms) {
      const slot = /^g_Texture(\d+)$/.exec(uniform.name);
      if (!slot) continue;
      const index = Number(slot[1]);
      const texture = this.textureForWpeSampler(pass, index, inputChain);
      if (!texture) {
        // A sampler guarded by an off combo is intentionally not required.
        if (uniform.combo && !this.wpeComboEnabled(pass, uniform.combo)) continue;
        return { error: `sampler-missing:${uniform.name}`, bindings };
      }
      samplerTextures.set(index, texture);
      bindings.samplers[uniform.name] = this.textureInfo(texture);
      const destination = program.material.uniforms[uniform.name];
      if (destination) destination.value = texture;
    }
    for (const uniform of program.uniforms) {
      const destination = program.material.uniforms[uniform.name];
      if (!destination || uniform.type === "sampler2D") continue;
      const resolution = /^g_Texture(\d+)Resolution$/.exec(uniform.name);
      if (resolution) {
        const texture = samplerTextures.get(Number(resolution[1]));
        const image = texture?.image as { width?: number; height?: number } | undefined;
        const width = image?.width ?? texture?.width ?? 1;
        const height = image?.height ?? texture?.height ?? 1;
        destination.value = new THREE.Vector4(width, height, 1 / Math.max(1, width), 1 / Math.max(1, height));
        bindings.uniforms[uniform.name] = [width, height, 1 / Math.max(1, width), 1 / Math.max(1, height)];
        continue;
      }
      if (uniform.name === "g_ModelViewProjectionMatrix") {
        destination.value = new THREE.Matrix4();
        bindings.uniforms[uniform.name] = "identity";
        continue;
      }
      if (uniform.name === "g_Time") {
        destination.value = 0;
        bindings.uniforms[uniform.name] = 0;
        continue;
      }
      const constantName = uniform.property ?? uniform.name;
      const raw = pass.constants[constantName];
      const value = raw === undefined ? uniform.defaultValue : this.evaluateConstant<unknown>(raw, uniform.defaultValue);
      this.setWpeUniform(uniform, destination, value);
      bindings.uniforms[uniform.name] = value;
    }
    this.drawFullscreen(program.material, target, pass.clear);
    // Shader compilation/link errors surface as INVALID_OPERATION on the
    // guarded draw in WebGL.  Turn that into a pass-local failure rather than
    // silently accepting a cleared (usually black) target as a valid result.
    const error = this.host.renderer.getContext().getError();
    return error === 0 ? { bindings } : { error: `webgl-error:0x${error.toString(16)}`, bindings };
  }

  private executePass(pass: RenderPassIR, inputs: (Handle | undefined)[], output: Handle | undefined) {
    if (!GRAPH_BACKEND_PASS_KINDS.has(pass.kind)) {
      this.skippedKinds.add(pass.kind);
      return;
    }
    if (!output || output.kind !== "target") return;
    const target = output.target;
    this.targetsByResource.set(pass.output ?? "", target);
    if (this.resourceKindById.get(pass.output ?? "") === "scene-output") this.lastSceneTarget = target;
    const inputResourceId = pass.inputs[0];
    const inputChain = this.resolveChain(inputResourceId);
    const record = (extra: Record<string, unknown>) => this.debugStates.push({
      passId: pass.id,
      kind: pass.kind,
      output: pass.output,
      ...extra,
    });
    switch (pass.kind) {
      case "base-texture": {
        const texture = handleTexture(inputs[0]);
        if (!texture || !pass.output) {
          record({ error: "texture-missing", inputTexture: this.textureInfo(handleTexture(inputs[0])) });
          return;
        }
        this.chainByResource.set(pass.output, { texture, color: [1, 1, 1], alpha: 1 });
        record({ chainTexture: this.textureInfo(texture) });
        return;
      }
      case "copy": {
        // A node-local copy only advances the static layer chain, so it can
        // safely remain an alias. Effect command copies, however, are real
        // GPU operations: they may downsample into a named FBO, write a
        // ping-pong version, or materialise the final effect result. Aliasing
        // those leaves their render target empty while downstream passes
        // merely appear to have the right resource topology.
        const isCommandCopy = pass.executionMode === "command";
        if (inputChain && pass.output && !isCommandCopy) {
          this.chainByResource.set(pass.output, inputChain);
          record({ alias: inputResourceId, chainTexture: this.textureInfo(inputChain.texture) });
          return;
        }
        if (isCommandCopy && pass.output) {
          const texture = inputChain?.texture ?? handleTexture(inputs[0]);
          if (!texture) {
            record({ error: "copy-input-missing", inputResource: inputResourceId });
            return;
          }
          this.blitMaterial.uniforms.uMap.value = texture;
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, target, pass.clear);
          this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
          record({ copiedFrom: inputResourceId, drewTarget: true, inputTexture: this.textureInfo(texture) });
          return;
        }
        // Clear-only passes (e.g. scene:clear) have no chain input at all.
        const renderer = this.host.renderer;
        renderer.setRenderTarget(target);
        if (Array.isArray(pass.clear)) {
          const [r, g, b, a] = pass.clear as [number, number, number, number];
          renderer.setClearColor(new THREE.Color(r, g, b), a);
        }
        renderer.clear(true, false, false);
        if (pass.output) {
          const texture = handleTexture(inputs[0]);
          if (texture) this.chainByResource.set(pass.output, { texture, color: [1, 1, 1], alpha: 1 });
        }
        return;
      }
      case "tint": {
        if (!inputChain || !pass.output) {
          record({ error: "chain-missing" });
          return;
        }
        const color = this.evaluateConstant<[number, number, number]>(pass.constants.color, [1, 1, 1]);
        this.chainByResource.set(pass.output, {
          texture: inputChain.texture,
          color: [inputChain.color[0] * color[0], inputChain.color[1] * color[1], inputChain.color[2] * color[2]],
          alpha: inputChain.alpha,
        });
        record({ color, chainTexture: this.textureInfo(inputChain.texture) });
        return;
      }
      case "opacity": {
        if (!inputChain || !pass.output) {
          record({ error: "chain-missing" });
          return;
        }
        const opacity = this.evaluateConstant<number>(pass.constants.opacity, 1);
        this.chainByResource.set(pass.output, {
          texture: inputChain.texture,
          color: inputChain.color,
          alpha: inputChain.alpha * opacity,
        });
        record({ opacity, chainTexture: this.textureInfo(inputChain.texture) });
        return;
      }
      case "solid-color": {
        const color = this.evaluateConstant<[number, number, number, number]>(pass.constants.color, [1, 1, 1, 1]);
        (this.solidMaterial.uniforms.uColor.value as THREE.Vector4).set(color[0], color[1], color[2], color[3]);
        this.drawFullscreen(this.solidMaterial, target, pass.clear);
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        return;
      }
      case "scene-capture": {
        // Project capture snapshots the current scene accumulator into the
        // node-local base image; downstream effect passes (LUT, local
        // contrast, …) then operate on the full composition. Region captures
        // need the authored quad-to-UV mapping and stay isolated for now.
        const captureKind = pass.constants.capture;
        const isFullscreen = pass.combos && !Array.isArray(pass.combos) && combosEnabled(pass.combos.FULLSCREEN);
        if (captureKind !== "project" && !isFullscreen) {
          record({ error: "region-capture-unimplemented", capture: captureKind });
          this.skippedKinds.add("scene-capture-region");
          return;
        }
        const sceneChain = this.resolveChain(pass.inputs[0]);
        const sceneTexture = sceneChain?.texture ?? (pass.inputs[0] ? this.targetsByResource.get(pass.inputs[0])?.texture : undefined);
        if (!sceneTexture) {
          record({ error: "capture-input-missing", inputResource: pass.inputs[0] });
          return;
        }
        this.blitMaterial.uniforms.uMap.value = sceneTexture;
        (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
        (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
        this.drawFullscreen(this.blitMaterial, target, pass.clear);
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        record({ capture: captureKind, inputTexture: this.textureInfo(sceneTexture) });
        return;
      }
      case "lut-color-grade": {
        if (!inputChain || !pass.output) {
          record({ error: "chain-missing" });
          return;
        }
        const lutSampler = pass.samplers.find((sampler) => /\[(?:1)\]$/.test(sampler.name)) ?? pass.samplers[0];
        const lutTexture = lutSampler ? this.samplerTextures.get(lutSampler.textureId.toLowerCase()) : undefined;
        if (!lutTexture) {
          record({ error: "lut-texture-missing", sampler: lutSampler?.textureId });
          return;
        }
        const combos = Array.isArray(pass.combos) ? {} : pass.combos;
        const quadSize = Number(combos.QUAD_SIZE ?? 64) || 64;
        this.lutMaterial.uniforms.uMap.value = inputChain.texture;
        this.lutMaterial.uniforms.uLut.value = lutTexture;
        this.lutMaterial.uniforms.uMultiply.value = this.evaluateConstant<number>(pass.constants.multiply1, 1);
        this.lutMaterial.uniforms.uTranslucentCompensation.value = this.evaluateConstant<number>(pass.constants.tc, 0);
        this.lutMaterial.uniforms.uQuadSize.value = quadSize;
        this.drawFullscreen(this.lutMaterial, target, pass.clear);
        this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        record({ quadSize, lutTexture: this.textureInfo(lutTexture), inputTexture: this.textureInfo(inputChain.texture) });
        return;
      }
      case "wpe-shader": {
        if (!pass.output) {
          record({ error: "shader-output-missing" });
          return;
        }
        const result = this.executeWpeShader(pass, target, inputChain);
        if (result.error) {
          this.skippedKinds.add("wpe-shader");
          record({ error: result.error, shaderPaths: pass.sourceShaderPaths, wpeBindings: result.bindings });
          return;
        }
        this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        record({ drewTarget: true, shaderPaths: pass.sourceShaderPaths, inputTexture: this.textureInfo(inputChain?.texture), wpeBindings: result.bindings });
        return;
      }
      case "final-composite": {
        // Accumulator semantics: preserve the previous scene:color, then draw
        // the layer on top with the authored node transform. The scene input
        // is always blitted and the output chain always established, so one
        // failing layer cannot take down the rest of the composition.
        const sceneChain = this.resolveChain(pass.inputs[1]);
        const sceneTexture = sceneChain?.texture ?? (pass.inputs[1] ? this.targetsByResource.get(pass.inputs[1])?.texture : undefined);
        if (sceneTexture) {
          this.blitMaterial.uniforms.uMap.value = sceneTexture;
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, target, false);
        } else {
          this.host.renderer.setRenderTarget(target);
          this.host.renderer.clear(true, false, false);
        }
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        const layerChain = this.resolveChain(inputResourceId);
        const sourceMesh = pass.nodeId ? this.host.nodeMesh(pass.nodeId) : undefined;
        if (!layerChain || !sourceMesh) {
          record({ error: !layerChain ? "layer-chain-missing" : "mesh-missing", meshFound: Boolean(sourceMesh), inputResource: inputResourceId });
          return;
        }
        // Layers the runtime hides stay hidden in the graph backend as well.
        // Judge by the root chain (authored/scripted visibility), not the
        // mesh's own flag: scene-composite meshes rest at visible=false while
        // legacy still draws them through the composition path.
        let visible = true;
        for (let parent = sourceMesh.parent; visible && parent; parent = parent.parent) visible = parent.visible;
        if (!visible) {
          record({ skipped: "layer-hidden" });
          return;
        }
        let mesh = this.layerMeshes.get(pass.nodeId!);
        if (!mesh || mesh.geometry !== sourceMesh.geometry) {
          mesh = new THREE.Mesh(sourceMesh.geometry, this.layerMaterial);
          // Copy the authored world matrix verbatim: with both auto-updates
          // disabled the renderer cannot clobber it with an identity recompute.
          mesh.matrixAutoUpdate = false;
          mesh.matrixWorldAutoUpdate = false;
          this.layerMeshes.set(pass.nodeId!, mesh);
          this.layerScene.add(mesh);
        }
        for (const other of this.layerMeshes.values()) other.visible = other === mesh;
        mesh.matrix.copy(sourceMesh.matrixWorld);
        mesh.matrixWorld.copy(sourceMesh.matrixWorld);
        this.layerMaterial.map = layerChain.texture;
        // Composite-time tint/opacity: prefer the mesh material's per-frame
        // evaluated values (covers script/timeline/user bindings uniformly);
        // the alias-chain factors are the fallback for non-basic materials.
        const sourceMaterial = sourceMesh.material as THREE.MeshBasicMaterial | undefined;
        if (sourceMaterial && (sourceMaterial as THREE.MeshBasicMaterial).isMeshBasicMaterial) {
          this.layerMaterial.color.copy(sourceMaterial.color);
          this.layerMaterial.opacity = sourceMaterial.opacity;
        } else {
          this.layerMaterial.color.setRGB(layerChain.color[0], layerChain.color[1], layerChain.color[2]);
          this.layerMaterial.opacity = layerChain.alpha;
        }
        // Mirrors configureBlendMode in sceneRuntime: additive uses additive
        // factors, everything else uses standard source-over.
        this.layerMaterial.blending = pass.blend === "additive" ? THREE.AdditiveBlending : THREE.NormalBlending;
        const previousAutoClear = this.host.renderer.autoClear;
        this.host.renderer.autoClear = false;
        this.host.renderer.setRenderTarget(target);
        this.host.renderer.render(this.layerScene, this.designCamera);
        this.host.renderer.autoClear = previousAutoClear;
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        record({
          chainTexture: this.textureInfo(layerChain.texture),
          sceneTexture: this.textureInfo(sceneTexture),
          meshFound: true,
          drewLayer: true,
          matrixElements: [...sourceMesh.matrixWorld.elements].map((value) => Math.round(value * 1000) / 1000),
          color: layerChain.color,
          alpha: layerChain.alpha,
        });
        return;
      }
    }
  }

  /** Executes the graph into the shared final composite target. */
  renderFrame(finalCompositeTarget: THREE.WebGLRenderTarget) {
    if (!this.executor) return;
    this.targetsByResource.clear();
    this.chainByResource.clear();
    this.lastSceneTarget = undefined;
    this.debugStates = [];
    this.host.updateTransforms();
    this.lastEvents = this.executor.executeResources(this.adapter, { userPropertyValues: this.host.userPropertyValues() });
    // Present the last scene:color that was actually written; a trailing
    // final-composite that did not execute must not blank the frame.
    const sceneTarget = this.lastSceneTarget ?? (this.finalSceneResourceId ? this.targetsByResource.get(this.finalSceneResourceId) : undefined);
    this.debugStates.push({ passId: "<present>", sceneTarget: this.textureInfo(sceneTarget?.texture) });
    if (sceneTarget) {
      // The scene accumulator is design-sized; the runtime camera fits the
      // design into the viewport with cover semantics (see resize()). Apply
      // the same crop here so the graph backend matches legacy framing.
      const [designWidth, designHeight] = this.host.designSize();
      const viewportAspect = finalCompositeTarget.width / Math.max(1, finalCompositeTarget.height);
      const designAspect = designWidth / Math.max(1, designHeight);
      let viewWidth = designWidth;
      let viewHeight = designHeight;
      if (viewportAspect > designAspect) viewHeight = designWidth / viewportAspect;
      else viewWidth = designHeight * viewportAspect;
      this.blitMaterial.uniforms.uMap.value = sceneTarget.texture;
      (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(viewWidth / designWidth, viewHeight / designHeight);
      (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(
        (designWidth - viewWidth) / 2 / designWidth,
        (designHeight - viewHeight) / 2 / designHeight,
      );
      this.drawFullscreen(this.blitMaterial, finalCompositeTarget, false);
    }
    this.host.renderer.setRenderTarget(null);
    // Center-pixel sanity readback: a black frame is visible in the report
    // without opening the PNG.
    const probe = new Uint8Array(4);
    this.host.renderer.readRenderTargetPixels(
      finalCompositeTarget,
      Math.floor(finalCompositeTarget.width / 2),
      Math.floor(finalCompositeTarget.height / 2),
      1, 1, probe,
    );
    this.debugStates.push({ passId: "<present-probe>", centerPixel: [...probe] });
    this.host.renderer.setRenderTarget(null);
  }

  /** Per-pass target pixels for desktop acceptance debugging. */
  readDebugTargets(): { resourceId: string; target: THREE.WebGLRenderTarget; pixels: Uint8Array }[] {
    const results: { resourceId: string; target: THREE.WebGLRenderTarget; pixels: Uint8Array }[] = [];
    for (const [resourceId, target] of this.targetsByResource) {
      const pixels = new Uint8Array(target.width * target.height * 4);
      this.host.renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
      results.push({ resourceId, target, pixels });
    }
    return results;
  }

  dispose() {
    this.layerMaterial.dispose();
    this.blitMaterial.dispose();
    this.solidMaterial.dispose();
    this.quad.dispose();
  }
}
