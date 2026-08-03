import * as THREE from "three";

/**
 * Color boundary between the render graph's framebuffer resources and the
 * canvas (see doc/WallpaperEngine_Scene_Shader_Pipeline.md §7).
 *
 * Graph FBOs hold the WPE chain's display-referred bytes in RGBA8. They are
 * never given an implicit `texture.colorSpace`: assigning colorSpace after
 * allocation does not change the WebGL internal format or sampling semantics,
 * it only smuggles an extra conversion into an arbitrary later draw. The one
 * and only conversion point is Three's normal canvas presentation transform.
 * The final material deliberately does not apply an additional decode for
 * either backend:
 *
 * - resource-graph backend: `uNanomusicDecodeSrgb = false`;
 * - legacy pipeline: `uNanomusicDecodeSrgb = false`.
 *
 * This was pinned by desktop readback: their pre-presentation RGBA8 targets
 * agree, while an extra graph decode darkens only the graph canvas result.
 */

export const FINAL_COMPOSITE_DECODE_CACHE_KEY = "nanomusic-final-composite-srgb-decode-v1";

export type FinalCompositeShaderLike = {
  uniforms: Record<string, { value: unknown }>;
  fragmentShader: string;
};

/** Injects the explicit decode branch into the final composite material. */
export function injectFinalCompositeSrgbDecode(shader: FinalCompositeShaderLike, enabled: boolean): void {
  shader.uniforms.uNanomusicDecodeSrgb = { value: enabled };
  if (!shader.fragmentShader.includes("uNanomusicDecodeSrgb")) {
    shader.fragmentShader = shader.fragmentShader.replace("void main() {", "uniform bool uNanomusicDecodeSrgb;\nvoid main() {");
  }
  if (!shader.fragmentShader.includes("sRGBTransferEOTF")) {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <map_fragment>",
      "#include <map_fragment>\nif (uNanomusicDecodeSrgb) diffuseColor.rgb = sRGBTransferEOTF(vec4(diffuseColor.rgb, 1.0)).rgb;",
    );
  }
}

/**
 * Creates a render target for graph resources: RGBA8, display-referred, no
 * implicit colorSpace assignment (see module doc). Locked by
 * tests/sceneColorBoundary.test.ts.
 */
export function createGraphRenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
}
