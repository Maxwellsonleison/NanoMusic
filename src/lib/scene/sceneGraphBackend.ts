import { SceneFrameEvaluator, type SceneEvaluatedFrame } from "./sceneFrameEvaluator.ts";
import { GraphGeometryCache } from "./sceneGeometryResources.ts";
import { createSceneFrameSnapshot } from "./sceneScriptCompatibility.ts";
import { SceneHistoryCommitTracker, type SceneFrameCommit } from "./sceneFrameCommit.ts";
import { GraphMaterialCache, captureGraphMaterialState, type GraphMaterialState } from "./sceneGraphMaterials.ts";
import type { GraphDrawState as CommittedDrawState, GraphParticleDrawState as CommittedParticleState } from "./sceneGraphDrawState.ts";
import { particlePerspectiveViewProjection, type ParticlePerspectiveSettings } from "./sceneParticleProjection.ts";
import * as THREE from "three";
import type { SceneMediaTexture } from "./sceneMediaTextures.ts";

import type { RenderExecutionEvent, RenderPassAdapter, SceneRenderExecutor } from "./sceneRenderExecutor.ts";
import type { RenderGraphIR, RenderPassIR, RenderResourceIR } from "./sceneRenderGraph.ts";
import { createGraphRenderTarget, graphColorTargetType, graphTargetBytes, readGraphTargetRgba8, supportsGraphHalfFloat, wpeDisplayColorToLinear } from "./sceneColorBoundary.ts";
import { harvestWpeCombos, processWpeShader, reconcileWpeVaryingAbi, resolveWpeComboRequirements, wpeActiveCodeReferencesIdentifier, WPE_SCENE_IMAGE_BLEND_FRAGMENT_SHADER } from "./sceneShaderProcess.ts";
import type { WpeUniformBinding } from "./sceneShaderProcess.ts";
import { silentSceneAudioFrame, wpeAudioSpectrum } from "./sceneAudioBridge.ts";
import type { SceneAudioFrame } from "./sceneAudioBridge.ts";
import { resolveWpeBaseTextureUvWindow } from "./sceneTextureUv.ts";

type GraphDrawState = CommittedDrawState<THREE.BufferGeometry>;
type GraphParticleDrawState = CommittedDrawState<THREE.InstancedBufferGeometry, import("./sceneGraphMaterials.ts").GraphShaderMaterialState>;

export type SceneRenderBackendId = "legacy-node-pipeline" | "resource-graph";

/** Evaluated, world-space scene light data supplied by SceneRuntime. */
export type SceneLightInput = {
  id: string;
  kind: "point" | "directional";
  visible: boolean;
  color: [number, number, number];
  intensity: number;
  radius?: number;
  castShadow: boolean;
  worldPosition: [number, number, number];
  worldDirection?: [number, number, number];
};

/**
 * Wallpaper Engine authors effect-quad points in a top-left UV domain. Three's
 * PlaneGeometry (including this backend's `a_TexCoord` alias) is bottom-left.
 * `perspective.vert` multiplies those points directly into its homography, so
 * this is an ABI boundary conversion, not a named-effect workaround.
 */
export function wpeEffectQuadPointToThreeUv(value: unknown): unknown {
  const parts = Array.isArray(value)
    ? value.map(Number)
    : typeof value === "string" ? value.trim().split(/[\s,]+/).map(Number) : [];
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return value;
  return [parts[0], 1 - parts[1]];
}

/**
 * A pass may only resolve an identity/fallback chain through work that has
 * already executed in the current frame.  In particular, a target allocated
 * for a later producer is not a valid input merely because its slot exists:
 * target-slot reuse otherwise turns it into whichever pooled FBO happened to
 * occupy that slot previously.
 */
export function canReadProducedResourceAtPassOrder(
  producerOrder: number | undefined,
  consumerOrder: number,
): boolean {
  return producerOrder === undefined || producerOrder < consumerOrder;
}

/**
 * Texture.clone() deliberately keeps the decoded image/Source while giving
 * the clone independent UV state. SceneRuntime uses that contract for TEX
 * autosize and sprite windows, whereas the graph's external resource still
 * points at the original Texture. Treat those handles as the same source
 * atlas without confusing a render-target result (which owns another Source)
 * with the atlas.
 */
export function texturesShareImageSource(left: THREE.Texture | undefined, right: THREE.Texture | undefined): boolean {
  if (!left || !right) return false;
  if (left === right || left.source === right.source) return true;
  const leftImage = left.image as unknown;
  const rightImage = right.image as unknown;
  return leftImage !== undefined && leftImage !== null && leftImage === rightImage;
}

/**
 * A `unique` WPE framebuffer is previous-frame state. A deterministic seek
 * has no previous frame to sample, so its first read starts from the effect's
 * current image rather than transparent storage. Once any SSA version writes
 * the persistence key, the authored feedback texture takes over normally.
 */
export function shouldBootstrapPersistentEffectRead(
  persistenceKey: string | undefined,
  initialized: boolean,
  hasCurrentEffectInput: boolean,
  initial: "effect-input" | "transparent" = "effect-input",
): boolean {
  return initial === "effect-input" && Boolean(persistenceKey) && !initialized && hasCurrentEffectInput;
}

/** Coverage excludes passes deliberately disabled by the evaluated property snapshot. */
export function criticalPassCoverage(
  criticalPasses: number,
  executedClean: number,
  visibilityOff: number,
): { eligibleCriticalPasses: number; coverage: number } {
  const eligibleCriticalPasses = Math.max(0, criticalPasses - visibilityOff);
  return {
    eligibleCriticalPasses,
    coverage: eligibleCriticalPasses > 0
      ? Math.round((executedClean / eligibleCriticalPasses) * 1000) / 1000
      : 1,
  };
}

/**
 * Batch-1 scope of the resource-graph backend: static layer passes only.
 * Every other kind is skipped in-graph (its output stays an empty target) and
 * reported through `unimplementedKinds` — the backend never falls back to the
 * legacy effect-name pipeline.
 */
export const GRAPH_BACKEND_PASS_KINDS = new Set(["copy", "base-texture", "video-texture", "puppet-raster", "tint", "opacity", "solid-color", "final-composite", "color-blend", "particle-sprite", "particle-refract", "lut-color-grade", "scene-capture", "wpe-shader", "refraction", "water-flow", "perspective", "procedural-worley", "multi-stage-wave", "iris", "opacity-effect", "pulse", "spin", "fisheye", "uv-displacement", "water-ripple", "scroll", "shake", "swing", "effect-compose", "color-convert"]);

/**
 * Native WPE LUTs are sampled as ordinary RGBA8_UNORM lookup tables, rather
 * than as sRGB colour images.  RenderDoc capture of lut_loader confirms a
 * ClampEdge, 8x-anisotropic sampler over a 512x512 RGBA8_UNORM texture.
 * Keeping the table in raw encoded space is essential: Three's SRGBColorSpace
 * would decode each table entry before the LUT shader interpolates it.
 */
export function configureWpeLutTexture(texture: THREE.Texture, maxAnisotropy = 8): void {
  texture.flipY = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = Math.max(1, Math.min(8, maxAnisotropy));
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
}

/**
 * WPE effect auxiliary textures (phase/noise/normal tiles) use a repeating
 * sampler unless their shader metadata identifies a bounded data map.  This
 * distinction matters even when the source image itself is tiny: WaterFlow,
 * for example, deliberately samples its 32x32 phase tile beyond UV 1.0.
 * Clamping that tile turns its edge texels into screen-sized horizontal and
 * vertical bands.  Layer albedo and authored mask/depth/flow maps remain
 * clamp-to-edge.
 */
export function wpeAuxiliarySamplerRepeats(
  passKind: RenderPassIR["kind"],
  samplerName: string,
  textureContract?: string,
): boolean {
  if (passKind === "lut-color-grade") return false;
  const sampler = /(?:^g_Texture|\[)(\d+)\]?$/i.exec(samplerName);
  if (!sampler || Number(sampler[1]) === 0) return false;
  const index = Number(sampler[1]);
  if (passKind === "water-flow") return index === 2;
  if (textureContract && /(?:^|[\\/])masks?[\\/]|(?:opacity|flow)mask|depth/i.test(textureContract)) return false;
  return passKind !== "base-texture" && passKind !== "solid-color";
}

/**
 * Wallpaper Engine exposes texture resolution as
 * `(logicalWidth, logicalHeight, physicalWidth, physicalHeight)`.
 *
 * Most textures have identical logical and physical dimensions, modulo the
 * IR sampler UV scale.  Raster text is different: it may use a denser Canvas
 * backing store so small glyphs survive a later polar/projective remap.  Its
 * `sceneTextLogicalSize` is the authored WPE buffer size and must remain the
 * value consumed by layout shaders such as circular_text; only `.zw` reflects
 * the supersampled physical storage.
 */
export function wpeTextureResolution(
  texture: Pick<THREE.Texture, "image" | "width" | "height" | "userData"> | undefined,
  uvScale: readonly [number, number] = [1, 1],
): [number, number, number, number] {
  const image = texture?.image as { width?: number; height?: number } | undefined;
  const physicalWidth = Math.max(1, image?.width ?? texture?.width ?? 1);
  const physicalHeight = Math.max(1, image?.height ?? texture?.height ?? 1);
  const logicalSize = readSceneTextLogicalSize(texture?.userData);
  const logicalWidth = logicalSize?.[0] ?? physicalWidth * uvScale[0];
  const logicalHeight = logicalSize?.[1] ?? physicalHeight * uvScale[1];
  return [logicalWidth, logicalHeight, physicalWidth, physicalHeight];
}

/** Renderer-global reciprocal output size supplied by Wallpaper Engine. */
export function wpeTexelSize(width: number, height: number): [number, number] {
  return [1 / Math.max(1, width), 1 / Math.max(1, height)];
}

function readSceneTextLogicalSize(value: unknown): [number, number] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = (value as Record<string, unknown>).sceneTextLogicalSize;
  if (!Array.isArray(candidate) || candidate.length !== 2) return undefined;
  const width = Number(candidate[0]);
  const height = Number(candidate[1]);
  return Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
    ? [width, height]
    : undefined;
}

/**
 * Raster scale for graph-owned design-space targets before their final
 * cover-fit presentation.  The larger axis ratio is required: only the
 * opposite (overhanging) axis is cropped, while the visible axis must never
 * be enlarged after it has been rasterized.
 */
export function graphTargetRenderScale(
  designWidth: number,
  designHeight: number,
  outputWidth: number,
  outputHeight: number,
  highResolution = false,
): number {
  return Math.min(
    highResolution ? Infinity : 1,
    Math.max(
      outputWidth / Math.max(1, designWidth),
      outputHeight / Math.max(1, designHeight),
    ),
  );
}

/**
 * The presentation SceneColor is allowed to follow the output viewport, but
 * an authored intermediate target is not.  WPE allocates a node/effect FBO at
 * its declared size (for example circular_text's 2000x2000 target) and only
 * scales when that finished layer is composed into the scene.  Applying the
 * scene cover-fit scale to every resource loses detail before polar,
 * perspective and blur passes have run.
 */
export function graphResourceRenderScale(resource: Pick<RenderResourceIR, "kind">, sceneOutputScale: number): number {
  return resource.kind === "scene-output" ? sceneOutputScale : 1;
}

/**
 * An unavailable processor can honestly preserve its input, but a generator
 * cannot: a capture-fed procedural generator would otherwise composite the
 * captured whole scene a second time.  Keep this deliberately narrow and add
 * kinds only after their authored input/output role has been verified.
 */
export function unimplementedPassFallback(kind: string): "transparent" | "passthrough" {
  return kind === "procedural-worley" ? "transparent" : "passthrough";
}

/**
 * Pass kinds executed through the generic WPE shader program path. The named
 * effect kinds (refraction / water-flow / perspective) keep their diagnostic
 * names from the compiler but execute the package's own .vert/.frag, never a
 * hand-written effect-name material.
 */
const WPE_PROGRAM_KINDS = new Set([
  "wpe-shader", "refraction", "water-flow", "perspective", "procedural-worley", "multi-stage-wave",
  // These are compiler-gated, standard WPE shader profiles.  They share the
  // exact same RawShaderMaterial ABI as package effects; no name-specific
  // renderer is introduced here.
  "iris", "opacity-effect", "pulse", "spin", "fisheye", "uv-displacement", "water-ripple", "scroll", "shake", "swing",
]);

/**
 * A static image may remain an atlas alias until final-composite, where its
 * evaluated UV transform is applied by the node mesh. Image-space WPE effects
 * have a different ABI: native first draws that transformed image into the
 * node-sized effect input, then samples the node-local target. Passing the
 * raw atlas to an effect makes crop offsets and sequence frames disappear.
 */
export function baseTextureNeedsNodeLocalRaster(graph: Pick<RenderGraphIR, "passes">, baseOutput: string, nodeId: string): boolean {
  const pending = [baseOutput];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const resourceId = pending.pop()!;
    if (visited.has(resourceId)) continue;
    visited.add(resourceId);
    for (const pass of graph.passes) {
      if (!pass.inputs.includes(resourceId)) continue;
      if (pass.nodeId === nodeId && WPE_PROGRAM_KINDS.has(pass.kind)) return true;
      if (pass.output && (pass.kind === "copy" || pass.kind === "tint" || pass.kind === "opacity" || pass.kind === "color-convert")) {
        pending.push(pass.output);
      }
    }
  }
  return false;
}

/**
 * Multi-stage-wave stores every authored stage as ordinary material
 * constants, while NODE_COUNT is a compile-time shader permutation.  Some
 * wallpapers omit that redundant combo override; derive it from the ABI
 * constants only in that case.  The shader supports stages 2 through 11.
 */
export function inferWpeNodeCount(constants: Readonly<Record<string, unknown>>): number | undefined {
  let highest = 0;
  for (const name of Object.keys(constants)) {
    const match = /^(?:center|size|angle)(\d+)$/i.exec(name);
    if (match) highest = Math.max(highest, Number(match[1]));
  }
  return highest >= 2 ? Math.min(highest, 11) : undefined;
}

export type ResourceGraphBackendHost = {
  renderer: THREE.WebGLRenderer;
  designSize(): [number, number];
  sceneHighResolution?(): boolean;
  /** Wallpaper Engine's top-left, normalized screen-space pointer ABI. The
   * previous sample is frame-stable so a multi-pass effect cannot consume a
   * different delta in each pass. */
  pointerPositionsNormalized?(): {
    current: readonly [number, number];
    previous: readonly [number, number];
  };
  /** Absolute scene clock for engine uniforms (g_Time). */
  sceneTimeSeconds(): number;
  sceneFrameCommit(): SceneFrameCommit;
  sceneFrame?(): SceneEvaluatedFrame | undefined;
  sceneFrameDeltaSeconds?(): number;
  /** Player-owned analyser frame, adapted once by SceneAudioBridge. */
  sceneAudioFrame?(): SceneAudioFrame;
  nodeTexture(nodeId: string): THREE.Texture | undefined;
  systemTexture?(name: SceneMediaTexture): THREE.Texture | undefined;
  mediaThumbnailElapsedSeconds?(): number | undefined;
  /** Mac correction: this accumulator still represents the full design
   * rectangle. Cover cropping belongs only in the final presentation blit. */
  designSpaceLayerProjection?: boolean;
  nodeState(nodeId: string): CommittedDrawState | undefined;
  /** True only for an MDL Puppet mesh.  Its base texture is a sparse parts
   * atlas, so it must be rasterized through the mesh before image-space WPE
   * filters can be applied. */
  nodeIsPuppet?(nodeId: string): boolean;
  /** Generic-particle GPU primitive prepared by SceneRuntime's preset loader.
   * The graph backend owns only its accumulator pass; it never dispatches an
   * effect-name pipeline to render it. */
  particleState?(nodeId: string): CommittedParticleState | undefined;
  registerTarget(target: THREE.WebGLRenderTarget): void;
  userPropertyValues(): Readonly<Record<string, unknown>>;
  /** Converted-asset URL for a package path (materials/lut.tex etc.). */
  artifactUrl(path: string): string | undefined;
  /** Live media surfaces already decoded by the runtime resource owner. */
  artifactTexture?(path: string): THREE.Texture | undefined;
  /** Numeric TEX channel files retained by the converter.  RG88 textures
   * cannot use display.png as shader data because that preview stores the
   * original G channel in alpha for visual inspection. */
  artifact?(path: string): {
    url: string;
    channelUrl?: string;
    channelGUrl?: string;
    channelLayout?: string;
  } | undefined;
  registerTexture(texture: THREE.Texture): void;
  sceneLights?(): readonly SceneLightInput[];
  /** Scene-wide `general.ambientcolor`, kept distinct from clear colour. */
  sceneAmbientColor?(): readonly [number, number, number];
};

/** Reconstruct the native R8G8_UNORM sampler payload from the converter's
 * independent greyscale channel images.  The output deliberately uses an
 * ordinary RGBA upload so authored WPE shaders continue to read `.rg` with
 * their native meaning on WebGL implementations without RG texture assets. */
export function packWpeRgSamplerPixels(
  red: Uint8ClampedArray,
  green: Uint8ClampedArray,
): Uint8Array {
  if (red.length !== green.length || red.length % 4 !== 0) {
    throw new Error("RG sampler channel dimensions do not match");
  }
  const packed = new Uint8Array(red.length);
  for (let offset = 0; offset < red.length; offset += 4) {
    packed[offset] = red[offset]!;
    packed[offset + 1] = green[offset]!;
    packed[offset + 2] = 0;
    packed[offset + 3] = 255;
  }
  return packed;
}

/** Flow maps encode a signed vector around WPE's 0.498 neutral value.  The
 * package texture coordinates have a top-left Y basis while Three's effect
 * targets use a bottom-left Y basis, so only the vector's Y component changes
 * sign.  2 * 0.498 * 255 rounds to byte 254. */
export function packWpeFlowSamplerPixels(
  red: Uint8ClampedArray,
  green: Uint8ClampedArray,
): Uint8Array {
  if (red.length !== green.length || red.length % 4 !== 0) {
    throw new Error("flow sampler channel dimensions do not match");
  }
  const packed = new Uint8Array(red.length);
  for (let offset = 0; offset < red.length; offset += 4) {
    packed[offset] = red[offset]!;
    packed[offset + 1] = Math.max(0, Math.min(255, 254 - green[offset]!));
    packed[offset + 2] = 0;
    packed[offset + 3] = 255;
  }
  return packed;
}

/**
 * Read the already-evaluated layer tint from the legacy runtime material.
 * Image effects replace MeshBasicMaterial with ShaderMaterial, but retain the
 * same layer colour/opacity ABI through `uTint` and `uOpacity`.  The graph
 * must consume that state rather than re-evaluating properties on a parallel
 * code path.
 */
export function evaluatedLayerTintOpacity(
  material: THREE.Material | GraphMaterialState | undefined,
  fallbackColor: readonly [number, number, number],
  fallbackOpacity: number,
) {
  const linearTint = (color: THREE.Color) => {
    const linear = wpeDisplayColorToLinear([color.r, color.g, color.b]);
    return new THREE.Color(linear[0], linear[1], linear[2]);
  };
  const state = material instanceof THREE.Material ? captureGraphMaterialState(material) : material;
  if (state?.kind === "basic") return { color: linearTint(state.color), opacity: state.opacity };
  if (state?.kind === "shader") {
    const tint = state.uniforms.uTint?.value;
    const opacity = state.uniforms.uOpacity?.value;
    if (tint instanceof THREE.Color) {
      return { color: linearTint(tint), opacity: typeof opacity === "number" && Number.isFinite(opacity) ? opacity : fallbackOpacity };
    }
  }
  const linearFallback = wpeDisplayColorToLinear(fallbackColor);
  return {
    color: new THREE.Color(linearFallback[0], linearFallback[1], linearFallback[2]),
    opacity: fallbackOpacity,
  };
}

type Handle = { kind: "texture"; texture: THREE.Texture } | { kind: "target"; target: THREE.WebGLRenderTarget };

const handleTexture = (handle: Handle | undefined): THREE.Texture | undefined => handle === undefined
  ? undefined
  : handle.kind === "texture" ? handle.texture : handle.target.texture;

const combosEnabled = (value: unknown) => value === true || (typeof value === "number" && value !== 0);

/**
 * Defaults for WPE globals that are declared by package shaders rather than
 * material metadata.  They are renderer ABI values, not guessed effect
 * settings: WPE's unmodulated material alpha is one.  Leaving it to a generic
 * numeric fallback made `g_Alpha` zero, so any `RETAIN` overlay shader could
 * execute successfully yet blend exactly none of its generated pixels.
 */
export function wpeEngineUniformFallback(name: string): number | readonly number[] | undefined {
  if (name === "g_Alpha") return 1;
  // Unmodulated image color is neutral; node tint/opacity are separate graph
  // passes. A zero vec4 makes an otherwise valid genericimage3 invisible.
  if (name === "g_Color4") return [1, 1, 1, 1];
  // WPE exposes normalized pointer/parallax coordinates through the engine
  // host.  A renderer without an interactive pointer starts those values at
  // the neutral image centre; leaving WebGL's implicit zero here drives
  // depth-parallax and cursor-space shaders toward the top-left extreme and
  // can make their iterative UV maths produce an all-white/NaN surface.
  if (name === "g_ParallaxPosition" || name === "g_PointerPosition" || name === "g_PointerPositionLast") {
    return [0.5, 0.5];
  }
  return undefined;
}

/** Engine globals whose semantics still cannot be represented by this host. */
export function wpeEngineUniformNeedsLiveHost(name: string): boolean {
  void name;
  return false;
}

/**
 * Serialized scene values are not universally expressed in a shader
 * uniform's editor range.  In particular, the WPE circular-text material
 * stores its centre-distance in the legacy layout unit (six serialized units
 * per shader unit).  A native D3D capture witnesses scene value -12 becoming
 * the script base value -2, then the material's audio script producing the
 * observed -1.936 uniform.  The shader annotation range is presentation
 * metadata, so treating every compact range as a percentage corrupts this
 * and other material ABIs.
 *
 * Keep this mapping on the uniform interface, never on a scene/effect ID.
 * Unknown scalar interfaces preserve their authored runtime number until
 * they have an equally explicit material ABI witness.
 */
export type WpeScalarValueEncoding = "literal" | "legacy-center-distance";

export function wpeScalarValueEncoding(uniform: Pick<WpeUniformBinding, "name" | "property">): WpeScalarValueEncoding {
  return uniform.name === "u_CenterDistance" && uniform.property === "distance"
    ? "legacy-center-distance"
    : "literal";
}

