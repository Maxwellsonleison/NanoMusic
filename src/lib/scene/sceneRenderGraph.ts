import type { SceneEffectDependency, SceneEffectInstanceDependency, SceneManifest, SceneMaterialDependency } from "../visualLibrary";
import { evaluateProperty, materialConstantRuntimeProperty, wallpaperLayerPaintOrder } from "./sceneIr.ts";
import type { BuiltinEffectIR, ImageNodeIR, ModelNodeIR, ParticleNodeIR, RuntimeProperty, SceneCompositeNodeIR, SceneDiagnostic, SceneIR, SolidLayerNodeIR, UnsupportedNodeIR } from "./sceneIr";
import { isSupportedSceneImageBlendMode } from "./sceneImageBlend.ts";
import { requiresSceneColorConversion, sceneColorConversionConstants, wpeDisplayColorToLinear } from "./sceneColorBoundary.ts";
import { wpeAutosizeUvWindow } from "./sceneTextureUv.ts";
import { bindSceneMediaSamplers, normalizeMediaThumbnailAnimation } from "./sceneMediaTextures.ts";
import type { SceneMediaTexture, SceneTextureReference } from "./sceneMediaTextures.ts";
import { pairCanonicalBaseTargets, pairCanonicalCaptureTargets } from "./sceneCaptureTargets.ts";
import { scheduleIndependentBases } from "./sceneBaseSchedule.ts";

export type RenderColorSpace = "srgb" | "linear" | "data";
export type RenderResourceIR = {
  id: string;
  mediaKind?: "video";
  historyInitial?: "transparent" | "effect-input";
  kind: "external-texture" | "external-light" | "target" | "temporary" | "scene-output";
  /** Authored framebuffer/special resource name before SSA versioning. */
  logicalName?: string;
  version?: number;
  width: number;
  height: number;
  format?: string;
  scale?: number;
  colorSpace: RenderColorSpace;
  alphaMode: string;
  clearPolicy?: "explicit" | "preserve" | "not-applicable";
  /**
   * Stable node/effect-local framebuffer identity retained across frames.
   * Declared read-before-write feedback and `unique` targets retain history.
   * Each SSA write is distinct from the immutable previous-frame resource.
   */
  persistenceKey?: string;
  producerPassId?: string;
  allocation?: { slot: number; firstUse: number; lastUse: number; pingPongWith?: string };
};
/** Scene outputs follow the viewport, while layer/effect buffers retain their
 * authored dimensions. The slot's first allocation serves every later use. */
export function canShareRenderTarget(a: RenderResourceIR, b: RenderResourceIR) {
  return (a.kind === "scene-output") === (b.kind === "scene-output")
    && a.width === b.width && a.height === b.height && a.format === b.format
    && a.colorSpace === b.colorSpace && a.alphaMode === b.alphaMode;
}

export type RenderSamplerIR = {
  clampUv?: boolean;
  name: string;
  textureId: string;
  systemTexture?: SceneMediaTexture;
  /**
   * Optional graph-owned source for a sampler whose authored path is virtual
   * (for example `_rt_imageLayerComposite_<node>_a.tex`).  File-backed
   * samplers intentionally leave this unset and are loaded from the cache.
   */
  resourceId?: string;
  colorSpace: RenderColorSpace;
  alphaMode: string;
  /** Wallpaper Engine g_TextureNResolution.zw / .xy. */
  uvScale?: [number, number];
};
export type RenderPassKind = "model-layer" | "base-texture" | "video-texture" | "puppet-raster" | "solid-color" | "scene-capture" | "particle-sprite" | "particle-refract" | "copy" | "tint" | "opacity" | "opacity-effect" | "lut-color-grade" | "procedural-worley" | "scroll" | "shake" | "pulse" | "spin" | "fisheye" | "iris" | "uv-displacement" | "water-ripple" | "multi-stage-wave" | "water-flow" | "perspective" | "refraction" | "effect-compose" | "blur-precise" | "swing" | "god-rays" | "color-blend" | "final-composite" | "wpe-shader" | "color-convert" | "unsupported";
export type RenderPassIR = {
  id: string;
  nodeId?: string;
  kind: RenderPassKind;
  inputs: string[];
  output?: string;
  samplers: RenderSamplerIR[];
  combos: Record<string, unknown> | string[];
  constants: Record<string, unknown>;
  /**
   * Effect override scripts compiled as RuntimeProperty values.  The paths
   * deliberately match SceneScriptInventory so the existing bounded VM owns
   * their execution and acceptance can prove their source provenance.
   */
  constantBindingPaths?: Record<string, readonly string[]>;
  /** Data-only trace of serialized Effect override values; shader source is
   * intentionally not duplicated into capture reports. */
  constantScriptSources?: Record<string, { serializedValue: unknown; scriptProperties: Record<string, unknown> }>;
  blend: string;
  clear: unknown;
  target?: string;
  input?: string;
  feedback?: "ping-pong";
  /**
   * Named source used by a terminal WPE material draw. Final-composite may
   * carry other liveness-only inputs, so this must never be inferred from an
   * input position.
   */
  terminalLayerInput?: string;
  /**
   * Immutable Puppet base atlas retained through final composition. The graph
   * backend may draw this atlas with the animated MDL mesh when image-domain
   * effects have not been materialized on the Puppet yet. Keeping it in
   * `inputs` makes its lifetime visible to resource-slot allocation.
   */
  baseLayerInput?: string;
  sourceMaterialPath?: string;
  sourceEffectPath?: string;
  effectInstanceIndex?: number;
  effectPassIndex?: number;
  command?: string;
  compose?: boolean;
  binds?: { index: number; name: string; resourceId?: string }[];
  /** `previous` is the immutable image entering this authored Effect. */
  originalEffectInput?: string;
  geometry?: "layer" | "effect-quad";
  /** Draw directly over the previous SceneColor with source-over blending. */
  directSceneOverlay?: boolean;
  directImageMaterial?: boolean;
  executionMode?: "executor" | "command" | "isolated";
  /** Mac logical copy/tint/opacity: preserve the source allocation through
   * every downstream consumer instead of materializing identity pixel copies. */
  physicalAlias?: boolean;
  /** Original Wallpaper Engine material shader identifier, retained verbatim. */
  sourceShader?: string;
  /** Package shader files for the generic WebGL2 executor, retained by stage. */
  sourceShaderPaths?: { vertex: string; fragment: string };
  /** Painted masks in this domain address the top-down, unassembled MDL sheet. */
  inputDomain?: "puppet-atlas";
  /** Immutable lower-layer SceneColor for the engine FullFrameBuffer sampler ABI. */
  sceneColorInput?: string;
  /** Wallpaper Engine image-level BLENDMODE combo, when present. */
  colorBlendMode?: number;
  emissiveBase?: ImageNodeIR["emissiveBase"];
  colorSpace: RenderColorSpace;
  alphaMode: string;
  supported: boolean;
  /**
   * A failed base/composite pass hides the whole image node. A failed
   * post-material pass may instead be isolated while a separately verified
   * Puppet base mesh remains visible. Keeping this on the pass (rather than
   * on an asset or effect name) preserves the capability boundary.
   */
  blocksNode?: boolean;
  bypassed?: boolean;
  /**
   * Runtime visibility condition (user property / script default). When it
   * evaluates false the pass is skipped; a pass with `fallbackInput` instead
   * aliases its `output` to that resource, so downstream consumers read the
   * bypass input without a draw. Only statically-false effects are removed
   * from the graph; gated effects keep their complete pass program.
   */
  visibility?: RuntimeProperty<boolean>;
  fallbackInput?: string;
  diagnosticIds: string[];
};
export type VisualImpactCoverage = {
  visibleImageNodes: number;
  graphVisibleNodes: number;
  visibleNodeCoverage: number;
  estimatedVisibleArea: number;
  graphArea: number;
  estimatedAreaCoverage: number;
  isolatedPrimaryLayers: number;
  bypassedOptionalEffects: number;
};
export type RenderGraphIR = {
  schemaVersion: 2;
  resources: RenderResourceIR[];
  passes: RenderPassIR[];
  diagnostics: SceneDiagnostic[];
  coverage: VisualImpactCoverage;
};

const colorSpace = (value: string | undefined, layout?: string): RenderColorSpace => {
  if (layout === "r" || layout === "rg") return "data";
  return value?.toLowerCase() === "linear" ? "linear" : "srgb";
};
/**
 * Three allocates sRGB images as sRGB GPU textures, whose sampler result is
 * already linear. All graph-owned RGBA FBOs are likewise linear working
 * targets. `srgb` remains useful on RenderSamplerIR as the authored storage
 * declaration, but it must not leak into a sampled RenderResourceIR.
 */
const sceneWorkingColorSpace = (storage: RenderColorSpace): RenderColorSpace => storage === "data" ? "data" : "linear";

/**
 * Materialize every declared colour/alpha edge, including file-backed
 * external textures. Keeping this as a pure compiler step makes it possible
 * to test that an external image is never granted a hidden Three.js exception.
 */
export function insertSceneColorConversions(
  resources: Map<string, RenderResourceIR>,
  passes: RenderPassIR[],
  addResource: (resource: RenderResourceIR) => void,
): RenderPassIR[] {
  const withConverts: RenderPassIR[] = [];
  for (const pass of passes) {
    if (pass.supported && pass.kind !== "color-convert") {
      for (let inputIndex = 0; inputIndex < pass.inputs.length; inputIndex += 1) {
        const inputId = pass.inputs[inputIndex];
        const input = resources.get(inputId);
        if (!input || !requiresSceneColorConversion(input, pass)) continue;
        const output = `${inputId}:convert:${pass.id}`;
        const conversionPassId = `pass:convert:${pass.id}:${inputIndex}`;
        if (!resources.has(output)) addResource({
          id: output, kind: "temporary", width: input.width, height: input.height,
          colorSpace: pass.colorSpace, alphaMode: pass.alphaMode, clearPolicy: "not-applicable",
          producerPassId: conversionPassId,
        });
        withConverts.push({
          id: conversionPassId, nodeId: pass.nodeId, kind: "color-convert",
          inputs: [inputId], output, samplers: [], combos: [],
          constants: sceneColorConversionConstants(input, pass),
          blend: "disabled", clear: false, colorSpace: pass.colorSpace, alphaMode: pass.alphaMode,
          supported: true, diagnosticIds: [],
        });
        pass.inputs[inputIndex] = output;
        // These named inputs are consumed by backend material paths after
        // slot allocation.  Keep them pointing at the materialized edge,
        // rather than at the pre-conversion resource that is no longer a
        // declared live input of the pass.  Otherwise a final Puppet draw can
        // accidentally fall back to a recycled target exactly when a colour
        // conversion is introduced on its base or terminal image source.
        if (pass.terminalLayerInput === inputId) pass.terminalLayerInput = output;
        if (pass.baseLayerInput === inputId) pass.baseLayerInput = output;
        // Generic WPE samplers and named Effect binds resolve their texture
        // through these fields rather than through positional `inputs`.  They
        // must follow the same materialized edge; retaining the old resource
        // both bypasses the conversion and lets its allocation be recycled
        // before the shader samples it.
        for (const sampler of pass.samplers) if (sampler.resourceId === inputId) sampler.resourceId = output;
        for (const bind of pass.binds ?? []) if (bind.resourceId === inputId) bind.resourceId = output;
      }
    }
    withConverts.push(pass);
  }
  return withConverts;
}
const textureUvScale = (texture: NonNullable<SceneManifest["assets"]>[number]["texture"]): [number, number] | undefined => {
  if (!texture) return undefined;
  const physicalWidth = texture.storageWidth || texture.width;
  const physicalHeight = texture.storageHeight || texture.height;
  if (physicalWidth <= 0 || physicalHeight <= 0) return undefined;
  return [texture.width / physicalWidth, texture.height / physicalHeight];
};
const nodeBaseTextureUvScale = (
  node: ImageNodeIR,
  texture: NonNullable<SceneManifest["assets"]>[number]["texture"],
): [number, number] | undefined => {
  if (!texture) return undefined;
  return wpeAutosizeUvWindow(
    node.size,
    [texture.width, texture.height],
    [texture.storageWidth || texture.width, texture.storageHeight || texture.height],
    node.modelAutosize === true,
  ).scale;
};
const resourceId = (nodeId: string, stage: string) => `node:${nodeId}:${stage}`;

const comboRecord = (value: Record<string, unknown> | string[] | undefined) => Array.isArray(value)
  ? Object.fromEntries(value.map((key) => [key, true]))
  : value ?? {};

const scalarScale = (value: unknown) => {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 1;
};

/** Authored fit bounds the longest axis while retaining the layer aspect. */
export function effectFramebufferDimensions(width: number, height: number, scale: number, fit?: unknown): [number, number] {
  const bound = typeof fit === "number" || typeof fit === "string" ? Number(fit) : NaN;
  const fitted = Number.isFinite(bound) && bound > 0;
  const ratio = fitted ? bound / Math.max(1, width, height) : 1 / scale;
  const round = fitted ? Math.round : Math.ceil;
  return [Math.max(1, round(width * ratio)), Math.max(1, round(height * ratio))];
}

const visibilityIsOff = (value: unknown) => value === false
  || (typeof value === "number" && value === 0)
  || (typeof value === "object" && value !== null && "value" in value && (value as { value?: unknown }).value === false);

/**
 * Wallpaper Engine gates effect visibility at runtime (user property or
 * script). Only a statically-false value removes the effect from the graph;
 * a gated effect keeps its complete pass program so toggling the property
 * never strands the topology. Each pass carries the condition and a trailing
 * select pass chooses between the chain output and the original effect input.
 */
