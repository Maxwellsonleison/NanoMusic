/**
 * Wallpaper Engine image-level color blending is implemented by the
 * `materials/util/effectpassthrough` shader.  It is distinct from the
 * low-level material blend factors (normal/translucent/additive): the shader
 * reads both the completed SceneColor and the current image layer.
 *
 * Keep this table deliberately small. A numeric mode is executable only when
 * its equation has been verified; unknown modes stay in the Render Graph as
 * unsupported passes instead of being approximated with WebGL blend factors.
 */
export type SceneImageBlendKind = "darken" | "multiply" | "color-burn" | "screen" | "color-dodge" | "linear-dodge";

export function sceneImageBlendKind(mode: number | undefined): SceneImageBlendKind | undefined {
  // Wallpaper Engine's Blend effect documentation identifies the default
  // BLENDMODE=2 is the documented multiply default. BLENDMODE=31 is the
  // additive/linear-dodge branch: extracted engine scenes use that exact mode
  // both for a GodRays result composed over `previous` and for translucent
  // light sprites. Those independent contracts verify Cb + Cs; remaining
  // numeric modes stay isolated until similarly evidenced.
  return mode === 1 ? "darken"
    : mode === 2 ? "multiply"
      : mode === 3 ? "color-burn"
        : mode === 6 ? "screen"
          : mode === 7 ? "color-dodge"
            : mode === 31 ? "linear-dodge"
              : undefined;
}

export function isSupportedSceneImageBlendMode(mode: number | undefined) {
  return sceneImageBlendKind(mode) !== undefined;
}

/** CPU reference used by tests and diagnostics for the GLSL adapter. */
export function evaluateSceneImageBlend(
  kind: SceneImageBlendKind,
  backdrop: readonly [number, number, number],
  source: readonly [number, number, number],
): [number, number, number] {
  switch (kind) {
    case "darken":
      return [Math.min(backdrop[0], source[0]), Math.min(backdrop[1], source[1]), Math.min(backdrop[2], source[2])];
    case "multiply":
      return [backdrop[0] * source[0], backdrop[1] * source[1], backdrop[2] * source[2]];
    case "color-burn":
      return backdrop.map((channel, index) => source[index] <= 0 ? 0 : Math.max(0, 1 - (1 - channel) / source[index])) as [number, number, number];
    case "screen":
      return backdrop.map((channel, index) => 1 - (1 - channel) * (1 - source[index])) as [number, number, number];
    case "color-dodge":
      return backdrop.map((channel, index) => source[index] >= 1 ? 1 : Math.min(1, channel / (1 - source[index]))) as [number, number, number];
    case "linear-dodge":
      return [
        Math.min(1, backdrop[0] + source[0]),
        Math.min(1, backdrop[1] + source[1]),
        Math.min(1, backdrop[2] + source[2]),
      ];
  }
}