export function normalizeWpeScalarValue(value: unknown, uniform: Pick<WpeUniformBinding, "name" | "property">, boundScriptAlpha = false): unknown {
  // Some authored fade scripts keep subtracting past zero. Alpha is a
  // bounded blend weight, unlike signed offsets or HDR colour constants.
  // The Mac host opts in only for script results; leave literal constants
  // and the historical Windows shader contract unchanged.
  if (boundScriptAlpha && uniform.property?.toLowerCase() === "alpha" && typeof value === "number" && Number.isFinite(value)) {
    value = Math.min(1, Math.max(0, value));
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return value;
  return wpeScalarValueEncoding(uniform) === "legacy-center-distance" ? value / 6 : value;
}

/**
 * Backwards-compatible public helper retained for consumers that merely need
 * to validate that a compact range does not imply a percent encoding.  Range
 * metadata alone deliberately performs no conversion.
 */
export function normalizeWpePercentRange(value: unknown, _range: readonly [number, number] | undefined): unknown {
  return value;
}

/**
 * True only for verified generic-image permutations whose base material
 * consumes scene lights.  `genericimage2` has a distinct VERSION=2 ABI and
 * accepts object-form combos only; a bare combo-name list carries no revision
 * information and remains isolated. Reflection remains separately reported
 * because an environment map/shadow pass is not interchangeable with direct
 * lighting.
 */
export function genericImageLightingProfile(pass: Pick<RenderPassIR, "sourceShader" | "combos">): { lighting: boolean; reflection: boolean } {
  const shader = pass.sourceShader?.toLocaleLowerCase();
  if (shader !== "genericimage2" && shader !== "genericimage4") return { lighting: false, reflection: false };
  if (shader === "genericimage2" && Array.isArray(pass.combos)) return { lighting: false, reflection: false };
  const combos = Array.isArray(pass.combos)
    ? new Map(pass.combos.map((name) => [name.toLocaleLowerCase(), true]))
    : new Map(Object.entries(pass.combos).map(([name, value]) => [name.toLocaleLowerCase(), value]));
  if (shader === "genericimage2" && Number(combos.get("version")) !== 2) return { lighting: false, reflection: false };
  return {
    lighting: combosEnabled(combos.get("lighting")),
    reflection: combosEnabled(combos.get("reflection")),
  };
}

/**
 * A deterministic, renderer-agnostic projection of the scene lights consumed
 * by the first genericimage4 material adapter.  Keeping this separate from
 * Three objects makes the material contract testable and ensures that hidden
 * or zero-intensity lights never accidentally affect a graph frame.
 */
export function genericImage4DirectLights(lights: readonly SceneLightInput[], limit = 8): SceneLightInput[] {
  return lights
    .filter((light) => light.visible && Number.isFinite(light.intensity) && light.intensity > 0)
    .slice(0, Math.max(0, limit));
}

const wpeSamplerIndex = (name: string) => {
  const direct = /^g_Texture(\d+)$/.exec(name);
  if (direct) return Number(direct[1]);
  const bracket = /\[(\d+)\]$/.exec(name);
  return bracket ? Number(bracket[1]) : undefined;
};

/**
 * Wallpaper Engine supplies a very small set of well-known utility textures
 * even when a material does not list them in its pass texture array.  Keep
 * this allow-list deliberately closed: package paths and virtual framebuffers
 * must still resolve from the render graph and fail honestly when absent.
 */
export function builtinWpeSamplerDefault(path: string | undefined): "white" | "noise" | "clouds_256" | "perlin_256" | undefined {
  // A material may name an engine utility in either of Wallpaper Engine's
  // equivalent spellings: metadata defaults use `util/noise`, while scene
  // material JSON commonly records `materials/util/noise.tex`.  Both refer
  // to the same engine-owned data resource, not a package-local texture.
  // Keep the normalization deliberately closed to this namespace so an
  // arbitrary missing package path still fails visibly and atomically.
  const normalized = path
    ?.replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/^materials\//i, "")
    .replace(/\.tex$/i, "")
    .toLowerCase();
  if (normalized === "util/white") return "white";
  if (normalized === "util/noise") return "noise";
  if (normalized === "util/clouds_256") return "clouds_256";
  if (normalized === "util/perlin_256") return "perlin_256";
  return undefined;
}

/**
 * Turn the declarative `default` attached to a WPE sampler uniform into the
 * logical Engine texture path emitted by the manifest preparer.  Defaults are
 * Engine-owned material assets (for example `pattern/voronoi_local`), never
 * paths relative to the Workshop scene.  Keep this confined just like the
 * Rust-side resolver: arbitrary package paths must still fail atomically.
 */
export function wpeSamplerDefaultTexturePath(path: string | undefined): string | undefined {
  const normalized = path
    ?.replaceAll("\\", "/")
    .trim()
    .replace(/^\.\//, "");
  if (!normalized || normalized.startsWith("/") || normalized.includes(":")
    || normalized.split("/").some((part) => !part || part === "." || part === "..")) return undefined;
  const materialPath = /^materials\//i.test(normalized) ? normalized : `materials/${normalized}`;
  return /\.[a-z0-9]+$/i.test(materialPath) ? materialPath : `${materialPath}.tex`;
}

/**
 * Region-capture UV window (exported for tests): the design-space quad bounds
 * mapped into scene-texture UV, clamped to the valid range. Returns undefined
 * for degenerate bounds so the caller can isolate instead of sampling the
 * whole scene.
 */
export function regionCaptureUv(bounds: THREE.Box3, designSize: [number, number]): [number, number, number, number] | undefined {
  if (bounds.isEmpty()) return undefined;
  const [designWidth, designHeight] = designSize;
  const width = bounds.max.x - bounds.min.x;
  const height = bounds.max.y - bounds.min.y;
  if (width <= 0 || height <= 0) return undefined;
  const offsetX = THREE.MathUtils.clamp(bounds.min.x / designWidth, 0, 1);
  const offsetY = THREE.MathUtils.clamp(bounds.min.y / designHeight, 0, 1);
  const scaleX = THREE.MathUtils.clamp(width / designWidth, 0, 1 - offsetX);
  const scaleY = THREE.MathUtils.clamp(height / designHeight, 0, 1 - offsetY);
  if (scaleX <= 0 || scaleY <= 0) return undefined;
  return [offsetX, offsetY, scaleX, scaleY];
}

/** Exact local-UV to SceneColor projection. Clamping an AABB before
 * capture stretches offscreen pixels and loses mirrored/rotated transforms.
 * Match the same model/view projection used to draw this layer. */
export function regionCaptureMatrix(mesh: Pick<GraphDrawState, "geometry" | "matrixWorld">, camera: THREE.Camera): THREE.Matrix4 | undefined {
  mesh.geometry.computeBoundingBox();
  const bounds = mesh.geometry.boundingBox;
  if (!bounds || bounds.isEmpty()) return undefined;
  const size = bounds.getSize(new THREE.Vector3());
  if (!(size.x > 0 && size.y > 0)) return undefined;
  camera.updateWorldMatrix(true, false);
  const uvToLocal = new THREE.Matrix4().makeScale(size.x, size.y, 1);
  uvToLocal.setPosition(bounds.min.x, bounds.min.y, 0);
  const ndcToUv = new THREE.Matrix4().makeScale(0.5, 0.5, 1);
  ndcToUv.setPosition(0.5, 0.5, 0);
  return ndcToUv.multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse).multiply(mesh.matrixWorld).multiply(uvToLocal);
}

export type RgbaSpatialProbe = {
  min: [number, number, number, number];
  max: [number, number, number, number];
  /** Fraction of sampled pixels with non-zero alpha, rounded to 4 decimals. */
  alphaCoverage: number;
  /** Nine stable samples in row-major top-left → bottom-right order. */
  grid3x3: [number, number, number, number][];
};

/**
 * Small, deterministic spatial witness for a render target. This is computed
 * from the already-read acceptance pixels: no additional GPU readback and no
 * default PNG output. A mean alone cannot distinguish a misplaced layer from
 * a correctly placed layer of the same average colour.
 */
export function summarizeRgbaSpatialProbe(pixels: Uint8Array, width: number, height: number): RgbaSpatialProbe {
  const min = [255, 255, 255, 255];
  const max = [0, 0, 0, 0];
  let covered = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    for (let channel = 0; channel < 4; channel += 1) {
      min[channel] = Math.min(min[channel]!, pixels[index + channel]!);
      max[channel] = Math.max(max[channel]!, pixels[index + channel]!);
    }
    if (pixels[index + 3]! > 0) covered += 1;
  }
  const grid3x3: [number, number, number, number][] = [];
  for (const yRatio of [1 / 6, 1 / 2, 5 / 6]) {
    for (const xRatio of [1 / 6, 1 / 2, 5 / 6]) {
      const x = Math.min(width - 1, Math.max(0, Math.round((width - 1) * xRatio)));
      const y = Math.min(height - 1, Math.max(0, Math.round((height - 1) * yRatio)));
      const index = (y * width + x) * 4;
      grid3x3.push([pixels[index]!, pixels[index + 1]!, pixels[index + 2]!, pixels[index + 3]!]);
    }
  }
  return {
    min: min as [number, number, number, number],
    max: max as [number, number, number, number],
    alphaCoverage: Math.round((covered / Math.max(1, width * height)) * 10000) / 10000,
    grid3x3,
  };
}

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

/** The world-space rectangle represented by a node-local Puppet raster. */
type PuppetRasterBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

type WpeProgram = {
  material: THREE.RawShaderMaterial;
  uniforms: WpeUniformBinding[];
  /** Compile-time defines after defaults and authored pass overrides merge. */
  defines: Readonly<Record<string, number>>;
};

/** WebGL2's asynchronous EXT_disjoint_timer_query_webgl2 surface.  Kept
 * structural because TypeScript's DOM lib does not declare this extension. */
type GpuTimerQueryExtension = {
  TIME_ELAPSED_EXT: number;
  GPU_DISJOINT_EXT: number;
};

type WpeExecutionResult = {
  error?: string;
  /** Sampler whose absence failed the pass, with its authored property role. */
  failedSampler?: { name: string; property?: string };
  /**
   * Some failures are product-policy decisions rather than incomplete shader
   * support.  In particular, NanoMusic supplies no embedded WE audio, so an
   * audio-gated generator must disappear; letting its scene input pass through
   * would turn that disabled overlay into a warped opaque layer.
   */
  fallback?: "transparent" | "passthrough";
  /** Data-only binding trace for acceptance reports; no shader source leaks. */
  bindings: {
    samplers: Record<string, Record<string, unknown> | undefined>;
    uniforms: Record<string, unknown>;
    /**
     * Screen-space evidence for a terminal WPE layer. This is deliberately
     * derived from the exact MVP given to the shader, rather than from a
     * second camera/layout approximation, so a native RenderDoc capture can
     * compare the four projected corners directly.
     */
    layerProjection?: Record<string, unknown>;
    /** Runtime trace for script-backed Effect constants. */
    materialScripts: Record<string, Record<string, unknown>>;
    /** Effective compile-time permutation, retained for acceptance evidence. */
    combos: Record<string, number>;
  };
};

type EvaluatedWpePassConstant = {
  value: unknown;
  /** Value after the property/Script VM but before legacy compact-range ABI. */
  preNormalizationValue: unknown;
  source: "runtime-property" | "legacy-audio-adapter" | "authored-constant" | "media-thumbnail-timeline";
};

/**
 * Failure-domain decision for a failed WPE pass (exported for tests):
 * - a missing `framebuffer` sampler means the pass is a generator overlay
 *   (audio bars, circular text, …): the honest fallback is a transparent
 *   result, never the effect input re-shown as generated content;
 * - otherwise the effect is a processor: the input passes through unchanged.
 */
export function wpeFailureFallback(
  failedSampler: { property?: string } | undefined,
  hasInputChain: boolean,
  isOverlayGenerator = false,
): "transparent" | "passthrough" {
  // `framebuffer` on g_Texture0 is also the normal input ABI for ordinary
  // colour processors (shimmer, hue shift, ...).  Treating the mere presence
  // of that sampler as proof of a generator erases a valid layer whenever an
  // *auxiliary* texture (for example shimmer's gradient map) is unavailable.
  // A transparent result is reserved for the actual missing framebuffer, or
  // for a pass that the graph has positively identified as an overlay
  // generator.  All other processors retain their last valid input.
  // A missing mask/alpha/clip input cannot safely fall through to the
  // unmasked source.  That produces the characteristic character or texture
  // leak above later scene layers.  Isolate the layer instead; a following
  // explicit `previous` combine can still preserve the established scene.
  const property = failedSampler?.property?.toLowerCase() ?? "";
  if (failedSampler?.property === "framebuffer"
    || /(?:mask|alpha|clip|stencil)/.test(property)
    || isOverlayGenerator) return "transparent";
  return hasInputChain ? "passthrough" : "transparent";
}

/**
 * Chooses the fallback at one concrete pass of an effect after the effect has
 * already failed atomically.  A framebuffer-driven effect commonly has two
 * distinct domains: its preparation passes generate an overlay and must turn
 * transparent on failure, while its final combine pass explicitly samples
 * `previous` and must preserve that image.  Applying the generator fallback
 * to both domains erases an otherwise valid layer (instead of merely losing
 * the unavailable overlay).
 */
export function wpeFailureFallbackForPass(
  effectFallback: "transparent" | "passthrough",
  hasExplicitPreviousComposite: boolean,
  originalInputAvailable: boolean,
): "transparent" | "passthrough" {
  return effectFallback === "transparent" && hasExplicitPreviousComposite && originalInputAvailable
    ? "passthrough"
    : effectFallback;
}

/**
 * Identifies the canonical audio-gated property form without executing an
 * arbitrary SceneScript.  The graph backend now evaluates this narrow form
 * against NanoMusic's player spectrum; this exported predicate remains useful
 * to inventory authored audio gates and preserve the old diagnostic contract.
 */
export function isEmbeddedAudioMutedScript(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const script = (value as { script?: unknown }).script;
  return typeof script === "string"
    && /\bregisterAudioBuffers\s*\(/.test(script)
    && /\breturn\s+oldState\s*\?[^:;]+:\s*0\s*;/.test(script);
}

/**
 * Convert a layer MVP from the design-sized scene accumulator into the
 * viewport that receives the centred cover crop at present time. Keeping
 * this explicit makes native RenderDoc captures and graph traces comparable
 * without changing the layer draw itself.
 */
export function wpeLayerMvpAtPresent(
  designMvp: THREE.Matrix4,
  presentUvScale: readonly [number, number],
): THREE.Matrix4 {
  const [scaleX, scaleY] = presentUvScale;
  return new THREE.Matrix4()
    .makeScale(1 / Math.max(scaleX, Number.EPSILON), 1 / Math.max(scaleY, Number.EPSILON), 1)
    .multiply(designMvp);
}

export function wpeLayerMvpForAccumulator(
  designMvp: THREE.Matrix4,
  presentUvScale: readonly [number, number],
  designSpace: boolean,
): THREE.Matrix4 {
  return designSpace ? designMvp : wpeLayerMvpAtPresent(designMvp, presentUvScale);
}

/**
 * Build Wallpaper Engine's effect-texture projection from the exact
 * design-space rectangle materialized by an image effect. Effect shaders draw
 * a unit quad in [-1, 1], while g_PointerPosition is expressed in the final
 * visible viewport. The centred cover transform therefore belongs in the
 * matrix before inversion; omitting it makes cursor effects drift whenever
 * the scene and player aspect ratios differ.
 */
export function wpeEffectTextureProjectionMatrix(
  bounds: Readonly<{ left: number; right: number; bottom: number; top: number }>,
  designSize: readonly [number, number],
  presentUvScale: readonly [number, number] = [1, 1],
): THREE.Matrix4 | undefined {
  const width = bounds.right - bounds.left;
  const height = bounds.top - bounds.bottom;
  const [designWidth, designHeight] = designSize;
  if (![bounds.left, bounds.right, bounds.bottom, bounds.top, designWidth, designHeight].every(Number.isFinite)
    || width <= Number.EPSILON || height <= Number.EPSILON
    || designWidth <= Number.EPSILON || designHeight <= Number.EPSILON) return undefined;
  const localUnitToDesign = new THREE.Matrix4()
    .makeTranslation((bounds.left + bounds.right) * 0.5, (bounds.bottom + bounds.top) * 0.5, 0)
    .multiply(new THREE.Matrix4().makeScale(width * 0.5, height * 0.5, 1));
  const designProjection = new THREE.Matrix4().makeOrthographic(0, designWidth, designHeight, 0, 0.1, 20_000);
  return wpeLayerMvpAtPresent(designProjection.multiply(localUnitToDesign), presentUvScale);
}

function matrixTrace(matrix: THREE.Matrix4): { columnMajor: number[]; rows: number[][] } {
  const elements = matrix.elements.map((value) => Math.round(value * 1_000_000) / 1_000_000);
  return {
    columnMajor: elements,
    rows: [
      [elements[0]!, elements[4]!, elements[8]!, elements[12]!],
      [elements[1]!, elements[5]!, elements[9]!, elements[13]!],
      [elements[2]!, elements[6]!, elements[10]!, elements[14]!],
      [elements[3]!, elements[7]!, elements[11]!, elements[15]!],
    ],
  };
}

const projectionTraceNumber = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/**
 * Trace an authored layer geometry through the same homogeneous transform the
 * terminal WPE shader receives. Most image/composelayer nodes are quads, but
 * sampling remains bounded for a dense mesh so diagnostics cannot become a
 * hidden per-frame performance cost. UVs use a top-left convention because
 * that is the convention shown by both the acceptance PNGs and RenderDoc's
 * texture viewer.
 */
export function wpeLayerProjectionTrace(
  geometry: Pick<THREE.BufferGeometry, "getAttribute">,
  mvp: THREE.Matrix4,
): Record<string, unknown> | undefined {
  const position = geometry.getAttribute("position");
  if (!position || position.itemSize < 2 || position.count === 0) return undefined;
  const sampleBudget = 4096;
  const stride = Math.max(1, Math.ceil(position.count / sampleBudget));
  const vertices: Record<string, unknown>[] = [];
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let visibleVertices = 0;
  let sampledVertices = 0;
  for (let index = 0; index < position.count; index += stride) {
    const local = new THREE.Vector4(position.getX(index), position.getY(index), position.getZ(index), 1);
    const clip = local.clone().applyMatrix4(mvp);
    if (!Number.isFinite(clip.w) || Math.abs(clip.w) < Number.EPSILON) continue;
    const ndcX = clip.x / clip.w;
    const ndcY = clip.y / clip.w;
    if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) continue;
    sampledVertices += 1;
    const viewportTopLeft: [number, number] = [(ndcX + 1) * 0.5, (1 - ndcY) * 0.5];
    minX = Math.min(minX, viewportTopLeft[0]);
    minY = Math.min(minY, viewportTopLeft[1]);
    maxX = Math.max(maxX, viewportTopLeft[0]);
    maxY = Math.max(maxY, viewportTopLeft[1]);
    if (clip.w > 0 && Math.abs(ndcX) <= 1 && Math.abs(ndcY) <= 1) visibleVertices += 1;
    // A quad has four vertices, which is exactly the evidence needed for a
    // RenderDoc comparison. Avoid bloating reports for dense animated meshes.
    if (vertices.length < 8) {
      vertices.push({
        index,
        local: [projectionTraceNumber(local.x), projectionTraceNumber(local.y), projectionTraceNumber(local.z)],
        clip: [projectionTraceNumber(clip.x), projectionTraceNumber(clip.y), projectionTraceNumber(clip.z), projectionTraceNumber(clip.w)],
        ndc: [projectionTraceNumber(ndcX), projectionTraceNumber(ndcY)],
        viewportTopLeft: viewportTopLeft.map(projectionTraceNumber),
      });
    }
  }
  if (sampledVertices === 0) return undefined;
  return {
    sourceVertexCount: position.count,
    sampledVertexCount: sampledVertices,
    sampleStride: stride,
    visibleVertexCount: visibleVertices,
    viewportTopLeftBounds: {
      min: [projectionTraceNumber(minX), projectionTraceNumber(minY)],
      max: [projectionTraceNumber(maxX), projectionTraceNumber(maxY)],
    },
    vertices,
  };
}



/**
 * Executes the compiled render graph one pass at a time through
 * `SceneRenderExecutor.executeResources`. This is the B3a batch-1 backend:
 * static layer kinds (copy / base-texture / tint / opacity / solid-color /
 * final-composite) with graph-owned materials; scene accumulation follows the
 * graph's versioned scene:color resources in design space, with the
 * cover-fit crop applied only at the final present blit (matching the legacy
 * camera fit in resize()).
 */
/** Captured once for a graph execution: passes never observe mixed host frames. */
export function captureGraphFrameInputs(host: Pick<ResourceGraphBackendHost,
  "sceneTimeSeconds" | "sceneFrameCommit" | "sceneFrameDeltaSeconds" | "sceneAudioFrame" | "userPropertyValues" | "designSize" | "pointerPositionsNormalized">) {
  const pointer = host.pointerPositionsNormalized?.();
  return Object.freeze({
    commit: Object.freeze({ ...host.sceneFrameCommit() }),
    state: createSceneFrameSnapshot({
      runtimeSeconds: host.sceneTimeSeconds(), deltaSeconds: host.sceneFrameDeltaSeconds?.() ?? 1 / 60,
      canvasSize: host.designSize(), audio: host.sceneAudioFrame?.(), userProperties: host.userPropertyValues(),
    }),
    pointer: Object.freeze({
      current: Object.freeze([...(pointer?.current ?? [0.5, 0.5])]) as readonly [number, number],
      previous: Object.freeze([...(pointer?.previous ?? [0.5, 0.5])]) as readonly [number, number],
    }),
  });
}

export class ResourceGraphBackend {
  private readonly geometryResources = new GraphGeometryCache();
  private frameInputs: ReturnType<typeof captureGraphFrameInputs> | undefined;
  private readonly frameNodeIds = new Set<string>();
  private frameNodes: Map<string, GraphDrawState | undefined> | undefined;
  private frameParticles: Map<string, GraphParticleDrawState | undefined> | undefined;

