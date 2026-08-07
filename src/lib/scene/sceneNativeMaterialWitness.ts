import { genericImageLightingProfile } from "./sceneGraphBackend.ts";
import type { RenderPassIR } from "./sceneRenderGraph.ts";

/**
 * A small, serialisable reflection record transcribed from a native RenderDoc
 * draw.  It records interface facts only; it never embeds a scene name, a
 * texture path, or a light value, so a witness can safely cover equivalent
 * materials in multiple projects.
 */
export type NativeMaterialShaderWitness = {
  /** Canonical `RenderPassIR.sourceMaterialPath`; prevents a witness for one
   * genericimage2 material from authorising every same-named permutation. */
  materialPath: string;
  shader: string;
  puppet: boolean;
  vertex: { constantBuffers: readonly string[]; sampledTextures?: readonly string[] };
  pixel: { constantBuffers: readonly string[]; sampledTextures: readonly string[] };
};

const STORAGE_KEY = "nanomusic.scene.native-material-witnesses.v1";
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const normaliseNames = (value: unknown, field: string, required: boolean) => {
  if (value === undefined && !required) return undefined;
  if (!Array.isArray(value) || value.length > 32 || value.some((entry) => typeof entry !== "string" || entry.trim().length === 0 || entry.length > 128)) {
    throw new Error(`native material witness 的 ${field} 必须是至多 32 个非空名称。`);
  }
  return [...new Set(value.map((entry) => (entry as string).trim()))];
};

/** Validates untrusted DevTools/JSON input before it can affect a renderer. */
export function parseNativeMaterialShaderWitness(value: unknown): NativeMaterialShaderWitness {
  if (!isRecord(value) || typeof value.materialPath !== "string" || value.materialPath.trim().length === 0 || value.materialPath.length > 512 || typeof value.shader !== "string" || value.shader.trim().length === 0 || typeof value.puppet !== "boolean" || !isRecord(value.vertex) || !isRecord(value.pixel)) {
    throw new Error("native material witness 必须包含 materialPath、shader、puppet、vertex 与 pixel。");
  }
  const vertexConstantBuffers = normaliseNames(value.vertex.constantBuffers, "vertex.constantBuffers", true)!;
  const vertexSampledTextures = normaliseNames(value.vertex.sampledTextures, "vertex.sampledTextures", false);
  const pixelConstantBuffers = normaliseNames(value.pixel.constantBuffers, "pixel.constantBuffers", true)!;
  const pixelSampledTextures = normaliseNames(value.pixel.sampledTextures, "pixel.sampledTextures", true)!;
  return {
    materialPath: value.materialPath.trim().replaceAll("\\", "/").toLocaleLowerCase(),
    shader: value.shader.trim(),
    puppet: value.puppet,
    vertex: { constantBuffers: vertexConstantBuffers, ...(vertexSampledTextures ? { sampledTextures: vertexSampledTextures } : {}) },
    pixel: { constantBuffers: pixelConstantBuffers, sampledTextures: pixelSampledTextures },
  };
}

export function nativeMaterialWitnessesFromJson(value: unknown) {
  if (!Array.isArray(value) || value.length > 64) throw new Error("native material witness 列表必须是至多 64 条记录。");
  return value.map(parseNativeMaterialShaderWitness);
}

export function readNativeMaterialShaderWitnesses(): NativeMaterialShaderWitness[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? nativeMaterialWitnessesFromJson(JSON.parse(raw)) : [];
  } catch {
    // A corrupt DevTools value must never change a wallpaper's material path.
    return [];
  }
}

export function registerNativeMaterialShaderWitness(value: unknown) {
  const witness = parseNativeMaterialShaderWitness(value);
  const existing = readNativeMaterialShaderWitnesses();
  const key = JSON.stringify(witness);
  const next = existing.some((candidate) => JSON.stringify(candidate) === key) ? existing : [...existing, witness];
  globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function clearNativeMaterialShaderWitnesses() {
  globalThis.localStorage?.removeItem(STORAGE_KEY);
}

const hasName = (values: readonly string[] | undefined, name: string) =>
  values?.some((value) => value.trim().toLocaleLowerCase() === name.toLocaleLowerCase()) ?? false;

/**
 * Verifies the minimum interface of the built-in genericimage2 LIGHTING
 * permutation.  The vertex stage must receive the native lights buffer and
 * the pixel stage must consume the normal auxiliary sampler.  Merely having
 * three package textures is deliberately insufficient.
 */
export function hasNativeGenericImageLightingWitness(
  pass: Pick<RenderPassIR, "sourceShader" | "sourceMaterialPath" | "combos">,
  isPuppet: boolean,
  witnesses: readonly NativeMaterialShaderWitness[],
) {
  const materialPath = pass.sourceMaterialPath?.trim().replaceAll("\\", "/").toLocaleLowerCase();
  if (!isPuppet || !materialPath || pass.sourceShader?.toLocaleLowerCase() !== "genericimage2" || !genericImageLightingProfile(pass).lighting) return false;
  return witnesses.some((witness) => witness.puppet
    && witness.materialPath === materialPath
    && witness.shader.trim().toLocaleLowerCase() === "genericimage2"
    && hasName(witness.vertex.constantBuffers, "g_bufLights")
    && hasName(witness.pixel.sampledTextures, "g_Texture1"));
}
