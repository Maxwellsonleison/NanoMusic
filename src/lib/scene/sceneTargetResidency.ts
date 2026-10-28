import type * as THREE from "three";

/** Logical color/alpha contracts remain part of matching even though the
 * graph deliberately stores every attachment in THREE.NoColorSpace. */
export function mobileTargetKey(width: number, height: number, type: number, colorSpace?: string, alphaMode?: string) {
  return JSON.stringify([width, height, type, "graph-rgba-linear-filter-no-mips-no-depth-v1", colorSpace ?? "linear", alphaMode ?? "straight"]);
}

/** Detect any mutated storage, sampling, viewport or depth contract before
 * re-admitting a target. This never changes a target or queries the driver. */
export function targetStorageSignature(t: THREE.WebGLRenderTarget): string {
  const x = t.texture;
  const dimensional = x as THREE.Texture & { wrapR?: number; compareFunction?: number };
  return JSON.stringify([t.width,t.height,t.depth,t.samples,t.depthBuffer,t.stencilBuffer,t.resolveDepthBuffer,t.resolveStencilBuffer,
    t.depthTexture?.uuid,t.textures.length,t.viewport.toArray(),t.scissor.toArray(),t.scissorTest,
    x.type,x.format,x.internalFormat,x.colorSpace,x.minFilter,x.magFilter,x.wrapS,x.wrapT,dimensional.wrapR,x.flipY,
    x.generateMipmaps,x.premultiplyAlpha,x.anisotropy,x.unpackAlignment,dimensional.compareFunction,x.mapping,x.channel,
    x.offset.toArray(),x.repeat.toArray(),x.center.toArray(),x.rotation,x.matrix.toArray(),x.matrixAutoUpdate]);
}

