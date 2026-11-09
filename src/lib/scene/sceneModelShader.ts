import { harvestWpeCombos, processWpeShader, reconcileWpeVaryingAbi, WPE_ENGINE_HEADERS } from "./sceneShaderProcess.ts";
import type { ProcessedWpeShader } from "./sceneShaderProcess.ts";

export const MODEL_MAX_LIGHTS = 16;
/** Supplies only the engine-generated LightingV1 entry point. The actual BRDF,
 * falloff, emissive, tint and material shading remain in the imported shaders. */
export const MODEL_LIGHTING_ABI = `
uniform int nm_ModelLightCount;
uniform vec4 nm_ModelLightPosition[16];
uniform vec4 nm_ModelLightColor[16];
uniform vec4 nm_ModelLightDirection[16];
uniform vec4 nm_ModelLightParams[16];
vec3 PerformLighting_V1(vec3 worldPos, vec3 albedo, vec3 normal, vec3 viewDir, vec3 specularTint, vec3 baseReflectance, float roughness, float metallic) {
  vec3 result = vec3(0.0);
  for (int i = 0; i < 16; ++i) {
    if (i >= nm_ModelLightCount) break;
    vec3 color = nm_ModelLightColor[i].rgb;
    vec3 direction = normalize(nm_ModelLightDirection[i].xyz);
    if (nm_ModelLightPosition[i].w == 0.0) {
      result += ComputePBRLightShadowInfinite(normal, -direction, viewDir, albedo, color, specularTint, baseReflectance, max(0.001, roughness), metallic, 1.0);
    } else {
      vec3 delta = nm_ModelLightPosition[i].xyz - worldPos;
      float cone = 1.0;
      if (nm_ModelLightPosition[i].w == 2.0) cone = smoothstep(nm_ModelLightParams[i].w, nm_ModelLightParams[i].z, dot(-normalize(delta), direction));
      result += ComputePBRLightShadow(normal, delta, viewDir, albedo, color * cone,
        max(0.001, nm_ModelLightParams[i].x), max(0.0, nm_ModelLightParams[i].y), specularTint, baseReflectance, max(0.001, roughness), metallic, 1.0);
    }
  }
  return result;
}
`;
export function processModelShaders(vertex: string, fragment: string, configured: Record<string, unknown>, resolveInclude: (path: string) => string | null): { vertex: ProcessedWpeShader; fragment: ProcessedWpeShader } {
  // Model transforms/ambient uniforms live in nested native header files.
  // Harvest their ABI together with the top-level shader, before processing.
  const expand = (source: string, stack: string[] = [], emitted = new Set<string>()): string => source.replace(/^\s*#include\s+"([^"]+)"\s*$/gm, (_, path: string) => {
    if (WPE_ENGINE_HEADERS[path] !== undefined) return `#include "${path}"`;
    if (emitted.has(path)) return "";
    emitted.add(path);
    if (stack.includes(path) || stack.length > 16) throw new Error(`Cyclic model shader include: ${path}`);
    const include = resolveInclude(path); if (include === null) throw new Error(`Missing model shader include: ${path}`);
    return expand(include, [...stack, path], emitted);
  });
  vertex = expand(vertex); fragment = expand(fragment);
  const combos = Object.fromEntries([...harvestWpeCombos(vertex), ...harvestWpeCombos(fragment)].map(combo => [combo.name, combo.defaultValue]));
  Object.assign(combos, configured);
  const replaceRequirement = (source: string) => source.replace(/^\s*#require\s+(\w+)\s*$/gm, (_, name: string) => {
    if (name !== "LightingV1") throw new Error(`Unsupported model shader requirement: ${name}`);
    return MODEL_LIGHTING_ABI;
  });
  const vp = processWpeShader(replaceRequirement(vertex), { stage: "vertex", combos, resolveInclude });
  const fp = processWpeShader(replaceRequirement(fragment), { stage: "fragment", combos, resolveInclude });
  const diagnostics = [...vp.diagnostics, ...fp.diagnostics];
  if (diagnostics.length || !vp.source || !fp.source) throw new Error(`Model shader preprocessing: ${diagnostics.join("; ")}`);
  const abi = reconcileWpeVaryingAbi(vp.source, fp.source);
  return { vertex: { ...vp, source: abi.vertexSource }, fragment: { ...fp, source: abi.fragmentSource } };
}
