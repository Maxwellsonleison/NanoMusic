export type WpeAutosizeUvWindow = {
  scale: [number, number];
  /** Three.js uses bottom-left UVs for an upright `flipY` image upload. */
  offset: [number, number];
};

/**
 * Wallpaper Engine's autosized texture model renders a node-sized window
 * from the top-left of the decoded TEX surface. The node is not a request to
 * stretch every physical texel into that rectangle.
 *
 * Native D3D vertices express the window directly (for example 349/384 by
 * 204/256). Three's upright image convention needs the equivalent Y offset
 * so the smaller window remains top-aligned rather than bottom-aligned.
 */
export function wpeAutosizeUvWindow(
  nodeSize: readonly [number, number],
  logicalTextureSize: readonly [number, number],
  physicalTextureSize: readonly [number, number],
  autosize: boolean,
): WpeAutosizeUvWindow {
  const physicalWidth = Math.max(1, physicalTextureSize[0]);
  const physicalHeight = Math.max(1, physicalTextureSize[1]);
  const logicalWidth = Math.max(1, Math.min(physicalWidth, logicalTextureSize[0]));
  const logicalHeight = Math.max(1, Math.min(physicalHeight, logicalTextureSize[1]));
  const windowWidth = autosize ? Math.max(1, Math.min(logicalWidth, nodeSize[0])) : logicalWidth;
  const windowHeight = autosize ? Math.max(1, Math.min(logicalHeight, nodeSize[1])) : logicalHeight;
  const scale: [number, number] = [windowWidth / physicalWidth, windowHeight / physicalHeight];
  return { scale, offset: [0, 1 - scale[1]] };
}

/**
 * Resolve the UV window used when a base image is materialized for an Effect.
 *
 * The live runtime texture normally carries sequence/scroll/autosize state.
 * A legacy effect-pipeline allocation can fail before the graph executes,
 * however, and its safe fallback material may expose identity UVs even though
 * the compiled base sampler still owns a smaller autosize window. Preserve a
 * real runtime transform when present; otherwise recover the compiler-audited
 * top-left window instead of stretching the whole TEX storage surface.
 */
export function resolveWpeBaseTextureUvWindow(
  runtimeScale: readonly [number, number],
  runtimeOffset: readonly [number, number],
  declaredScale?: readonly [number, number],
): WpeAutosizeUvWindow {
  const runtimeIsIdentity = Math.abs(runtimeScale[0] - 1) < 1e-8
    && Math.abs(runtimeScale[1] - 1) < 1e-8
    && Math.abs(runtimeOffset[0]) < 1e-8
    && Math.abs(runtimeOffset[1]) < 1e-8;
  const declaredIsWindow = declaredScale !== undefined
    && (declaredScale[0] < 1 - 1e-8 || declaredScale[1] < 1 - 1e-8);
  if (runtimeIsIdentity && declaredIsWindow) {
    return {
      scale: [declaredScale[0], declaredScale[1]],
      offset: [0, 1 - declaredScale[1]],
    };
  }
  return {
    scale: [runtimeScale[0], runtimeScale[1]],
    offset: [runtimeOffset[0], runtimeOffset[1]],
  };
}

/** MDL atlas UVs and flipY=false uploads share a top-left origin. */
export function wpePuppetAtlasUvWindow(nodeSize: readonly [number, number], physicalSize: readonly [number, number]): WpeAutosizeUvWindow {
  const window = wpeAutosizeUvWindow(nodeSize, physicalSize, physicalSize, true);
  return { scale: window.scale, offset: [0, 0] };
}
