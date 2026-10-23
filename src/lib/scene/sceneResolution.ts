// Limits cover the presentation buffers and the full design rectangle used
// before cover cropping. A narrow window must not allocate an enormous
// offscreen accumulator for a very wide scene.
export const SCENE_HD_MAX_PIXELS = 8_388_608;
export const SCENE_HD_MAX_DIMENSION = 8192;
export const SCENE_HD_GRAPH_BYTES = 256 * 1024 * 1024;
export const SCENE_LEGACY_MAX_PIXELS = 33_554_432;
export type SceneRenderScale = 0 | 2 | 3 | 4;

/** 0 follows the existing display/energy policy. Migrate the former switch
 * only when the new preference does not exist. */
export function normalizeSceneRenderScale(value: unknown, legacyEnabled = false): SceneRenderScale {
  return value === 0 || value === 2 || value === 3 || value === 4 ? value
    : value === undefined && legacyEnabled ? 2 : 0;
}

export function sceneResolutionLimits(scale: number) {
  const multiplier = Math.max(1, Math.min(4, scale)) ** 2 / 4;
  return {
    pixels: Math.min(33_554_432, SCENE_HD_MAX_PIXELS * multiplier),
    graphBytes: Math.min(768 * 1024 * 1024, SCENE_HD_GRAPH_BYTES * multiplier),
  };
}

const positive = (value: number) => Number.isFinite(value) && value > 0 ? value : 1;

export function sceneHighResolutionPixelRatio(
  width: number,
  height: number,
  maximumDimension: number,
  designSize: readonly [number, number] = [width, height],
  graphBytesAtDesignSize = 0,
  requestedScale = 2,
) {
  const w = positive(width), h = positive(height);
  const dw = positive(designSize[0]), dh = positive(designSize[1]);
  const maximum = Math.min(SCENE_HD_MAX_DIMENSION, positive(maximumDimension));
  const coverScale = Math.max(w / dw, h / dh);
  const requested = normalizeSceneRenderScale(requestedScale) || 2;
  const limits = sceneResolutionLimits(requested);
  return Math.min(
    requested,
    maximum / w,
    maximum / h,
    Math.sqrt(limits.pixels / (w * h)),
    maximum / (dw * coverScale),
    maximum / (dh * coverScale),
    graphBytesAtDesignSize > 0
      ? Math.sqrt(limits.graphBytes / graphBytesAtDesignSize) / coverScale : requested,
  );
}

/** Resize the whole compatibility chain together, rather than dropping the
 * later passes after earlier layers have spent the target budget. */
export function fitSceneLegacyTargets(sizes: readonly (readonly [number, number])[]): [number, number][] {
  const total = sizes.reduce((sum, [w, h]) => sum + positive(w) * positive(h), 0);
  const scale = Math.min(1, Math.sqrt(SCENE_LEGACY_MAX_PIXELS / Math.max(1, total)));
  return sizes.map(([w, h]) => [Math.max(1, Math.floor(positive(w) * scale)), Math.max(1, Math.floor(positive(h) * scale))]);
}