  private nodeState(id: string) { return this.frameNodes?.get(id); }
  private particleState(id: string) { return this.frameParticles?.get(id); }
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
  private readonly puppetRasterCamera = new THREE.OrthographicCamera(0, 1, 1, 0, 0.1, 20_000);
  private readonly layerScene = new THREE.Scene();
  private readonly layerMeshes = new Map<string, THREE.Mesh>();
  private readonly puppetCompositeScene = new THREE.Scene();
  private readonly puppetCompositeMeshes = new Map<string, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>>();
  /** Graph-owned copies of verified runtime generic-image materials used only
   * at the final-composite boundary. They preserve the base-material ABI while the
   * graph still owns every effect/FBO pass that produced their uMap. */
  private readonly graphMaterials = new GraphMaterialCache();
  private readonly particleScene = new THREE.Scene();
  private readonly particlePoints = new Map<string, THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>>();
  private readonly targetPool = new Map<string, THREE.WebGLRenderTarget[]>();
  /** Authored `unique` effect framebuffers. These retain node-local history
   * across frames and are never returned to the transient target pool. */
  private readonly persistentEffectTargets = new Map<string, THREE.WebGLRenderTarget>();
  private readonly persistentEffectTargetSet = new Set<THREE.WebGLRenderTarget>();
  private readonly persistentEffectKeyByResource = new Map<string, string>();
  private readonly initializedPersistentEffectKeys = new Set<string>();
  private readonly persistentInitialByResource = new Map<string, "effect-input" | "transparent">();
  private readonly pendingHistoryWrites = new Map<string, { resource: RenderResourceIR; target: THREE.WebGLRenderTarget; owned: boolean }>();
  private readonly currentHistoryWrites = new Map<string, { resource: RenderResourceIR; target: THREE.WebGLRenderTarget }>();
  private readonly historyCommits = new SceneHistoryCommitTracker();
  private hasPendingSceneHistory = false;
  private readonly targetsByResource = new Map<string, THREE.WebGLRenderTarget>();
  private readonly chainByResource = new Map<string, ChainState>();
  private readonly externalTextureByResource = new Map<string, THREE.Texture>();
  private readonly blitMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: null },
      uDecodeVideo: { value: false },
      uUvScale: { value: new THREE.Vector2(1, 1) },
      uUvOffset: { value: new THREE.Vector2(0, 0) },
    },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: `varying vec2 vUv; uniform sampler2D uMap; uniform vec2 uUvScale; uniform vec2 uUvOffset;
      uniform bool uDecodeVideo;
      void main() {
        vec4 source = texture2D(uMap, vUv * uUvScale + uUvOffset);
        // VideoTexture uses RGBA8 rather than SRGB8_ALPHA8 in Three.js.
        // Match its built-in map_fragment video EOTF at this resource boundary.
        if (uDecodeVideo) source.rgb = mix(pow(source.rgb * 0.9478672986 + vec3(0.0521327014), vec3(2.4)), source.rgb * 0.0773993808, step(source.rgb, vec3(0.04045)));
        gl_FragColor = source;
      }`,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  private readonly regionCaptureMaterial = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: null }, uCapture: { value: new THREE.Matrix4() } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: `varying vec2 vUv; uniform sampler2D uMap; uniform mat4 uCapture;
      void main() {
        vec4 projected = uCapture * vec4(vUv, 0.0, 1.0);
        vec2 sceneUv = projected.xy / projected.w;
        if (projected.w <= 0.0 || any(lessThan(sceneUv, vec2(0.0))) || any(greaterThan(sceneUv, vec2(1.0)))) gl_FragColor = vec4(0.0);
        else gl_FragColor = texture2D(uMap, sceneUv);
      }`,
    blending: THREE.NoBlending, depthTest: false, depthWrite: false, toneMapped: false,
  });
  /** Same blit as `blitMaterial` but with source-over blending for compose passes. */
  private readonly compositeMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: null },
      uUvScale: { value: new THREE.Vector2(1, 1) },
      uUvOffset: { value: new THREE.Vector2(0, 0) },
    },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: "varying vec2 vUv; uniform sampler2D uMap; uniform vec2 uUvScale; uniform vec2 uUvOffset; void main() { gl_FragColor = texture2D(uMap, vUv * uUvScale + uUvOffset); }",
    blending: THREE.NormalBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  /** Image-level effectpassthrough blend: scene accumulator + rendered layer. */
  private readonly colorBlendMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uSceneColor: { value: null },
      uLayerColor: { value: null },
      uBlendMode: { value: 0 },
    },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: WPE_SCENE_IMAGE_BLEND_FRAGMENT_SHADER,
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
  /**
   * Explicit color/alpha boundary conversion (color-convert): sRGB <-> linear
   * and straight <-> premultiplied in one place, driven by the pass'
   * from/to constants written by the compiler.
   */
  private readonly convertMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: null },
      uSrgbDecode: { value: 0 },
      uPremultiply: { value: 0 },
    },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position, 1.0); }",
    fragmentShader: `
      varying vec2 vUv;
      uniform sampler2D uMap;
      uniform float uSrgbDecode;
      uniform float uPremultiply;
      vec3 decodeSrgb(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
      vec3 encodeSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
      void main() {
        vec4 texel = texture2D(uMap, vUv);
        vec3 color = texel.rgb;
        if (uSrgbDecode > 0.5) color = decodeSrgb(color);
        else if (uSrgbDecode < -0.5) color = encodeSrgb(color);
        if (uPremultiply > 0.5) color *= texel.a;
        else if (uPremultiply < -0.5) color /= max(texel.a, 0.000001);
        gl_FragColor = vec4(color, texel.a);
      }
    `,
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
  private readonly puppetAtlasSamplerTextures = new Map<string, THREE.Texture>();
  private readonly flowSamplerTextures = new Map<string, THREE.Texture>();
  private readonly wpeProgramsByKey = new Map<string, WpeProgram>();
  private readonly wpeProgramByPass = new Map<string, WpeProgram>();
  private readonly wpeProgramErrors = new Map<string, string>();
  /** A shader/FBO validation read is synchronous in WebGL. Validate each
   * prepared pass once, not after every animated draw. */
  private readonly validatedWpePasses = new Set<string>();
  private executor?: SceneRenderExecutor;
  private finalSceneResourceId?: string;
  private lastSceneTarget?: THREE.WebGLRenderTarget;
  private readonly wpeSamplerUvScale = new Map<number, [number, number]>();
  /** Stateful, recognised WPE audio constants keyed by pass and property. */
  private compatibilityGraph: RenderGraphIR | undefined;
  private compatibilityConfigured = false;
  private readonly compatibilityEvaluator = new SceneFrameEvaluator();
  private evaluatedFrame: SceneEvaluatedFrame | undefined;
  /** Material-declared samplers that cannot be resolved before program
   * creation.  Keeping this separate from a driver compile error lets us
   * isolate the Effect without ever submitting an invalid program to WebGL. */
  private readonly wpePreflightFailures = new Map<string, { name: string; property?: string }>();
  private readonly wpeFramebufferSamplerPasses = new Set<string>();
  /** Enables immediate per-pass readback (acceptance capture only): without
   * it, dumps are taken after pool reuse and no longer show what the pass
   * actually wrote. */
  recordPassDumps = false;
  /** Optional resource prefixes restrict an opt-in debug dump at its source. */
  passDumpResourcePrefixes: readonly string[] | undefined;
  /** Selected node ids also include their final SceneColor write, whose
   * resource id is globally versioned rather than node-prefixed. */
  passDumpNodeIds: readonly string[] | undefined;
  /**
   * Captures a compact execution-time probe for acceptance reports without
   * retaining or reading back the full pass target.  Full dumps remain opt-in:
   * a 5120x1440 target per pass makes a routine time-series capture appear to
   * keep capturing long after its PNG pair has been written.
   */
  recordPassProbes = false;
  private readonly frameDumps = new Map<string, { width: number; height: number; pixels: Uint8Array; mean: [number, number, number, number] }>();
  private passProbeTarget?: THREE.WebGLRenderTarget;
  private readonly failedEffectKeys = new Set<string>();
  private readonly fallbackPassIds = new Set<string>();
  private readonly atomicSkippedPassIds = new Set<string>();
  private readonly failedEffectFallbacks = new Map<string, "transparent" | "passthrough">();
  private readonly drawnResources = new Set<string>();
  private readonly initializedTargets = new WeakSet<THREE.WebGLRenderTarget>();
  physicalAliasesEnabled = true;
  physicalTargetCopiesEnabled = true;
  physicalAliasPassIds?: ReadonlySet<string>;
  /** Scratch targets used only for a single guarded draw; never retain them
   * across frames or they become an unbounded source of GPU memory pressure. */
  private readonly feedbackScratchTargets: THREE.WebGLRenderTarget[] = [];
  private pooledBytes = 0;
  private static readonly MAX_POOLED_BYTES = 256 * 1024 * 1024;
  /** Last scene-output target, pinned across the frame boundary so the pool
   * budget can never dispose it before present/readback completes. Released
   * (pooled or disposed) only when the next frame starts. */
  private pinnedSceneTarget?: THREE.WebGLRenderTarget;
  private peakPooledBytes = 0;
  private sceneOutputSlots = 0;
  /** Design-resolution total; diagnostics expose the active physical total. */
  private sceneOutputBytes = 0;
  /** All graph targets use one physical scale per frame. Logical design-space
   * coordinates remain unchanged, so this is a raster-resolution decision,
   * not a change to authored layout or WPE effect constants. */
  private targetRenderScale = 1;
  /** Current centred cover window, captured before graph execution so a
   * terminal WPE layer can emit an oracle-comparable presentation MVP. */
  private presentUvScale: [number, number] = [1, 1];
  /** CPU submission timing; this intentionally does not call readback or a
   * GPU timer query, so enabling it cannot itself introduce frame stalls. */
  private lastFrameCpuMs = 0;
  private meanFrameCpuMs = 0;
  private peakFrameCpuMs = 0;
  private timedFrameCount = 0;
  /** GPU timings are resolved a few frames late; no readback or CPU stall. */
  private gpuTimerExtension: GpuTimerQueryExtension | null | undefined;
  private readonly pendingGpuFrameQueries: WebGLQuery[] = [];
  private readonly gpuFrameSamplesMs: number[] = [];
  private lastGpuFrameMs = 0;
  private firstEffectFailure?: Record<string, unknown>;
  /** First failure for every effect instance, retained across later frames so
   * acceptance reports do not lose the original cause to replayedFallback. */
  private readonly effectFailuresByKey = new Map<string, Record<string, unknown>>();
  private readonly resourceKindById = new Map<string, RenderResourceIR["kind"]>();
  private readonly resourceDescriptorsById = new Map<string, RenderResourceIR>();
  private readonly passByOutput = new Map<string, RenderPassIR>();
  private readonly passById = new Map<string, RenderPassIR>();
  /** Execution-order guard for identity fallback resolution. A resource graph
   * may only bypass to work that has already run in this frame; following a
   * producer later in the pass list aliases a future (and often pooled) FBO
   * into the current pass. */
  private readonly passOrderById = new Map<string, number>();
  private activePassOrder = Number.POSITIVE_INFINITY;
  /** Opt-in CPU pass attribution. It never issues GPU timer queries/readback. */
  profilePasses = false;
  private readonly passCosts = new Map<string, { calls: number; cpuMs: number; peakMs: number }>();
  private targetAllocations = 0;
  private targetReuses = 0;
  private targetDisposals = 0;
  private targetAllocatedBytes = 0;

  resetPerformanceEvidence() {
    this.passCosts.clear();
    this.targetAllocations = this.targetReuses = this.targetDisposals = this.targetAllocatedBytes = 0;
    this.lastFrameCpuMs = this.meanFrameCpuMs = this.peakFrameCpuMs = this.timedFrameCount = 0;
  }
  /** Base texture resource for each node. Used to keep sparse Puppet atlases
   * out of node-local image-effect targets until mesh materialization exists. */
  private readonly baseOutputByNode = new Map<string, string>();
  /** Base outputs that must be cropped/animated into their logical node
   * target before a downstream WPE image effect consumes them. */
  private readonly nodeLocalBaseOutputs = new Set<string>();
  /** Set at raster time; later effect outputs resolve this ancestor to recover
   * the world rectangle onto which their node-local result must be composed. */
  private readonly puppetRasterBoundsByOutput = new Map<string, PuppetRasterBounds>();
  /**
   * A procedural-worley pass whose result flows directly into a scene final
   * composite is a SceneColor material, not a node-local image filter.  Keep
   * the graph dependency explicit, then execute it over the final node mesh
   * with an immutable scene snapshot (the same coordinate contract as the
   * legacy composition scheduler).
   */
  private readonly proceduralSceneCompositeByOutput = new Map<string, RenderPassIR>();
  private readonly lightingProfileByNode = new Map<string, { lighting: boolean; reflection: boolean }>();
  private lastEvents: RenderExecutionEvent[] = [];
  private readonly skippedKinds = new Set<string>();
  private readonly host: ResourceGraphBackendHost;
  private disposed = false;
  private preparationCancelled = false;

  private graphFinalMaterial(
    nodeId: string,
    sourceMaterial: GraphMaterialState | undefined,
    texture: THREE.Texture,
  ): THREE.Material {
    if (sourceMaterial?.kind === "shader" && sourceMaterial.userData.sceneBaseMaterial === true) {
      const material = this.graphMaterials.acquire(`base:${nodeId}`, sourceMaterial);
      const sourceUniforms = sourceMaterial.uniforms;
      if (material.uniforms.uMap) material.uniforms.uMap.value = texture;
      // A direct atlas texture keeps the source material's TEXS transform.
      // An effect result is already node-local, so the original atlas crop
      // must not be applied a second time to its render target.
      const usesSourceAtlas = texturesShareImageSource(sourceUniforms.uMap?.value as THREE.Texture | undefined, texture);
      const repeat = material.uniforms.uUvRepeat?.value as THREE.Vector2 | undefined;
      const offset = material.uniforms.uUvOffset?.value as THREE.Vector2 | undefined;
      if (usesSourceAtlas) {
        const sourceRepeat = sourceUniforms.uUvRepeat?.value as THREE.Vector2 | undefined;
        const sourceOffset = sourceUniforms.uUvOffset?.value as THREE.Vector2 | undefined;
        repeat?.copy(sourceRepeat ?? new THREE.Vector2(1, 1));
        offset?.copy(sourceOffset ?? new THREE.Vector2(0, 0));
      } else {
        repeat?.set(1, 1);
        offset?.set(0, 0);
      }
      return material;
    }
    return this.layerMaterial;
  }

  /** Mirror a runtime layer into the graph-owned composition scene while
   * preserving bounded GPU instances (for translated audio bars). */
  private graphLayerMesh(nodeId: string, sourceMesh: GraphDrawState, material: THREE.Material) {
    const sourceInstances = sourceMesh.instances;
    const sourceInstanced = sourceInstances !== undefined;
    let mesh = this.layerMeshes.get(nodeId);
    const instanceShapeChanged = sourceInstanced !== (mesh instanceof THREE.InstancedMesh)
      || (sourceInstances && mesh instanceof THREE.InstancedMesh && mesh.instanceMatrix.count !== sourceInstances.matrix.values.length / sourceInstances.matrix.itemSize);
    if (!mesh || mesh.geometry !== sourceMesh.geometry || instanceShapeChanged) {
      mesh?.removeFromParent();
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
      mesh = sourceInstances
        ? new THREE.InstancedMesh(sourceMesh.geometry, material, sourceInstances.matrix.values.length / sourceInstances.matrix.itemSize)
        : new THREE.Mesh(sourceMesh.geometry, material);
      mesh.matrixAutoUpdate = false;
      mesh.matrixWorldAutoUpdate = false;
      mesh.frustumCulled = sourceMesh.frustumCulled;
      this.layerMeshes.set(nodeId, mesh);
      this.layerScene.add(mesh);
    }
    mesh.material = material;
    mesh.matrix.copy(sourceMesh.matrixWorld);
    mesh.matrixWorld.copy(sourceMesh.matrixWorld);
    if (sourceInstanced && mesh instanceof THREE.InstancedMesh) {
      mesh.count = sourceInstances!.count;
      mesh.instanceMatrix.array.set(sourceInstances!.matrix.values);
      mesh.instanceMatrix.needsUpdate = true;
      const color = sourceInstances!.color;
      if (color) {
        if (!mesh.instanceColor || mesh.instanceColor.array.length !== color.values.length) {
          // Releasing the mesh also releases its old instance attribute uploads.
          if (mesh.instanceColor) mesh.dispose();
          mesh.instanceColor = new THREE.InstancedBufferAttribute(color.values.slice(), color.itemSize, color.normalized, color.meshPerAttribute);
        } else mesh.instanceColor.array.set(color.values);
        mesh.instanceColor.needsUpdate = true;
      } else if (mesh.instanceColor) { mesh.dispose(); mesh.instanceColor = null; }
    }
    return mesh;
  }

  /** Read the evaluated source UV ABI without borrowing mutable uniforms from
   * the runtime material. Shader-backed generic/animated images carry their
   * transform in uUvRepeat/uUvOffset; plain images carry it on Texture. */
  private baseTextureUvTransform(nodeId: string, texture: THREE.Texture, pass: RenderPassIR): { scale: THREE.Vector2; offset: THREE.Vector2 } {
    const sourceMaterial = this.nodeState(nodeId)?.material;
    let runtimeScale = texture.repeat.clone();
    let runtimeOffset = texture.offset.clone();
    if (sourceMaterial?.kind === "shader") {
      const sourceMap = sourceMaterial.uniforms.uMap?.value;
      const repeat = sourceMaterial.uniforms.uUvRepeat?.value;
      const offset = sourceMaterial.uniforms.uUvOffset?.value;
      if (texturesShareImageSource(sourceMap as THREE.Texture | undefined, texture) && repeat instanceof THREE.Vector2 && offset instanceof THREE.Vector2) {
        runtimeScale = repeat.clone();
        runtimeOffset = offset.clone();
      }
    }
    // A successfully materialized legacy effect surface already presents an
    // identity node-local texture. Only the explicit allocation-failure path
    // loses its runtime autosize transform and needs the compiled sampler as
    // recovery; applying it unconditionally crops that surface a second time.
    const declaredScale = sourceMaterial?.userData.sceneEffectPipelineAllocationFailed === true
      ? pass.samplers.find((sampler) => sampler.name === "g_Texture0")?.uvScale
      : undefined;
    const resolved = resolveWpeBaseTextureUvWindow(
      [runtimeScale.x, runtimeScale.y],
      [runtimeOffset.x, runtimeOffset.y],
      declaredScale,
    );
    return {
      scale: new THREE.Vector2(resolved.scale[0], resolved.scale[1]),
      offset: new THREE.Vector2(resolved.offset[0], resolved.offset[1]),
    };
  }

  /**
   * Dynamic Puppet positions are rewritten every frame, so BufferGeometry's
   * cached bounds are not trustworthy. Compute the live world-space envelope
   * directly from the position attribute, then expand it to the authored
   * node-target aspect ratio. The same rectangle is used to rasterize and to
   * put the finished effect texture back into the design-space accumulator.
   */
  private puppetRasterBounds(sourceMesh: GraphDrawState, target: THREE.WebGLRenderTarget): PuppetRasterBounds | undefined {
    const positions = sourceMesh.geometry.getAttribute("position");
    if (!positions || positions.count === 0) return undefined;
    const point = new THREE.Vector3();
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.NEGATIVE_INFINITY;
    let bottom = Number.POSITIVE_INFINITY;
    for (let index = 0; index < positions.count; index += 1) {
      point.fromBufferAttribute(positions, index).applyMatrix4(sourceMesh.matrixWorld);
      left = Math.min(left, point.x);
      right = Math.max(right, point.x);
      bottom = Math.min(bottom, point.y);
      top = Math.max(top, point.y);
    }
    if (![left, right, top, bottom].every(Number.isFinite)) return undefined;
    let width = Math.max(1e-3, right - left);
    let height = Math.max(1e-3, top - bottom);
    const aspect = Math.max(1e-3, target.width / Math.max(1, target.height));
    if (width / height > aspect) height = width / aspect;
    else width = height * aspect;
    const centerX = (left + right) * 0.5;
    const centerY = (top + bottom) * 0.5;
    // Half a source pixel guards the animated silhouette against numerical
    // clipping at the target edge without changing authored node placement.
    const padding = Math.max(width / Math.max(1, target.width), height / Math.max(1, target.height)) * 0.5;
    return {
      left: centerX - width * 0.5 - padding,
      right: centerX + width * 0.5 + padding,
      bottom: centerY - height * 0.5 - padding,
      top: centerY + height * 0.5 + padding,
    };
  }

  private puppetRasterAncestor(resourceId: string | undefined, visited = new Set<string>()): PuppetRasterBounds | undefined {
    if (!resourceId || visited.has(resourceId)) return undefined;
    visited.add(resourceId);
    const direct = this.puppetRasterBoundsByOutput.get(resourceId);
    if (direct) return direct;
    const producer = this.passByOutput.get(resourceId);
    if (!producer) return undefined;
    for (const input of producer.inputs) {
      const bounds = this.puppetRasterAncestor(input, visited);
      if (bounds) return bounds;
    }
    return undefined;
  }

  /** Exact screen projection represented by an intermediate image-effect
   * texture. Puppet passes already own an axis-aligned materialized raster;
   * ordinary image effects derive the same unit-quad contract from the live
   * layer geometry and world matrix. */
  private effectTextureProjectionMatrix(pass: RenderPassIR): THREE.Matrix4 | undefined {
    const puppetBounds = pass.nodeId && this.host.nodeIsPuppet?.(pass.nodeId)
      ? this.puppetRasterAncestor(pass.inputs[0])
      : undefined;
    if (puppetBounds) {
      return wpeEffectTextureProjectionMatrix(puppetBounds, this.host.designSize(), this.presentUvScale);
    }
    const sourceMesh = pass.nodeId ? this.nodeState(pass.nodeId) : undefined;
    const position = sourceMesh?.geometry.getAttribute("position");
    if (!sourceMesh || !position || position.count === 0) return undefined;
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.POSITIVE_INFINITY;
    let top = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < position.count; index += 1) {
      left = Math.min(left, position.getX(index));
      right = Math.max(right, position.getX(index));
      bottom = Math.min(bottom, position.getY(index));
      top = Math.max(top, position.getY(index));
    }
    if (![left, right, bottom, top].every(Number.isFinite) || right <= left || top <= bottom) return undefined;
    this.designCamera.updateMatrixWorld();
    const localUnitToLayer = new THREE.Matrix4()
      .makeTranslation((left + right) * 0.5, (bottom + top) * 0.5, 0)
      .multiply(new THREE.Matrix4().makeScale((right - left) * 0.5, (top - bottom) * 0.5, 1));
    const designMvp = new THREE.Matrix4()
      .multiplyMatrices(this.designCamera.projectionMatrix, this.designCamera.matrixWorldInverse)
      .multiply(sourceMesh.matrixWorld)
      .multiply(localUnitToLayer);
    return wpeLayerMvpAtPresent(designMvp, this.presentUvScale);
  }

  private puppetCompositeMesh(nodeId: string): THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial> {
    let mesh = this.puppetCompositeMeshes.get(nodeId);
    if (!mesh) {
      mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, toneMapped: false }),
      );
      // A Puppet's displayed bounds are derived from the animated mesh, not
      // from this unit-plane proxy.  The proxy's original bounding sphere is
      // therefore meaningless once it is positioned/scaled in design space;
      // never let frustum culling silently remove a valid head/limb layer.
      mesh.frustumCulled = false;
      this.puppetCompositeMeshes.set(nodeId, mesh);
      this.puppetCompositeScene.add(mesh);
    }
    return mesh;
  }

  constructor(host: ResourceGraphBackendHost) {
    this.host = host;
    this.fullscreenScene.add(new THREE.Mesh(this.quad, this.blitMaterial));
    this.designCamera.position.z = 10_000;
    this.designCamera.lookAt(0, 0, 0);
    this.puppetRasterCamera.position.z = 10_000;
    this.puppetRasterCamera.lookAt(0, 0, 0);
  }

  get frameConstantBindings(): ReadonlyMap<string, readonly WpeUniformBinding[]> {
    return new Map([...this.wpeProgramByPass].map(([id, program]) => [id, program.uniforms]));
  }

  prepare(executor: SceneRenderExecutor, graph: RenderGraphIR) {
    this.executor = executor;
    this.compatibilityGraph = graph;
    this.compatibilityConfigured = false;
    this.clearDrawResources();
    // A backend instance is reused by the desktop acceptance harness.  Do not
    // carry RawShaderMaterials across graph preparations: a pass may have
    // become preflight-ineligible (for example an unavailable virtual FBO
    // sampler) since the previous graph.  Retaining its material lets Three
    // compile the stale shader during a later render and defeats isolation.
    for (const program of this.wpeProgramsByKey.values()) {
      program.material.dispose();
    }
    this.wpeProgramsByKey.clear();
    this.externalTextureByResource.clear();
    this.skippedKinds.clear();
    this.finalSceneResourceId = undefined;
    this.resourceKindById.clear();
    this.resourceDescriptorsById.clear();
    this.persistentEffectKeyByResource.clear();
    this.persistentInitialByResource.clear();
    this.initializedPersistentEffectKeys.clear();
    for (const { target, owned } of this.pendingHistoryWrites.values()) if (owned) target.dispose();
    this.pendingHistoryWrites.clear();
    this.currentHistoryWrites.clear();
    this.historyCommits.reset();
    this.hasPendingSceneHistory = false;
    this.passByOutput.clear();
    this.passById.clear();
    this.passOrderById.clear();
    this.frameNodeIds.clear();
    for (const pass of graph.passes) if (pass.nodeId) this.frameNodeIds.add(pass.nodeId);
    this.baseOutputByNode.clear();
    this.nodeLocalBaseOutputs.clear();
    this.puppetRasterBoundsByOutput.clear();
    this.proceduralSceneCompositeByOutput.clear();
    this.lightingProfileByNode.clear();
    this.wpeProgramByPass.clear();
    this.wpeProgramErrors.clear();
    this.validatedWpePasses.clear();
    this.clearGpuFrameQueries();
    this.wpePreflightFailures.clear();
    this.wpeFramebufferSamplerPasses.clear();
    this.historyPendingTarget?.dispose();
    this.historyPendingTarget = undefined;
    this.historyTarget?.dispose();
    this.historyTarget = undefined;
    this.historyTargetUsed = false;
    for (const target of this.persistentEffectTargets.values()) target.dispose();
    this.persistentEffectTargets.clear();
    this.persistentEffectTargetSet.clear();
    this.failedEffectKeys.clear();
    this.failedEffectFallbacks.clear();
    this.firstEffectFailure = undefined;
    this.effectFailuresByKey.clear();
    for (const resource of graph.resources) {
      this.resourceKindById.set(resource.id, resource.kind);
      this.resourceDescriptorsById.set(resource.id, resource);
      if (resource.persistenceKey) {
        this.persistentEffectKeyByResource.set(resource.id, resource.persistenceKey);
        this.persistentInitialByResource.set(resource.id, resource.historyInitial ?? "effect-input");
      }
    }
    {
      const sceneSlots = new Set<number>();
      let sceneBytes = 0;
      for (const resource of graph.resources) {
        if (resource.kind !== "scene-output") continue;
        if (resource.allocation && !sceneSlots.has(resource.allocation.slot)) {
          sceneSlots.add(resource.allocation.slot);
          sceneBytes += resource.width * resource.height * (this.targetType(resource) === THREE.HalfFloatType ? 8 : 4);
        }
      }
      this.sceneOutputSlots = sceneSlots.size;
      this.sceneOutputBytes = sceneBytes;
    }
    for (const [passOrder, pass] of graph.passes.entries()) {
      this.passById.set(pass.id, pass);
      this.passOrderById.set(pass.id, passOrder);
      if (pass.output) this.passByOutput.set(pass.output, pass);
      if ((pass.kind === "base-texture" || pass.kind === "video-texture") && pass.nodeId) {
        this.lightingProfileByNode.set(pass.nodeId, genericImageLightingProfile(pass));
        if (pass.output) this.baseOutputByNode.set(pass.nodeId, pass.output);
      }
    }
    for (const [nodeId, baseOutput] of this.baseOutputByNode) {
      if (baseTextureNeedsNodeLocalRaster(graph, baseOutput, nodeId)) this.nodeLocalBaseOutputs.add(baseOutput);
    }
    for (const pass of graph.passes) {
      if (pass.kind === "video-texture" && pass.output) this.nodeLocalBaseOutputs.add(pass.output);
    }
    for (const pass of graph.passes) {
      if (pass.kind !== "procedural-worley" || !pass.output) continue;
      if (graph.passes.some((consumer) => consumer.kind === "final-composite" && consumer.inputs[0] === pass.output)) {
        this.proceduralSceneCompositeByOutput.set(pass.output, pass);
      }
    }
    const [designWidth, designHeight] = this.host.designSize();
    this.designCamera.left = 0;
    this.designCamera.right = designWidth;
    this.designCamera.top = designHeight;
    this.designCamera.bottom = 0;
    this.designCamera.updateProjectionMatrix();
    for (const resource of graph.resources) {
      if (resource.kind !== "external-texture" || !resource.logicalName) continue;
      const match = /^materials\/_rt_imageLayerComposite_(.+)_a\.tex$/i.exec(resource.logicalName);
      if (!match) continue;
      const texture = this.host.nodeTexture(match[1]!);
      if (texture) this.externalTextureByResource.set(resource.id, texture);
    }
    for (const pass of graph.passes) {
      // A package-authored single-pass image base is represented as a layer
      // wpe-shader rather than base-texture.  Its first graph input is still
      // the node's external albedo and must be backed by the runtime texture;
      // effect wpe-shaders consume temporary outputs and do not match this
      // resource-kind guard.
      if (
        pass.nodeId
        && (pass.kind === "base-texture" || pass.kind === "video-texture" || pass.kind === "wpe-shader")
        && pass.geometry === "layer"
        && this.resourceKindById.get(pass.inputs[0] ?? "") === "external-texture"
      ) {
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
    if (this.disposed || this.preparationCancelled) return;
    const loader = new THREE.TextureLoader();
    const paths = new Map<string, { flipY: boolean; lutTable: boolean; repeat: boolean }>();
    for (const pass of graph.passes) {
      if (!GRAPH_BACKEND_PASS_KINDS.has(pass.kind)) continue;
      for (const sampler of pass.samplers) {
        if (!sampler.textureId) continue;
        // LUT atlases are data tables: the shader's tile rows start at the
        // image's top row (verified against the CPU reference on fixture-3),
        // so they must not be flipped at upload.
        const existing = paths.get(sampler.textureId);
        const lutTable = pass.kind === "lut-color-grade";
        const repeat = wpeAuxiliarySamplerRepeats(pass.kind, sampler.name, sampler.textureId);
        // One converted TEX can be referenced by more than one pass. LUT
        // semantics win for the shared upload: its atlas is an encoded colour
        // lookup table, not an auxiliary normal/flow map.
        paths.set(sampler.textureId, {
          flipY: lutTable ? false : (existing?.flipY ?? true),
          lutTable: existing?.lutTable === true || lutTable,
          repeat: existing?.repeat === true || repeat,
        });
      }
    }
    await Promise.all([...paths].map(([path, options]) => this.prepareSamplerTexture(loader, path, options)));
    if (this.disposed || this.preparationCancelled) return;
    await this.prepareWpePrograms(graph);
  }

  private async prepareSamplerTexture(
    loader: THREE.TextureLoader,
    path: string,
    { flipY, lutTable, repeat }: { flipY: boolean; lutTable: boolean; repeat: boolean },
  ): Promise<void> {
    if (this.disposed || this.preparationCancelled || this.samplerTextures.has(path.toLowerCase())) return;
    const mediaTexture = this.host.artifactTexture?.(path);
    if (mediaTexture) {
      this.samplerTextures.set(path.toLowerCase(), mediaTexture);
      return;
    }
    const artifact = this.host.artifact?.(path);
    const url = artifact?.url ?? this.host.artifactUrl(path);
    if (!url) return;
    try {
      const texture = artifact?.channelLayout === "rg" && artifact.channelUrl && artifact.channelGUrl
        ? await this.loadRgSamplerTexture(artifact.channelUrl, artifact.channelGUrl)
        : await loader.loadAsync(url);
      if (this.disposed || this.preparationCancelled) { texture.dispose(); return; }
      texture.flipY = flipY;
      if (lutTable) configureWpeLutTexture(texture, this.host.renderer.capabilities.getMaxAnisotropy());
      else {
        texture.colorSpace = THREE.NoColorSpace;
        texture.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
      }
      texture.needsUpdate = true;
      this.samplerTextures.set(path.toLowerCase(), texture);
      this.host.registerTexture(texture);
    } catch { /* missing samplers surface as pass debug errors */ }
  }

  private async loadRgSamplerTexture(redUrl: string, greenUrl: string): Promise<THREE.DataTexture> {
    const loader = new THREE.ImageLoader();
    const [redImage, greenImage] = await Promise.all([
      loader.loadAsync(redUrl),
      loader.loadAsync(greenUrl),
    ]);
    if (redImage.width !== greenImage.width || redImage.height !== greenImage.height) {
      throw new Error("RG sampler channel dimensions do not match");
    }
    const read = (image: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("RG sampler canvas is unavailable");
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const data = packWpeRgSamplerPixels(read(redImage), read(greenImage));
    const texture = new THREE.DataTexture(
      data,
      redImage.width,
      redImage.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    texture.unpackAlignment = 1;
    texture.userData.wpeRgSampler = true;
    return texture;
  }

  private puppetAtlasSamplerTexture(texture: THREE.Texture): THREE.Texture {
    const existing = this.puppetAtlasSamplerTextures.get(texture.uuid);
    if (existing) return existing;
    // A character-sheet mask shares the MDL atlas's top-down UV domain.
    // Keep this clone separate from ordinary image/effect samplers, which
    // can reference the same TEX in a bottom-left raster domain.
    const adapted = texture.clone();
    adapted.flipY = false;
    adapted.needsUpdate = true;
    this.puppetAtlasSamplerTextures.set(texture.uuid, adapted);
    this.host.registerTexture(adapted);
    return adapted;
  }

  private flowSamplerTexture(texture: THREE.Texture): THREE.Texture {
    if (texture.userData.wpeRgSampler !== true || !(texture instanceof THREE.DataTexture)) return texture;
    const existing = this.flowSamplerTextures.get(texture.uuid);
    if (existing) return existing;
    const image = texture.image as { data?: Uint8Array; width?: number; height?: number };
    if (!(image.data instanceof Uint8Array) || !image.width || !image.height) return texture;
    const data = image.data.slice();
    for (let offset = 0; offset < data.length; offset += 4) {
      data[offset + 1] = Math.max(0, Math.min(255, 254 - data[offset + 1]!));
    }
    const adapted = new THREE.DataTexture(
      data,
      image.width,
      image.height,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    adapted.name = `${texture.name || texture.uuid}:flow-top-left-to-bottom-left`;
    adapted.colorSpace = THREE.NoColorSpace;
    adapted.flipY = texture.flipY;
    adapted.wrapS = texture.wrapS;
    adapted.wrapT = texture.wrapT;
    adapted.minFilter = texture.minFilter;
    adapted.magFilter = texture.magFilter;
    adapted.generateMipmaps = false;
    adapted.unpackAlignment = 1;
    adapted.needsUpdate = true;
    this.flowSamplerTextures.set(texture.uuid, adapted);
    this.host.registerTexture(adapted);
    return adapted;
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
        if (this.disposed || this.preparationCancelled) return undefined;
        sourceCache.set(key, source);
        return source;
      } catch {
        return undefined;
      }
    };
    for (const pass of graph.passes) {
      if (this.disposed || this.preparationCancelled) return;
      if (!WPE_PROGRAM_KINDS.has(pass.kind) || !pass.sourceShaderPaths) continue;
      const { vertex, fragment } = pass.sourceShaderPaths;
      const [vertexSource, fragmentSource] = await Promise.all([load(vertex), load(fragment)]);
      if (this.disposed || this.preparationCancelled) return;
      if (!vertexSource || !fragmentSource) {
        this.wpeProgramErrors.set(pass.id, `shader-source-missing:${!vertexSource ? vertex : fragment}`);
        continue;
      }
      const resolveInclude = (name: string) => sourceCache.get(name.replaceAll("\\", "/").toLowerCase()) ?? null;
      const configuredCombos = Array.isArray(pass.combos) ? {} : pass.combos;
      // Compile-time combos must be identical across stages. In-file [COMBO]
      // defaults can disagree between .vert and .frag (circular_text defaults
      // AUTO_SCALE=0 in the vertex but 1 in the fragment); the fragment's
      // authored default wins on disagreement, pass combos always win overall.
      const vertexComboDefinitions = harvestWpeCombos(vertexSource);
      const fragmentComboDefinitions = harvestWpeCombos(fragmentSource);
      const vertexDefaults = Object.fromEntries(vertexComboDefinitions.map((combo) => [combo.name, combo.defaultValue]));
      const fragmentDefaults = Object.fromEntries(fragmentComboDefinitions.map((combo) => [combo.name, combo.defaultValue]));
      for (const [name, value] of Object.entries(vertexDefaults)) {
        if (name in fragmentDefaults && fragmentDefaults[name] !== value) {
          this.debugStates.push({ passId: pass.id, comboDivergence: { name, vertex: value, fragment: fragmentDefaults[name], resolved: fragmentDefaults[name] } });
        }
      }
      const stageCombos = resolveWpeComboRequirements(
        [...vertexComboDefinitions, ...fragmentComboDefinitions],
        { ...vertexDefaults, ...fragmentDefaults },
        configuredCombos,
      );
      let processedVertex = processWpeShader(vertexSource, { stage: "vertex", combos: stageCombos, resolveInclude });
      let processedFragment = processWpeShader(fragmentSource, { stage: "fragment", combos: stageCombos, resolveInclude });
      // A virtual sampler declared by the material is the authoritative switch
      // for its guarded ABI branch.  WE commonly omits ENABLE from the pass
      // combo object and infers it from a textbuffer/framebuffer binding.
      const effectiveCombos = this.wpeEffectiveCombos(pass, [...processedVertex.uniforms, ...processedFragment.uniforms], stageCombos);
      if (JSON.stringify(effectiveCombos) !== JSON.stringify(stageCombos)) {
        processedVertex = processWpeShader(vertexSource, { stage: "vertex", combos: effectiveCombos, resolveInclude });
        processedFragment = processWpeShader(fragmentSource, { stage: "fragment", combos: effectiveCombos, resolveInclude });
      }
      const declaredUniforms = [...processedVertex.uniforms, ...processedFragment.uniforms];
      const activeUniforms = declaredUniforms.filter((uniform) => uniform.type !== "sampler2D"
        // Engine include macros such as blur13a expand to g_Texture0 after our
        // lightweight active-code scan. The primary framebuffer sampler is
        // always safely supplied by the effect chain, so retain it even when
        // its only reference is indirect through a macro body.
        || uniform.name === "g_Texture0"
        || wpeActiveCodeReferencesIdentifier(processedVertex.source, uniform.name)
        || wpeActiveCodeReferencesIdentifier(processedFragment.source, uniform.name));
      // A Material can leave a sampler slot unbound and intentionally rely on
      // the `default` embedded in its WPE shader declaration.  The manifest
      // preparer promotes that default to an Engine asset, so preload it by
      // logical path before preflight/execution.  This is semantic ABI work,
      // not an effect-name branch: the same rule serves every package shader.
      const defaultLoader = new THREE.TextureLoader();
      await Promise.all(activeUniforms.flatMap((uniform) => {
        if (uniform.type !== "sampler2D") return [];
        const path = wpeSamplerDefaultTexturePath(uniform.textureDefault);
        return path ? [this.prepareSamplerTexture(defaultLoader, path, { flipY: true, lutTable: false, repeat: true })] : [];
      }));
      if (this.disposed || this.preparationCancelled) return;
      if (activeUniforms.some((uniform) => uniform.type === "sampler2D" && uniform.property === "framebuffer")) {
        this.wpeFramebufferSamplerPasses.add(pass.id);
      }
      // An _rt_* entry is not a file-backed texture: it must be supplied by
      // an upstream graph resource.  Do not compile a shader when a declared
      // auxiliary slot has neither an authored bind nor a loaded texture.
      // Otherwise a conditional branch can silently disappear during shader
      // preprocessing, and a generator such as circular_text turns into an
      // accidental scene-copy layer. g_Texture0 may legitimately be the
      // implicit `previous` chain, so only auxiliary slots are preflighted.
      const unavailableSampler = pass.samplers.find((sampler) => {
        const index = wpeSamplerIndex(sampler.name);
        const uniform = index === undefined
          ? undefined
          : activeUniforms.find((candidate) => candidate.name === `g_Texture${index}`);
        // A material may advertise all of its optional texture slots while
        // the active permutation compiles only a subset of them.  The
        // desktop runtime does not require an asset for a sampler hidden by
        // its [COMBO] guard, and treating it as required here incorrectly
        // atomically rejects otherwise valid effects (the common
        // g_Texture1/2 full-library failure).  A live shader uniform remains
        // mandatory; virtual framebuffer/text samplers are enabled earlier
        // by wpeEffectiveCombos before this check is evaluated.
        if (!uniform || !this.wpeUniformEnabled({ defines: effectiveCombos } as WpeProgram, uniform)) return false;
        return index !== undefined
          && index > 0
          && !pass.binds?.some((bind) => bind.index === index)
          && !sampler.resourceId
          && !(pass.sceneColorInput && wpeSamplerDefaultTexturePath(sampler.textureId)?.toLowerCase() === "materials/_rt_fullframebuffer.tex")
          && !this.samplerTextures.has(sampler.textureId.toLowerCase())
          && !builtinWpeSamplerDefault(sampler.textureId);
      });
      if (unavailableSampler) {
        const index = wpeSamplerIndex(unavailableSampler.name)!;
        const name = `g_Texture${index}`;
        const property = activeUniforms.find((uniform) => uniform.name === name)?.property;
        this.wpePreflightFailures.set(pass.id, { name, property });
        this.wpeProgramErrors.set(pass.id, `sampler-missing:${name}`);
        continue;
      }
      // Preprocessing diagnostics include documented repairs (such as a
      // dropped unmatched #endif and writable-varying rewrite). Their emitted
      // GLSL is still valid input for WebGL; a real driver error is trapped at
      // draw time and isolated per effect.
      if (!processedVertex.source || !processedFragment.source) {
        this.wpeProgramErrors.set(pass.id, "shader-preprocess-failed:empty-source");
        continue;
      }
      const varyingAbi = reconcileWpeVaryingAbi(processedVertex.source, processedFragment.source);
      const semanticVaryingConflict = varyingAbi.mismatches.find((mismatch) => mismatch.resolution === "semantic-conflict");
      if (semanticVaryingConflict) {
        this.wpeProgramErrors.set(pass.id, `varying-type-mismatch:${semanticVaryingConflict.name}:${semanticVaryingConflict.vertexType}/${semanticVaryingConflict.fragmentType}`);
        this.debugStates.push({ passId: pass.id, varyingAbi: varyingAbi.mismatches });
        continue;
      }
      if (varyingAbi.mismatches.length > 0) {
        this.debugStates.push({ passId: pass.id, varyingAbi: varyingAbi.mismatches });
      }
      const key = `${vertex}\u0000${fragment}\u0000${JSON.stringify(effectiveCombos)}`;
      const cached = this.wpeProgramsByKey.get(key);
      if (cached) {
        this.wpeProgramByPass.set(pass.id, cached);
        continue;
      }
      const uniforms = new Map<string, WpeUniformBinding>();
      for (const uniform of activeUniforms) uniforms.set(uniform.name, uniform);
      const material = new THREE.RawShaderMaterial({
        uniforms: Object.fromEntries([...uniforms.values()].map((uniform) => [uniform.name, { value: this.wpeUniformDefault(uniform) }])),
        vertexShader: varyingAbi.vertexSource.replace(/^\s*#version\s+300\s+es\s*/i, ""),
        fragmentShader: varyingAbi.fragmentSource.replace(/^\s*#version\s+300\s+es\s*/i, ""),
        glslVersion: THREE.GLSL3,
        blending: THREE.NoBlending,
        depthTest: false,
        depthWrite: false,
        transparent: false,
        toneMapped: false,
      });
      material.name = `wpe:${pass.sourceShader ?? pass.id}`;
      const program = { material, uniforms: [...uniforms.values()], defines: processedFragment.defines };
      this.wpeProgramsByKey.set(key, program);
      this.wpeProgramByPass.set(pass.id, program);
    }
  }

  /** Derive guarded sampler combos from the material's declared slot ABI. */
  private wpeEffectiveCombos(
    pass: RenderPassIR,
    uniforms: WpeUniformBinding[],
    configured: Record<string, unknown>,
  ): Record<string, unknown> {
    const effective = { ...configured };
    for (const uniform of uniforms) {
      if (uniform.type !== "sampler2D" || !uniform.combo || combosEnabled(effective[uniform.combo])) continue;
      const index = wpeSamplerIndex(uniform.name);
      if (index === undefined) continue;
      if (pass.samplers.some((sampler) => wpeSamplerIndex(sampler.name) === index)) effective[uniform.combo] = 1;
    }
    // NODE_COUNT is shader ABI, not an effect-name branch.  Respect an
    // explicit authored permutation; otherwise recover the stage count from
    // the supplied center/size/angle constants (335 hair has six stages).
    const explicitNodeCount = !Array.isArray(pass.combos) && Object.hasOwn(pass.combos, "NODE_COUNT");
    if (!explicitNodeCount) {
      const inferred = inferWpeNodeCount(pass.constants);
      if (inferred !== undefined && "NODE_COUNT" in effective) effective.NODE_COUNT = inferred;
    }
    return effective;
  }

  private wpeUniformDefault(uniform: WpeUniformBinding): unknown {
    if (uniform.type === "sampler2D") return null;
    if (uniform.arraySize) {
      const components = uniform.type === "vec2" ? 2 : uniform.type === "vec3" ? 3 : uniform.type === "vec4" ? 4 : 1;
      const length = uniform.arraySize * components;
      return uniform.type === "int" || uniform.type === "bool" ? new Int32Array(length) : new Float32Array(length);
    }
    const raw = uniform.defaultValue ?? wpeEngineUniformFallback(uniform.name);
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

  /**
   * First effect-atomic failure of the last frame: pass, sampler, effect and
   * the fallback that was actually applied (transparent | passthrough).
   */
  get effectFailure(): Record<string, unknown> | undefined {
    return this.firstEffectFailure;
  }

  get effectFailures(): Record<string, unknown>[] {
    return [...this.effectFailuresByKey.values()];
  }

  private debugStates: Record<string, unknown>[] = [];

  private evaluateConstant<T>(pass: RenderPassIR, name: string, fallback: T): T {
    return (this.evaluatedFrame?.constants.get(pass.id)?.[name] as T | undefined) ?? fallback;
  }

  /** Shader ABI normalization is a renderer operation; property/audio state
   * has already been evaluated once by the committed CPU frame. */
  private evaluateWpePassConstant(pass: RenderPassIR, uniform: WpeUniformBinding, _name: string, value: unknown, _fallback: unknown): EvaluatedWpePassConstant {
    const evaluated = this.evaluatedFrame?.shaderConstants.get(pass.id)?.[uniform.name];
    const preNormalizationValue = evaluated?.value;
    return { value: normalizeWpeScalarValue(preNormalizationValue, uniform,
      this.host.designSpaceLayerProjection === true && (value as { kind?: string } | undefined)?.kind === "script"
        && evaluated?.source !== "media-thumbnail-timeline"),
      preNormalizationValue, source: evaluated?.source ?? "authored-constant" };
  }

  private sceneAudioFrame(): SceneAudioFrame {
    return (this.frameInputs?.state.audio as SceneAudioFrame | undefined) ?? this.host.sceneAudioFrame?.() ?? silentSceneAudioFrame();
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
    const producerOrder = this.passOrderById.get(producer.id);
    if (!canReadProducedResourceAtPassOrder(producerOrder, this.activePassOrder)) return undefined;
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

  /**
   * Resolve an input through the chain actually produced by the graph first.
   *
   * Alias passes (base -> copy -> tint -> opacity) intentionally do not draw
   * into the executor's declared output target.  That target is therefore an
   * allocated but uninitialised FBO, whereas `chainByResource` holds the
   * authored texture or the last materialised result.  Preferring the raw
   * executor handle here makes a Puppet rasterise that empty FBO and leaves
   * only independently composited attachment layers (eyes, masks, etc.).
   * The handle remains the fallback for resources that were physically drawn
   * but have not yet published a chain state.
   */
  private chainForInput(pass: RenderPassIR, inputs: (Handle | undefined)[], resourceId: string | undefined): ChainState | undefined {
    const inputIndex = resourceId === undefined ? -1 : pass.inputs.indexOf(resourceId);
    const texture = inputIndex >= 0 ? handleTexture(inputs[inputIndex]) : undefined;
    const resolved = this.resolveChain(resourceId);
    if (resolved) return resolved;
    if (!texture) return undefined;
    return {
      texture,
      color: [1, 1, 1],
      alpha: 1,
    };
  }

  private releaseTarget(target: THREE.WebGLRenderTarget) {
    const bytes = graphTargetBytes(target);
    if ((this.host.designSpaceLayerProjection && !this.initializedTargets.has(target))
      || this.pooledBytes + bytes > ResourceGraphBackend.MAX_POOLED_BYTES) {
      this.targetDisposals++;
      target.dispose();
      return;
    }
    const key = `${target.width}x${target.height}:${target.texture.type}`;
    const pool = this.targetPool.get(key) ?? [];
    pool.push(target);
    this.targetPool.set(key, pool);
    this.pooledBytes += bytes;
    this.peakPooledBytes = Math.max(this.peakPooledBytes, this.pooledBytes);
  }

  /** Includes two full-size history/scratch copies in addition to the graph's
   * allocated accumulator slots. Authored node/effect FBOs keep their sizes. */
  get presentationBytesAtDesignSize() {
    const [width, height] = this.host.designSize();
    return this.sceneOutputBytes + width * height * 16;
  }

  releasePresentationTargets() {
    for (const targets of this.targetPool.values()) for (const target of targets) target.dispose();
    this.targetPool.clear();
    this.pooledBytes = 0;
    this.pinnedSceneTarget?.dispose();
    this.pinnedSceneTarget = undefined;
    this.lastSceneTarget = undefined;
    this.historyTargetUsed = false;
  }

  /**
   * Critical-output coverage: from the presented scene:color backwards
   * through producers, how many passes in the dependency cone actually
   * executed. This is the honest success metric — a weak shimmer failing at
   * the edge of the cone is irrelevant, the first background pass failing is
   * not. Fallback stability is reported alongside: failed effects persist
   * across frames (reset only in prepare), so their fallback is identical
   * every frame.
   */
  get criticalOutputCoverage(): Record<string, unknown> | undefined {
    if (!this.executor || !this.finalSceneResourceId) return undefined;
    const eventByPass = new Map(this.lastEvents.map((event) => [event.passId, event]));
    const passIds = new Set<string>();
    const visit = (resourceId: string) => {
      const producer = this.passByOutput.get(resourceId);
      if (!producer || passIds.has(producer.id)) return;
      passIds.add(producer.id);
      for (const input of producer.inputs) visit(input);
    };
    visit(this.finalSceneResourceId);
    let executed = 0;
    let visibilityOff = 0;
    let failed = 0;
    for (const passId of passIds) {
      const event = eventByPass.get(passId);
      if (event?.executed) executed += 1;
      else if (event?.reason === "visibility-off") visibilityOff += 1;
      else failed += 1;
    }
    // Fallback and atomic-skipped passes are NOT clean executions: reporting
    // them as success would hide the very failures the metric exists for.
    const fallback = [...passIds].filter((id) => this.fallbackPassIds.has(id)).length;
    const atomicSkipped = [...passIds].filter((id) => this.atomicSkippedPassIds.has(id)).length;
    const executedClean = executed - fallback - atomicSkipped;
    // A visibility-gated pass is not a failed dependency. It is deliberately
    // inactive for the current property snapshot and therefore belongs in the
    // report, but not in the denominator used to judge executable coverage.
    // Counting it as missing made healthy default-property captures look like
    // renderer degradation (for example 0.975 with zero execution failures).
    const coverageSummary = criticalPassCoverage(passIds.size, executedClean, visibilityOff);
    return {
      criticalPasses: passIds.size,
      eligibleCriticalPasses: coverageSummary.eligibleCriticalPasses,
      executed: executedClean,
      fallback,
      atomicSkipped,
      visibilityOff,
      executionFailure: failed + atomicSkipped,
      coverage: coverageSummary.coverage,
      stableFailures: [...this.failedEffectKeys],
    };
  }

  /** GPU memory diagnostics for acceptance reports (item: scene slot budget). */
  get gpuMemory(): Record<string, unknown> {
    const temporal = new Set(this.persistentEffectTargets.values());
    if (this.historyTarget) temporal.add(this.historyTarget);
    if (this.historyPendingTarget) temporal.add(this.historyPendingTarget);
    for (const { target, owned } of this.pendingHistoryWrites.values()) if (owned) temporal.add(target);
    return {
      sceneOutputSlots: this.sceneOutputSlots,
      sceneOutputEstimatedMiB: Math.round(this.sceneOutputBytes * this.targetRenderScale * this.targetRenderScale / 104857.6) / 10,
      graphRenderScale: Math.round(this.targetRenderScale * 1000) / 1000,
      pooledMiB: Math.round(this.pooledBytes / 104857.6) / 10,
      peakPooledMiB: Math.round(this.peakPooledBytes / 104857.6) / 10,
      poolBudgetMiB: Math.round(ResourceGraphBackend.MAX_POOLED_BYTES / 1048576),
      temporalTargetCount: temporal.size,
      temporalEstimatedMiB: Math.round([...temporal].reduce((sum, target) => sum + graphTargetBytes(target), 0) / 104857.6) / 10,
      pendingFeedbackSnapshots: [...this.pendingHistoryWrites.values()].filter(value => value.owned).length,
      contextLost: this.host.renderer.getContext().isContextLost(),
    };
  }

  get frameTiming(): Record<string, unknown> {
    const topPassCpu = this.profilePasses
      ? this.lastEvents
        .filter((event) => event.cpuMs !== undefined)
        .sort((left, right) => (right.cpuMs ?? 0) - (left.cpuMs ?? 0))
        .slice(0, 8)
        .map((event) => ({
          passId: event.passId,
          kind: this.passById.get(event.passId)?.kind,
          cpuMs: event.cpuMs,
          executed: event.executed,
          reason: event.reason,
        }))
      : undefined;
    return {
      lastCpuMs: Math.round(this.lastFrameCpuMs * 100) / 100,
      meanCpuMs: Math.round(this.meanFrameCpuMs * 100) / 100,
      peakCpuMs: Math.round(this.peakFrameCpuMs * 100) / 100,
      samples: this.timedFrameCount,
      ...(topPassCpu ? { topPassCpu,
        targetAllocations: this.targetAllocations, targetReuses: this.targetReuses, targetDisposals: this.targetDisposals, targetAllocatedMiB: this.targetAllocatedBytes / 1048576,
        passCosts: [...this.passCosts].map(([passId, cost]) => ({ passId, kind: this.passById.get(passId)?.kind, ...cost })).sort((a, b) => b.cpuMs - a.cpuMs),
      } : {}),
    };
  }

  /**
   * GPU execution time is deliberately collected through delayed WebGL2 query
   * results. Unlike readPixels/getError it does not make the animated frame
   * wait for the GPU, so this diagnostic can remain active in normal play.
   */
  get gpuTiming(): Record<string, unknown> {
    this.pollGpuFrameQueries();
    const samples = this.gpuFrameSamplesMs;
    if (this.gpuTimerExtension === null) return { supported: false, samples: 0 };
    if (samples.length === 0) return {
      supported: true,
      lastGpuMs: 0,
      meanGpuMs: 0,
      p95GpuMs: 0,
      peakGpuMs: 0,
      samples: 0,
      pendingQueries: this.pendingGpuFrameQueries.length,
    };
    const sorted = [...samples].sort((left, right) => left - right);
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    const round = (value: number) => Math.round(value * 100) / 100;
    return {
      supported: true,
      lastGpuMs: round(this.lastGpuFrameMs),
      meanGpuMs: round(mean),
      p95GpuMs: round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]),
      peakGpuMs: round(sorted.at(-1) ?? 0),
      samples: samples.length,
      pendingQueries: this.pendingGpuFrameQueries.length,
    };
  }

  private resolveGpuTimerExtension(): GpuTimerQueryExtension | null {
    if (this.gpuTimerExtension !== undefined) return this.gpuTimerExtension;
    const context = this.host.renderer.getContext() as WebGL2RenderingContext;
    if (typeof context.createQuery !== "function" || typeof context.beginQuery !== "function") {
      this.gpuTimerExtension = null;
      return null;
    }
    this.gpuTimerExtension = context.getExtension("EXT_disjoint_timer_query_webgl2") as GpuTimerQueryExtension | null;
    return this.gpuTimerExtension;
  }

  private pollGpuFrameQueries() {
    const extension = this.resolveGpuTimerExtension();
    if (!extension || this.pendingGpuFrameQueries.length === 0) return;
    const context = this.host.renderer.getContext() as WebGL2RenderingContext;
    if (context.isContextLost()) return;
    const disjoint = Boolean(context.getParameter(extension.GPU_DISJOINT_EXT));
    while (this.pendingGpuFrameQueries.length > 0) {
      const query = this.pendingGpuFrameQueries[0]!;
      if (!context.getQueryParameter(query, context.QUERY_RESULT_AVAILABLE)) break;
      this.pendingGpuFrameQueries.shift();
      const elapsedNanoseconds = Number(context.getQueryParameter(query, context.QUERY_RESULT));
      context.deleteQuery(query);
      if (disjoint || !Number.isFinite(elapsedNanoseconds) || elapsedNanoseconds < 0) continue;
      this.lastGpuFrameMs = elapsedNanoseconds / 1_000_000;
      this.gpuFrameSamplesMs.push(this.lastGpuFrameMs);
      if (this.gpuFrameSamplesMs.length > 240) this.gpuFrameSamplesMs.shift();
    }
  }

  private beginGpuFrameTimer(): WebGLQuery | undefined {
    this.pollGpuFrameQueries();
    const extension = this.resolveGpuTimerExtension();
    if (!extension || this.pendingGpuFrameQueries.length >= 8) return undefined;
    const context = this.host.renderer.getContext() as WebGL2RenderingContext;
    if (context.isContextLost()) return undefined;
    const query = context.createQuery();
    if (!query) return undefined;
    context.beginQuery(extension.TIME_ELAPSED_EXT, query);
    this.activeGpuFrameQuery = query;
    return query;
  }

  private activeGpuFrameQuery: WebGLQuery | undefined;

  private endGpuFrameTimer(query: WebGLQuery | undefined) {
    if (!query) return;
    this.activeGpuFrameQuery = undefined;
    const extension = this.resolveGpuTimerExtension();
    const context = this.host.renderer.getContext() as WebGL2RenderingContext;
    if (!extension || context.isContextLost()) return;
    context.endQuery(extension.TIME_ELAPSED_EXT);
    this.pendingGpuFrameQueries.push(query);
  }

  private discardGpuFrameTimer() {
    const query = this.activeGpuFrameQuery;
    this.activeGpuFrameQuery = undefined;
    if (!query) return;
    const context = this.host.renderer.getContext() as WebGL2RenderingContext;
    const extension = this.resolveGpuTimerExtension();
    if (extension && !context.isContextLost()) {
      context.endQuery(extension.TIME_ELAPSED_EXT);
      context.deleteQuery(query);
    }
  }

  private clearGpuFrameQueries() {
    this.discardGpuFrameTimer();
    const context = this.host.renderer.getContext() as WebGL2RenderingContext;
    if (!context.isContextLost() && typeof context.deleteQuery === "function") {
      for (const query of this.pendingGpuFrameQueries) context.deleteQuery(query);
    }
    this.pendingGpuFrameQueries.length = 0;
    this.gpuFrameSamplesMs.length = 0;
    this.lastGpuFrameMs = 0;
  }

  /**
   * Previous-frame history (B3c): the completed scene:color of the last frame,
   * persistent across frames and never pooled. First use starts transparent.
   */
  private historyTarget?: THREE.WebGLRenderTarget;
  private historyTargetUsed = false;
  private historyPendingTarget?: THREE.WebGLRenderTarget;
  private historyFrameTarget(): THREE.WebGLRenderTarget {
    const [designWidth, designHeight] = this.host.designSize();
    // History stores the presented scene accumulator, so it deliberately
    // follows the scene-output scale.  It is not an authored effect FBO.
    const [width, height] = this.targetDimensions({
      kind: "scene-output",
      width: designWidth,
      height: designHeight,
    });
    if (!this.historyTarget || this.historyTarget.width !== width || this.historyTarget.height !== height) {
      const previous = this.historyTarget;
      this.historyTarget = createGraphRenderTarget(width, height, this.targetType({ colorSpace: "linear" }));
      this.host.registerTarget(this.historyTarget);
      if (previous) {
        this.copyHistoryPixels(previous, this.historyTarget);
        previous.dispose();
      } else {
        this.host.renderer.setRenderTarget(this.historyTarget);
        this.host.renderer.setClearColor(0x000000, 0);
        this.host.renderer.clear(true, false, false);
      }
    }
    this.historyTargetUsed = true;
    return this.historyTarget;
  }

  private persistentEffectTarget(resource: RenderResourceIR): THREE.WebGLRenderTarget {
    const persistenceKey = resource.persistenceKey
      ? `${resource.persistenceKey}:${resource.kind === "external-texture" ? "history" : resource.id}` : undefined;
    if (!persistenceKey) return this.acquireTarget(resource);
    const [width, height] = this.targetDimensions(resource);
    let target = this.persistentEffectTargets.get(persistenceKey);
    if (target && (target.width !== width || target.height !== height)) {
      this.persistentEffectTargetSet.delete(target);
      target.dispose();
      target = undefined;
    }
    if (!target) {
      target = createGraphRenderTarget(width, height, this.targetType(resource));
      target.texture.name = `graph-persistent-${persistenceKey}`;
      this.host.registerTarget(target);
      this.host.renderer.setRenderTarget(target);
      this.host.renderer.setClearColor(0x000000, 0);
      this.host.renderer.clear(true, false, false);
      this.persistentEffectTargets.set(persistenceKey, target);
      this.persistentEffectTargetSet.add(target);
    }
    return target;
  }

  private copyHistoryPixels(source: THREE.WebGLRenderTarget, target: THREE.WebGLRenderTarget) {
    this.blitMaterial.uniforms.uMap.value = source.texture;
    (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
    (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
    this.drawFullscreen(this.blitMaterial, target, false);
    this.initializedTargets.add(target);
  }

  /** Only an evaluator commit exchanges temporal resources, never a redraw. */
  private promoteHistory() {
    try {
      for (const [key, { resource, target }] of this.pendingHistoryWrites) {
        const history = this.persistentEffectTarget({ ...resource, kind: "external-texture" });
        this.copyHistoryPixels(target, history);
        this.initializedPersistentEffectKeys.add(key);
      }
      if (this.hasPendingSceneHistory) {
        const previous = this.historyTarget;
        this.historyTarget = this.historyPendingTarget;
        this.historyPendingTarget = previous;
        this.hasPendingSceneHistory = false;
      }
    } catch (error) {
      // A lost context cannot leave partially exchanged feedback readable.
      this.resetHistory();
      throw error;
    }
    for (const { target, owned } of this.pendingHistoryWrites.values()) if (owned) this.releaseTarget(target);
    this.pendingHistoryWrites.clear();
  }

  /** Normal frame outputs already live until promotion. Only a repeated draw
   * needs a private copy before its passes overwrite those output targets. */
  private freezePendingHistoryWrites() {
    const snapshots = new Map<string, { resource: RenderResourceIR; target: THREE.WebGLRenderTarget; owned: boolean }>();
    try {
      for (const [key, value] of this.pendingHistoryWrites) {
        if (value.owned) continue;
        const target = this.historySnapshotTarget(value.target, key);
        snapshots.set(key, { resource: value.resource, target, owned: true });
        this.copyHistoryPixels(value.target, target);
      }
    } catch (error) {
      for (const { target } of snapshots.values()) this.releaseTarget(target);
      throw error;
    }
    for (const [key, value] of snapshots) this.pendingHistoryWrites.set(key, value);
  }

  private historySnapshotTarget(source: THREE.WebGLRenderTarget, key: string) {
    return this.acquireTarget({
      id: `scratch:history:${key}`, kind: "temporary", width: source.width, height: source.height,
      colorSpace: "linear", format: source.texture.type === THREE.HalfFloatType ? "rgba16f" : "rgba8888",
    } as RenderResourceIR);
  }

  /** Accept temporal writes only after successful rendering. Failed attempts
   * and diagnostic redraws leave the preceding accepted revision untouched. */
  private stageHistory(sceneTarget: THREE.WebGLRenderTarget | undefined) {
    if (!this.historyCommits.needsStage) return;
    let scene: THREE.WebGLRenderTarget | undefined;
    let reused = false;
    try {
      if (sceneTarget && this.historyTarget) {
        const scratch = this.historyPendingTarget;
        reused = !this.hasPendingSceneHistory && scratch !== undefined
          && scratch.width === sceneTarget.width && scratch.height === sceneTarget.height
          && scratch.texture.type === sceneTarget.texture.type;
        scene = reused ? scratch : this.historySnapshotTarget(sceneTarget, "scene");
        this.copyHistoryPixels(sceneTarget, scene!);
      }
    } catch (error) {
      if (scene && !reused) this.releaseTarget(scene);
      throw error;
    }
    for (const { target, owned } of this.pendingHistoryWrites.values()) if (owned) this.releaseTarget(target);
    this.pendingHistoryWrites.clear();
    for (const [key, value] of this.currentHistoryWrites) this.pendingHistoryWrites.set(key, { ...value, owned: false });
    if (scene) {
      if (this.historyPendingTarget && !reused) this.releaseTarget(this.historyPendingTarget);
      this.historyPendingTarget = scene;
      this.hasPendingSceneHistory = true;
    }
    this.historyTargetUsed = false;
    this.historyCommits.staged();
  }

  /** Drops the previous-frame history (deterministic seek/replay). */
  resetHistory() {
    this.historyPendingTarget?.dispose();
    this.historyPendingTarget = undefined;
    this.historyTarget?.dispose();
    this.historyTarget = undefined;
    this.historyTargetUsed = false;
    for (const target of this.persistentEffectTargets.values()) target.dispose();
    this.persistentEffectTargets.clear();
    this.persistentEffectTargetSet.clear();
    this.initializedPersistentEffectKeys.clear();
    for (const { target, owned } of this.pendingHistoryWrites.values()) if (owned) target.dispose();
    this.pendingHistoryWrites.clear();
    this.currentHistoryWrites.clear();
    this.historyCommits.reset();
    this.hasPendingSceneHistory = false;
    this.compatibilityEvaluator.reset();
  }

  private captureFrameDump(pass: RenderPassIR, target: THREE.WebGLRenderTarget) {
    if (!pass.output) return;
    const scale = Math.min(1, 1280 / Math.max(target.width, target.height));
    const width = Math.max(1, Math.round(target.width * scale));
    const height = Math.max(1, Math.round(target.height * scale));
    try {
      let pixels: Uint8Array;
      if (scale < 1) {
        const scratch = createGraphRenderTarget(width, height);
        this.blitMaterial.uniforms.uMap.value = target.texture;
        (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
        (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
        this.drawFullscreen(this.blitMaterial, scratch, false);
        pixels = new Uint8Array(width * height * 4);
        this.host.renderer.readRenderTargetPixels(scratch, 0, 0, width, height, pixels);
        scratch.dispose();
      } else {
        pixels = readGraphTargetRgba8(this.host.renderer, target);
      }
      const sums = [0, 0, 0, 0];
      for (let index = 0; index < pixels.length; index += 1) sums[index % 4] += pixels[index];
      const mean = sums.map((sum) => Math.round((sum / (pixels.length / 4)) * 100) / 100) as [number, number, number, number];
      this.frameDumps.set(pass.output, { width, height, pixels, mean });
      const record = [...this.debugStates].reverse().find((state) => state.passId === pass.id);
      if (record) {
        record.probe = mean;
        record.probeSpatial = summarizeRgbaSpatialProbe(pixels, width, height);
      }
    } catch { /* a single unreadable target must not abort the frame */ }
  }

  /**
   * A report probe is deliberately a small, evenly resampled image rather
   * than a full target readback.  It still sees transparent/black/solid-pass
   * failures and provides spatial samples, but does not allocate multi-MiB
   * typed arrays for every pass of every deterministic time point.
   */
  private capturePassProbe(pass: RenderPassIR, target: THREE.WebGLRenderTarget) {
    if (!pass.output) return;
    const width = 16;
    const height = 16;
    try {
      if (!this.passProbeTarget) {
        this.passProbeTarget = createGraphRenderTarget(width, height);
        this.passProbeTarget.texture.name = "graph-pass-probe";
      }
      this.blitMaterial.uniforms.uMap.value = target.texture;
      (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
      (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
      this.drawFullscreen(this.blitMaterial, this.passProbeTarget, false);
      const pixels = new Uint8Array(width * height * 4);
      this.host.renderer.readRenderTargetPixels(this.passProbeTarget, 0, 0, width, height, pixels);
      const sums = [0, 0, 0, 0];
      for (let index = 0; index < pixels.length; index += 1) sums[index % 4] += pixels[index];
      const mean = sums.map((sum) => Math.round((sum / (pixels.length / 4)) * 100) / 100) as [number, number, number, number];
      const record = [...this.debugStates].reverse().find((state) => state.passId === pass.id);
      if (record) {
        record.probe = mean;
        record.probeSpatial = summarizeRgbaSpatialProbe(pixels, width, height);
      }
    } catch { /* a single unreadable target must not abort the frame */ }
  }

  private targetDimensions(
    resource: Pick<RenderResourceIR, "kind" | "width" | "height">,
    physical = false,
  ): [number, number] {
    const scale = physical ? 1 : graphResourceRenderScale(resource, this.targetRenderScale);
    return [Math.max(1, Math.round(resource.width * scale)), Math.max(1, Math.round(resource.height * scale))];
  }

  private targetType(resource: { colorSpace?: "linear" | "srgb" | "data"; format?: string }) {
    return graphColorTargetType(resource, supportsGraphHalfFloat(this.host.renderer));
  }

  private acquireTarget(resource: RenderResourceIR): THREE.WebGLRenderTarget {
    // These targets are sized from an already-physical render target to break
    // feedback / perform a one-frame composite. Never apply the graph scale a
    // second time to them.
    const physical = /^(?:scratch:|color-blend-layer:|particle-refract:)/.test(resource.id);
    const [width, height] = this.targetDimensions(resource, physical);
    const type = this.targetType(resource);
    const key = `${width}x${height}:${type}`;
    const pooled = this.targetPool.get(key)?.pop();
    if (pooled) {
      this.targetReuses++;
      this.pooledBytes -= graphTargetBytes(pooled);
      return pooled;
    }
    this.targetAllocations++;
    const target = createGraphRenderTarget(width, height, this.targetType(resource));
    this.targetAllocatedBytes += graphTargetBytes(target);
    target.texture.name = `graph-${resource.id}`;
    this.host.registerTarget(target);
    return target;
  }

  private readonly adapter: RenderPassAdapter<Handle> = {
    resolveExternal: (resource) => {
      if (resource.id === "frame:history") return { kind: "target", target: this.historyFrameTarget() };
      if (resource.persistenceKey) return { kind: "target", target: this.persistentEffectTarget(resource) };
      const texture = this.externalTextureByResource.get(resource.id);
      return texture ? { kind: "texture", texture } : undefined;
    },
    aliasOutput: (pass, inputs) => {
      if (!this.host.designSpaceLayerProjection || !this.physicalAliasesEnabled || !pass.physicalAlias
        || (this.physicalAliasPassIds && !this.physicalAliasPassIds.has(pass.id))) return undefined;
      const chain = this.chainForInput(pass, inputs.map(input => input.handle), pass.inputs[0]);
      const resource = pass.output ? this.resourceDescriptorsById.get(pass.output) : undefined;
      if (!chain || !resource) return undefined;
      if (this.isTransientTexture(chain.texture)) {
        const [width, height] = this.targetDimensions(resource);
        const image = chain.texture.image as { width?: number; height?: number };
        // Copies with resampling/precision conversion are real operations.
        // Materialized copy also resets chain metadata; preserve that existing
        // boundary rather than carrying tint/opacity a second time downstream.
        if (image?.width !== width || image?.height !== height || chain.texture.type !== this.targetType(resource)
          || (pass.kind === "copy" && (chain.alpha !== 1 || chain.color.some(value => value !== 1)))) return undefined;
      }
      return { kind: "texture", texture: chain.texture };
    },
    createTarget: (resource) => ({
      kind: "target",
      target: resource.persistenceKey ? this.persistentEffectTarget(resource) : this.acquireTarget(resource),
    }),
    execute: ({ pass, inputs, output }) => {
      this.activePassOrder = this.passOrderById.get(pass.id) ?? Number.POSITIVE_INFINITY;
      try {
        this.executePass(pass, inputs.map((input) => input.handle), output?.handle);
        if (pass.output && this.drawnResources.has(pass.output) && output?.handle.kind === "target") this.initializedTargets.add(output.handle.target);
        const persistenceKey = output?.resource.persistenceKey;
        if (persistenceKey && pass.output && this.drawnResources.has(pass.output)) {
          this.currentHistoryWrites.set(persistenceKey, { resource: output!.resource, target: output!.handle.kind === "target" ? output!.handle.target : this.persistentEffectTarget(output!.resource) });
        }
      } finally {
        this.activePassOrder = Number.POSITIVE_INFINITY;
        this.releaseFeedbackScratchTargets();
      }
      // Read back immediately: a pool-reused target no longer shows what this
      // pass actually wrote once a later pass recycles the slot. Alias-only
      // resources deliberately have no target pixels; dumping them produced
      // stale data from a different pass sharing the allocation slot.
      const outputId = pass.output;
      if (outputId && this.drawnResources.has(outputId) && output?.handle.kind === "target") {
        const hasResourceFilter = Boolean(this.passDumpResourcePrefixes?.length || this.passDumpNodeIds?.length);
        const dumpSelected = !hasResourceFilter
          // A leading `=` is an exact resource-id selector.  Prefixes remain
          // useful for a node family, while exact selection lets a live
          // witness capture just two neighbouring scene:color versions
          // without accidentally matching scene:color:1, :10, :11, ... .
          || this.passDumpResourcePrefixes?.some((prefix) => prefix.startsWith("=")
            ? outputId === prefix.slice(1)
            : outputId.startsWith(prefix)) === true
          || (pass.nodeId !== undefined && this.passDumpNodeIds?.includes(pass.nodeId) === true);
        if (this.recordPassDumps && dumpSelected) this.captureFrameDump(pass, output.handle.target);
        else if (this.recordPassProbes) this.capturePassProbe(pass, output.handle.target);
      }
    },
    disposeTarget: (handle) => {
      if (handle.kind !== "target") return;
      if (this.persistentEffectTargetSet.has(handle.target)) return;
      if (handle.target === this.lastSceneTarget) {
        this.pinnedSceneTarget = handle.target;
        return;
      }
      this.releaseTarget(handle.target);
    },
  };

  /**
   * Self-read/write guard (graph rule: reading a resource while writing it is
   * only legal through an explicit copy). When a pass would sample the very
   * texture it renders into, the source is first copied into a scratch target
   * and the draw reads the copy instead of forming a GL feedback loop.
   */
  private feedbackSafeSource(texture: THREE.Texture, target: THREE.WebGLRenderTarget, passId: string): THREE.Texture {
    if (texture !== target.texture) return texture;
    const scratch = this.acquireTarget({ id: `scratch:${passId}`, width: target.width, height: target.height, colorSpace: "linear", format: target.texture.type === THREE.HalfFloatType ? "rgba16f" : "rgba8888" } as RenderResourceIR);
    try {
      this.blitMaterial.uniforms.uMap.value = texture;
      (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
      (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
      this.drawFullscreen(this.blitMaterial, scratch, false);
      this.feedbackScratchTargets.push(scratch);
      this.debugStates.push({ passId, feedbackGuarded: true });
      return scratch.texture;
    } catch (error) {
      this.releaseTarget(scratch);
      throw error;
    }
  }

  /**
   * Small, topology-derived witness for a single layer composition.  This is
   * intentionally not a scene-specific diagnostic: callers can capture the
   * layer result, the accumulator before/after it, and the actual presented
   * scene target to determine whether an overlay failed to draw or was later
   * overwritten by a legitimate downstream pass.
   */
  compositeWitness(nodeId: string) {
    const pass = [...this.passById.values()].find((candidate) => (
      candidate.kind === "final-composite" && candidate.nodeId === nodeId && candidate.output
    ));
    if (!pass?.output) return undefined;
    return {
      nodeId,
      passId: pass.id,
      layerInput: pass.inputs[0],
      sceneInput: pass.inputs.find((resourceId) => resourceId.startsWith("scene:color:")),
      sceneOutput: pass.output,
      presentScene: this.finalSceneResourceId,
    };
  }

  /**
   * Return the authored final WPE operation when the final-composite consumes
   * its direct result. `perspective` is the narrow, semantic boundary here:
   * it is the authored vertex-domain operation that maps a rectangular layer
   * into its final scene quad. Other target-less WPE passes (opacity,
   * localcontrast, etc.) are still image-domain operations and must retain
   * normal resource-graph composition. Treating every target-less pass as a
   * geometry draw changes its blend/viewport contract and corrupts unrelated
   * scene colour.
   */
  private terminalLayerWpePass(resourceId: string | undefined): { pass?: RenderPassIR; route: string[]; reason?: string } {
    const route: string[] = [];
    let current = resourceId;
    const visited = new Set<string>();
    // `select`/copy and colour-contract adapters can sit between the authored
    // terminal shader and final-composite. They preserve the same image
    // domain, so walk through them instead of accidentally treating their
    // output as a reason to regress to rectangular FBO composition.
    while (current && !visited.has(current)) {
      visited.add(current);
      const candidate = [...this.passById.values()].find((pass) => pass.output === current);
      if (!candidate) return { route, reason: "producer-missing" };
      route.push(candidate.id);
      if (candidate.geometry === "effect-quad" && candidate.kind === "perspective" && candidate.sourceShaderPaths) {
        if (candidate.target) return { route, reason: "authored-target" };
        const effectKey = `${candidate.nodeId ?? ""}:${candidate.effectInstanceIndex ?? ""}`;
        return this.failedEffectKeys.has(effectKey)
          ? { route, reason: "effect-atomic-failure" }
          : { pass: candidate, route };
      }
      if (candidate.kind !== "copy" && candidate.kind !== "tint" && candidate.kind !== "opacity" && candidate.kind !== "color-convert") {
        return { route, reason: `non-forwarding-producer:${candidate.kind}` };
      }
      current = candidate.inputs[0] ?? candidate.fallbackInput;
    }
    return { route, reason: current ? "producer-cycle" : "producer-input-missing" };
  }

  /**
   * Ordered SceneColor successor chain beginning at a layer's final composite.
   * A SceneColor resource has a single logical accumulator successor in the
   * compiled graph; following it provides a bounded, package-agnostic way to
   * locate the first downstream pass that removes a visible contribution.
   */
  sceneAccumulatorTrace(nodeId: string) {
    const start = this.compositeWitness(nodeId);
    if (!start?.sceneOutput) return undefined;
    const resources = [start.sceneOutput];
    const passIds = [start.passId];
    let current = start.sceneOutput;
    const seen = new Set([current]);
    while (true) {
      const consumer = [...this.passById.values()].find((candidate) => (
        candidate.output?.startsWith("scene:color:")
        && candidate.inputs.includes(current)
      ));
      if (!consumer?.output || seen.has(consumer.output)) break;
      resources.push(consumer.output);
      passIds.push(consumer.id);
      seen.add(consumer.output);
      current = consumer.output;
    }
    return { ...start, passIds, resources };
  }

  private releaseFeedbackScratchTargets() {
    while (this.feedbackScratchTargets.length > 0) this.releaseTarget(this.feedbackScratchTargets.pop()!);
  }

  /** Whether a chain texture is owned by the graph's pooled target allocator. */
  private isTransientTexture(texture: THREE.Texture) {
    for (const target of this.targetsByResource.values()) {
      if (target.texture === texture) return true;
    }
    return false;
  }

  /** Replays a WPE effect's already-decided failure-domain fallback. */
  private applyWpeFailureFallback(
    output: string,
    target: THREE.WebGLRenderTarget,
    inputChain: ChainState | undefined,
    fallback: "transparent" | "passthrough",
  ) {
    if (fallback === "passthrough" && inputChain) {
      // A passthrough is still a materialised WPE ping-pong framebuffer.
      // Publishing an alias to the previous transient target makes the
      // executor believe that target dies with the input resource; its pool
      // can then recycle the pixels while a later effect still resolves the
      // alias.  The result depends on allocation order (a sparse foreground
      // can suddenly sample an unrelated opaque background).  Copy into the
      // declared SSA output so its lifetime is owned by `output`.
      this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(
        inputChain.texture,
        target,
        `fallback:${output}`,
      );
      (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
      (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
      this.drawFullscreen(this.blitMaterial, target, false);
      this.chainByResource.set(output, {
        texture: target.texture,
        color: [...inputChain.color] as [number, number, number],
        alpha: inputChain.alpha,
      });
      this.drawnResources.add(output);
      return;
    }
    const renderer = this.host.renderer;
    renderer.setRenderTarget(target);
    renderer.clear(true, false, false);
    this.chainByResource.set(output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
    this.drawnResources.add(output);
  }

  /**
   * Effect-local framebuffer passes may honestly become transparent, whereas
   * a later combine pass with an authored `previous` bind has a valid image
   * to preserve.  Resolve that immutable effect input here rather than using
   * the immediately preceding generated target (which is deliberately
   * transparent after a generator failure).
   */
  private applyEffectFailureFallback(
    pass: RenderPassIR,
    target: THREE.WebGLRenderTarget,
    inputChain: ChainState | undefined,
    effectFallback: "transparent" | "passthrough",
  ): { fallback: "transparent" | "passthrough"; preservedPrevious: boolean } {
    const hasExplicitPreviousComposite = pass.originalEffectInput !== undefined
      && pass.binds?.some((bind) => bind.resourceId === pass.originalEffectInput) === true;
    const originalInput = hasExplicitPreviousComposite
      ? this.resolveChain(pass.originalEffectInput)
      : undefined;
    const fallback = wpeFailureFallbackForPass(effectFallback, hasExplicitPreviousComposite, originalInput !== undefined);
    this.applyWpeFailureFallback(pass.output!, target, fallback === "passthrough" && originalInput
      ? originalInput
      : inputChain, fallback);
    return { fallback, preservedPrevious: fallback === "passthrough" && originalInput !== undefined };
  }

  private drawFullscreen(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget, clear: unknown) {
    if (material.uniforms.uDecodeVideo) {
      const source = material.uniforms.uMap?.value as THREE.Texture | undefined;
      material.uniforms.uDecodeVideo.value = source instanceof THREE.VideoTexture && source.colorSpace === THREE.SRGBColorSpace;
    }
    const renderer = this.host.renderer;
    const source = material.uniforms.uMap?.value as THREE.Texture | undefined;
    const sourceImage = source?.image as { width?: number; height?: number } | undefined;
    const uvScale = material.uniforms.uUvScale?.value as THREE.Vector2 | undefined;
    const uvOffset = material.uniforms.uUvOffset?.value as THREE.Vector2 | undefined;
    if (this.host.designSpaceLayerProjection && this.physicalTargetCopiesEnabled && material === this.blitMaterial
      && source?.isRenderTargetTexture && source !== target.texture && source.colorSpace === THREE.NoColorSpace
      && sourceImage?.width === target.width && sourceImage?.height === target.height
      && source.type === target.texture.type && source.format === target.texture.format && source.colorSpace === target.texture.colorSpace
      && uvScale?.x === 1 && uvScale.y === 1 && uvOffset?.x === 0 && uvOffset.y === 0) {
      // Full-sized SceneColor prefill/snapshots are storage transfers too.
      // Keep separate source/output SSA targets, avoiding a full-screen shader
      // for each layer without changing ordering, blending or scene history.
      if (Array.isArray(clear)) renderer.setClearColor(new THREE.Color(clear[0], clear[1], clear[2]), clear[3]);
      renderer.initRenderTarget(target);
      renderer.copyTextureToTexture(source, target.texture);
      renderer.setRenderTarget(target);
      this.initializedTargets.add(target);
      return true;
    }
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
    this.initializedTargets.add(target);
    return false;
  }

  private textureInfo(texture: THREE.Texture | undefined): Record<string, unknown> | undefined {
    if (!texture) return undefined;
    const image = texture.image as { width?: number; height?: number; src?: string } | undefined;
    const logicalSize = readSceneTextLogicalSize(texture.userData);
    return {
      name: texture.name || undefined,
      width: image?.width ?? texture.width,
      height: image?.height ?? texture.height,
      // A virtual text buffer can be physically supersampled while retaining
      // its authored WPE layout size.  Report both so an acceptance trace can
      // distinguish a missing glyph from a resolution-contract issue.
      logicalWidth: logicalSize?.[0],
      logicalHeight: logicalSize?.[1],
      rasterDensity: texture.userData.sceneTextRasterDensity,
      sceneTextFont: texture.userData.sceneTextFont,
      source: image?.src ? String(image.src).split("/").pop() : "render-target",
      uuid: texture.uuid.slice(0, 8),
      runtimeColorSpace: texture.colorSpace,
      flipY: texture.flipY,
      wrapS: texture.wrapS,
      wrapT: texture.wrapT,
      minFilter: texture.minFilter,
      magFilter: texture.magFilter,
      premultiplyAlpha: texture.premultiplyAlpha,
    };
  }

  /** Whether an ABI uniform is live in this already-compiled permutation. */
  private wpeUniformEnabled(program: WpeProgram, uniform: WpeUniformBinding) {
    // Samplers in `program.uniforms` have already survived active-code
    // analysis for this exact preprocessed permutation.  Shader metadata can
    // still label a default texture with a combo even when active code samples
    // it unconditionally (clipping_mask's MASK=0 white mask is one witnessed
    // case), so applying the metadata gate again would leave a live WebGL
    // sampler unbound. Truly disabled samplers never enter the program.
    if (uniform.type === "sampler2D") return true;
    if (uniform.combo && !combosEnabled(program.defines[uniform.combo])) return false;
    return Object.entries(uniform.requires ?? {}).every(([name, expected]) => program.defines[name] === expected);
  }

  private builtinWpeSamplerTexture(defaultPath: string | undefined): { texture: THREE.Texture; origin: string } | undefined {
    const builtin = builtinWpeSamplerDefault(defaultPath);
    if (!builtin) return undefined;
    const key = `__nanomusic_builtin_${builtin}`;
    const existing = this.samplerTextures.get(key);
    if (existing) return { texture: existing, origin: `builtin:util/${builtin}` };
    const size = builtin === "clouds_256" || builtin === "perlin_256" ? 256 : builtin === "noise" ? 64 : 1;
    const data = new Uint8Array(size * size * 4);
    // A fixed xorshift stream makes utility textures stable across reset and
    // capture runs. They are data textures, not color-managed images.
    let state = 0x6d2b79f5;
    for (let pixel = 0; pixel < size * size; pixel += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const value = builtin === "white" ? 255 : state >>> 24;
      const offset = pixel * 4;
      data[offset] = value;
      if (builtin === "perlin_256") {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        data[offset + 1] = state >>> 24;
      } else data[offset + 1] = value;
      data[offset + 2] = value;
      data[offset + 3] = 255;
    }
    if (builtin === "clouds_256") {
      // WE's clouds utility is a smooth scalar field, unlike util/noise.
      // Blur the deterministic seed field in-place with a small wrapped box
      // filter so gradient-mask consumers retain an authored-looking soft
      // transition rather than receiving arbitrary high-frequency speckles.
      const source = data.slice();
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          let total = 0;
          for (let oy = -3; oy <= 3; oy += 1) {
            for (let ox = -3; ox <= 3; ox += 1) {
              const sx = (x + ox + size) % size;
              const sy = (y + oy + size) % size;
              total += source[(sy * size + sx) * 4]!;
            }
          }
          const offset = (y * size + x) * 4;
          const value = Math.round(total / 49);
          data[offset] = value;
          data[offset + 1] = value;
          data[offset + 2] = value;
        }
      }
    }
    const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.name = key;
    texture.colorSpace = THREE.NoColorSpace;
    texture.flipY = false;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
        texture.needsUpdate = true;
    this.samplerTextures.set(key, texture);
    this.host.registerTexture(texture);
    return { texture, origin: `builtin:util/${builtin}` };
  }

  private textureForWpeSampler(
    pass: RenderPassIR,
    index: number,
    inputChain: ChainState | undefined,
    defaultPath?: string,
  ): { texture: THREE.Texture; origin: string; uvScale?: [number, number] } | undefined {
    const runtimeSceneColor = (path: string | undefined) => {
      if (wpeSamplerDefaultTexturePath(path)?.toLowerCase() !== "materials/_rt_fullframebuffer.tex" || !pass.sceneColorInput) return undefined;
      const texture = this.resolveChain(pass.sceneColorInput)?.texture;
      return texture ? { texture, origin: `scene-color:${pass.sceneColorInput}` } : undefined;
    };
    const boundResource = pass.binds?.find((bind) => bind.index === index)?.resourceId;
    if (boundResource) {
      const persistenceKey = this.persistentEffectKeyByResource.get(boundResource);
      if (shouldBootstrapPersistentEffectRead(
        persistenceKey,
        persistenceKey ? this.initializedPersistentEffectKeys.has(persistenceKey) : false,
        Boolean(inputChain?.texture),
        this.persistentInitialByResource.get(boundResource),
      )) {
        return { texture: inputChain!.texture, origin: `bootstrap:${boundResource}` };
      }
      const boundChain = this.resolveChain(boundResource);
      const texture = boundChain?.texture;
      if (texture) return { texture, origin: `bind:${boundResource}` };
    }
    const byName = pass.samplers.find((candidate) => candidate.name === `g_Texture${index}`);
    // Authored slot names carry the sampler index in brackets
    // (effect0:pass1[1] → g_Texture1).
    const byBracket = byName ?? pass.samplers.find((candidate) => {
      const match = /\[(\d+)\]$/.exec(candidate.name);
      return match !== null && Number(match[1]) === index;
    });
    if (byBracket) {
      const system = byBracket.systemTexture && this.host.systemTexture?.(byBracket.systemTexture);
      if (system) return { texture: system, origin: `system:${byBracket.systemTexture}`, uvScale: [1, 1] };
      if (byBracket.resourceId) {
        const texture = this.externalTextureByResource.get(byBracket.resourceId)
          ?? this.resolveChain(byBracket.resourceId)?.texture;
        if (texture) return { texture, origin: `virtual:${byBracket.resourceId}`, uvScale: byBracket.uvScale };
      }
      const sceneSnapshot = runtimeSceneColor(byBracket.textureId);
      if (sceneSnapshot) return sceneSnapshot;
      // The base pass's external albedo is the evaluated Puppet atlas, with
      // its top-down upload convention. Resolving that same slot from the
      // ordinary sampler cache instead flips it vertically before the mesh
      // raster, so limbs sample unrelated transparent atlas cells. Effects
      // consume temporary node-local targets and must keep their own binds.
      if (index === 0 && inputChain && pass.geometry === "layer" && pass.nodeId
        && this.host.nodeIsPuppet?.(pass.nodeId)
        && this.resourceKindById.get(pass.inputs[0] ?? "") === "external-texture") {
        return { texture: inputChain.texture, origin: `puppet-albedo:${pass.inputs[0]}` };
      }
      const texture = this.samplerTextures.get(byBracket.textureId.toLowerCase());
      if (texture) return { texture, origin: `sampler:${byBracket.textureId} (${byBracket.name})`, uvScale: byBracket.uvScale };
      // The only explicit-sampler fallback allowed here is the closed set of
      // engine-owned `materials/util/*.tex` aliases.  Those resources are
      // supplied by Wallpaper Engine itself and can be absent from both the
      // workshop package and the converted TEX cache.
      const builtin = this.builtinWpeSamplerTexture(byBracket.textureId);
      if (builtin) return { ...builtin, uvScale: byBracket.uvScale };
      // An explicitly authored sampler never falls through to a shader
      // metadata default.  Doing so would silently replace a missing virtual
      // framebuffer with util/white and hide a broken resource edge.
      return undefined;
    }
    // g_Texture0 without an explicit bind/sampler is the immutable effect
    // input (`previous`). Positional fallback is deliberately absent: when the
    // pass only declares auxiliary textures (normal map at [1]), guessing by
    // array position would bind that map as the main image.
    if (index === 0 && inputChain) return { texture: inputChain.texture, origin: `previous:${pass.inputs[0] ?? ""}` };
    const sceneSnapshot = runtimeSceneColor(defaultPath);
    if (sceneSnapshot) return sceneSnapshot;
    const defaultTexturePath = wpeSamplerDefaultTexturePath(defaultPath);
    if (defaultTexturePath) {
      const texture = this.samplerTextures.get(defaultTexturePath.toLowerCase());
      if (texture) return { texture, origin: `shader-default:${defaultTexturePath}` };
    }
    return this.builtinWpeSamplerTexture(defaultPath);
  }

  /** Classify the pass from its shader ABI, independent of effect names. */
  private wpeProgramHasFramebufferSampler(passId: string) {
    return this.wpeFramebufferSamplerPasses.has(passId) || (this.wpeProgramByPass.get(passId)?.uniforms.some(
      (uniform) => uniform.type === "sampler2D" && uniform.property === "framebuffer",
    ) ?? false);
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

  /**
   * Execute a WPE pass either into its authored intermediate target or, for a
   * terminal target-less pass, through the image node's actual geometry.
   *
   * The latter is an important ABI distinction.  A projective terminal pass
   * (for example perspective after a circular-text buffer) is not equivalent
   * to warping a 2D FBO and then mapping that rectangle to the node.  Native
   * WPE binds the previous texture and draws the node mesh directly into the
   * scene target, so its MVP includes the node transform.
   */
  private executeWpeShader(
    pass: RenderPassIR,
    target: THREE.WebGLRenderTarget,
    inputChain: ChainState | undefined,
    layerDraw?: { mesh: THREE.Mesh; sourceMesh: GraphDrawState },
  ): WpeExecutionResult {
    const program = this.wpeProgramByPass.get(pass.id);
    const bindings: WpeExecutionResult["bindings"] = { samplers: {}, uniforms: {}, materialScripts: {}, combos: { ...(program?.defines ?? {}) } };
    const pointerPositions = this.frameInputs?.pointer ?? this.host.pointerPositionsNormalized?.() ?? {
      current: [0.5, 0.5] as const,
      previous: [0.5, 0.5] as const,
    };
    let effectTextureProjection: THREE.Matrix4 | undefined;
    let effectTextureProjectionResolved = false;
    // Resolution UV scales are meaningful only for this one shader draw.
    // Retaining an old slot's scale can corrupt a later permutation that does
    // not provide a scale for the same g_TextureN index.
    this.wpeSamplerUvScale.clear();
    if (!program) {
      const failedSampler = this.wpePreflightFailures.get(pass.id);
      return {
        error: this.wpeProgramErrors.get(pass.id) ?? "shader-program-unavailable",
        ...(failedSampler ? { failedSampler } : {}),
        bindings,
      };
    }
    const unavailableEngineUniform = program.uniforms.find((uniform) => wpeEngineUniformNeedsLiveHost(uniform.name));
    if (unavailableEngineUniform) {
      return {
        error: `engine-uniform-unavailable:${unavailableEngineUniform.name}`,
        bindings,
      };
    }
    // Material-declared sampler slots are semantic requirements even when a
    // preprocessing combo happens to remove the corresponding GLSL uniform.
    // In particular, a virtual text/framebuffer sampler often enables the
    // shader branch that produces an overlay.  Treating an unresolved slot as
    // "combo off" would instead execute the fallback branch, which commonly
    // copies the scene capture and turns a missing overlay into an opaque
    // duplicate layer.  Fail the Effect atomically before drawing in that
    // case; wpeFailureFallback then selects transparent for generator passes.
    for (const sampler of pass.samplers) {
      const match = /(?:g_Texture|\[)(\d+)\]?$/i.exec(sampler.name);
      if (!match) continue;
      const index = Number(match[1]);
      const uniform = program.uniforms.find((candidate) => candidate.name === `g_Texture${index}`);
      // See the matching preparation-time rule above: authored optional
      // slots are metadata, not a demand to resolve textures removed by the
      // active combo permutation.
      if (!uniform || !this.wpeUniformEnabled(program, uniform)) continue;
      if (this.textureForWpeSampler(pass, index, inputChain)) continue;
      bindings.samplers[`g_Texture${index}`] = undefined;
      return {
        error: `sampler-missing:g_Texture${index}`,
        failedSampler: { name: `g_Texture${index}`, property: uniform?.property },
        bindings,
      };
    }
    const samplerTextures = new Map<number, THREE.Texture>();
    for (const uniform of program.uniforms) {
      const slot = /^g_Texture(\d+)$/.exec(uniform.name);
      if (!slot) continue;
      if (!this.wpeUniformEnabled(program, uniform)) continue;
      const index = Number(slot[1]);
      const resolved = this.textureForWpeSampler(pass, index, inputChain, uniform.textureDefault);
      if (!resolved) {
        return { error: `sampler-missing:${uniform.name}`, failedSampler: { name: uniform.name, property: uniform.property }, bindings };
      }
      const atlasMask = pass.inputDomain === "puppet-atlas" && uniform.textureMode?.includes("mask");
      const samplerTexture = atlasMask ? this.puppetAtlasSamplerTexture(resolved.texture)
        : uniform.textureMode === "flowmask" ? this.flowSamplerTexture(resolved.texture) : resolved.texture;
      const safeTexture = this.feedbackSafeSource(samplerTexture, target, pass.id);
      samplerTextures.set(index, safeTexture);
      if (resolved.uvScale) this.wpeSamplerUvScale.set(index, resolved.uvScale);
      // The origin string is the binding justification: bind:<resourceId>,
      // sampler:<package texture> (slot name), or previous:<inputResource>.
      const declared = pass.samplers.find((sampler) => wpeSamplerIndex(sampler.name) === index);
      bindings.samplers[uniform.name] = {
        ...this.textureInfo(safeTexture),
        origin: atlasMask ? `puppet-atlas-mask:${resolved.origin}` : resolved.origin,
        declaredContract: declared && {
          textureId: declared.textureId,
          /** Authored TEX/image storage encoding. */
          colorSpace: declared.colorSpace,
          /** GPU sampler result consumed by the graph shader. */
          sampledColorSpace: declared.colorSpace === "data" ? "data" : "linear",
          alphaMode: declared.alphaMode,
          uvScale: declared.uvScale,
          textureMode: uniform.textureMode,
          uvBasis: uniform.textureMode === "flowmask"
            ? atlasMask ? "top-left-atlas-vector" : "top-left-vector-to-bottom-left-vector" : undefined,
        },
      };
      const destination = program.material.uniforms[uniform.name];
      if (destination) destination.value = safeTexture;
    }
    for (const uniform of program.uniforms) {
      const destination = program.material.uniforms[uniform.name];
      if (!destination || uniform.type === "sampler2D") continue;
      const spectrum = /^g_AudioSpectrum(16|32|64)(Left|Right)$/.exec(uniform.name);
      if (spectrum) {
        const value = wpeAudioSpectrum(this.sceneAudioFrame(), spectrum[2] === "Left" ? "left" : "right", Number(spectrum[1]));
        this.setWpeUniform(uniform, destination, value);
        bindings.uniforms[uniform.name] = Array.from(value);
        continue;
      }
      const resolution = /^g_Texture(\d+)Resolution$/.exec(uniform.name);
      if (resolution) {
        const texture = samplerTextures.get(Number(resolution[1]));
        const uvScale = this.wpeSamplerUvScale.get(Number(resolution[1])) ?? [1, 1];
        const value = wpeTextureResolution(texture, uvScale);
        destination.value = new THREE.Vector4(...(value as [number, number, number, number]));
        bindings.uniforms[uniform.name] = value;
        continue;
      }
      if (uniform.name === "g_ModelViewProjectionMatrix") {
        if (layerDraw) {
          this.designCamera.updateMatrixWorld();
          const designMvp = new THREE.Matrix4()
            .multiplyMatrices(this.designCamera.projectionMatrix, this.designCamera.matrixWorldInverse)
            .multiply(layerDraw.sourceMesh.matrixWorld);
          const presentMvp = wpeLayerMvpAtPresent(designMvp, this.presentUvScale);
          // Mac layers draw into a full design-space accumulator. Applying
          // the present crop here doubles the horizontal scale of wide scenes.
          // Preserve the original Windows path behind the host capability.
          destination.value = wpeLayerMvpForAccumulator(designMvp, this.presentUvScale, this.host.designSpaceLayerProjection === true);
          bindings.uniforms[uniform.name] = this.host.designSpaceLayerProjection ? "layer-mvp-design" : "layer-mvp-present";
          bindings.uniforms.g_ModelViewProjectionMatrixTrace = matrixTrace(destination.value as THREE.Matrix4);
          bindings.uniforms.g_ModelViewProjectionMatrixDesignTrace = matrixTrace(designMvp);
          bindings.uniforms.g_ModelViewProjectionMatrixAtPresentTrace = matrixTrace(presentMvp);
          bindings.uniforms.g_ModelViewProjectionMatrixPresentUvScale = [...this.presentUvScale];
          bindings.layerProjection = {
            design: wpeLayerProjectionTrace(layerDraw.sourceMesh.geometry, designMvp),
            present: wpeLayerProjectionTrace(
              layerDraw.sourceMesh.geometry, presentMvp,
            ),
        };
        } else {
          destination.value = new THREE.Matrix4();
          bindings.uniforms[uniform.name] = "identity";
        }
        continue;
      }
      if (uniform.name === "g_ParallaxPosition" || uniform.name === "g_PointerPosition" || uniform.name === "g_PointerPositionLast") {
        // WPE exposes parallax as a normalized current-layer offset. Stock
        // depth-parallax then applies its own authored scale/sensitivity, so
        // multiplying the global scene amount here would attenuate it twice.
        const source = uniform.name === "g_PointerPositionLast" ? pointerPositions.previous : pointerPositions.current;
        const value: [number, number] = [
          THREE.MathUtils.clamp(Number(source[0]), 0, 1),
          THREE.MathUtils.clamp(Number(source[1]), 0, 1),
        ];
        destination.value = new THREE.Vector2(...value);
        bindings.uniforms[uniform.name] = value;
        continue;
      }
      if (uniform.name === "g_EffectTextureProjectionMatrix" || uniform.name === "g_EffectTextureProjectionMatrixInverse") {
        if (!effectTextureProjectionResolved) {
          effectTextureProjection = this.effectTextureProjectionMatrix(pass);
          effectTextureProjectionResolved = true;
        }
        if (!effectTextureProjection) {
          return { error: `engine-uniform-unavailable:${uniform.name}`, bindings };
        }
        const value = uniform.name.endsWith("Inverse")
          ? effectTextureProjection.clone().invert()
          : effectTextureProjection.clone();
        destination.value = value;
        bindings.uniforms[uniform.name] = uniform.name.endsWith("Inverse") ? "effect-texture-projection-inverse" : "effect-texture-projection";
        bindings.uniforms[`${uniform.name}Trace`] = matrixTrace(value);
        continue;
      }
      if (uniform.name === "g_Frametime") {
        destination.value = this.frameInputs?.state.deltaSeconds ?? this.host.sceneFrameDeltaSeconds?.() ?? 1 / 60;
        bindings.uniforms[uniform.name] = destination.value;
        continue;
      }
      if (uniform.name === "g_Time") {
        // The scene clock, not a constant: time-driven effects (waterflow,
        // waves, pulse) must advance with renderAtTime / the rAF loop.
        const time = (this.frameInputs?.state.runtimeSeconds ?? this.host.sceneTimeSeconds());
        destination.value = time;
        bindings.uniforms[uniform.name] = time;
        continue;
      }
      if (uniform.name === "g_TexelSize" && uniform.type === "vec2") {
        const value = wpeTexelSize(target.width, target.height);
        destination.value = new THREE.Vector2(...value);
        bindings.uniforms[uniform.name] = value;
        continue;
      }
      const constantName = uniform.property ?? uniform.name;
      const raw = pass.constants[constantName];
      const constantEvaluation = raw === undefined ? undefined : this.evaluateWpePassConstant(pass, uniform, constantName, raw, uniform.defaultValue);
      const authoredValue = constantEvaluation?.value
        ?? (uniform.defaultValue ?? wpeEngineUniformFallback(uniform.name));
      if (raw && typeof raw === "object" && (raw as { kind?: unknown }).kind === "script") {
        const source = pass.constantScriptSources?.[constantName];
        bindings.materialScripts[uniform.name] = {
          property: constantName,
          bindingPaths: pass.constantBindingPaths?.[constantName],
          serializedValue: source?.serializedValue,
          scriptProperties: source?.scriptProperties,
          preNormalizationValue: constantEvaluation?.preNormalizationValue,
          runtimeValue: authoredValue,
          scalarEncoding: wpeScalarValueEncoding(uniform),
          source: constantEvaluation?.source,
          scriptMapped: (raw as { scriptMapped?: unknown }).scriptMapped === true,
          shaderRange: uniform.range,
        };
      }
      const value = pass.geometry === "effect-quad" && /^g_Point[0-3]$/.test(uniform.name)
        ? wpeEffectQuadPointToThreeUv(authoredValue)
        : authoredValue;
      this.setWpeUniform(uniform, destination, value);
      bindings.uniforms[uniform.name] = value;
    }
    if (layerDraw) {
      const position = layerDraw.mesh.geometry.getAttribute("position");
      const texCoord = layerDraw.mesh.geometry.getAttribute("uv");
      // WPE shaders use their native semantic names.  The fullscreen executor
      // already exposes these aliases; terminal layer execution must do the
      // same without creating a second, differently transformed geometry.
      if (position && !layerDraw.mesh.geometry.getAttribute("a_Position")) layerDraw.mesh.geometry.setAttribute("a_Position", position);
      if (texCoord && !layerDraw.mesh.geometry.getAttribute("a_TexCoord")) layerDraw.mesh.geometry.setAttribute("a_TexCoord", texCoord);
      layerDraw.mesh.material = program.material;
      layerDraw.mesh.matrix.copy(layerDraw.sourceMesh.matrixWorld);
      layerDraw.mesh.matrixWorld.copy(layerDraw.sourceMesh.matrixWorld);
      for (const other of this.layerMeshes.values()) other.visible = other === layerDraw.mesh;
      // Intermediate WPE passes own every output pixel and deliberately use no
      // blend.  At the terminal scene boundary the same shader is a layer, so
      // restore normal source-over for this draw only.
      const previousBlending = program.material.blending;
      const previousTransparent = program.material.transparent;
      program.material.blending = THREE.NormalBlending;
      program.material.transparent = true;
      const renderer = this.host.renderer;
      const previousAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.setRenderTarget(target);
      renderer.render(this.layerScene, this.designCamera);
      renderer.autoClear = previousAutoClear;
      program.material.blending = previousBlending;
      program.material.transparent = previousTransparent;
    } else {
      this.drawFullscreen(program.material, target, pass.clear);
    }
    // Shader compilation/link errors surface as INVALID_OPERATION on the
    // guarded draw in WebGL.  Turn that into a pass-local failure rather than
    // silently accepting a cleared (usually black) target as a valid result.
    // `getError()` may synchronize with the GPU, however, so doing it after
    // every rAF draw converts a healthy animated scene into a periodic frame
    // stall. Program/target validity is established on first successful draw
    // of the prepared pass; a context restore rebuilds the backend and clears
    // this set in prepare().
    if (this.validatedWpePasses.has(pass.id)) return { bindings };
    const error = this.host.renderer.getContext().getError();
    if (error === 0) this.validatedWpePasses.add(pass.id);
    return error === 0 ? { bindings } : { error: `webgl-error:0x${error.toString(16)}`, bindings };
  }

  private executePass(pass: RenderPassIR, inputs: (Handle | undefined)[], output: Handle | undefined) {
    if (!GRAPH_BACKEND_PASS_KINDS.has(pass.kind)) {
      this.skippedKinds.add(pass.kind);
      const inputResourceId = pass.fallbackInput ?? pass.inputs[0];
      const inputChain = this.chainForInput(pass, inputs, inputResourceId);
      const fallback = unimplementedPassFallback(pass.kind);
      if (fallback === "transparent" && pass.output && output?.kind === "target") {
        this.applyWpeFailureFallback(pass.output, output.target, undefined, "transparent");
      } else if (pass.output && inputChain) {
        this.chainByResource.set(pass.output, inputChain);
      }
      this.debugStates.push({
        passId: pass.id,
        kind: pass.kind,
        output: pass.output,
        skipped: "executor-kind-unimplemented",
        fallback,
        ...(fallback === "passthrough" && inputChain ? { bypassedTo: inputResourceId } : {}),
      });
      return;
    }
    if (this.host.designSpaceLayerProjection && this.physicalAliasesEnabled && pass.physicalAlias && pass.output && output?.kind === "texture") {
      const inputChain = this.chainForInput(pass, inputs, pass.inputs[0]);
      if (!inputChain) return;
      const color = pass.kind === "tint" ? this.evaluateConstant<[number, number, number]>(pass, "color", [1, 1, 1]) : [1, 1, 1];
      const opacity = pass.kind === "opacity" ? this.evaluateConstant<number>(pass, "opacity", 1) : 1;
      this.chainByResource.set(pass.output, { texture: inputChain.texture,
        color: [inputChain.color[0] * color[0]!, inputChain.color[1] * color[1]!, inputChain.color[2] * color[2]!], alpha: inputChain.alpha * opacity });
      this.debugStates.push({ passId: pass.id, kind: pass.kind, output: pass.output, alias: pass.inputs[0], physicalAlias: true });
      return;
    }
    if (!output || output.kind !== "target") return;
    const target = output.target;
    this.targetsByResource.set(pass.output ?? "", target);
    // External graph resources do not have a producer pass, so resolveChain()
    // cannot discover their executor handles on its own. Publish only those
    // handles here (never arbitrary temporary/alias FBOs): generic WPE sampler
    // binds can then resolve previous-frame and unique-effect history without
    // mistaking an uninitialised transient allocation for rendered content.
    pass.inputs.forEach((resourceId, index) => {
      if (this.resourceKindById.get(resourceId) !== "external-texture" || this.chainByResource.has(resourceId)) return;
      const texture = handleTexture(inputs[index]);
      if (texture) this.chainByResource.set(resourceId, { texture, color: [1, 1, 1], alpha: 1 });
    });
    if (this.resourceKindById.get(pass.output ?? "") === "scene-output") this.lastSceneTarget = target;
    const inputResourceId = pass.inputs[0];
    const inputChain = this.chainForInput(pass, inputs, inputResourceId);
    const record = (extra: Record<string, unknown>) => this.debugStates.push({
      passId: pass.id,
      kind: pass.kind,
      output: pass.output,
      ...extra,
    });
    switch (pass.kind) {
      case "video-texture":
      case "base-texture": {
        const systemSampler = pass.samplers.find(sampler => wpeSamplerIndex(sampler.name) === 0)?.systemTexture;
        const texture = (systemSampler && this.host.systemTexture?.(systemSampler)) || handleTexture(inputs[0]);
        if (!texture || !pass.output) {
          record({ error: "texture-missing", inputTexture: this.textureInfo(handleTexture(inputs[0])) });
          return;
        }
        if (pass.nodeId && this.nodeLocalBaseOutputs.has(pass.output)) {
          const uv = this.baseTextureUvTransform(pass.nodeId, texture, pass);
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(texture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).copy(uv.scale);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).copy(uv.offset);
          // Native image effects consume this logical node-sized input, not
          // the source atlas. This applies crop/sequence/scroll UVs exactly
          // once, and makes downstream effect targets node-local.
          this.drawFullscreen(this.blitMaterial, target, pass.clear);
          this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
          this.drawnResources.add(pass.output);
          record({
            materializedNodeLocal: true,
            uvScale: [uv.scale.x, uv.scale.y],
            uvOffset: [uv.offset.x, uv.offset.y],
            sourceTexture: this.textureInfo(texture),
            chainTexture: this.textureInfo(target.texture),
          });
          return;
        }
        this.chainByResource.set(pass.output, { texture, color: [1, 1, 1], alpha: 1 });
        record({ chainTexture: this.textureInfo(texture) });
        return;
      }
      case "puppet-raster": {
        if (!pass.nodeId || !pass.output || !inputChain) {
          record({ error: "puppet-raster-input-missing", inputResource: inputResourceId });
          return;
        }
        const sourceMesh = this.nodeState(pass.nodeId);
        if (!sourceMesh) {
          record({ error: "puppet-raster-mesh-missing", meshFound: false });
          return;
        }
        const bounds = this.puppetRasterBounds(sourceMesh, target);
        if (!bounds) {
          record({ error: "puppet-raster-bounds-missing", meshFound: true });
          return;
        }
        const sourceMaterial = sourceMesh.material;
        const graphMaterial = this.graphFinalMaterial(pass.nodeId, sourceMaterial, inputChain.texture);
        let mesh = this.layerMeshes.get(pass.nodeId);
        if (!mesh || mesh.geometry !== sourceMesh.geometry) {
          mesh = new THREE.Mesh(sourceMesh.geometry, graphMaterial);
          mesh.matrixAutoUpdate = false;
          mesh.matrixWorldAutoUpdate = false;
          mesh.frustumCulled = false;
          this.layerMeshes.set(pass.nodeId, mesh);
          this.layerScene.add(mesh);
        }
        mesh.material = graphMaterial;
        for (const other of this.layerMeshes.values()) other.visible = other === mesh;
        mesh.matrix.copy(sourceMesh.matrixWorld);
        mesh.matrixWorld.copy(sourceMesh.matrixWorld);
        if (graphMaterial instanceof THREE.ShaderMaterial && graphMaterial.uniforms.uMap) {
          graphMaterial.uniforms.uMap.value = inputChain.texture;
        } else if (graphMaterial instanceof THREE.MeshBasicMaterial) {
          graphMaterial.map = inputChain.texture;
          const evaluatedLayer = evaluatedLayerTintOpacity(sourceMaterial, inputChain.color, inputChain.alpha);
          graphMaterial.color.copy(evaluatedLayer.color);
          graphMaterial.opacity = evaluatedLayer.opacity;
        }
        graphMaterial.blending = THREE.NormalBlending;
        this.puppetRasterCamera.left = bounds.left;
        this.puppetRasterCamera.right = bounds.right;
        this.puppetRasterCamera.top = bounds.top;
        this.puppetRasterCamera.bottom = bounds.bottom;
        this.puppetRasterCamera.updateProjectionMatrix();
        const renderer = this.host.renderer;
        const previousAutoClear = renderer.autoClear;
        const previousClearColor = renderer.getClearColor(new THREE.Color()).clone();
        const previousClearAlpha = renderer.getClearAlpha();
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.setClearColor(new THREE.Color(0, 0, 0), 0);
        renderer.clear(true, false, false);
        renderer.render(this.layerScene, this.puppetRasterCamera);
        renderer.setClearColor(previousClearColor, previousClearAlpha);
        renderer.autoClear = previousAutoClear;
        this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        this.puppetRasterBoundsByOutput.set(pass.output, bounds);
        this.drawnResources.add(pass.output);
        record({
          execution: "puppet-mesh-raster",
          meshFound: true,
          drewLayer: true,
          inputTexture: this.textureInfo(inputChain.texture),
          outputTexture: this.textureInfo(target.texture),
          bounds,
          geometryVertices: sourceMesh.geometry.getAttribute("position")?.count ?? 0,
        });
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
        // A static alias may retain an external texture because its lifetime
        // belongs to the loaded asset.  A capture/effect result is different:
        // it is a pooled render target and the compiler is entitled to reuse
        // its slot immediately after this logical pass.  Leaving that target
        // behind an alias makes a later node read whichever pass subsequently
        // acquired the slot (e.g. a scene capture became node 103's base).
        // Materialise transient inputs at every SSA boundary so the executor's
        // allocation lifetime remains the lifetime of the texture we retain.
        const mustMaterializeAlias = inputChain !== undefined && this.isTransientTexture(inputChain.texture);
        if (inputChain && pass.output && !isCommandCopy && !mustMaterializeAlias) {
          this.chainByResource.set(pass.output, inputChain);
          record({ alias: inputResourceId, chainTexture: this.textureInfo(inputChain.texture) });
          return;
        }
        if ((isCommandCopy || mustMaterializeAlias) && pass.output) {
          const texture = inputChain?.texture ?? handleTexture(inputs[0]);
          if (!texture) {
            record({ error: "copy-input-missing", inputResource: inputResourceId });
            return;
          }
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(texture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          const directCopy = this.drawFullscreen(this.blitMaterial, target, pass.clear);
          this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
          record({ copiedFrom: inputResourceId, drewTarget: true, directGpuCopy: directCopy || undefined, materializedAlias: mustMaterializeAlias || undefined, inputTexture: this.textureInfo(texture) });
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
        if (pass.output) this.drawnResources.add(pass.output);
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
        const color = this.evaluateConstant<[number, number, number]>(pass, "color", [1, 1, 1]);
        const materializedAlias = this.isTransientTexture(inputChain.texture);
        if (materializedAlias) {
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(inputChain.texture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, target, pass.clear);
          this.drawnResources.add(pass.output);
        }
        this.chainByResource.set(pass.output, {
          texture: materializedAlias ? target.texture : inputChain.texture,
          color: [inputChain.color[0] * color[0], inputChain.color[1] * color[1], inputChain.color[2] * color[2]],
          alpha: inputChain.alpha,
        });
        record({ color, materializedAlias: materializedAlias || undefined, chainTexture: this.textureInfo(materializedAlias ? target.texture : inputChain.texture) });
        return;
      }
      case "opacity": {
        if (!inputChain || !pass.output) {
          record({ error: "chain-missing" });
          return;
        }
        const opacity = this.evaluateConstant<number>(pass, "opacity", 1);
        const materializedAlias = this.isTransientTexture(inputChain.texture);
        if (materializedAlias) {
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(inputChain.texture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, target, pass.clear);
          this.drawnResources.add(pass.output);
        }
        this.chainByResource.set(pass.output, {
          texture: materializedAlias ? target.texture : inputChain.texture,
          color: inputChain.color,
          alpha: inputChain.alpha * opacity,
        });
        record({ opacity, materializedAlias: materializedAlias || undefined, chainTexture: this.textureInfo(materializedAlias ? target.texture : inputChain.texture) });
        return;
      }
      case "solid-color": {
        const color = this.evaluateConstant<[number, number, number, number]>(pass, "color", [1, 1, 1, 1]);
        (this.solidMaterial.uniforms.uColor.value as THREE.Vector4).set(color[0], color[1], color[2], color[3]);
        this.drawFullscreen(this.solidMaterial, target, pass.clear);
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        return;
      }
      case "scene-capture": {
        // `copybackground: false` is an authored transparent effect canvas,
        // not an implicit scene read. It is how projects place independent
        // masks/text/audio layers above a separately composited image.  The
        // graph must retain that distinction rather than feeding every
        // composition node the accumulator and re-projecting it as a quad.
        const copyBackground = pass.constants.copyBackground !== false;
        if (!copyBackground) {
          (this.solidMaterial.uniforms.uColor.value as THREE.Vector4).set(0, 0, 0, 0);
          this.drawFullscreen(this.solidMaterial, target, [0, 0, 0, 0]);
          if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
          if (pass.output) this.drawnResources.add(pass.output);
          record({ capture: "transparent", copyBackground: false });
          return;
        }
        // Project capture snapshots the current scene accumulator into the
        // node-local base image. Region capture samples only the design-space
        // rect the node quad actually covers — never the whole scene.
        const captureKind = pass.constants.capture;
        const isFullscreen = pass.combos && !Array.isArray(pass.combos) && combosEnabled(pass.combos.FULLSCREEN);
        const sceneChain = this.chainForInput(pass, inputs, pass.inputs[0]);
        const sceneTexture = sceneChain?.texture;
        if (!sceneTexture) {
          record({ error: "capture-input-missing", inputResource: pass.inputs[0] });
          return;
        }
        let uvScale: [number, number] = [1, 1];
        let uvOffset: [number, number] = [0, 0];
        if (captureKind !== "project" && !isFullscreen) {
          const sourceMesh = pass.nodeId ? this.nodeState(pass.nodeId) : undefined;
          const captureMatrix = sourceMesh ? regionCaptureMatrix(sourceMesh, this.designCamera) : undefined;
          if (!captureMatrix) {
            record({ error: "region-capture-unbounded", capture: captureKind, meshFound: Boolean(sourceMesh) });
            this.skippedKinds.add("scene-capture-region");
            return;
          }
          this.regionCaptureMaterial.uniforms.uMap.value = this.feedbackSafeSource(sceneTexture, target, pass.id);
          (this.regionCaptureMaterial.uniforms.uCapture.value as THREE.Matrix4).copy(captureMatrix);
          this.drawFullscreen(this.regionCaptureMaterial, target, pass.clear);
          record({ captureMatrix: captureMatrix.toArray(), outsideRegion: "transparent" });
        } else {
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(sceneTexture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(uvScale[0], uvScale[1]);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(uvOffset[0], uvOffset[1]);
          this.drawFullscreen(this.blitMaterial, target, pass.clear);
        }
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        record({ capture: captureKind, copyBackground: true, uvOffset, uvScale, inputTexture: this.textureInfo(sceneTexture) });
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
        this.lutMaterial.uniforms.uMap.value = this.feedbackSafeSource(inputChain.texture, target, pass.id);
        this.lutMaterial.uniforms.uLut.value = lutTexture;
        this.lutMaterial.uniforms.uMultiply.value = this.evaluateConstant<number>(pass, "multiply1", 1);
        this.lutMaterial.uniforms.uTranslucentCompensation.value = this.evaluateConstant<number>(pass, "tc", 0);
        this.lutMaterial.uniforms.uQuadSize.value = quadSize;
        this.drawFullscreen(this.lutMaterial, target, pass.clear);
        this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        record({ quadSize, lutTexture: this.textureInfo(lutTexture), inputTexture: this.textureInfo(inputChain.texture) });
        return;
      }
      case "procedural-worley": {
        // A SceneColor procedural is evaluated when its final-composite pass
        // owns the immutable accumulator snapshot.  Running the package
        // fullscreen shader here would first resample a node-local region,
        // changing gl_FragCoord/uViewport semantics before it ever reaches
        // the authored mesh.  Preserve the SSA handle so visibility/select
        // routing stays intact; the direct final consumer below owns pixels.
        if (pass.output && this.proceduralSceneCompositeByOutput.has(pass.output)) {
          if (!inputChain) {
            record({ error: "procedural-scene-input-missing" });
            return;
          }
          this.chainByResource.set(pass.output, inputChain);
          record({ deferredTo: "final-composite", execution: "procedural-worley-scene-composite", inputResource: inputResourceId });
          return;
        }
      }
      case "wpe-shader":
      case "refraction":
      case "water-flow":
      case "perspective":
      case "multi-stage-wave":
      case "iris":
      case "opacity-effect":
      case "pulse":
      case "spin":
      case "fisheye":
      case "uv-displacement":
      case "water-ripple":
      case "scroll":
      case "shake":
      case "swing": {
        if (!pass.output) {
          record({ error: "shader-output-missing" });
          return;
        }
        const effectKey = `${pass.nodeId ?? ""}:${pass.effectInstanceIndex ?? ""}`;
        if (this.failedEffectKeys.has(effectKey)) {
          const effectFallback = this.failedEffectFallbacks.get(effectKey) ?? "transparent";
          const { fallback, preservedPrevious } = this.applyEffectFailureFallback(pass, target, inputChain, effectFallback);
          this.atomicSkippedPassIds.add(pass.id);
          record({ skipped: "effect-atomic-failure", effectKey, fallback, effectFallback, preservedPrevious, replayedFallback: true });
          return;
        }
        const result = this.executeWpeShader(pass, target, inputChain);
        if (result.error) {
          // Effect-atomic failure: every later pass of the same effect
          // instance skips, and the fallback is explicit — a generator
          // (framebuffer-driven overlay) yields a transparent result, a
          // processor passes its input through. Never sample an arbitrary
          // texture to keep the pass alive.
          this.failedEffectKeys.add(effectKey);
          this.fallbackPassIds.add(pass.id);
          const fallback = result.fallback ?? wpeFailureFallback(
            result.failedSampler,
            inputChain !== undefined,
            // A framebuffer sampler by itself is the standard WPE input ABI
            // for both filters and generators.  It is not evidence that this
            // pass generates an overlay; the missing sampler/property above
            // is the authoritative failure-domain signal.
            false,
          );
          this.failedEffectFallbacks.set(effectKey, fallback);
          const applied = this.applyEffectFailureFallback(pass, target, inputChain, fallback);
          this.skippedKinds.add("wpe-shader");
          const failure = {
            effectKey,
            passId: pass.id,
            kind: pass.kind,
            error: result.error,
            sampler: result.failedSampler?.name,
            property: result.failedSampler?.property,
            effect: pass.sourceEffectPath,
            shaderPaths: pass.sourceShaderPaths,
            fallback,
          };
          this.effectFailuresByKey.set(effectKey, failure);
          if (!this.firstEffectFailure) {
            this.firstEffectFailure = {
              ...failure,
              sampler: result.failedSampler?.name ?? result.error,
            };
          }
          record({ error: result.error, fallback: applied.fallback, effectFallback: fallback, preservedPrevious: applied.preservedPrevious, shaderPaths: pass.sourceShaderPaths, wpeBindings: result.bindings });
          return;
        }
        this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        record({ drewTarget: true, shaderPaths: pass.sourceShaderPaths, inputResource: pass.inputs[0], originalEffectInput: pass.originalEffectInput, inputTexture: this.textureInfo(inputChain?.texture), wpeBindings: result.bindings });
        return;
      }
      case "color-blend": {
        // effectpassthrough is not a WebGL blend factor. Render the authored
        // layer into an isolated transparent target, then combine that image
        // with the immutable scene:color input through the verified numeric
        // blend equation. This is the same dependency shape as the legacy
        // scene composition path, but owns every target in the graph.
        const layerChain = this.chainForInput(pass, inputs, pass.inputs[0]);
        const sceneChain = this.chainForInput(pass, inputs, pass.inputs[1]);
        const sceneTexture = sceneChain?.texture;
        const sourceMesh = pass.nodeId ? this.nodeState(pass.nodeId) : undefined;
        if (!layerChain || !sceneTexture || !sourceMesh || !pass.output) {
          record({
            error: !layerChain ? "layer-chain-missing" : !sceneTexture ? "scene-chain-missing" : "mesh-missing",
            meshFound: Boolean(sourceMesh),
          });
          return;
        }
        // effectpassthrough/color-blend still belongs to the authored image
        // layer.  Unlike scene-composite meshes (which legacy deliberately
        // keeps hidden until its capture draw), an image mesh's own visible
        // flag is its evaluated visibility contract.  Rendering it
        // unconditionally here resurrects script/animation-hidden glow
        // layers and can brighten the entire SceneColor accumulator.
        const visible = sourceMesh.visible && sourceMesh.ancestorsVisible;
        if (!visible) {
          record({ skipped: "layer-hidden", meshFound: true });
          if (pass.output && sceneChain) this.chainByResource.set(pass.output, sceneChain);
          return;
        }
        const layerTarget = this.acquireTarget({
          id: `color-blend-layer:${pass.id}`,
          colorSpace: "linear",
          width: target.width,
          height: target.height,
        } as RenderResourceIR);
        try {
          const sourceMaterial = sourceMesh.material;
          const renderer = this.host.renderer;
          renderer.setRenderTarget(layerTarget);
          renderer.setClearColor(0x000000, 0);
          renderer.clear(true, false, false);
          const previousAutoClear = renderer.autoClear;
          renderer.autoClear = false;
          const puppetRasterBounds = pass.nodeId && this.host.nodeIsPuppet?.(pass.nodeId)
            ? this.puppetRasterAncestor(pass.inputs[0])
            : undefined;
          const evaluatedLayer = evaluatedLayerTintOpacity(sourceMaterial, layerChain.color, layerChain.alpha);
          if (puppetRasterBounds) {
            // `puppet-raster` has already deformed the sparse MDL atlas into a
            // node-local rectangular image. Reusing the source Puppet mesh at
            // the SceneColor boundary would deform that raster a second time
            // and sample it with atlas UVs, commonly producing an empty layer.
            // Composite the materialized raster through the same bounded proxy
            // used by ordinary final-composite.
            const proxy = this.puppetCompositeMesh(pass.nodeId!);
            for (const other of this.puppetCompositeMeshes.values()) other.visible = other === proxy;
            const width = puppetRasterBounds.right - puppetRasterBounds.left;
            const height = puppetRasterBounds.top - puppetRasterBounds.bottom;
            proxy.position.set(
              (puppetRasterBounds.left + puppetRasterBounds.right) * 0.5,
              (puppetRasterBounds.bottom + puppetRasterBounds.top) * 0.5,
              0,
            );
            proxy.scale.set(width, height, 1);
            const safeLayerTexture = this.feedbackSafeSource(layerChain.texture, layerTarget, pass.id);
            const mapChanged = proxy.material.map !== safeLayerTexture;
            proxy.material.map = safeLayerTexture;
            proxy.material.color.set(1, 1, 1);
            proxy.material.opacity = 1;
            proxy.material.blending = THREE.NormalBlending;
            if (mapChanged) proxy.material.needsUpdate = true;
            proxy.updateMatrixWorld(true);
            this.puppetCompositeScene.updateMatrixWorld(true);
            renderer.render(this.puppetCompositeScene, this.designCamera);
          } else {
            // A colorBlend node still uses its authored base material
            // (normally genericimage2) before effectpassthrough combines it
            // with SceneColor. Rendering only a MeshBasic map loses
            // genericimage2's g_Color4 path on alpha-mask assets.
            const graphLayerMaterial = this.graphFinalMaterial(pass.nodeId!, sourceMaterial, layerChain.texture);
            let mesh = this.layerMeshes.get(pass.nodeId!);
            if (!mesh || mesh.geometry !== sourceMesh.geometry) {
              mesh = new THREE.Mesh(sourceMesh.geometry, graphLayerMaterial);
              mesh.matrixAutoUpdate = false;
              mesh.matrixWorldAutoUpdate = false;
              mesh.frustumCulled = sourceMesh.frustumCulled;
              this.layerMeshes.set(pass.nodeId!, mesh);
              this.layerScene.add(mesh);
            }
            for (const other of this.layerMeshes.values()) other.visible = other === mesh;
            mesh.material = graphLayerMaterial;
            mesh.matrix.copy(sourceMesh.matrixWorld);
            mesh.matrixWorld.copy(sourceMesh.matrixWorld);
            const safeLayerTexture = this.feedbackSafeSource(layerChain.texture, layerTarget, pass.id);
            if (graphLayerMaterial instanceof THREE.MeshBasicMaterial) {
              graphLayerMaterial.map = safeLayerTexture;
              graphLayerMaterial.color.copy(evaluatedLayer.color);
              graphLayerMaterial.opacity = evaluatedLayer.opacity;
            } else if (graphLayerMaterial instanceof THREE.ShaderMaterial) {
              if (graphLayerMaterial.uniforms.uMap) graphLayerMaterial.uniforms.uMap.value = safeLayerTexture;
              const tint = graphLayerMaterial.uniforms.uTint?.value;
              if (tint instanceof THREE.Color) tint.copy(evaluatedLayer.color);
              if (graphLayerMaterial.uniforms.uOpacity) graphLayerMaterial.uniforms.uOpacity.value = evaluatedLayer.opacity;
            }
            graphLayerMaterial.blending = THREE.NormalBlending;
            renderer.render(this.layerScene, this.designCamera);
          }
          renderer.autoClear = previousAutoClear;

          // `color-blend` has two writes: the authored layer is first drawn
          // into an isolated transparent target, then effectpassthrough
          // combines that target with SceneColor.  The latter is a graph
          // resource and is already dumped as `scene:color:N`, but the former
          // is deliberately transient.  Preserve it only for an explicitly
          // selected pass dump so a colour/alpha mismatch can be assigned to
          // one of those two writes instead of guessed from the final image.
          const dumpSelected = this.passDumpNodeIds?.includes(pass.nodeId ?? "")
            || this.passDumpResourcePrefixes?.some((prefix) => (pass.output ?? "").startsWith(prefix)) === true
            || (!this.passDumpNodeIds?.length && !this.passDumpResourcePrefixes?.length);
          if (this.recordPassDumps && dumpSelected && pass.output) {
            this.captureFrameDump({ ...pass, output: `${pass.output}:layer` }, layerTarget);
          }

          this.colorBlendMaterial.uniforms.uSceneColor.value = this.feedbackSafeSource(sceneTexture, target, pass.id);
          this.colorBlendMaterial.uniforms.uLayerColor.value = layerTarget.texture;
          this.colorBlendMaterial.uniforms.uBlendMode.value = pass.colorBlendMode ?? 0;
          this.drawFullscreen(this.colorBlendMaterial, target, pass.clear);
          this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
          this.drawnResources.add(pass.output);
          record({
            drewLayer: true,
            blendMode: pass.colorBlendMode,
            sourceMaterialType: sourceMaterial?.type,
            appliedTint: evaluatedLayer.color.toArray(),
            appliedOpacity: evaluatedLayer.opacity,
            execution: puppetRasterBounds ? "puppet-raster-color-blend" : "direct-color-blend",
            rasterBounds: puppetRasterBounds,
            sceneTexture: this.textureInfo(sceneTexture),
            layerTexture: this.textureInfo(layerChain.texture),
            matrixElements: [...sourceMesh.matrixWorld.elements].map((value) => Math.round(value * 1000) / 1000),
          });
        } finally {
          this.releaseTarget(layerTarget);
        }
        return;
      }
      case "effect-compose": {
        // The canonical compose-background pass: source-over the effect input
        // against the immutable graph-owned scene accumulator supplied as the
        // second input (transparent for the first layer, versioned thereafter).
        if (!inputChain || !pass.output) {
          record({ error: "chain-missing" });
          return;
        }
        const sceneChain = this.chainForInput(pass, inputs, pass.inputs[1]);
        const sceneTexture = sceneChain?.texture;
        if (sceneTexture) {
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(sceneTexture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, target, pass.clear);
        } else {
          // Never sample an uninitialised (pool-recycled) framebuffer: the
          // compose base is explicitly transparent when the scene input is
          // unavailable.
          this.host.renderer.setRenderTarget(target);
          this.host.renderer.clear(true, false, false);
        }
        this.compositeMaterial.uniforms.uMap.value = this.feedbackSafeSource(inputChain.texture, target, pass.id);
        (this.compositeMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
        (this.compositeMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
        const previousAutoClear = this.host.renderer.autoClear;
        this.host.renderer.autoClear = false;
        this.drawFullscreen(this.compositeMaterial, target, false);
        this.host.renderer.autoClear = previousAutoClear;
        this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        record({ composed: true, inputTexture: this.textureInfo(inputChain.texture), sceneTexture: this.textureInfo(sceneTexture) });
        return;
      }
      case "color-convert": {
        const texture = inputChain?.texture ?? handleTexture(inputs[0]);
        if (!texture || !pass.output) {
          record({ error: "chain-missing" });
          return;
        }
        const from = (pass.constants.from as [string, string] | undefined) ?? ["srgb", "straight"];
        const to = (pass.constants.to as [string, string] | undefined) ?? ["srgb", "straight"];
        this.convertMaterial.uniforms.uMap.value = this.feedbackSafeSource(texture, target, pass.id);
        this.convertMaterial.uniforms.uSrgbDecode.value = from[0] === to[0] ? 0 : from[0] === "srgb" ? 1 : -1;
        this.convertMaterial.uniforms.uPremultiply.value = to[1] === "premultiplied" ? 1 : from[1] === "premultiplied" ? -1 : 0;
        this.drawFullscreen(this.convertMaterial, target, pass.clear);
        this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        record({ from, to, inputTexture: this.textureInfo(texture) });
        return;
      }
      case "particle-sprite":
      case "particle-refract": {
        // Particle presets already have a generic GPU primitive (instanced
        // quads + a data-driven sprite/trail material) prepared by
        // SceneRuntime. The
        // graph owns where it is composited: copy the immutable lower
        // scene:color into this SSA output, then render exactly this one
        // particle system on top.  This is intentionally not a callback to
        // the legacy scene-composition/effect-name pipeline.
        const sceneChain = this.chainForInput(pass, inputs, pass.inputs[0]);
        const sceneTexture = sceneChain?.texture;
        const sourcePoints = pass.nodeId ? this.particleState(pass.nodeId) : undefined;
        if (sceneTexture) {
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(sceneTexture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, target, false);
        } else {
          this.host.renderer.setRenderTarget(target);
          this.host.renderer.setClearColor(0x000000, 0);
          this.host.renderer.clear(true, false, false);
        }
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        if (pass.constants.controllerOnly === true) {
          record({ controllerOnly: true, sceneTexture: this.textureInfo(sceneTexture) });
          return;
        }
        if (!sourcePoints) {
          // A missing runtime Points object is actionable only when the
          // capture report preserves the authored material interface.  Do not
          // reduce this to a generic renderer failure: P1 needs to distinguish
          // an absent converted texture from an unsupported material profile.
          const preset = pass.constants.preset as { maxCount?: unknown; rate?: unknown; renderer?: { kind?: unknown } } | undefined;
          record({
            error: "particle-points-missing",
            sceneTexture: this.textureInfo(sceneTexture),
            particleSource: {
              nodeId: pass.nodeId,
              materialPath: pass.sourceMaterialPath,
              shader: pass.sourceShader,
              samplers: pass.samplers.map((sampler) => ({ name: sampler.name, textureId: sampler.textureId, colorSpace: sampler.colorSpace, alphaMode: sampler.alphaMode })),
              preset: preset && { maxCount: preset.maxCount, rate: preset.rate, renderer: preset.renderer?.kind },
            },
          });
          return;
        }
        const visible = sourcePoints.visible && sourcePoints.ancestorsVisible;
        if (!visible || sourcePoints.geometry.instanceCount <= 0) {
          const preset = pass.constants.preset as { rate?: unknown; maxCount?: unknown; prewarmSeconds?: unknown } | undefined;
          record({
            skipped: !visible ? "particle-hidden" : "particle-empty",
            sceneTexture: this.textureInfo(sceneTexture),
            activeVertices: sourcePoints.geometry.instanceCount,
            particleRuntimeContract: {
              rate: preset?.rate,
              maxCount: preset?.maxCount,
              prewarmSeconds: preset?.prewarmSeconds,
              spawnMode: pass.constants.spawnMode,
              instanceOverride: pass.constants.instanceOverride,
            },
          });
          return;
        }
        const material = this.graphMaterials.acquire(`particle:${pass.nodeId}`, sourcePoints.material);
        let points = this.particlePoints.get(pass.nodeId!);
        if (!points || points.geometry !== sourcePoints.geometry) {
          points?.removeFromParent();
          points = new THREE.Mesh(sourcePoints.geometry, material);
          points.matrixAutoUpdate = false;
          points.matrixWorldAutoUpdate = false;
          points.frustumCulled = false;
          this.particlePoints.set(pass.nodeId!, points);
          this.particleScene.add(points);
        }
        points.material = material;
        for (const other of this.particlePoints.values()) other.visible = other === points;
        points.matrix.copy(sourcePoints.matrixWorld);
        points.matrixWorld.copy(sourcePoints.matrixWorld);
        material.uniforms.uViewportScale.value = target.height / Math.max(1, this.host.designSize()[1]);
        material.uniforms.uViewport.value.set(target.width, target.height);
        if (material.uniforms.uParticlePerspective?.value > 0.5) {
          material.uniforms.uParticleViewProjection.value.copy(particlePerspectiveViewProjection(
            this.host.designSize(), material.uniforms.uParticleProjectionSettings.value as ParticlePerspectiveSettings,
          ));
          material.uniforms.uParticleModelInverse.value.copy(sourcePoints.matrixWorld).invert();
        }
        // genericparticle samples _rt_FullFrameBuffer in normalized screen
        // UVs. Our SceneColor target contains the full authored design before
        // the present crop, so map a screen displacement into that UV domain.
        // Without this conversion ultrawide scenes magnify horizontal glass
        // refraction when cropped to a narrower window (and tall crops Y).
        material.uniforms.uRefractionUvScale?.value.set(...this.presentUvScale);
        let refractionTexture: THREE.Texture | undefined;
        if (pass.kind === "particle-refract") {
          // The particle shader samples SceneColor. It must read a snapshot,
          // never the output framebuffer currently being written.
          const scratch = this.acquireTarget({ id: `particle-refract:${pass.id}`, width: target.width, height: target.height, colorSpace: "linear" } as RenderResourceIR);
          this.blitMaterial.uniforms.uMap.value = target.texture;
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, scratch, false);
          this.feedbackScratchTargets.push(scratch);
          refractionTexture = scratch.texture;
          material.uniforms.uSceneColor.value = refractionTexture;
        }
        const renderer = this.host.renderer;
        const previousAutoClear = renderer.autoClear;
        renderer.autoClear = false;
        renderer.setRenderTarget(target);
        renderer.render(this.particleScene, this.designCamera);
        renderer.autoClear = previousAutoClear;
        record({
          drewParticle: true,
          perspectiveRendering: material.uniforms.uParticlePerspective?.value > 0.5,
          perspectiveSettings: material.uniforms.uParticlePerspective?.value > 0.5 ? material.uniforms.uParticleProjectionSettings.value : undefined,
          primitive: "instanced-quad",
          activeInstances: sourcePoints.geometry.instanceCount,
          particleInitialization: {
            emitterShape: pass.constants.preset && typeof pass.constants.preset === "object"
              ? (pass.constants.preset as { emitterShape?: unknown }).emitterShape
              : undefined,
            emitterDistribution: pass.constants.preset && typeof pass.constants.preset === "object"
              && (pass.constants.preset as { emitterShape?: unknown }).emitterShape === "sphere"
              ? "sphere-random-volume-ellipsoid"
              : undefined,
            rotationRange: pass.constants.preset && typeof pass.constants.preset === "object"
              ? (pass.constants.preset as { rotation?: unknown }).rotation
              : undefined,
          },
          refract: pass.kind === "particle-refract" || undefined,
          refractionUvScale: pass.kind === "particle-refract" ? [...this.presentUvScale] : undefined,
          sceneTexture: this.textureInfo(sceneTexture),
          spriteTexture: this.textureInfo(material.uniforms.uMap.value as THREE.Texture | undefined),
          normalTexture: this.textureInfo(material.uniforms.uNormalMap.value as THREE.Texture | undefined),
          sceneSnapshot: this.textureInfo(refractionTexture),
          activeVertices: sourcePoints.geometry.instanceCount,
          matrixElements: [...sourcePoints.matrixWorld.elements].map((value) => Math.round(value * 1000) / 1000),
        });
        return;
      }
      case "final-composite": {
        // Accumulator semantics: preserve the previous scene:color, then draw
        // the layer on top with the authored node transform. The scene input
        // is always blitted and the output chain always established, so one
        // failing layer cannot take down the rest of the composition.
        //
        // A resource's SSA lifetime normally prevents the current layer from
        // sharing the output target.  Alias chains around Puppet/effect
        // results are an important exception: the executor can retain the
        // same physical target for the layer result and the next scene-output.
        // Preserve that layer *before* the scene prefill below.  Calling the
        // feedback guard only at draw time is too late: the prefill has then
        // already overwritten the source image, leaving a body Puppet's
        // transparent head hole visible while the matching head Puppet appears
        // to draw successfully but contributes no pixels.
        const inputResourceId = pass.inputs[0];
        const inputLayerChain = this.chainForInput(pass, inputs, inputResourceId);
        const preservedLayerTexture = inputLayerChain?.texture
          ? this.feedbackSafeSource(inputLayerChain.texture, target, `${pass.id}:layer-before-scene-prefill`)
          : undefined;
        const sceneChain = this.chainForInput(pass, inputs, pass.inputs[1]);
        const sceneTexture = sceneChain?.texture;
        if (sceneTexture) {
          this.blitMaterial.uniforms.uMap.value = this.feedbackSafeSource(sceneTexture, target, pass.id);
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, target, false);
        } else {
          this.host.renderer.setRenderTarget(target);
          this.host.renderer.clear(true, false, false);
        }
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        const sourceMesh = pass.nodeId ? this.nodeState(pass.nodeId) : undefined;
        if (!sourceMesh) {
          record({ error: "mesh-missing", meshFound: false, inputResource: inputResourceId });
          return;
        }
        // Layers the runtime hides stay hidden in the graph backend as well.
        // Judge by the root chain (authored/scripted visibility), not the
        // mesh's own flag: scene-composite meshes rest at visible=false while
        // legacy still draws them through the composition path.
        const visible = sourceMesh.ancestorsVisible;
        if (!visible) {
          record({ skipped: "layer-hidden" });
          return;
        }
        const puppetRasterBounds = pass.nodeId && this.host.nodeIsPuppet?.(pass.nodeId)
          ? this.puppetRasterAncestor(inputResourceId)
          : undefined;
        if (puppetRasterBounds) {
          const layerChain = inputLayerChain;
          if (!layerChain) {
            record({ error: "puppet-raster-chain-missing", inputResource: inputResourceId });
            return;
          }
          const mesh = this.puppetCompositeMesh(pass.nodeId!);
          for (const other of this.puppetCompositeMeshes.values()) other.visible = other === mesh;
          const width = puppetRasterBounds.right - puppetRasterBounds.left;
          const height = puppetRasterBounds.top - puppetRasterBounds.bottom;
          mesh.position.set(
            (puppetRasterBounds.left + puppetRasterBounds.right) * 0.5,
            (puppetRasterBounds.bottom + puppetRasterBounds.top) * 0.5,
            0,
          );
          mesh.scale.set(width, height, 1);
          const puppetLayerTexture = preservedLayerTexture ?? this.feedbackSafeSource(layerChain.texture, target, pass.id);
          const puppetMapChanged = mesh.material.map !== puppetLayerTexture;
          mesh.material.map = puppetLayerTexture;
          mesh.material.opacity = 1;
          mesh.material.color.set(1, 1, 1);
          mesh.material.blending = pass.blend === "additive" ? THREE.AdditiveBlending : THREE.NormalBlending;
          // `map` changes shader defines on Three materials.  Make that
          // transition explicit (especially when a second Puppet is first
          // drawn after an existing one) and refresh the proxy matrix before
          // rendering the isolated composition scene.
          if (puppetMapChanged) mesh.material.needsUpdate = true;
          mesh.updateMatrixWorld(true);
          this.puppetCompositeScene.updateMatrixWorld(true);
          const previousAutoClear = this.host.renderer.autoClear;
          this.host.renderer.autoClear = false;
          this.host.renderer.setRenderTarget(target);
          this.host.renderer.render(this.puppetCompositeScene, this.designCamera);
          this.host.renderer.autoClear = previousAutoClear;
          record({
            execution: "puppet-raster-effect-chain",
            meshFound: true,
            drewLayer: true,
            chainTexture: this.textureInfo(layerChain.texture),
            preSceneLayerSnapshot: (preservedLayerTexture !== undefined && preservedLayerTexture !== layerChain.texture) || undefined,
            rasterBounds: puppetRasterBounds,
            geometryVertices: sourceMesh.geometry.getAttribute("position")?.count ?? 0,
          });
          return;
        }
        const directProcedural = this.proceduralSceneCompositeByOutput.get(inputResourceId);
        const sourceMaterial = sourceMesh.material;
        if (directProcedural && sceneTexture && sourceMaterial?.kind === "shader"
          && sourceMaterial.uniforms.uSceneColor && sourceMaterial.uniforms.uViewport) {
          // This is intentionally a render-graph *profile*, keyed by the
          // compiler-verified pass kind and its direct final consumer—not by
          // a package effect name or node.  The source material is already
          // built from that same RenderPassIR and refreshed by SceneRuntime at
          // frame start.  Sampling the immutable scene target here gives it
          // the legacy gl_FragCoord/uViewport contract without feedback.
          const material = this.graphMaterials.acquire(`procedural:${pass.nodeId}`, sourceMaterial);
          material.uniforms.uSceneColor.value = this.feedbackSafeSource(sceneTexture, target, pass.id);
          (material.uniforms.uViewport.value as THREE.Vector2).set(target.width, target.height);
          if (material.uniforms.uTime) material.uniforms.uTime.value = (this.frameInputs?.state.runtimeSeconds ?? this.host.sceneTimeSeconds());
          let mesh = this.layerMeshes.get(pass.nodeId!);
          if (!mesh || mesh.geometry !== sourceMesh.geometry) {
            mesh = new THREE.Mesh(sourceMesh.geometry, material);
            mesh.matrixAutoUpdate = false;
            mesh.matrixWorldAutoUpdate = false;
            mesh.frustumCulled = sourceMesh.frustumCulled;
            this.layerMeshes.set(pass.nodeId!, mesh);
            this.layerScene.add(mesh);
          }
          mesh.material = material;
          for (const other of this.layerMeshes.values()) other.visible = other === mesh;
          mesh.matrix.copy(sourceMesh.matrixWorld);
          mesh.matrixWorld.copy(sourceMesh.matrixWorld);
          const previousAutoClear = this.host.renderer.autoClear;
          this.host.renderer.autoClear = false;
          this.host.renderer.setRenderTarget(target);
          this.host.renderer.render(this.layerScene, this.designCamera);
          this.host.renderer.autoClear = previousAutoClear;
          record({
            execution: "procedural-worley-scene-composite",
            proceduralPassId: directProcedural.id,
            sceneTexture: this.textureInfo(sceneTexture),
            meshFound: true,
            drewLayer: true,
            matrixElements: [...sourceMesh.matrixWorld.elements].map((value) => Math.round(value * 1000) / 1000),
          });
          return;
        }
        const terminalWpeResolution = this.terminalLayerWpePass(inputResourceId);
        const terminalWpe = terminalWpeResolution.pass;
        if (terminalWpe) {
          // The compiler retains this source as a named lifetime edge for the
          // direct layer draw. Final-composite may also carry a Puppet base
          // atlas, so input position is not a stable ABI.
          const terminalInputResource = pass.terminalLayerInput ?? terminalWpe.inputs[0];
          const terminalInput = this.chainForInput(pass, inputs, terminalInputResource)
            ?? this.resolveChain(terminalInputResource);
          if (terminalInput) {
            const mesh = this.graphLayerMesh(pass.nodeId!, sourceMesh, this.layerMaterial);
            const terminalResult = this.executeWpeShader(terminalWpe, target, terminalInput, { mesh, sourceMesh });
            if (!terminalResult.error) {
              record({
                execution: "terminal-wpe-layer",
                terminalPassId: terminalWpe.id,
                terminalKind: terminalWpe.kind,
                terminalRoute: terminalWpeResolution.route,
                terminalInputResource,
                terminalInputTexture: this.textureInfo(terminalInput.texture),
                meshFound: true,
                drewLayer: true,
                matrixElements: [...sourceMesh.matrixWorld.elements].map((value) => Math.round(value * 1000) / 1000),
                wpeBindings: terminalResult.bindings,
              });
              return;
            }
            // A terminal direct draw is an optimization of an already
            // materialized graph pass.  If its shader becomes unavailable,
            // preserve the ordinary graph-composite fallback below instead of
            // letting one layer blank the scene accumulator.
            record({
              terminalWpeFallback: {
                passId: terminalWpe.id,
                error: terminalResult.error,
                terminalInputResource,
                terminalRoute: terminalWpeResolution.route,
                wpeBindings: terminalResult.bindings,
              },
            });
          }
        }
        let layerChain = this.chainForInput(pass, inputs, inputResourceId);
        if (!layerChain) {
          record({ error: "layer-chain-missing", meshFound: true, inputResource: inputResourceId });
          return;
        }
        // An MDL Puppet's base image is a sparse atlas of limbs and mesh
        // pieces. Image effects applied to that atlas before the MDL mesh is
        // drawn are not equivalent to applying them to the visible character:
        // transparent atlas cells become moving square/black matrices and the
        // displaced limbs appear to stutter. Until the graph owns the proper
        // `Puppet mesh -> node-local target -> WPE effects` stage, preserve
        // the universally valid part of the contract: composite the source
        // atlas through the animated mesh and explicitly report the deferred
        // effect chain. This is keyed solely on Puppet capability, never on a
        // scene, node name, or effect name.
        let puppetAtlasEffectBypass: Record<string, unknown> | undefined;
        if (pass.nodeId && this.host.nodeIsPuppet?.(pass.nodeId)) {
          // Do not resolve a Puppet atlas from the global chain map here.
          // That was an undeclared late read, so its temporary allocation
          // could already contain a later effect output. The compiler supplies
          // baseLayerInput explicitly and the executor hands us its live
          // handle, exactly like every other resource-graph dependency.
          const baseResourceId = pass.baseLayerInput;
          const baseChain = baseResourceId ? this.chainForInput(pass, inputs, baseResourceId) : undefined;
          if (baseResourceId && baseChain && baseChain.texture !== layerChain.texture) {
            puppetAtlasEffectBypass = {
              inputResource: inputResourceId,
              baseResource: baseResourceId,
              ignoredChainTexture: this.textureInfo(layerChain.texture),
              selectedBaseTexture: this.textureInfo(baseChain.texture),
              reason: "puppet-atlas-effects-require-mesh-materialization",
            };
            layerChain = baseChain;
          }
        }
        const lightingProfile = this.lightingProfileByNode.get(pass.nodeId!) ?? { lighting: false, reflection: false };
        // Three's Lambert lighting is not WE genericimage4: it changed alpha
        // and produced opaque black bands on the real node-98 fixture. Until
        // the original genericimage4 lighting ABI is implemented, preserve the
        // established unlit pixels and report the semantic input as deferred.
        const graphMaterial = this.graphFinalMaterial(pass.nodeId!, sourceMaterial, layerChain.texture);
        const mesh = this.graphLayerMesh(pass.nodeId!, sourceMesh, graphMaterial);
        for (const other of this.layerMeshes.values()) other.visible = other === mesh;
        const safeLayerTexture = preservedLayerTexture ?? this.feedbackSafeSource(layerChain.texture, target, pass.id);
        if (graphMaterial instanceof THREE.ShaderMaterial && graphMaterial.uniforms.uMap) graphMaterial.uniforms.uMap.value = safeLayerTexture;
        else if (graphMaterial instanceof THREE.MeshBasicMaterial) graphMaterial.map = safeLayerTexture;
        // Composite-time tint/opacity: prefer the mesh material's per-frame
        // evaluated values (covers script/timeline/user bindings uniformly);
        // the alias-chain factors are the fallback for non-basic materials.
        if (graphMaterial instanceof THREE.MeshBasicMaterial) {
          const evaluatedLayer = evaluatedLayerTintOpacity(sourceMaterial, layerChain.color, layerChain.alpha);
          graphMaterial.color.copy(evaluatedLayer.color);
          graphMaterial.opacity = evaluatedLayer.opacity;
        }
        // Mirrors configureBlendMode in sceneRuntime: additive uses additive
        // factors, everything else uses standard source-over.
        graphMaterial.blending = pass.blend === "additive" ? THREE.AdditiveBlending : THREE.NormalBlending;
        const previousAutoClear = this.host.renderer.autoClear;
        this.host.renderer.autoClear = false;
        this.host.renderer.setRenderTarget(target);
        this.host.renderer.render(this.layerScene, this.designCamera);
        this.host.renderer.autoClear = previousAutoClear;
        if (pass.output) this.chainByResource.set(pass.output, { texture: target.texture, color: [1, 1, 1], alpha: 1 });
        if (pass.output) this.drawnResources.add(pass.output);
        record({
          chainTexture: this.textureInfo(layerChain.texture),
          sceneTexture: this.textureInfo(sceneTexture),
          meshFound: true,
          drewLayer: true,
          matrixElements: [...sourceMesh.matrixWorld.elements].map((value) => Math.round(value * 1000) / 1000),
          color: layerChain.color,
          alpha: layerChain.alpha,
          geometryVertices: sourceMesh.geometry.getAttribute("position")?.count ?? 0,
          sourceFrustumCulled: sourceMesh.frustumCulled,
          graphFrustumCulled: mesh.frustumCulled,
          ...(puppetAtlasEffectBypass ? { puppetAtlasEffectBypass } : {}),
          terminalLayerRoute: terminalWpeResolution,
          ...(lightingProfile.lighting ? { lighting: { model: graphMaterial instanceof THREE.ShaderMaterial && graphMaterial.userData.genericImageLighting === "genericimage2-v2" ? "genericimage2-v2-pbr-experimental" : "deferred-unlit-preserved", lightIds: (this.evaluatedFrame?.lights ?? []).filter((light) => light.visible).map((light) => light.id), ambientColor: this.evaluatedFrame?.ambient ?? [0, 0, 0], reflection: lightingProfile.reflection ? "deferred" : "off", reason: graphMaterial instanceof THREE.ShaderMaterial && graphMaterial.userData.genericImageLighting === "genericimage2-v2" ? "experimental native tangent-space light-vector ABI plus candidate light composer; requires desktop oracle" : "genericimage LIGHTING ABI is retained; PBR material execution is not available for this profile", ...(graphMaterial.userData.lightingV1Audit ? { abiAudit: graphMaterial.userData.lightingV1Audit } : {}) } } : {}),
        });
        return;
      }
    }
  }

  /** Executes the graph into the shared final composite target. */
  renderFrame(finalCompositeTarget: THREE.WebGLRenderTarget) {
    if (!this.executor) return;
    const renderer = this.host.renderer;
    const autoClear = renderer.autoClear;
    const target = renderer.getRenderTarget();
    const clearColor = renderer.getClearColor(new THREE.Color()).clone();
    const clearAlpha = renderer.getClearAlpha();
    this.evaluatedFrame = this.host.sceneFrame?.();
    this.frameInputs = this.evaluatedFrame ?? captureGraphFrameInputs(this.host);
    if (!this.evaluatedFrame) {
      if (!this.compatibilityConfigured && this.compatibilityGraph) {
        this.compatibilityEvaluator.configure(this.compatibilityGraph, this.frameConstantBindings);
        this.compatibilityConfigured = true;
      }
      this.evaluatedFrame = this.compatibilityEvaluator.publish({ ...this.frameInputs,
        lights: this.host.sceneLights?.(), ambient: this.host.sceneAmbientColor?.(),
        designSpaceLayerProjection: this.host.designSpaceLayerProjection,
        mediaThumbnailElapsedSeconds: this.host.mediaThumbnailElapsedSeconds?.(),
      });
    }
    try {
      const usedGeometry = new Set<string>();
      const resolve = <T extends CommittedDrawState>(state: T | undefined) => {
        if (!state) return undefined;
        usedGeometry.add(state.geometry.id);
        return { ...state, geometry: this.geometryResources.acquire(state.geometry) };
      };
      this.frameNodes = new Map([...this.frameNodeIds].map(id => [id, resolve(this.host.sceneFrame ? this.evaluatedFrame?.nodes.get(id) : this.host.nodeState(id))]));
      this.frameParticles = new Map([...this.frameNodeIds].map(id => [id, resolve(this.host.sceneFrame ? this.evaluatedFrame?.particles.get(id) : this.host.particleState?.(id)) as GraphParticleDrawState | undefined]));
      this.geometryResources.retain(usedGeometry);
      this.renderCommittedFrame(finalCompositeTarget, this.executor);
    } finally {
      this.frameInputs = undefined;
      this.evaluatedFrame = undefined;
      this.frameNodes = undefined;
      this.frameParticles = undefined;
      this.currentHistoryWrites.clear();
      this.discardGpuFrameTimer();
      renderer.autoClear = autoClear;
      renderer.setClearColor(clearColor, clearAlpha);
      renderer.setRenderTarget(target);
    }
  }

  private renderCommittedFrame(finalCompositeTarget: THREE.WebGLRenderTarget, executor: SceneRenderExecutor) {
    const commit = this.frameInputs!.commit;
    const transition = this.historyCommits.begin(commit);
    if (transition === "reset") {
      this.resetHistory();
      this.historyCommits.begin(commit);
    } else if (transition === "advance") this.promoteHistory();
    else if (transition === "redraw") this.freezePendingHistoryWrites();
    this.currentHistoryWrites.clear();
    const startedAt = performance.now();
    const gpuQuery = this.beginGpuFrameTimer();
    const [designWidth, designHeight] = this.host.designSize();
    // The scene target is subsequently cover-cropped into finalCompositeTarget.
    // It must therefore retain enough pixels on *both* design axes for the
    // visible window.  Taking the smaller ratio under-rasterizes the other
    // axis: a 5120x1440 scene in a 1280x720 viewport became 1280x360 and was
    // then vertically enlarged 2x during presentation.  That blur affects
    // every high-aspect scene (fine text, spectrum rings and image detail),
    // independently of its authored effects.  The larger ratio gives a
    // 2560x720 backing in that example; presentation only crops it, never
    // enlarges it.  Still cap at the authored design resolution.
    this.targetRenderScale = graphTargetRenderScale(
      designWidth,
      designHeight,
      finalCompositeTarget.width,
      finalCompositeTarget.height,
      this.host.sceneHighResolution?.() === true,
    );
    // Calculate the exact centred cover window before executing terminal WPE
    // layers. The final blit below already computes the same centred window.
    const viewportAspect = finalCompositeTarget.width / Math.max(1, finalCompositeTarget.height);
    const designAspect = designWidth / Math.max(1, designHeight);
    let viewWidth = designWidth;
    let viewHeight = designHeight;
    if (viewportAspect > designAspect) viewHeight = designWidth / viewportAspect;
    else viewWidth = designHeight * viewportAspect;
    this.presentUvScale = [viewWidth / designWidth, viewHeight / designHeight];
    this.targetsByResource.clear();
    this.chainByResource.clear();
    this.puppetRasterBoundsByOutput.clear();
    this.lastSceneTarget = undefined;
    this.debugStates = [];
    // failedEffectKeys deliberately persists across frames: a program that
    // failed once is not going to heal next frame, and retrying it spams GL
    // validation errors until the context dies. Reset only in prepare().
    this.drawnResources.clear();
    this.fallbackPassIds.clear();
    this.atomicSkippedPassIds.clear();
    this.frameDumps.clear();
    if (this.pinnedSceneTarget) {
      // The previous frame's pin is only released now: its present blit and
      // any acceptance readback are complete before this frame begins.
      this.releaseTarget(this.pinnedSceneTarget);
      this.pinnedSceneTarget = undefined;
    }
    this.lastEvents = executor.executeResources(this.adapter, {
      userPropertyValues: (this.frameInputs?.state.userProperties ?? this.host.userPropertyValues()),
      evaluatedVisibility: this.evaluatedFrame?.visibility,
      profilePasses: this.profilePasses,
    });
    if (this.profilePasses) for (const event of this.lastEvents) {
      const cost = this.passCosts.get(event.passId) ?? { calls: 0, cpuMs: 0, peakMs: 0 };
      cost.calls++; cost.cpuMs += event.cpuMs ?? 0; cost.peakMs = Math.max(cost.peakMs, event.cpuMs ?? 0);
      this.passCosts.set(event.passId, cost);
    }
    // Present the last scene:color that was actually written; a trailing
    // final-composite that did not execute must not blank the frame.
    const sceneTarget = this.lastSceneTarget ?? (this.finalSceneResourceId ? this.targetsByResource.get(this.finalSceneResourceId) : undefined);
    this.debugStates.push({ passId: "<present>", sceneTarget: this.textureInfo(sceneTarget?.texture) });
    if (sceneTarget) {
      // The scene accumulator is design-sized; the runtime camera fits the
      // design into the viewport with cover semantics (see resize()). Apply
      // the same crop here so the graph backend matches legacy framing.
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
    // A readRenderTargetPixels call synchronizes CPU and GPU.  It is useful
    // acceptance evidence (a black present target is then obvious without
    // opening the PNG), but doing it from every requestAnimationFrame makes
    // all animated content stutter even when its timelines are correct.
    // Per-pass probes/dumps are enabled explicitly by acceptanceCapture, so
    // retain the diagnostic there and keep the interactive graph path fully
    // asynchronous.
    if (this.recordPassProbes || this.recordPassDumps) {
      const probe = readGraphTargetRgba8(this.host.renderer, finalCompositeTarget,
        Math.floor(finalCompositeTarget.width / 2), Math.floor(finalCompositeTarget.height / 2), 1, 1);
      this.debugStates.push({ passId: "<present-probe>", centerPixel: [...probe] });
    }
    this.host.renderer.setRenderTarget(null);
    this.stageHistory(sceneTarget);
    this.endGpuFrameTimer(gpuQuery);
    this.lastFrameCpuMs = performance.now() - startedAt;
    this.timedFrameCount += 1;
    this.meanFrameCpuMs += (this.lastFrameCpuMs - this.meanFrameCpuMs) / this.timedFrameCount;
    this.peakFrameCpuMs = Math.max(this.peakFrameCpuMs, this.lastFrameCpuMs);
  }

  /**
   * Per-pass target pixels for desktop acceptance debugging. Large targets
   * are downscaled on the GPU into a capped scratch before any CPU readback —
   * reading dozens of design-sized (5120×1440+) targets at full resolution
   * has already proven to exhaust the WebGL context. Only resources a pass
   * actually drew into are read; alias-only (empty) targets are skipped.
   */
  readDebugTargets(): { resourceId: string; target: THREE.WebGLRenderTarget; pixels: Uint8Array }[] {
    if (this.recordPassDumps && this.frameDumps.size > 0) {
      return [...this.frameDumps.entries()].map(([resourceId, dump]) => ({
        resourceId,
        target: { width: dump.width, height: dump.height } as THREE.WebGLRenderTarget,
        pixels: dump.pixels,
      }));
    }
    const MAX_SIDE = 1280;
    const results: { resourceId: string; target: THREE.WebGLRenderTarget; pixels: Uint8Array }[] = [];
    for (const [resourceId, target] of this.targetsByResource) {
      if (!this.drawnResources.has(resourceId) && this.resourceKindById.get(resourceId) !== "scene-output") continue;
      const scale = Math.min(1, MAX_SIDE / Math.max(target.width, target.height));
      const width = Math.max(1, Math.round(target.width * scale));
      const height = Math.max(1, Math.round(target.height * scale));
      try {
        let source: THREE.WebGLRenderTarget = target;
        if (scale < 1) {
          // Transient scratch: disposed right after the readback so a dump
          // run never accumulates hundreds of downscale targets on the GPU.
          const scratch = createGraphRenderTarget(width, height);
          this.blitMaterial.uniforms.uMap.value = target.texture;
          (this.blitMaterial.uniforms.uUvScale.value as THREE.Vector2).set(1, 1);
          (this.blitMaterial.uniforms.uUvOffset.value as THREE.Vector2).set(0, 0);
          this.drawFullscreen(this.blitMaterial, scratch, false);
          const scratchPixels = new Uint8Array(width * height * 4);
          this.host.renderer.readRenderTargetPixels(scratch, 0, 0, width, height, scratchPixels);
          scratch.dispose();
          results.push({ resourceId, target, pixels: scratchPixels });
          continue;
        }
        const pixels = readGraphTargetRgba8(this.host.renderer, source);
        results.push({ resourceId, target: source, pixels });
      } catch { /* a single unreadable target must not abort the dump */ }
    }
    this.host.renderer.setRenderTarget(null);
    return results;
  }

  cancelPreparation() {
    // Context loss must cancel asynchronous decoding even when GL teardown is
    // skipped. Late sampler completions cannot revive a superseded scene.
    this.preparationCancelled = true;
  }

  private clearDrawResources() {
    for (const mesh of this.layerMeshes.values()) {
      mesh.removeFromParent();
      if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
    }
    for (const mesh of this.particlePoints.values()) mesh.removeFromParent();
    this.layerMeshes.clear(); this.particlePoints.clear();
    this.geometryResources.dispose(); this.graphMaterials.dispose();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPreparation();
    this.clearGpuFrameQueries();
    this.passProbeTarget?.dispose();
    this.passProbeTarget = undefined;
    this.historyPendingTarget?.dispose();
    this.historyPendingTarget = undefined;
    this.historyTarget?.dispose();
    this.historyTarget = undefined;
    for (const target of this.persistentEffectTargets.values()) target.dispose();
    this.persistentEffectTargets.clear();
    this.persistentEffectTargetSet.clear();
    this.layerMaterial.dispose();
    this.blitMaterial.dispose();
    this.regionCaptureMaterial.dispose();
    this.compositeMaterial.dispose();
    this.colorBlendMaterial.dispose();
    this.solidMaterial.dispose();
    this.convertMaterial.dispose();
    this.clearDrawResources();
    for (const mesh of this.puppetCompositeMeshes.values()) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.puppetCompositeMeshes.clear();
    for (const program of this.wpeProgramsByKey.values()) {
      program.material.dispose();
    }
    this.wpeProgramsByKey.clear();
    this.wpeProgramByPass.clear();
    this.samplerTextures.clear();
    this.puppetAtlasSamplerTextures.clear();
    this.flowSamplerTextures.clear();
    this.layerMeshes.clear();
    this.particlePoints.clear();
    this.frameNodeIds.clear();
    this.frameNodes = undefined;
    this.frameParticles = undefined;
    this.targetPool.clear();
    this.targetsByResource.clear();
    this.chainByResource.clear();
    this.externalTextureByResource.clear();
    for (const { target, owned } of this.pendingHistoryWrites.values()) if (owned) target.dispose();
    this.pendingHistoryWrites.clear();
    this.currentHistoryWrites.clear();
    this.historyCommits.reset();
    this.frameDumps.clear();
    this.quad.dispose();
  }
}