function effectVisibility(value: unknown): RuntimeProperty<boolean> | "off" | undefined {
  if (value === false || (typeof value === "number" && value === 0)) return "off";
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as { user?: unknown; value?: unknown; script?: unknown };
  if (typeof record.user === "string" && record.user !== "") {
    return { kind: "user-property", propertyName: record.user, defaultValue: record.value !== false };
  }
  if (typeof record.script === "string" && record.script.trim() !== "") {
    return { kind: "script", defaultValue: record.value !== false };
  }
  return record.value === false ? "off" : undefined;
}

/**
 * Material descriptors use both `g_Texture3` and `effect0:pass1[3]` for the
 * very same ABI slot.  Treating only the bracket spelling as indexed makes a
 * user/effect override append a second sampler instead of replacing the
 * authored one.  The renderer then binds whichever duplicate happens to be
 * found first, which is especially harmful for masks, normals and shimmer
 * maps.  Keep this normalization in the compiler so every backend receives a
 * single unambiguous sampler contract.
 */
export const samplerIndex = (slot: string, fallback: number) => {
  const match = /(?:g_Texture|\[)(\d+)\]?$/i.exec(slot.trim());
  return match ? Number(match[1]) : fallback;
};

function effectFor(instance: SceneEffectInstanceDependency, manifest: SceneManifest | undefined) {
  const normalized = instance.file.replaceAll("\\", "/").toLowerCase();
  return manifest?.dependencies.effects?.find((effect) => effect.path.replaceAll("\\", "/").toLowerCase() === normalized);
}

function materialByPath(path: string | undefined, manifest: SceneManifest | undefined) {
  if (!path) return undefined;
  const normalized = path.replaceAll("\\", "/").toLowerCase();
  return manifest?.dependencies.materials.find((material) => material.path.replaceAll("\\", "/").toLowerCase() === normalized);
}

/**
 * A custom or engine-owned effect is executable by the generic program path
 * only when its material declares both source stages. Engine-owned stages are
 * admitted solely when preparation resolved an exact, asset-root-confined
 * filename; an unresolved `external` declaration is still not executable.
 * This is a capability test on the material contract, never on an effect
 * name, Workshop id or directory.
 */
function packageShaderPaths(material: SceneMaterialDependency | undefined): { vertex: string; fragment: string } | undefined {
  const shaders = material?.shaders ?? [];
  const executable = (shader: SceneMaterialDependency["shaders"][number]) => shader.source === "package"
    || (shader.source === "external" && typeof shader.resolvedPath === "string" && shader.resolvedPath !== "");
  // Package stages are addressed relative to the extracted scene directory,
  // whereas external stages live under an approved Wallpaper Engine asset
  // root.  The latter must retain its resolved absolute filename through the
  // graph: merely using it as an admission check would make the executor try
  // to fetch a non-existent package-relative `shaders/...` path.
  const executablePath = (shader: SceneMaterialDependency["shaders"][number]) =>
    shader.source === "external" ? shader.resolvedPath : shader.path;
  const vertexShader = shaders.find((shader) => executable(shader) && /\.vert$/i.test(shader.path));
  const fragmentShader = shaders.find((shader) => executable(shader) && /\.frag$/i.test(shader.path));
  const vertex = vertexShader && executablePath(vertexShader);
  const fragment = fragmentShader && executablePath(fragmentShader);
  return vertex && fragment ? { vertex, fragment } : undefined;
}

function passOverride(instance: SceneEffectInstanceDependency, passIndex: number) {
  return instance.passes.find((pass) => pass.index === passIndex) ?? instance.passes[passIndex];
}

