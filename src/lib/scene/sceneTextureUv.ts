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
