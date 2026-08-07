import type { SceneManifest } from "../visualLibrary.ts";
import type { SceneIR } from "./sceneIr.ts";

/**
 * Static P2 screening only.  A material combo is not a rendering witness: it
 * merely tells us which native capture is worth collecting next.
 */
export type SceneLightingCandidate = {
  materialPath: string;
  nodeIds: string[];
  shaderPaths: string[];
  pointLightCount: number;
  directionalLightCount: number;
  nativeCaptureRequired: true;
};

function comboEnablesLighting(combos: Record<string, unknown> | string[] | undefined) {
  if (!combos || Array.isArray(combos)) return false;
  const raw = combos.LIGHTING ?? combos.lighting;
  return raw === 1 || raw === true || raw === "1" || String(raw).toLowerCase() === "true";
}

/**
 * Returns only materials with a declared lighting permutation and at least
 * one retained scene light. It intentionally does not infer a shader ABI or
 * authorize PBR execution; a native RenderDoc witness remains mandatory.
 */
export function findSceneLightingCandidates(scene: Pick<SceneIR, "lights">, manifest: Pick<SceneManifest, "dependencies">): SceneLightingCandidate[] {
  const pointLightCount = scene.lights.filter((light) => light.kind === "point").length;
  const directionalLightCount = scene.lights.filter((light) => light.kind === "directional").length;
  if (pointLightCount + directionalLightCount === 0) return [];
  return manifest.dependencies.materials.flatMap((material) => {
    const lightingPasses = material.passes?.filter((pass) => comboEnablesLighting(pass.combos)) ?? [];
    if (lightingPasses.length === 0 || material.referencedByNodes.length === 0) return [];
    return [{
      materialPath: material.path,
      nodeIds: [...material.referencedByNodes],
      shaderPaths: [...new Set(lightingPasses.flatMap((pass) => pass.shader ? [pass.shader] : []))],
      pointLightCount,
      directionalLightCount,
      nativeCaptureRequired: true as const,
    }];
  });
}