function overriddenSamplers(
  materialPass: NonNullable<SceneMaterialDependency["passes"]>[number],
  instance: SceneEffectInstanceDependency,
  passIndex: number,
  userPropertyValues: Readonly<Record<string, unknown>>,
  mediaTextures: boolean,
) {
  const samplers = new Map<number, SceneTextureReference>();
  materialPass.textures.forEach((texture, index) => samplers.set(samplerIndex(texture.slot, index), texture));
  const override = passOverride(instance, passIndex);
  for (const texture of override?.textures ?? []) {
    samplers.set(samplerIndex(texture.slot, samplers.size), texture);
  }
  for (const texture of override?.userTextures ?? []) {
    // Preparation serialises a user texture reference as
    // materials/<property-name>.tex. An empty scenetexture value means "use
    // the authored textures[] fallback" in Wallpaper Engine; treating the
    // property name as a real file instead replaces a valid sampler with a
    // guaranteed missing asset.
    const normalized = texture.path.replaceAll("\\", "/");
    const propertyName = /^materials\/(.+)\.tex$/i.exec(normalized)?.[1];
    const value = propertyName ? userPropertyValues[propertyName] : undefined;
    if (typeof value !== "string" || value.trim() === "") continue;
    let resolvedPath = value.trim().replaceAll("\\", "/").replace(/^\.\//, "");
    if (!resolvedPath.toLowerCase().startsWith("materials/")) resolvedPath = `materials/${resolvedPath}`;
    if (!/\.[a-z0-9]+$/i.test(resolvedPath)) resolvedPath += ".tex";
    samplers.set(samplerIndex(texture.slot, samplers.size), { ...texture, path: resolvedPath });
  }
  return bindSceneMediaSamplers(
    [...samplers.entries()].sort(([left], [right]) => left - right).map(([, texture]) => texture),
    [...(materialPass.userTextures ?? []), ...(override?.userTextures ?? [])], mediaTextures,
  );
}

function effectKind(effect: BuiltinEffectIR): RenderPassKind | undefined {
  if (effect.kind === "shake-local") return "shake";
  if (effect.kind === "multi-stage-wave") return "multi-stage-wave";
  if (effect.kind === "water-flow") return "water-flow";
  if (effect.kind === "perspective") return "perspective";
  if (effect.kind === "blur-precise") return "blur-precise";
  if (effect.kind === "swing") return "swing";
  if (effect.kind === "god-rays") return "god-rays";
  return undefined;
}

function materialFor(node: { id: string }, manifest: SceneManifest | undefined) {
  const dependency = manifest?.dependencies.nodes.find((candidate) => candidate.id === node.id);
  const path = dependency?.materials.find((candidate) => !candidate.toLowerCase().includes("effects/"));
  return path ? manifest?.dependencies.materials.find((candidate) => candidate.path.toLowerCase() === path.toLowerCase()) : undefined;
}

function isBuiltinPass(material: SceneManifest["dependencies"]["materials"][number]) {
  return material.shaders.every((shader) => shader.source === "builtin");
}

/**
 * The adapter allow-list is deliberately keyed by the preserved shader profile,
 * rather than a Workshop path, node name or arbitrary sampler layout.  A
 * profile reaches the executor only after its complete input contract has been
 * implemented and covered by a graph test.
 */
function passAdapterKind(shader: string | undefined): RenderPassKind | undefined {
  switch (shader?.replaceAll("\\", "/").toLowerCase()) {
    case "effects/waterwaves":
      return "uv-displacement";
    case "effects/waterflow":
      return "water-flow";
    case "effects/perspective":
      return "perspective";
    case "effects/refract":
      return "refraction";
    case "effects/scroll":
      return "scroll";
    case "effects/iris":
      return "iris";
    case "effects/waterripple":
      return "water-ripple";
    case "effects/opacity":
      return "opacity-effect";
    case "effects/pulse":
      return "pulse";
    case "effects/spin":
      return "spin";
    case "effects/fisheye":
      return "fisheye";
    default:
      return undefined;
  }
}

function lutAdapterKind(
  shader: string | undefined,
  combos: Record<string, unknown>,
  constants: Record<string, unknown>,
  samplers: RenderSamplerIR[],
  textureByPath: Map<string, NonNullable<SceneManifest["assets"]>[number]>,
): RenderPassKind | undefined {
  const profile = shader?.replaceAll("\\", "/").toLowerCase();
  // This is a compiled shader-interface profile, not an Effect/Workshop
  // dispatch.  Both built-in and package shaders qualify only when the exact
  // framebuffer + tiled-LUT contract is present.
  if (!profile?.endsWith("/effects/lut_loader")) return undefined;
  const quadSize = Number(combos.QUAD_SIZE ?? combos.quad_size);
  if (quadSize !== 16 && quadSize !== 64) return undefined;
  if (comboIsEnabled(combos.LUT_FLIP_Y) || comboIsEnabled(combos.BLENDMODE)) return undefined;
  const unknownCombos = Object.keys(combos).filter((name) => !["QUAD_SIZE", "CLAMP", "LUT_FLIP_Y", "BLENDMODE"].includes(name.toUpperCase()));
  if (unknownCombos.length > 0 || samplers.length !== 1) return undefined;
  if (!("multiply1" in constants) || !("tc" in constants)) return undefined;
  const texture = textureByPath.get(samplers[0]!.textureId.toLowerCase())?.texture;
  const expectedSide = quadSize === 64 ? 512 : 64;
  if (!texture || texture.width !== expectedSide || texture.height !== expectedSide || texture.channelLayout !== "rgba") return undefined;
  return "lut-color-grade";
}

function proceduralWorleyAdapterKind(
  shader: string | undefined,
  combos: Record<string, unknown>,
  constants: Record<string, unknown>,
  samplers: RenderSamplerIR[],
): RenderPassKind | undefined {
  const profile = shader?.replaceAll("\\", "/").toLowerCase();
  if (!profile?.endsWith("/effects/procedural_noise") || samplers.length !== 0) return undefined;
  const value = (name: string, fallback = 0) => Number(combos[name] ?? fallback);
  if (value("AA_CATEGORY") !== 0 || value("AB_TYPECOLOR") !== 3 || value("PERSPSWITCH") !== 1
    || value("WORLEYMIX") !== 1 || value("WRITEALPHA") !== 1 || value("LAYERED") !== 0
    || value("AC_COLORMODE") !== 0 || value("BLENDMODE") !== 0 || value("F_TRANSPARENCY") !== 0) return undefined;
  const unknownCombos = Object.keys(combos).filter((name) => ![
    "AA_CATEGORY", "AB_TYPECOLOR", "PERSPSWITCH", "WORLEYMIX", "WRITEALPHA", "LAYERED",
    "AC_COLORMODE", "BLENDMODE", "F_TRANSPARENCY", "AD_PERSPECTIVE", "TILE",
  ].includes(name.toUpperCase()));
  if (unknownCombos.length > 0 || value("AD_PERSPECTIVE", 1) !== 1 || value("TILE") !== 0) return undefined;
  const required = ["Color high", "Color low", "Depth fade", "Exponent", "Fractal influence", "Fractal scaling", "Fractals", "Gradient", "Magnitude", "Offset", "Opacity", "Scale", "Seed", "Thresholds", "Thresholds offset", "animationspeed", "point0", "point1", "point2", "point3", "scrollirection", "scrollspeed"];
  return required.every((name) => name in constants) ? "procedural-worley" : undefined;
}

const comboIsEnabled = (value: unknown) => value === true
  || (typeof value === "number" && value !== 0)
  || (typeof value === "string" && value !== "" && value !== "0" && value.toLowerCase() !== "false");

/**
 * Shader-profile adapters cover one exact permutation at a time. Retaining a
 * shader name is not enough to execute it: an active combo can add samplers,
 * change addressing, or alter output alpha. Unknown/unsupported permutations
 * therefore stay isolated even when the base profile has an adapter.
 */
function passAdapterSupportsCombos(kind: RenderPassKind | undefined, combos: Record<string, unknown>) {
  if (!kind) return false;
  const active = Object.entries(combos)
    .filter(([, value]) => comboIsEnabled(value))
    .map(([name]) => name.toUpperCase());
  if (kind === "refraction") return active.length === 0;
  if (kind === "perspective") return active.length === 0;
  if (kind === "scroll") return active.length === 0;
  if (kind === "iris") return active.length === 0;
  if (kind === "water-ripple") return active.length === 0;
  if (kind === "opacity-effect") return active.every((name) => name === "MASK");
  if (kind === "pulse") return active.every((name) => name === "AUDIOPROCESSING" || name === "BLENDMODE" || name === "MASK" || name === "PULSECOLOR");
  if (kind === "spin") return active.every((name) => name === "ELLIPTICAL" || name === "REPEAT");
  if (kind === "fisheye") return active.every((name) => name === "BACKGROUND");
  return true;
}

/** A normal image whose shader writes coverage must blend the filtered
 * layer with the backdrop in display RGB. Limit this to known flat materials.
 * Puppet atlases and explicit layer blend modes have separate compositors. */
function usesDisplayAlpha(pass: RenderPassIR) {
  if (!pass.supported || pass.executionMode !== "executor" || pass.geometry !== "effect-quad"
    || pass.colorSpace !== "linear" || !pass.sourceShaderPaths) return false;
  const shader = pass.sourceShader?.toLowerCase();
  if (pass.kind === "opacity-effect" && shader === "effects/opacity") return true;
  if (pass.kind !== "pulse" || shader !== "effects/pulse" || Array.isArray(pass.combos)) return false;
  return Number(pass.combos.PULSEALPHA ?? pass.combos.pulsealpha ?? 0) === 1;
}

function passAdapterSupportsInterface(kind: RenderPassKind | undefined, combos: Record<string, unknown>, constants: Record<string, unknown>, samplers: RenderSamplerIR[]) {
  if (!kind) return false;
  if (kind === "iris") {
    return samplers.length === 1
      && samplers[0]?.colorSpace === "data"
      && ["speed", "rough", "noiseamount", "scale", "phase"].every((name) => name in constants);
  }
  if (kind === "water-ripple") {
    return samplers.length === 2
      && samplers[0]?.colorSpace === "data"
      && ["animationspeed", "scale", "scrollspeed", "scrolldirection", "ratio", "ripplestrength"].every((name) => name in constants);
  }
  if (kind === "opacity-effect") {
    const masked = comboIsEnabled(combos.MASK ?? combos.mask);
    return samplers.length === (masked ? 1 : 0)
      && (!masked || samplers[0]?.colorSpace === "data")
      && "alpha" in constants;
  }
  if (kind === "pulse") {
    const audioMode = Number(combos.AUDIOPROCESSING ?? combos.audioprocessing ?? 0);
    const blendMode = Number(combos.BLENDMODE ?? combos.blendmode ?? 9);
    const pulseAlpha = Number(combos.PULSEALPHA ?? combos.pulsealpha ?? 0);
    const pulseColor = Number(combos.PULSECOLOR ?? combos.pulsecolor ?? 1);
    if (![0, 1, 2, 3].includes(audioMode) || blendMode !== 9 || pulseAlpha !== 0 || pulseColor !== 1) return false;
    const dataSamplers = samplers.filter((sampler) => sampler.colorSpace === "data");
    if (dataSamplers.length > 1) return false;
    if (audioMode === 0) {
      if (samplers.length < 1 || samplers.length > 2 || samplers[0]?.colorSpace === "data") return false;
      return ["amount", "bounds", "noiseamount", "noisespeed", "phase", "power", "speed", "tinthigh", "tintlow"].every((name) => name in constants);
    }
    if (samplers.length !== dataSamplers.length) return false;
    return ["audioamount", "audiobounds", "audioexponent", "frequencymax", "frequencymin", "tinthigh", "tintlow"].every((name) => name in constants);
  }
  if (kind === "spin") {
    return samplers.length === 0
      && ["speed", "center", "ratio", "angle", "phase", "size", "feather"].every((name) => name in constants);
  }
  if (kind === "fisheye") {
    return samplers.length === 0
      && ["size", "distortion", "center"].every((name) => name in constants);
  }
  return true;
}

const cutoutFields = ["start", "end", "opacity"].map(field => "ui_editor_properties_cutout_" + field);

/** undefined means disabled. A malformed active range cannot be sent to smoothstep. */
export function particleCutoutParameters(material: ParticleNodeIR["material"]): [number, number, number] | undefined | null {
  if (!material || !Object.entries(comboRecord(material.combos))
    .some(([name, value]) => name.toUpperCase() === "CUTOUT" && comboIsEnabled(value))) return undefined;
  const [lo, hi, opacity] = cutoutFields.map((key, i) => {
    const value = material.constants[key] ?? [0.1, 0.2, 1][i];
    return typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  });
  return lo >= 0 && lo < hi && hi <= 1 && opacity >= 0 && opacity <= 1 ? [lo, hi, opacity] : null;
}

function particleAdapterKind(
  node: ParticleNodeIR,
  textureByPath: ReadonlyMap<string, NonNullable<SceneManifest["assets"]>[number]>,
): Extract<RenderPassKind, "particle-sprite" | "particle-refract"> | undefined {
  const material = node.material;
  if (!material || material.shader?.replaceAll("\\", "/").toLowerCase() !== "genericparticle") return undefined;
  const combos = comboRecord(material.combos);
  const active = Object.entries(combos).filter(([, value]) => comboIsEnabled(value)).map(([name]) => name.toUpperCase());
  // The verified adapter implements the ordinary color sprite permutation.
  // REFRACT multiplies albedo by immutable SceneColor. The original engine
  // permits an absent normal map: that permutation samples without displacement.
  const allowedConstants = Object.keys(material.constants).every((name) => name === "ui_editor_properties_overbright"
    || name === "ui_editor_properties_refract_amount" || cutoutFields.includes(name));
  if (!allowedConstants) return undefined;
  if (active.length === 0 || (active.length === 1 && active[0] === "CUTOUT" && particleCutoutParameters(material))) {
    // genericparticle declares slot 1 only under REFRACT || LIGHTING.
    // Presets may retain that dormant normal map after both are disabled.
    if (material.textures.length > 1 && !(material.textures.length === 2
      && material.textures[0].slot === "pass0[0]" && material.textures[1].slot === "pass0[1]")) return undefined;
    if (material.textures.length === 0 && node.fallbackShape === "skip") return undefined;
    return "particle-sprite";
  }
  if (active.length !== 1 || active[0] !== "REFRACT" || material.textures.length < 1 || material.textures.length > 2) return undefined;
  const [colorAsset, normalAsset] = material.textures.map((texture) => textureByPath.get(texture.textureId.toLowerCase()));
  const colorTexture = colorAsset?.texture;
  const normalTexture = normalAsset?.texture;
  const colorDisplay = colorAsset?.debugPreviews?.some((path) => /(?:display\.png|embedded\.(?:png|jpe?g|gif))$/i.test(path));
  // Native common_fragment.h defines RG88 Texture0 as vec4(R, R, R, G).
  // An RG source is safe only when the decoder exported both independent
  // channels; a display PNG would turn its alpha into opaque black pixels.
  const colorRgChannels = colorTexture?.channelLayout === "rg"
    && colorAsset?.debugPreviews?.some((path) => /(?:^|[/\\])r\.png$/i.test(path))
    && colorAsset?.debugPreviews?.some((path) => /(?:^|[/\\])g\.png$/i.test(path));
  const colorSafe = colorTexture?.channelLayout === "r" || colorTexture?.channelLayout === "rgba"
    || (colorTexture?.channelLayout === "encoded" && colorDisplay)
    || colorRgChannels;
  if (material.textures.length === 1) return colorSafe ? "particle-refract" : undefined;
  const normalSafe = normalTexture?.channelLayout === "rgba"
    || (normalTexture?.channelLayout === "encoded" && normalAsset?.debugPreviews?.some((path) => /(?:display\.png|embedded\.(?:png|jpe?g))$/i.test(path)))
    || (normalTexture?.channelLayout === "rg"
      && normalAsset?.debugPreviews?.some((path) => /(?:^|[/\\])r\.png$/i.test(path))
      && normalAsset?.debugPreviews?.some((path) => /(?:^|[/\\])g\.png$/i.test(path)));
  return colorSafe && normalSafe ? "particle-refract" : undefined;
}

function isBuiltinEffectComposeBackground(path: string | undefined) {
  return path?.replaceAll("\\", "/").toLowerCase() === "materials/util/effectcomposebackground.json";
}

function identityProjectComposition(node: SceneIR["nodes"][number], designSize: readonly [number, number]) {
  const equals = (property: RuntimeProperty<unknown>, expected: unknown) => property.kind === "constant" && (Array.isArray(expected)
    ? Array.isArray(property.value) && property.value.length === expected.length && property.value.every((value, index) => value === expected[index])
    : property.value === expected);
  return node.kind === "scene-composite" && node.capture === "project" && node.copyBackground !== false
    && !node.parentId && node.effects.length === 0 && !node.colorBlendMode && node.blendMode !== "additive"
    && node.size[0] === designSize[0] && node.size[1] === designSize[1]
    && equals(node.position, [designSize[0]/2,designSize[1]/2,0]) && equals(node.scale,[1,1,1])
    && equals(node.rotation,[0,0,0]) && equals(node.color,[1,1,1]) && equals(node.opacity,1) && equals(node.brightness,1);
}

/** Compiles data only. The executor receives this graph and is the sole place that may issue draw calls. */
export function compileRenderGraph(scene: SceneIR, manifest?: SceneManifest, options: { mediaTextures?: boolean; hiddenCompositionProducers?: boolean; identityProjectCopies?: boolean; logicalLayerAliases?: boolean; deferIndependentBases?: boolean; captureTargetPairs?: boolean; baseTargetPairs?: boolean } = {}): RenderGraphIR {
  const resources = new Map<string, RenderResourceIR>();
  const passes: RenderPassIR[] = [];
  const diagnostics: SceneDiagnostic[] = [];
  const addResource = (resource: RenderResourceIR) => resources.set(resource.id, resource);
  const addPass = (pass: RenderPassIR) => {
    if (pass.sceneColorInput && !pass.inputs.includes(pass.sceneColorInput)) pass.inputs.push(pass.sceneColorInput);
    passes.push(pass);
    if (pass.output) {
      const resource = resources.get(pass.output);
      if (resource) resource.producerPassId = pass.id;
    }
  };
  // Lights are graph inputs rather than image layers. Registering them here
  // gives future genericimage/WPE/shadow consumers an SSA-stable resource id
  // without pretending that a light can be allocated as a colour target.
  for (const light of scene.lights) {
    addResource({
      id: `light:${light.id}`,
      kind: "external-light",
      width: 1,
      height: 1,
      colorSpace: "data",
      alphaMode: "opaque",
    });
  }
  const textureByPath = new Map((manifest?.assets ?? []).filter((asset) => asset.texture).map((asset) => [asset.path.toLowerCase(), asset]));
  // An image-layer composite may name either a raster-text CanvasTexture or a
  // normal image layer (for example a media-default cover).  Make every image
  // node addressable by its authored `_rt_imageLayerComposite_<id>_a` name;
  // unused declarations are inert, while a referenced one resolves through
  // the runtime node texture instead of being mistaken for a file texture or
  // for SceneColor.  Keep the historical `virtual-text` suffix so existing
  // text-buffer resource IDs remain stable.
  const virtualTextResources = new Map<string, string>();
  // A `composelayer` uses the identical authored _rt spelling, but it denotes
  // graph-owned capture until the layer's effect chain has been compiled.
  const virtualCompositeResources = new Map<string, string>();
  // Solid layers have no file-backed texture, but Wallpaper Engine still
  // exposes their generated layer image through the same authored name. Keep
  // that generated base as an explicit dependency so a later Blend effect can
  // sample it even when painter order would otherwise execute the consumer
  // first. Scene-composite resources stay separate because their SceneColor
  // capture can legitimately form a cycle and must be isolated instead.
  const virtualSolidResources = new Map<string, string>();
  for (const node of scene.nodes) {
    if (node.kind === "scene-composite") {
      if (node.directLightShaft) continue;
      const textureId = `materials/_rt_imageLayerComposite_${node.id}_a.tex`;
      virtualCompositeResources.set(textureId.toLowerCase(), resourceId(node.id, "base"));
      continue;
    }
    if (node.kind === "solid-layer") {
      const textureId = `materials/_rt_imageLayerComposite_${node.id}_a.tex`;
      virtualSolidResources.set(textureId.toLowerCase(), resourceId(node.id, "base"));
      continue;
    }
    if (node.kind !== "image") continue;
    const textureId = `materials/_rt_imageLayerComposite_${node.id}_a.tex`;
    const id = resourceId(node.id, "virtual-text");
    addResource({
      id,
      kind: "external-texture",
      logicalName: textureId,
      width: Math.max(1, Math.round(node.size[0])),
      height: Math.max(1, Math.round(node.size[1])),
      colorSpace: "linear",
      alphaMode: "straight",
      clearPolicy: "not-applicable",
    });
    virtualTextResources.set(textureId.toLowerCase(), id);
  }
  type GraphVisualNode = ModelNodeIR | ImageNodeIR | SolidLayerNodeIR | SceneCompositeNodeIR | ParticleNodeIR;
  // Particle child presets are expanded after the authored top-level list.  Do
  // not let that implementation detail change painter's order: a child keeps
  // the fractional zIndex assigned next to its parent and must composite at
  // that point, rather than above every authored layer.
  const drawable = scene.nodes.filter((node): node is GraphVisualNode =>
    node.kind === "model" || node.kind === "image" || node.kind === "solid-layer" || node.kind === "scene-composite" || node.kind === "particle");
  // A script or timeline can switch a layer on after graph compilation.
  // Retain its producer chain even if its serialized fallback starts off.
  // The runtime draw still checks effective visibility on every frame.
  const visibleIds = new Set(drawable.filter((node) => node.kind === "model"
    || node.visible.kind === "script" || node.visible.kind === "timeline"
    || evaluateProperty(node.visible, 0, scene.userPropertyValues)).map((node) => node.id));
  const requiredIds = new Set(visibleIds);
  // Hidden solid layers and Mac composition masks can be authored
  // render-to-texture producers. Visibility excludes their screen draw,
  // not a referenced texture output. Follow exact sampler edges
  // from active consumers; never make every invisible layer drawable.
  let addedProducer = true;
  while (addedProducer) {
    addedProducer = false;
    for (const node of drawable) {
      if (!requiredIds.has(node.id)) continue;
      const dependency = manifest?.dependencies.nodes.find((candidate) => candidate.id === node.id);
      const paths = dependency?.materials.flatMap((path) => materialByPath(path, manifest)?.textures.map((texture) => texture.path) ?? []) ?? [];
      for (const effect of dependency?.effects ?? []) for (const pass of effect.passes) paths.push(...pass.textures.map((texture) => texture.path));
      for (const path of paths) {
        const resource = virtualSolidResources.get(path.toLowerCase())
          ?? (options.hiddenCompositionProducers ? virtualCompositeResources.get(path.toLowerCase()) : undefined);
        const producer = drawable.find((candidate) => (candidate.kind === "solid-layer"
          || (options.hiddenCompositionProducers && candidate.kind === "scene-composite"))
          && resourceId(candidate.id, "base") === resource);
        if (!producer || requiredIds.has(producer.id)) continue;
        requiredIds.add(producer.id); addedProducer = true;
      }
    }
  }
  const dependencyOnlyIds = new Set([...requiredIds].filter((id) => !visibleIds.has(id)));
  for (const id of dependencyOnlyIds) {
    const map = drawable.find(node => node.id === id)?.kind === "scene-composite" ? virtualCompositeResources : virtualSolidResources;
    map.set(`materials/_rt_imageLayerComposite_${id}_a.tex`.toLowerCase(), resourceId(id, "layer-output"));
  }
  // Keep property-gated direct draws compiled when their initial preset is
  // off. Their SceneColor fallback aliases the previous layer at runtime.
  const visible = drawable.filter((node) => requiredIds.has(node.id)
    || (node.kind === "scene-composite" && node.directLightShaft && node.visible.kind !== "constant"))
    .sort(wallpaperLayerPaintOrder);
  let graphArea = 0;
  const bypassedOptionalEffects = 0;
  // A scene colour is an accumulator, not a single mutable render target.
  // Give every write a version so the dependency validator can distinguish a
  // legal framebuffer ping-pong from accidental same-texture feedback.
  let sceneColor = "scene:color:0";
  if (visible.length) {
    const linearClear = wpeDisplayColorToLinear([scene.clearColor[0], scene.clearColor[1], scene.clearColor[2]]);
    addResource({ id: sceneColor, kind: "scene-output", width: scene.designSize[0], height: scene.designSize[1], colorSpace: "linear", alphaMode: "straight" });
    addPass({
      id: "pass:scene:clear", kind: "copy", inputs: [], output: sceneColor,
      // SceneColor is an authored input, not an implicit transparent scratch
      // target.  In particular, genericimage2 translucent source pixels must
      // blend against `general.clearcolor` exactly as they do in the legacy
      // renderer; starting from black silently changes their apparent tint.
      samplers: [], combos: [], constants: {}, blend: "disabled", clear: [...linearClear, scene.clearColor[3]], target: sceneColor,
      colorSpace: "linear", alphaMode: "straight", supported: true, diagnosticIds: [],
    });
  }

  for (const [nodeIndex, node] of visible.entries()) {
    if (node.kind === "scene-composite" && node.directLightShaft) {
      const output = `scene:color:${nodeIndex + 1}`;
      const [width, height] = scene.designSize;
      const [x, y] = evaluateProperty(node.position, 0, scene.userPropertyValues);
      const [, , angle] = evaluateProperty(node.rotation, 0, scene.userPropertyValues);
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const constants = { ...node.directLightShaft.constants };
      // Native direct-quad UV is centered on its authored origin and uses
      // scene-height units on both axes. Express its homography control
      // points in full-frame UV so the fullscreen draw keeps that basis.
      node.directLightShaft.points.forEach(([u, v], index) => {
        const dx = u - 0.5;
        const dy = v - 0.5;
        constants[`point${index}`] = [
          (x + height * (cos * dx + sin * dy)) / width,
          1 - (y + height * (sin * dx - cos * dy)) / height,
        ];
      });
      addResource({ id: output, kind: "scene-output", width, height, colorSpace: "linear", alphaMode: "straight" });
      addPass({
        id: `pass:${node.id}:direct-light-shafts`, nodeId: node.id, kind: "wpe-shader",
        inputs: [sceneColor], output, samplers: [{ name: "g_Texture1", textureId: "materials/util/noise.tex", colorSpace: "data", alphaMode: "opaque" }],
        combos: { DIRECTDRAW: 1, RAYMODE: 1, BLENDMODE: 31 }, constants,
        sourceShader: "effects/lightshafts", sourceShaderPaths: node.directLightShaft.shaderPaths,
        blend: "normal", clear: false, geometry: "effect-quad", directSceneOverlay: true,
        visibility: node.visible, fallbackInput: sceneColor,
        executionMode: "executor", colorSpace: "linear", alphaMode: "straight", supported: true, diagnosticIds: [],
      });
      sceneColor = output;
      if (visibleIds.has(node.id)) graphArea += width * height;
      continue;
    }
    if (node.kind === "model") {
      const output = `scene:color:${nodeIndex + 1}`;
      const samplers = node.materials.flatMap(material => material.textures.map(texture => {
        const descriptor = textureByPath.get(texture.path.toLowerCase())?.texture;
        const virtual = virtualSolidResources.get(texture.path.toLowerCase()) ?? virtualCompositeResources.get(texture.path.toLowerCase()) ?? virtualTextResources.get(texture.path.toLowerCase());
        return { name: texture.slot, textureId: texture.path, ...(virtual ? { resourceId: virtual } : {}), colorSpace: colorSpace(descriptor?.colorSpace ?? "srgb"), alphaMode: descriptor?.alphaMode ?? "straight" };
      }));
      addResource({ id: output, kind: "scene-output", width: scene.designSize[0], height: scene.designSize[1], colorSpace: "linear", alphaMode: "straight" });
      const inputs = [sceneColor, ...new Set(samplers.flatMap(sampler => sampler.resourceId ? [sampler.resourceId] : []))];
      addPass({ id: `pass:${node.id}:model`, nodeId: node.id, kind: "model-layer", inputs, output, samplers,
        combos: {}, constants: { modelPath: node.modelPath }, blend: "normal", clear: false, target: output,
        geometry: "layer", executionMode: "executor", colorSpace: "linear", alphaMode: "straight", supported: true, blocksNode: true, diagnosticIds: [] });
      sceneColor = output; graphArea += scene.designSize[0] * scene.designSize[1]; continue;
    }
    if (node.kind === "particle") {
      const output = `scene:color:${nodeIndex + 1}`;
      const adapterKind = particleAdapterKind(node, textureByPath);
      const supported = adapterKind !== undefined;
      const samplers = node.material?.textures.map((texture) => ({
        name: texture.slot,
        textureId: texture.textureId,
        colorSpace: colorSpace(texture.colorSpace),
        alphaMode: texture.alphaMode,
      })) ?? [];
      addResource({ id: output, kind: "scene-output", width: scene.designSize[0], height: scene.designSize[1], colorSpace: "linear", alphaMode: "straight" });
      addPass({
        id: `pass:${node.id}:particle`, nodeId: node.id, kind: adapterKind ?? "unsupported",
        inputs: [sceneColor], output, samplers, combos: node.material?.combos ?? [],
        constants: {
          ...(node.material?.constants ?? {}),
          controllerOnly: node.preset.rendererSource === "controller-only",
          preset: node.preset,
          sequence: node.sequence,
          sequenceMultiplier: node.sequenceMultiplier,
          frameBlending: node.frameBlending,
          fallbackShape: node.fallbackShape,
          spawnMode: node.spawnMode,
          instanceOverride: node.instanceOverride,
        },
        blend: node.blendMode, clear: false, target: output, feedback: "ping-pong",
        sourceMaterialPath: node.material?.path, sourceShader: node.material?.shader,
        geometry: "layer", executionMode: supported ? "executor" : "isolated",
        colorSpace: "linear", alphaMode: "straight", supported, blocksNode: !supported,
        diagnosticIds: supported ? [] : ["RenderGraphParticleMaterialUnsupported"],
      });
      if (supported) {
        sceneColor = output;
        graphArea += scene.designSize[0] * scene.designSize[1];
      } else diagnostics.push({
        code: "RenderGraphParticleMaterialUnsupported",
        severity: "warning",
        nodeId: node.id,
        message: `粒子节点 ${node.name ?? node.id} 的 ${node.material?.shader ?? "missing"} 材质不属于已验证的 genericparticle 颜色／折射接口；已保留接口并隔离。`,
      });
      continue;
    }
    const material = materialFor(node, manifest);
    const sourcePass = material?.passes?.[0];
    const textureId = node.kind === "image" ? node.textureId : undefined;
    const asset = textureId ? textureByPath.get(textureId.toLowerCase()) : undefined;
    const texture = asset?.texture;
    const input = resourceId(node.id, "albedo");
    const baseOutput = resourceId(node.id, "base");
    const width = Math.max(1, Math.round(node.size[0]));
    const height = Math.max(1, Math.round(node.size[1]));
    // Runtime text is already rasterized into a raw RGBA CanvasTexture.  It
    // has no package TEX/material descriptor, so inheriting the normal image
    // default would incorrectly advertise an sRGB storage conversion at the
    // graph boundary.
    const sourceColorSpace = node.kind === "image" && node.rasterText
      ? "linear"
      : colorSpace(sourcePass?.colorSpace ?? texture?.colorSpace, texture?.channelLayout);
    const workingColorSpace = sceneWorkingColorSpace(sourceColorSpace);
    if (node.kind !== "image" || !node.directImageMaterial) {
      addResource({ id: baseOutput, kind: "temporary", width, height, colorSpace: workingColorSpace, alphaMode: texture?.alphaMode ?? "straight" });
    }
    if (node.kind === "image") {
      // Canonical genericimage surfaces keep their audited base-texture
      // adapter. Package/external custom single-pass surfaces use the generic
      // WPE compiler instead of being flattened to their first sampler.
      const baseShaderPaths = /^genericimage[24]$/i.test(sourcePass?.shader ?? "")
        ? undefined
        : packageShaderPaths(material);
      const baseCombos = comboRecord(sourcePass?.combos);
      const pbrAuxiliarySamplers = /^genericimage[24]$/i.test(sourcePass?.shader ?? "")
        && Object.entries(baseCombos).some(([name, value]) => {
          const active = value !== false && value !== 0 && value !== "0" && value !== null && value !== undefined;
          return active && (name.trim().toLocaleLowerCase() === "lighting" || name.trim().toLocaleLowerCase() === "reflection");
        });
      // Preserve the full declared base-material sampler ABI.  Most raster
      // layers use only g_Texture0, but genericimage2 LIGHTING/REFLECTION
      // profiles may declare auxiliary textures. Reducing the ABI to the node
      // image makes those resources unavailable to a verified material
      // executor. The declaration does *not* by itself authorize a PBR path:
      // native shader reflection decides that separately. Sampler zero remains
      // the node's external image resource; auxiliary package textures are
      // resolved by their declared path at material preparation time.
      const baseSamplers = sourcePass?.textures.length
        ? bindSceneMediaSamplers(sourcePass.textures, sourcePass.userTextures, options.mediaTextures === true).map((sampler, fallbackIndex) => {
          const slot = samplerIndex(sampler.slot, fallbackIndex);
          const samplerTexture = textureByPath.get(sampler.path.toLocaleLowerCase())?.texture;
          return {
            name: `g_Texture${slot}`,
            textureId: sampler.path,
            ...(sampler.systemTexture ? { systemTexture: sampler.systemTexture } : {}),
            // Auxiliary slots in genericimage2/4 LIGHTING and REFLECTION are
            // data candidates.  A future native-witnessed executor determines
            // their exact semantic role; they must never be displayed as sRGB
            // colour layers merely because a package descriptor says RGBA.
            colorSpace: pbrAuxiliarySamplers && slot > 0
              ? "data"
              : colorSpace(sourcePass.colorSpace ?? samplerTexture?.colorSpace, samplerTexture?.channelLayout),
            alphaMode: samplerTexture?.alphaMode ?? "straight",
            uvScale: slot === 0
              ? nodeBaseTextureUvScale(node, samplerTexture)
              : textureUvScale(samplerTexture),
          };
        })
        : [{ name: "g_Texture0", textureId: node.textureId, colorSpace: sourceColorSpace, alphaMode: texture?.alphaMode ?? "straight", uvScale: nodeBaseTextureUvScale(node, texture) }];
      // The image file may be sRGB-encoded, but sampling an sRGB GPU texture
      // produces linear values. The resource therefore advertises the sampled
      // contract while its sampler keeps the authored storage declaration.
      addResource({ id: input, kind: "external-texture", ...(texture?.embeddedMime === "video/mp4" ? { mediaKind: "video" as const } : {}), width: texture?.width ?? width, height: texture?.height ?? height, colorSpace: workingColorSpace, alphaMode: texture?.alphaMode ?? "straight" });
      if (node.directImageMaterial) {
        // The program owns both vertex placement and color. A fullscreen
        // atlas pass followed by tint and skinning would apply them twice.
        if (!baseShaderPaths) {
          diagnostics.push({ code: "RenderGraphNodeIsolated", severity: "warning", nodeId: node.id, message: "自定义图层缺少材质程序。" });
          continue;
        }
        const output = `scene:color:${nodeIndex + 1}`;
        addResource({ id: output, kind: "scene-output", width: scene.designSize[0], height: scene.designSize[1], colorSpace: "linear", alphaMode: "straight" });
        addPass({
          id: `pass:${node.id}:final`, nodeId: node.id, kind: "final-composite", inputs: [input, sceneColor], output,
          samplers: baseSamplers, combos: sourcePass?.combos ?? [], constants: sourcePass?.constants ?? {},
          blend: node.blendMode, clear: false, target: output, feedback: "ping-pong",
          sourceMaterialPath: material?.path, sourceShader: sourcePass?.shader, sourceShaderPaths: baseShaderPaths,
          geometry: "layer", directImageMaterial: true, executionMode: "executor",
          colorSpace: "linear", alphaMode: "straight", supported: true, diagnosticIds: [],
        });
        sceneColor = output;
        graphArea += width * height;
        continue;
      }
      addPass({
        id: `pass:${node.id}:base`, nodeId: node.id, kind: baseShaderPaths ? "wpe-shader" : texture?.embeddedMime === "video/mp4" ? "video-texture" : "base-texture", inputs: [input], output: baseOutput,
        samplers: baseSamplers,
        ...(node.emissiveBase ? { emissiveBase: node.emissiveBase } : {}),
        combos: sourcePass?.combos ?? [], constants: sourcePass?.constants ?? {}, blend: sourcePass?.blendMode ?? node.blendMode,
        clear: sourcePass?.clear ?? false, target: sourcePass?.target, input: sourcePass?.input, sourceMaterialPath: material?.path, sourceShader: sourcePass?.shader,
        ...(baseShaderPaths ? { sourceShaderPaths: baseShaderPaths, sceneColorInput: sceneColor } : {}),
        geometry: "layer", executionMode: "executor", colorSpace: workingColorSpace, alphaMode: texture?.alphaMode ?? "straight",
        supported: true, diagnosticIds: [],
      });
    } else if (node.kind === "solid-layer") {
      addPass({
        id: `pass:${node.id}:solid`, nodeId: node.id, kind: "solid-color", inputs: [], output: baseOutput,
        samplers: [], combos: [], constants: { color: [1, 1, 1, 1] }, blend: "disabled", clear: [1, 1, 1, 1],
        geometry: "layer", executionMode: "executor", colorSpace: "linear", alphaMode: "straight",
        supported: true, diagnosticIds: [],
      });
    } else {
      const copyBackground = node.copyBackground !== false;
      addPass({
        id: `pass:${node.id}:capture`, nodeId: node.id, kind: "scene-capture", inputs: copyBackground ? [sceneColor] : [], output: baseOutput,
        samplers: copyBackground ? [{ name: "g_Texture0", textureId: sceneColor, colorSpace: "linear", alphaMode: "straight" }] : [],
        combos: { PASSTHROUGH: 1, FULLSCREEN: node.capture === "project" ? 1 : 0 },
        constants: { capture: node.capture, copyBackground, position: node.position, scale: node.scale, rotation: node.rotation, size: node.size },
        blend: "disabled", clear: [0, 0, 0, 0], input: copyBackground ? sceneColor : undefined,
        geometry: "layer", executionMode: "executor", colorSpace: "linear", alphaMode: "straight",
        supported: true, diagnosticIds: [],
      });
    }
    let previous = baseOutput;
    const addBuiltinPass = (kind: Extract<RenderPassKind, "copy" | "tint" | "opacity">, constants: Record<string, unknown>) => {
      const output = resourceId(node.id, `${kind}-${passes.length}`);
      addResource({ id: output, kind: "temporary", width, height, colorSpace: workingColorSpace, alphaMode: "straight" });
      addPass({
        id: `pass:${node.id}:${kind}:${passes.length}`, nodeId: node.id, kind, inputs: [previous], output,
        samplers: [], combos: [], constants, blend: "normal", clear: false, colorSpace: workingColorSpace, alphaMode: "straight", supported: true, diagnosticIds: [],
      });
      previous = output;
    };
    // These are explicit graph stages even when their current uniform is the
    // identity. That keeps the executor contract stable for timeline/script
    // updates instead of introducing an Effect-name side path at runtime.
    addBuiltinPass("copy", {});
    // Raster text bakes authored colour and alpha into its CanvasTexture so
    // that the same texture can also feed _rt_imageLayerComposite samplers.
    // Direct graph composition must therefore remain neutral; applying the
    // node properties here would tint/attenuate the text a second time.
    addBuiltinPass("tint", { color: node.kind === "image" && node.rasterText ? [1, 1, 1] : node.color });
    addBuiltinPass("opacity", { opacity: node.kind === "image" && node.rasterText ? 1 : node.opacity });
    const dependency = manifest?.dependencies.nodes.find((candidate) => candidate.id === node.id);
    const hasAuthoredEffectPrograms = (dependency?.effects?.length ?? 0) > 0;
    for (const effect of hasAuthoredEffectPrograms ? [] : node.effects) {
      const kind = effectKind(effect);
      if (!kind) continue;
      const output = resourceId(node.id, `${kind}-${passes.length}`);
      addResource({ id: output, kind: "temporary", width, height, colorSpace: workingColorSpace, alphaMode: "straight" });
      const samplers = effect.kind === "multi-stage-wave"
        ? effect.maskTextureId
          ? [{ name: "g_Texture1", textureId: effect.maskTextureId, colorSpace: "data" as const, alphaMode: "straight", uvScale: textureUvScale(textureByPath.get(effect.maskTextureId.toLowerCase())?.texture) }]
          : []
        : [];
      addPass({
        id: `pass:${node.id}:${kind}:${passes.length}`, nodeId: node.id, kind, inputs: [previous], output, samplers, combos: [], constants: { effect },
        blend: "normal", clear: false, colorSpace: workingColorSpace, alphaMode: "straight", supported: true, diagnosticIds: [],
      });
      previous = output;
    }

    /* Compile each authored Effect in declaration order. An Effect advances
     * the node pipeline only when its complete pass program is executable;
     * otherwise the exact branch remains inspectable and the last verified
     * node-local image continues to the next optional Effect. */
    const effectMaterialPaths = new Set<string>();
    // Painted masks and flow fields address parts on the unassembled
    // character sheet. Sampling after skinning puts displacement on unrelated
    // body parts. Unmasked waves still act on the assembled image.
    const puppetAtlasEffects = node.kind === "image" && Boolean(node.puppetPath)
      && node.effects.some(effect => effect.kind === "water-flow" ? Boolean(effect.flowTextureId)
        : (effect.kind === "opacity-mask" || effect.kind === "water-wave" || effect.kind === "iris") && Boolean(effect.maskTextureId));
    const requiresPuppetRaster = node.kind === "image"
      && Boolean(node.puppetPath);
    const addPuppetRaster = () => {
      if (!requiresPuppetRaster) return;
      const output = resourceId(node.id, `puppet-raster-${passes.length}`);
      addResource({ id: output, kind: "temporary", width, height, colorSpace: workingColorSpace, alphaMode: "straight" });
      addPass({
        id: `pass:${node.id}:puppet-raster:${passes.length}`,
        nodeId: node.id,
        kind: "puppet-raster",
        inputs: [previous],
        output,
        samplers: [],
        combos: [],
        constants: { nodeSize: node.size },
        ...(puppetAtlasEffects ? { inputDomain: "puppet-atlas" as const } : {}),
        blend: "disabled",
        clear: [0, 0, 0, 0],
        geometry: "layer",
        executionMode: "executor",
        colorSpace: workingColorSpace,
        alphaMode: "straight",
        supported: true,
        blocksNode: false,
        diagnosticIds: [],
      });
      previous = output;
    };
    if (!puppetAtlasEffects) addPuppetRaster();
    const effectPassStart = passes.length;
    for (const effectInstance of dependency?.effects ?? []) {
      const effect = effectFor(effectInstance, manifest);
      if (!effect) {
        diagnostics.push({
          code: "RenderGraphEffectDefinitionMissing",
          severity: "error",
          nodeId: node.id,
          message: `节点 ${node.name ?? node.id} 的 Effect ${effectInstance.file} 缺少 effect.json 定义。`,
        });
        continue;
      }
      effect.passes.forEach((pass) => {
        if (pass.material) effectMaterialPaths.add(pass.material.replaceAll("\\", "/").toLowerCase());
      });
      // Effect materials are never independent post-material stages. A
      // statically disabled effect stays out of execution while still
      // preventing its dependency material from being compiled a second time
      // below; a user/script-gated effect compiles its complete program and
      // carries the visibility condition on every pass instead.
      const visibility = effectVisibility(effectInstance.visible);
      if (visibility === "off") continue;
      const originalEffectInput = previous;
      let effectTopologyCurrent = originalEffectInput;
      let effectProgramSupported = true;
      const effectPassStart = passes.length;
      let unsafeTargetRead = false;
      const mappedEffects = node.effects.filter((candidate) => candidate.sourceEffectIndex === effectInstance.index);
      const versions = new Map<string, number>();
      const currentTargets = new Map<string, string>();
      const framebuffer = new Map(effect.framebuffers.map((target) => [target.name, target]));
      const activePasses = effect.passes.filter((pass) => !visibilityIsOff(passOverride(effectInstance, pass.index)?.visible));
      const writtenTargets = new Set(activePasses.map((pass) => pass.target).filter(Boolean));
      const feedbackTargets = new Set<string>();
      const seenWrites = new Set<string>();
      for (const pass of activePasses) {
        for (const name of [...pass.binds.map((bind) => bind.name), ...(pass.source ? [pass.source] : [])]) {
          if (framebuffer.has(name) && writtenTargets.has(name) && !seenWrites.has(name)) feedbackTargets.add(name);
        }
        if (pass.target) seenWrites.add(pass.target);
      }
      const targetResource = (name: string, write: boolean) => {
        const nextVersion = write ? (versions.get(name) ?? 0) + 1 : versions.get(name) ?? 0;
        if (write) versions.set(name, nextVersion);
        const existing = currentTargets.get(name);
        if (!write && existing) return existing;
        const fbo = framebuffer.get(name);
        const scale = scalarScale(fbo?.scale);
        const persistenceKey = fbo?.unique === true || feedbackTargets.has(name)
          ? `${node.id}:${effectInstance.index}:${name}`
          : undefined;
        const dimensions = effectFramebufferDimensions(width, height, scale, fbo?.fit);
        const id = resourceId(node.id, `effect:${effectInstance.index}:target:${name}:v${nextVersion}`);
        if (!resources.has(id)) addResource({
          id,
          // A declared feedback read starts from immutable previous-frame
          // storage. Every SSA write has a separate backing target.
          kind: persistenceKey && !write ? "external-texture" : "target",
          logicalName: name,
          version: nextVersion,
          width: dimensions[0],
          height: dimensions[1],
          format: fbo?.format ?? "rgba8888",
          scale,
          colorSpace: "linear",
          alphaMode: "straight",
          clearPolicy: "preserve",
          ...(persistenceKey ? { persistenceKey, historyInitial: fbo?.unique === true ? "effect-input" as const : "transparent" as const } : {}),
        });
        currentTargets.set(name, id);
        return id;
      };
      const resolveAuthoredInput = (name: string) => {
        if (name.toLowerCase() === "previousframe") {
          // Cross-frame history: the completed scene:color of the PREVIOUS
          // frame. Modeled as an external resource so the backend can supply
          // its persistent history target; the current frame never writes it.
          const id = "frame:history";
          if (!resources.has(id)) addResource({
            id,
            kind: "external-texture",
            logicalName: "previousframe",
            width: scene.designSize[0],
            height: scene.designSize[1],
            colorSpace: "linear",
            alphaMode: "straight",
          });
          return id;
        }
        if (name.toLowerCase() === "previous") return originalEffectInput;
        if (currentTargets.has(name)) return currentTargets.get(name)!;
        const unresolved = targetResource(name, false);
        if (!resources.get(unresolved)?.persistenceKey) {
          unsafeTargetRead = true;
          diagnostics.push({
            code: "RenderGraphEffectTargetReadBeforeWrite",
            severity: "error",
            nodeId: node.id,
            message: `Effect ${effect.path} 在写入 ${name} 前读取了该 Target；保留 v0 资源供 Inspector 定位。`,
          });
        }
        return unresolved;
      };

      for (const authoredPass of effect.passes) {
        const override = passOverride(effectInstance, authoredPass.index);
        if (visibilityIsOff(override?.visible)) continue;
        if (authoredPass.command?.toLowerCase() === "swap") {
          // swap is an alias exchange, never a copy: the two named targets
          // trade identities for all downstream binds, with zero GPU traffic.
          const sourceName = authoredPass.source;
          const targetName = authoredPass.target;
          if (sourceName && targetName && currentTargets.has(sourceName) && currentTargets.has(targetName)) {
            const sourceId = currentTargets.get(sourceName)!;
            const targetId = currentTargets.get(targetName)!;
            currentTargets.set(sourceName, targetId);
            currentTargets.set(targetName, sourceId);
          } else {
            diagnostics.push({
              code: "RenderGraphSwapUnresolved",
              severity: "warning",
              nodeId: node.id,
              message: `Effect ${effect.path}#${authoredPass.index} 的 swap 命令引用了尚未写入的命名 Target（${sourceName ?? "?"} / ${targetName ?? "?"}），已忽略。`,
            });
          }
          continue;
        }
        const sourceMaterial = materialByPath(authoredPass.material, manifest);
        const shaderPaths = packageShaderPaths(sourceMaterial);
        const sourceMaterialPasses = sourceMaterial?.passes?.length ? sourceMaterial.passes : [undefined];
        for (const [materialPassOffset, materialPass] of sourceMaterialPasses.entries()) {
          const binds = authoredPass.binds
            .slice()
            .sort((left, right) => left.index - right.index)
            .map((bind) => ({ ...bind, resourceId: resolveAuthoredInput(bind.name) }));
          const inputs = [...new Set([
            ...(authoredPass.command && authoredPass.source ? [resolveAuthoredInput(authoredPass.source)] : []),
            ...(binds.length > 0 ? binds.map((bind) => bind.resourceId) : [effectTopologyCurrent]),
            ...(authoredPass.compose || shaderPaths ? [sceneColor] : []),
          ])];
          const targetName = authoredPass.target;
          const output = targetName
            ? targetResource(targetName, true)
            : resourceId(node.id, `effect:${effectInstance.index}:pass:${authoredPass.index}:${materialPassOffset}:result`);
          if (!resources.has(output)) addResource({
            id: output,
            kind: targetName ? "target" : "temporary",
            logicalName: targetName,
            version: targetName ? versions.get(targetName) : undefined,
            width: targetName ? resources.get(output)?.width ?? width : width,
            height: targetName ? resources.get(output)?.height ?? height : height,
            format: targetName ? framebuffer.get(targetName)?.format ?? "rgba8888" : undefined,
            scale: targetName ? scalarScale(framebuffer.get(targetName)?.scale) : 1,
            colorSpace: sceneWorkingColorSpace(colorSpace(materialPass?.colorSpace, texture?.channelLayout)),
            alphaMode: texture?.alphaMode ?? "straight",
            clearPolicy: materialPass?.clear === undefined || materialPass.clear === false ? "preserve" : "explicit",
          });
          const mergedCombos = { ...comboRecord(materialPass?.combos), ...(override?.combos ?? {}) };
          const overrideConstants = override?.constants ?? {};
          const materialProperties = Object.fromEntries(Object.entries(overrideConstants).flatMap(([name, raw]) => {
            const property = materialConstantRuntimeProperty(options.mediaTextures ? normalizeMediaThumbnailAnimation(raw) : raw, options.mediaTextures === true);
            return property ? [[name, property] as const] : [];
          }));
          const constantBindingPaths = Object.fromEntries(Object.entries(materialProperties).filter(([, property]) => property.kind === "script")
            .map(([name]) => [name, [`effects[${effectInstance.index}].passes[${authoredPass.index}].constantshadervalues.${name}`]]));
          const constantScriptSources = Object.fromEntries(Object.entries(overrideConstants).flatMap(([name, raw]) => {
            if (!raw || typeof raw !== "object" || Array.isArray(raw) || typeof (raw as Record<string, unknown>).script !== "string") return [];
            const source = raw as Record<string, unknown>;
            const rawProperties = source.scriptproperties;
            const scriptProperties = rawProperties && typeof rawProperties === "object" && !Array.isArray(rawProperties)
              ? Object.fromEntries(Object.entries(rawProperties as Record<string, unknown>).filter(([, value]) => typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))))
              : {};
            return [[name, { serializedValue: source.value, scriptProperties }]];
          }));
          const mergedConstants = { ...(materialPass?.constants ?? {}), ...overrideConstants, ...materialProperties };
          const samplerSources = materialPass ? overriddenSamplers(materialPass, effectInstance, authoredPass.index, scene.userPropertyValues, options.mediaTextures === true) : [];
          const samplers = samplerSources.map((sampler, index) => {
            const samplerTexture = textureByPath.get(sampler.path.toLowerCase())?.texture;
            return {
              name: sampler.slot || `g_Texture${index}`,
              textureId: sampler.path,
              ...(sampler.systemTexture ? { systemTexture: sampler.systemTexture } : {}),
              resourceId: virtualTextResources.get(sampler.path.toLowerCase())
                ?? virtualCompositeResources.get(sampler.path.toLowerCase())
                ?? virtualSolidResources.get(sampler.path.toLowerCase()),
              colorSpace: colorSpace(materialPass?.colorSpace ?? samplerTexture?.colorSpace, samplerTexture?.channelLayout),
              alphaMode: samplerTexture?.alphaMode ?? "straight",
              uvScale: textureUvScale(samplerTexture),
              ...(samplerTexture?.clampUv ? { clampUv: true } : {}),
            };
          });
          for (const sampler of samplers) {
            // Virtual text, composite, and solid textures are all produced by graph
            // passes. Keep the sampler edge explicit so topological sorting and
            // resource lifetime tracking cannot schedule the consumer too early.
            if (sampler.resourceId && !inputs.includes(sampler.resourceId)) {
              inputs.push(sampler.resourceId);
            }
          }
          const mappedKind = effect.passes.length === 1 && sourceMaterialPasses.length === 1 && mappedEffects.length === 1
            ? effectKind(mappedEffects[0])
            : undefined;
          const profileKind = passAdapterKind(materialPass?.shader)
            ?? lutAdapterKind(materialPass?.shader, mergedCombos, mergedConstants, samplers, textureByPath)
            ?? proceduralWorleyAdapterKind(materialPass?.shader, mergedCombos, mergedConstants, samplers);
          // Wallpaper Engine's canonical effect-compose pass performs
          // source-over against the current graph-owned SceneColor resource.
          // The executor receives that immutable SSA version as the second
          // input, so this is valid for both the first and later layers.
          const canonicalCompose = authoredPass.compose === true
            && isBuiltinEffectComposeBackground(authoredPass.material);
          const adapterKind = canonicalCompose ? "effect-compose" : mappedKind ?? profileKind;
          const commandKind = authoredPass.command?.toLowerCase() === "copy" ? "copy" : undefined;
          const passWouldBeSupported = commandKind !== undefined
            || canonicalCompose
            || mappedKind !== undefined
            || shaderPaths !== undefined
            || (passAdapterSupportsCombos(profileKind, mergedCombos)
              && passAdapterSupportsInterface(profileKind, mergedCombos, mergedConstants, samplers));
          const supported = passWouldBeSupported;
          const passId = `pass:${node.id}:effect:${effectInstance.index}:${authoredPass.index}:${materialPassOffset}`;
          addPass({
            id: passId,
            nodeId: node.id,
            kind: commandKind ?? adapterKind ?? (shaderPaths ? "wpe-shader" : "unsupported"),
            inputs,
            output,
            samplers,
            combos: mergedCombos,
            constants: mergedConstants,
            ...(Object.keys(constantBindingPaths).length > 0 ? { constantBindingPaths } : {}),
            ...(Object.keys(constantScriptSources).length > 0 ? { constantScriptSources } : {}),
            blend: materialPass?.blendMode ?? "disabled",
            clear: materialPass?.clear ?? false,
            target: authoredPass.target ?? materialPass?.target,
            input: materialPass?.input,
            feedback: inputs.includes(output) ? "ping-pong" : undefined,
            sourceMaterialPath: authoredPass.material,
            sourceShader: materialPass?.shader,
            ...(shaderPaths ? { sourceShaderPaths: shaderPaths, sceneColorInput: sceneColor } : {}),
            sourceEffectPath: effect.path,
            effectInstanceIndex: effectInstance.index,
            effectPassIndex: authoredPass.index,
            command: authoredPass.command,
            compose: authoredPass.compose,
            binds,
            originalEffectInput,
            geometry: "effect-quad",
            executionMode: commandKind && supported ? "command" : supported ? "executor" : "isolated",
            colorSpace: sceneWorkingColorSpace(colorSpace(materialPass?.colorSpace, texture?.channelLayout)),
            alphaMode: texture?.alphaMode ?? "straight",
            supported,
            blocksNode: false,
            ...(visibility !== undefined ? { visibility } : {}),
            diagnosticIds: supported ? [] : ["RenderGraphEffectPassUnsupported"],
          });
          effectTopologyCurrent = output;
          effectProgramSupported &&= supported;
          if (!supported) diagnostics.push({
            code: "RenderGraphEffectPassUnsupported",
            severity: "warning",
            nodeId: node.id,
            message: `Effect ${effect.path}#${authoredPass.index} 的 ${materialPass?.shader ?? authoredPass.command ?? "unknown"} Pass 已完整保留路由，但尚无执行 adapter。`,
          });
        }
      }
      // A transient target has no defined previous-frame contents. Merely
      // reporting a v0 read while executing the shader samples whatever an
      // unrelated pooled target last contained. Isolate the whole authored
      // effect and retain its original input; never guess a history contract.
      if (unsafeTargetRead) {
        effectProgramSupported = false;
        for (const pass of passes.slice(effectPassStart)) {
          pass.kind = "unsupported";
          pass.supported = false;
          pass.executionMode = "isolated";
          pass.diagnosticIds.push("RenderGraphEffectTargetReadUnsupported");
        }
        diagnostics.push({
          code: "RenderGraphEffectTargetReadUnsupported",
          severity: "warning",
          nodeId: node.id,
          message: `Effect ${effect.path} 读取了未写入且无持久化契约的 Target；整条效果链已隔离，保留原始输入。`,
        });
      }
      if (effectProgramSupported) {
        // Keep the final named-target identity (including authored swap) live
        // until an explicit commit copy. The backend promotes this immutable
        // snapshot only when the evaluated Scene clock enters another frame.
        for (const [name, fbo] of framebuffer) {
          if (fbo.unique !== true && !feedbackTargets.has(name)) continue;
          const input = currentTargets.get(name);
          if (!input || resources.get(input)?.kind === "external-texture") continue;
          const source = resources.get(input)!;
          const output = resourceId(node.id, `effect:${effectInstance.index}:history-write:${name}`);
          addResource({ ...source, id: output, kind: "target", logicalName: `${name}:history-write`, version: undefined,
            persistenceKey: `${node.id}:${effectInstance.index}:${name}`, historyInitial: fbo.unique === true ? "effect-input" : "transparent" });
          addPass({ id: `pass:${node.id}:effect:${effectInstance.index}:history-write:${name}`, nodeId: node.id,
            kind: "copy", inputs: [input], output, samplers: [], combos: [], constants: {}, blend: "disabled", clear: false,
            sourceEffectPath: effect.path, effectInstanceIndex: effectInstance.index, command: "copy",
            executionMode: "command", colorSpace: source.colorSpace, alphaMode: source.alphaMode,
            supported: true, blocksNode: false, ...(visibility !== undefined ? { visibility } : {}), diagnosticIds: [] });
        }
        if (visibility !== undefined) {
          // A gated executable chain ends in a select pass: enabled copies the
          // chain output forward, disabled aliases the original effect input.
          const selectOutput = resourceId(node.id, `effect:${effectInstance.index}:select`);
          addResource({ id: selectOutput, kind: "temporary", width, height, colorSpace: workingColorSpace, alphaMode: "straight" });
          addPass({
            id: `pass:${node.id}:effect:${effectInstance.index}:select`, nodeId: node.id, kind: "copy",
            inputs: [effectTopologyCurrent, originalEffectInput], output: selectOutput,
            samplers: [], combos: [], constants: {}, blend: "disabled", clear: false,
            executionMode: "executor",
            visibility, fallbackInput: originalEffectInput,
            colorSpace: workingColorSpace, alphaMode: "straight", supported: true, blocksNode: false, diagnosticIds: [],
          });
          previous = selectOutput;
        } else {
          previous = effectTopologyCurrent;
        }
      }
    }

    // Material dependencies are not an effect-name dispatch table. Preserve
    // every source pass in the graph, including passes for which the runtime
    // has no shader adapter yet. This mirrors Wallpaper Engine's pass graph
    // closely enough for the inspector, capability propagation and later
    // custom-shader execution to reason about the real sampler/target chain.
    //
    // A verified Puppet base mesh can still be useful without an optional
    // post-material adapter. Such a failed pass is therefore represented as a
    // non-blocking isolated branch; ordinary image nodes with a required
    // custom material have already been converted to UnsupportedNodeIR by the
    // IR safety gate and remain node-blocking below.
    const materialTargetVersions = new Map<string, string>();
    for (const materialPath of dependency?.materials ?? []) {
      if (effectMaterialPaths.has(materialPath.replaceAll("\\", "/").toLowerCase())) continue;
      const sourceMaterial = manifest?.dependencies.materials.find((candidate) => candidate.path.toLowerCase() === materialPath.toLowerCase());
      if (!sourceMaterial) continue;
      for (const sourceMaterialPass of sourceMaterial.passes ?? []) {
        if (sourceMaterial.path === material?.path && sourceMaterialPass.index === sourcePass?.index) continue;
        const targetName = sourceMaterialPass.target ?? `material:${sourceMaterial.path}:${sourceMaterialPass.index}`;
        const target = resourceId(node.id, `target:${targetName}:${passes.length}`);
        const input = sourceMaterialPass.input
          ? materialTargetVersions.get(sourceMaterialPass.input) ?? resourceId(node.id, `target:${sourceMaterialPass.input}`)
          : previous;
        if (!resources.has(target)) {
          addResource({
            id: target,
            kind: sourceMaterialPass.target ? "target" : "temporary",
            width,
            height,
            colorSpace: sceneWorkingColorSpace(colorSpace(sourceMaterialPass.colorSpace, texture?.channelLayout)),
            alphaMode: texture?.alphaMode ?? "straight",
          });
        }
        const adapterKind = passAdapterKind(sourceMaterialPass.shader);
        const supported = isBuiltinPass(sourceMaterial) || adapterKind !== undefined;
        const samplers = sourceMaterialPass.textures.map((sampler, index) => {
          const samplerTexture = textureByPath.get(sampler.path.toLowerCase())?.texture;
          return {
            name: sampler.slot || `g_Texture${index}`,
            textureId: sampler.path,
            resourceId: virtualTextResources.get(sampler.path.toLowerCase())
              ?? virtualCompositeResources.get(sampler.path.toLowerCase())
              ?? virtualSolidResources.get(sampler.path.toLowerCase()),
            colorSpace: colorSpace(sourceMaterialPass.colorSpace ?? samplerTexture?.colorSpace, samplerTexture?.channelLayout),
            alphaMode: samplerTexture?.alphaMode ?? "straight",
            uvScale: textureUvScale(samplerTexture),
          };
        });
        const generatedSamplerInputs = samplers.flatMap((sampler) => sampler.resourceId ? [sampler.resourceId] : []);
        addPass({
          id: `pass:${node.id}:material:${materialPath}:${sourceMaterialPass.index}`,
          nodeId: node.id,
          kind: adapterKind ?? (supported ? "copy" : "unsupported"),
          inputs: [...new Set([input, ...generatedSamplerInputs])],
          output: target,
          samplers,
          combos: sourceMaterialPass.combos,
          constants: sourceMaterialPass.constants ?? {},
          blend: sourceMaterialPass.blendMode,
          clear: sourceMaterialPass.clear ?? false,
          target: sourceMaterialPass.target,
          input: sourceMaterialPass.input,
          feedback: sourceMaterialPass.input && sourceMaterialPass.input === sourceMaterialPass.target ? "ping-pong" : undefined,
          sourceMaterialPath: materialPath,
          sourceShader: sourceMaterialPass.shader,
          colorSpace: sceneWorkingColorSpace(colorSpace(sourceMaterialPass.colorSpace, texture?.channelLayout)),
          alphaMode: texture?.alphaMode ?? "straight",
          supported,
          blocksNode: false,
          diagnosticIds: supported ? [] : ["RenderGraphPassUnsupported"],
        });
        if (sourceMaterialPass.target) materialTargetVersions.set(sourceMaterialPass.target, target);
        if (!supported) diagnostics.push({
          code: "RenderGraphPassUnsupported",
          severity: "warning",
          nodeId: node.id,
          message: `节点 ${node.name ?? node.id} 的材质 Pass ${sourceMaterial.path}#${sourceMaterialPass.index} 已保留但尚无 Shader adapter；基础 Puppet 网格可继续显示，该 Pass 已隔离。`,
        });
      }
    }
    /**
     * A target-less `perspective` pass is the authored transition from the
     * image chain to a layer-space quad at final composition. Retain the
     * texture entering that shader until the final pass: otherwise normal
     * temporary slot reuse can replace it with an unrelated node before the
     * geometry draw happens. Other target-less WPE effects remain ordinary
     * image-domain passes and intentionally do not receive this extra edge.
     */
    const terminalLayerInput = (output: string): string | undefined => {
      let current: string | undefined = output;
      const visited = new Set<string>();
      while (current && !visited.has(current)) {
        visited.add(current);
        const producer = [...passes].find((candidate) => candidate.output === current);
        if (!producer) return undefined;
        if (producer.geometry === "effect-quad" && producer.kind === "perspective" && producer.sourceShaderPaths) {
          return producer.target ? undefined : producer.inputs[0];
        }
        if (producer.kind !== "copy" && producer.kind !== "tint" && producer.kind !== "opacity" && producer.kind !== "color-convert") return undefined;
        current = producer.inputs[0] ?? producer.fallbackInput;
      }
      return undefined;
    };
    if (puppetAtlasEffects) {
      for (const pass of passes.slice(effectPassStart)) {
        if (pass.nodeId === node.id && pass.sourceEffectPath) pass.inputDomain = "puppet-atlas";
      }
      addPuppetRaster();
    }
    if (dependencyOnlyIds.has(node.id)) {
      const output = resourceId(node.id, "layer-output");
      addResource({ id: output, kind: "temporary", width, height, colorSpace: workingColorSpace, alphaMode: "straight" });
      addPass({ id: `pass:${node.id}:layer-output`, nodeId: node.id, kind: "copy", inputs: [previous], output,
        samplers: [], combos: [], constants: {}, blend: "disabled", clear: false,
        colorSpace: workingColorSpace, alphaMode: "straight", supported: true, diagnosticIds: [] });
      graphArea += width * height;
      continue;
    }
    // Subsequent layers sample the processed composite, before its screen
    // draw. Keep self-reads and plain captures bound to the original input.
    if (node.kind === "scene-composite" && passes.slice(effectPassStart).some(pass =>
      pass.nodeId === node.id && pass.supported && pass.sourceEffectPath)) {
      virtualCompositeResources.set(`materials/_rt_imageLayerComposite_${node.id}_a.tex`.toLowerCase(), previous);
    }
    // Canvas text buffers expose authored display bytes to WPE samplers (for
    // example circular_text). Keep that raw ABI, but decode the visible text
    // layer once when it enters the linear scene framebuffer. Assigning sRGB
    // to the shared CanvasTexture would instead change every shader consumer.
    if (node.kind === "image" && node.rasterText) {
      const output = resourceId(node.id, "text-display");
      addResource({ id: output, kind: "temporary", width, height, colorSpace: "linear", alphaMode: "straight" });
      addPass({ id: `pass:${node.id}:text-display`, nodeId: node.id, kind: "color-convert", inputs: [previous], output,
        samplers: [], combos: [], constants: sceneColorConversionConstants(
          { colorSpace: "srgb", alphaMode: "straight" }, { colorSpace: "linear", alphaMode: "straight" }),
        blend: "disabled", clear: false, colorSpace: "linear", alphaMode: "straight", supported: true, diagnosticIds: [] });
      previous = output;
    }
    const terminalInput = terminalLayerInput(previous);
    // A deferred image-domain effect on a Puppet is not safe to draw over its
    // sparse source atlas. The final mesh draw therefore retains that atlas as
    // a real graph dependency. This is a capability-level contract, not a
    // per-scene coordinate correction: without this input, slot allocation is
    // free to recycle `baseOutput` before final-composite reaches it.
    const baseLayerInput = node.kind === "image" && Boolean(node.puppetPath) && hasAuthoredEffectPrograms
      ? baseOutput
      : undefined;
    const final = `scene:color:${nodeIndex + 1}`;
    addResource({ id: final, kind: "scene-output", width: scene.designSize[0], height: scene.designSize[1], colorSpace: "linear", alphaMode: "straight" });
    let advancesSceneColor = true;
    const displayAlpha = node.kind === "image" && !node.puppetPath && !node.rasterText && !node.colorBlendMode
      && (node.blendMode === "normal" || node.blendMode === "translucent")
      && passes.slice(effectPassStart).some(usesDisplayAlpha);
    if (displayAlpha || (node.colorBlendMode && node.colorBlendMode > 0)) {
      // Wallpaper Engine represents this as a synthetic `effectpassthrough`
      // / genericimage2 pass.  It reads the completed frame and therefore
      // cannot be expressed by a normal source-over draw.  Preserve the
      // dependency explicitly and hold the entire node until the executor has
      // a scene-target ping-pong adapter.
      const mode = node.colorBlendMode ?? 0;
      const supported = displayAlpha || isSupportedSceneImageBlendMode(mode);
      addPass({
        id: `pass:${node.id}:color-blend`, nodeId: node.id, kind: "color-blend", inputs: [previous, sceneColor], output: final,
        samplers: [], combos: ["blendmode"], constants: {}, blend: "disabled", clear: false, target: final, feedback: "ping-pong",
        sourceShader: "genericimage2/effectpassthrough", colorBlendMode: mode, colorSpace: "linear", alphaMode: "straight",
        supported, blocksNode: !supported, diagnosticIds: supported ? [] : ["RenderGraphColorBlendModeUnsupported"],
      });
      if (!displayAlpha) diagnostics.push(supported
        ? { code: "RenderGraphColorBlendMapped", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 colorBlendMode=${node.colorBlendMode} 已映射到显式 SceneColor ping-pong 合成。` }
        : { code: "RenderGraphColorBlendModeUnsupported", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 声明 colorBlendMode=${node.colorBlendMode}；SceneColor 依赖已完整保留，但该 common_blending 模式的方程尚未验证，节点继续隔离。` });
      // Dropping an unsupported image layer must preserve the completed
      // framebuffer for later nodes. Keep the failed output in the graph for
      // inspection, but do not let it become the next SceneColor version.
      advancesSceneColor = supported;
    } else if (options.identityProjectCopies && identityProjectComposition(node, scene.designSize)) {
      // An unmodified full-project capture is the completed accumulator.
      // Re-projecting/blending it as an ordinary image changes already
      // composed pixels and alpha. Keep a graph-owned exact copy boundary;
      // the capture output still exists for any authored sampler consumers.
      addPass({ id: `pass:${node.id}:final`, nodeId: node.id, kind: "copy", inputs: [sceneColor], output: final,
        samplers: [], combos: [], constants: { identityProjectCapture: true }, blend: "disabled", clear: false, target: final,
        geometry: "effect-quad", executionMode: "command", colorSpace: "linear", alphaMode: "straight", supported: true, diagnosticIds: [] });
    } else {
      addPass({
        id: `pass:${node.id}:final`, nodeId: node.id, kind: "final-composite", inputs: [previous, sceneColor, ...(terminalInput ? [terminalInput] : []), ...(baseLayerInput ? [baseLayerInput] : [])], output: final,
        samplers: [], combos: [], constants: {}, blend: node.blendMode, clear: false, target: final, feedback: "ping-pong",
        terminalLayerInput: terminalInput,
        baseLayerInput,
        colorSpace: "linear", alphaMode: "straight", supported: true,
        // A missing earlier scene-composition capability must not suppress a
        // verified node-local Puppet/Image pipeline. The scene accumulator is
        // isolated independently until the real compositor executes it.
        blocksNode: false,
        diagnosticIds: [],
      });
    }
    if (advancesSceneColor) sceneColor = final;
    graphArea += width * height;
  }
  const unsupportedImages = scene.nodes.filter((node): node is UnsupportedNodeIR => node.kind === "unsupported" && node.sourceType === "image");
  for (const node of unsupportedImages) {
    diagnostics.push({ code: "RenderGraphNodeIsolated", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 没有可安全执行的基础 Material Pass：${node.reason}` });
    const dependency = manifest?.dependencies.nodes.find((candidate) => candidate.id === node.id);
    const effectMaterialPaths = new Set<string>();
    const isolatedOriginal = `isolated:${node.id}:effect-input`;
    if ((dependency?.effects?.length ?? 0) > 0) addResource({
      id: isolatedOriginal,
      kind: "temporary",
      logicalName: "previous",
      version: 0,
      width: scene.designSize[0],
      height: scene.designSize[1],
      format: "rgba8888",
      scale: 1,
      colorSpace: "srgb",
      alphaMode: "straight",
      clearPolicy: "not-applicable",
    });
    for (const effectInstance of dependency?.effects ?? []) {
      const effect = effectFor(effectInstance, manifest);
      if (!effect) continue;
      effect.passes.forEach((pass) => {
        if (pass.material) effectMaterialPaths.add(pass.material.replaceAll("\\", "/").toLowerCase());
      });
      if (visibilityIsOff(effectInstance.visible)) continue;
      let current = isolatedOriginal;
      const versions = new Map<string, number>();
      const targets = new Map<string, string>();
      const fbos = new Map(effect.framebuffers.map((fbo) => [fbo.name, fbo]));
      const targetResource = (name: string, write: boolean) => {
        const version = write ? (versions.get(name) ?? 0) + 1 : versions.get(name) ?? 0;
        if (write) versions.set(name, version);
        if (!write && targets.has(name)) return targets.get(name)!;
        const id = `isolated:${node.id}:effect:${effectInstance.index}:target:${name}:v${version}`;
        const fbo = fbos.get(name);
        const scale = scalarScale(fbo?.scale);
        if (!resources.has(id)) addResource({
          id,
          kind: "target",
          logicalName: name,
          version,
          width: Math.max(1, Math.ceil(scene.designSize[0] / scale)),
          height: Math.max(1, Math.ceil(scene.designSize[1] / scale)),
          format: fbo?.format ?? "rgba8888",
          scale,
          colorSpace: "srgb",
          alphaMode: "straight",
          clearPolicy: "preserve",
        });
        targets.set(name, id);
        return id;
      };
      const resolve = (name: string) => name.toLowerCase() === "previous" ? isolatedOriginal : targetResource(name, false);
      for (const authoredPass of effect.passes) {
        const override = passOverride(effectInstance, authoredPass.index);
        if (visibilityIsOff(override?.visible)) continue;
        const material = materialByPath(authoredPass.material, manifest);
        const materialPasses = material?.passes?.length ? material.passes : [undefined];
        for (const [offset, sourcePass] of materialPasses.entries()) {
          const binds = authoredPass.binds.slice().sort((a, b) => a.index - b.index).map((bind) => ({ ...bind, resourceId: resolve(bind.name) }));
          const inputs = [...new Set([
            ...(authoredPass.command && authoredPass.source ? [resolve(authoredPass.source)] : []),
            ...(binds.length ? binds.map((bind) => bind.resourceId) : [current]),
            ...(authoredPass.compose ? [sceneColor] : []),
          ])];
          const output = authoredPass.target
            ? targetResource(authoredPass.target, true)
            : `isolated:${node.id}:effect:${effectInstance.index}:pass:${authoredPass.index}:${offset}:result`;
          if (!resources.has(output)) addResource({
            id: output,
            kind: authoredPass.target ? "target" : "temporary",
            logicalName: authoredPass.target,
            version: authoredPass.target ? versions.get(authoredPass.target) : undefined,
            width: scene.designSize[0],
            height: scene.designSize[1],
            format: authoredPass.target ? fbos.get(authoredPass.target)?.format ?? "rgba8888" : "rgba8888",
            scale: authoredPass.target ? scalarScale(fbos.get(authoredPass.target)?.scale) : 1,
            colorSpace: colorSpace(sourcePass?.colorSpace),
            alphaMode: "straight",
            clearPolicy: sourcePass?.clear === undefined || sourcePass.clear === false ? "preserve" : "explicit",
          });
          const samplerSources = sourcePass ? overriddenSamplers(sourcePass, effectInstance, authoredPass.index, scene.userPropertyValues, options.mediaTextures === true) : [];
          addPass({
            id: `pass:${node.id}:isolated-effect:${effectInstance.index}:${authoredPass.index}:${offset}`,
            nodeId: node.id,
            kind: "unsupported",
            inputs,
            output,
            samplers: samplerSources.map((sampler, index) => {
              const texture = textureByPath.get(sampler.path.toLowerCase())?.texture;
              return { name: sampler.slot || `g_Texture${index}`, textureId: sampler.path, colorSpace: colorSpace(sourcePass?.colorSpace ?? texture?.colorSpace, texture?.channelLayout), alphaMode: texture?.alphaMode ?? "straight", uvScale: textureUvScale(texture) };
            }),
            combos: { ...comboRecord(sourcePass?.combos), ...(override?.combos ?? {}) },
            constants: { ...(sourcePass?.constants ?? {}), ...(override?.constants ?? {}) },
            blend: sourcePass?.blendMode ?? "disabled",
            clear: sourcePass?.clear ?? false,
            target: authoredPass.target,
            input: sourcePass?.input,
            sourceMaterialPath: authoredPass.material,
            sourceShader: sourcePass?.shader,
            sourceEffectPath: effect.path,
            effectInstanceIndex: effectInstance.index,
            effectPassIndex: authoredPass.index,
            command: authoredPass.command,
            compose: authoredPass.compose,
            binds,
            originalEffectInput: isolatedOriginal,
            geometry: "effect-quad",
            executionMode: "isolated",
            colorSpace: colorSpace(sourcePass?.colorSpace),
            alphaMode: "straight",
            supported: false,
            blocksNode: true,
            diagnosticIds: ["RenderGraphNodeIsolated", "RenderGraphEffectBaseUnavailable"],
          });
          current = output;
        }
      }
    }
    for (const materialPath of dependency?.materials ?? []) {
      if (effectMaterialPaths.has(materialPath.replaceAll("\\", "/").toLowerCase())) continue;
      const material = manifest?.dependencies.materials.find((candidate) => candidate.path.toLowerCase() === materialPath.toLowerCase());
      for (const sourcePass of material?.passes ?? []) {
        const targetResource = sourcePass.target ? `isolated:${node.id}:target:${sourcePass.target}` : undefined;
        if (targetResource && !resources.has(targetResource)) addResource({ id: targetResource, kind: "target", width: scene.designSize[0], height: scene.designSize[1], colorSpace: sourcePass.colorSpace?.toLowerCase() === "linear" ? "linear" : "srgb", alphaMode: "straight" });
        const samplers = sourcePass.textures.map((sampler, index) => {
          const texture = textureByPath.get(sampler.path.toLowerCase())?.texture;
          return { name: sampler.slot || `g_Texture${index}`, textureId: sampler.path, colorSpace: colorSpace(sourcePass.colorSpace ?? texture?.colorSpace, texture?.channelLayout), alphaMode: texture?.alphaMode ?? "straight", uvScale: textureUvScale(texture) };
        });
        addPass({
          id: `pass:${node.id}:isolated:${materialPath}:${sourcePass.index}`, nodeId: node.id, kind: "unsupported", inputs: sourcePass.input ? [`isolated:${node.id}:target:${sourcePass.input}`] : [], output: targetResource,
          samplers, combos: sourcePass.combos, constants: sourcePass.constants ?? {}, blend: sourcePass.blendMode, clear: sourcePass.clear ?? false,
          target: sourcePass.target, input: sourcePass.input, sourceMaterialPath: materialPath, sourceShader: sourcePass.shader, colorSpace: sourcePass.colorSpace?.toLowerCase() === "linear" ? "linear" : "srgb", alphaMode: "straight", supported: false, diagnosticIds: ["RenderGraphNodeIsolated"],
        });
      }
    }
  }
  // Topological validation and temporary lifetime allocation.
  const producers = new Map(passes.filter((pass) => pass.output).map((pass) => [pass.output!, pass.id]));
  for (const pass of passes) {
    if (pass.output && pass.inputs.includes(pass.output) && pass.feedback !== "ping-pong") {
      pass.supported = false;
      pass.diagnosticIds.push("RenderGraphFeedbackMissing");
      diagnostics.push({ code: "RenderGraphFeedbackMissing", severity: "error", nodeId: pass.nodeId, message: `Pass ${pass.id} 在同一资源 ${pass.output} 上读写，但未声明 ping-pong feedback。` });
    }
  }
  for (const pass of passes) for (const input of pass.inputs) {
    if (!resources.has(input)) {
      pass.supported = false;
      pass.diagnosticIds.push("RenderGraphInputMissing");
      diagnostics.push({ code: "RenderGraphInputMissing", severity: "error", nodeId: pass.nodeId, message: `Pass ${pass.id} 引用了不存在的输入资源 ${input}。` });
    }
  }
  const dependencies = passes.map((pass) => new Set(pass.inputs.map((input) => producers.get(input)).filter((value): value is string => Boolean(value))));
  const ready = dependencies.map((set, index) => set.size === 0 ? index : -1).filter((index) => index >= 0);
  const ordered: RenderPassIR[] = [];
  while (ready.length) {
    const index = ready.shift()!;
    ordered.push(passes[index]);
    for (let candidate = 0; candidate < dependencies.length; candidate += 1) {
      if (!dependencies[candidate].delete(passes[index].id) || dependencies[candidate].size !== 0 || ordered.includes(passes[candidate]) || ready.includes(candidate)) continue;
      ready.push(candidate);
    }
  }
  if (ordered.length !== passes.length) {
    const orderedIds = new Set(ordered.map((pass) => pass.id));
    for (const pass of passes) if (!orderedIds.has(pass.id)) {
      pass.supported = false;
      pass.diagnosticIds.push("RenderGraphCycle");
    }
    diagnostics.push({ code: "RenderGraphCycle", severity: "error", message: "Material Pass 图存在循环依赖，相关节点已隔离。" });
  }
  const result = ordered.length === passes.length ? ordered : passes;
  // Explicit color/alpha conversion at resource boundaries: a pass never
  // silently samples a resource whose colorSpace/alphaMode differs from its
  // own contract — a color-convert pass is spliced in front of the consumer.
  // (No current fixture produces a mismatch; the path is verified by the
  // synthetic mismatch test and stays inert otherwise.)
  const withConverts = insertSceneColorConversions(resources, result, addResource);
  result.length = 0;
  result.push(...withConverts);
  // Keep mixed geometry-raster graphs on their original schedule. Their
  // Puppet targets compete with image prefixes for the same bounded pool;
  // shortening prefix lifetimes alone can retain a worse descriptor mix.
  if (options.deferIndependentBases && !scene.nodes.some(node => node.kind === "model")
    && !result.some(pass => pass.kind === "puppet-raster")) {
    const scheduled = scheduleIndependentBases(result, resources);
    result.length = 0;
    result.push(...scheduled);
  }
  const resultPassIndex = new Map(result.map((pass, index) => [pass.id, index]));
  let capabilityChanged = true;
  while (capabilityChanged) {
    capabilityChanged = false;
    for (const pass of result) {
      if (!pass.supported) continue;
      const blockedInput = pass.inputs.find((input) => {
        const producer = producers.get(input);
        return producer !== undefined && !result.find((candidate) => candidate.id === producer)?.supported;
      });
      if (!blockedInput) continue;
      pass.supported = false;
      pass.diagnosticIds.push("RenderGraphCapabilityUnsupported");
      diagnostics.push({ code: "RenderGraphCapabilityUnsupported", severity: "warning", nodeId: pass.nodeId, message: `Pass ${pass.id} 的输入 ${blockedInput} 来自未支持 Pass，已隔离。` });
      capabilityChanged = true;
    }
  }
  const useIndexes = new Map<string, number[]>();
  result.forEach((pass, index) => pass.inputs.forEach((input) => useIndexes.set(input, [...(useIndexes.get(input) ?? []), index])));
  // A non-command copy/select is a physical texture alias in the graph
  // backend. Its declared output has a distinct SSA resource, but no pixel
  // copy occurs: downstream samplers still read one of its inputs. Propagate
  // the output lifetime back through every possible source (including the
  // gated select fallback) before assigning FBO slots. Without this, a later
  // pass can recycle the source target for its output while sampling it — a
  // WebGL feedback loop (notably localcontrast after a LUT select).
  if (options.logicalLayerAliases) for (const pass of result) {
    const inputProducer = result.find(candidate => candidate.output === pass.inputs[0]);
    // Preserve captured-scene and direct-display sampler boundaries. A base
    // feeding a pixel effect is already rasterized into node-local storage;
    // its next identity copy can share that storage if runtime size/type and
    // neutral metadata also match. Direct final materials retain their copy.
    const descendants = new Set(pass.output ? [pass.output] : []);
    let feedsPixelCommand = false, feedsLayerDirectly = false;
    for (const consumer of result) {
      if (!consumer.inputs.some(input => descendants.has(input))) continue;
      if (consumer.executionMode === "command" || (consumer.supported && ["wpe-shader", "refraction", "water-flow", "perspective", "procedural-worley", "multi-stage-wave", "iris", "opacity-effect", "pulse", "spin", "fisheye", "uv-displacement", "water-ripple", "scroll", "shake", "swing", "lut-color-grade", "effect-compose"].includes(consumer.kind))) feedsPixelCommand = true;
      else if (["copy", "tint", "opacity"].includes(consumer.kind) && consumer.output) descendants.add(consumer.output);
      else if (consumer.kind === "final-composite") feedsLayerDirectly = true;
    }
    const baseBoundary = inputProducer?.kind === "scene-capture"
      || ((inputProducer?.kind === "base-texture" || inputProducer?.kind === "video-texture") && (!feedsPixelCommand || feedsLayerDirectly));
    if (pass.output && pass.inputs.length > 0 && resources.get(pass.output)?.kind !== "scene-output" && !resources.get(pass.output)?.persistenceKey
      && (pass.kind === "tint" || pass.kind === "opacity" || (pass.kind === "copy" && pass.executionMode !== "command" && !baseBoundary))) pass.physicalAlias = true;
  }
  const lastUseByResource = new Map<string, number>();
  for (const resource of resources.values()) {
    const producerIndex = resource.producerPassId ? resultPassIndex.get(resource.producerPassId) ?? 0 : 0;
    lastUseByResource.set(resource.id, Math.max(producerIndex, ...(useIndexes.get(resource.id) ?? [])));
  }
  let lifetimeChanged = true;
  while (lifetimeChanged) {
    lifetimeChanged = false;
    for (const pass of result) {
      if (!pass.output || (!pass.physicalAlias && (pass.kind !== "copy" || pass.executionMode === "command"))) continue;
      const outputLastUse = lastUseByResource.get(pass.output) ?? 0;
      for (const input of pass.inputs) {
        if ((lastUseByResource.get(input) ?? 0) >= outputLastUse) continue;
        lastUseByResource.set(input, outputLastUse);
        lifetimeChanged = true;
      }
    }
  }
  const allocated: { slot: number; lastUse: number; resource: RenderResourceIR }[] = [];
  // Resource declaration follows authored node/material discovery, not the
  // final topological pass order. Interval allocation must therefore sort by
  // the producing pass before choosing a reusable slot. Iterating the Map
  // directly can otherwise let an independent node acquire a slot between two
  // consecutive passes of an effect chain: the latter pass then samples that
  // foreign texture even though its SSA input name is correct.
  const allocationOrder = [...resources.values()].sort((left, right) => {
    const leftProducer = left.producerPassId ? resultPassIndex.get(left.producerPassId) ?? 0 : -1;
    const rightProducer = right.producerPassId ? resultPassIndex.get(right.producerPassId) ?? 0 : -1;
    return leftProducer - rightProducer || left.id.localeCompare(right.id);
  });
  const physicalAliasOutputs = new Set(result.filter(pass => pass.physicalAlias).map(pass => pass.output));
  for (const resource of allocationOrder) {
    // Logical outputs borrow the source's storage. Reserving another slot for
    // them pins empty FBOs and prevents real passes from reusing free targets.
    // If the adapter must materialize (size/type/state mismatch), an un-slotted
    // resource gets a private target, so it cannot overwrite another input.
    if (physicalAliasOutputs.has(resource.id)) continue;
    // Scene accumulator versions join the same lifetime pool: scene:color:N
    // stops being read once scene:color:N+1 is written, so a full design-sized
    // scene ping-pong pair (two slots) serves every version instead of one
    // full FBO per SSA version (30 × 5120×1440 exhausted the GL context).
    if (resource.kind !== "temporary" && resource.kind !== "target" && resource.kind !== "scene-output") continue;
    // Persistent effect resources are resolved by persistenceKey and must keep
    // their own backing target across frames.  Giving one a transient alias
    // slot lets an unrelated later SSA resource inherit that target after the
    // persistent resource's same-frame last use.  The current frame may still
    // look plausible, but the later draw overwrites the next frame's history.
    // Leave these resources outside the transient interval allocator; the
    // backend's persistence map is their physical allocation contract.
    if (resource.persistenceKey) continue;
    const producerIndex = resource.producerPassId ? resultPassIndex.get(resource.producerPassId) ?? 0 : 0;
    const lastUse = lastUseByResource.get(resource.id) ?? producerIndex;
    const reusable = allocated.find((entry) => entry.lastUse < producerIndex && canShareRenderTarget(entry.resource, resource));
    const slot = reusable?.slot ?? allocated.length;
    resource.allocation = { slot, firstUse: producerIndex, lastUse, ...(reusable ? { pingPongWith: reusable.resource.id } : {}) };
    if (reusable) Object.assign(reusable, { lastUse, resource });
    else allocated.push({ slot, lastUse, resource });
  }
  if (options.captureTargetPairs && !scene.nodes.some(node => node.kind === "model")) pairCanonicalCaptureTargets(result, resources);
  if (options.baseTargetPairs && !scene.nodes.some(node => node.kind === "model")) pairCanonicalBaseTargets(result, resources);
  const visibleArea = visible.reduce((total, node) => total + (node.kind === "model" || node.kind === "particle"
    ? scene.designSize[0] * scene.designSize[1]
    : Math.max(0, node.size[0] * node.size[1])), 0);
  return {
    schemaVersion: 2, resources: [...resources.values()], passes: result, diagnostics,
    coverage: {
      visibleImageNodes: visible.length + unsupportedImages.length, graphVisibleNodes: visible.length,
      visibleNodeCoverage: visible.length / Math.max(1, visible.length + unsupportedImages.length), estimatedVisibleArea: visibleArea,
      graphArea, estimatedAreaCoverage: graphArea / Math.max(1, visibleArea), isolatedPrimaryLayers: scene.primaryLayerId && unsupportedImages.some((node) => node.id === scene.primaryLayerId) ? 1 : 0,
      bypassedOptionalEffects,
    },
  };
}
