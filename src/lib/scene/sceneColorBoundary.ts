import * as THREE from "three";

/** The only colour encodings allowed to cross a resource-graph edge. */
export type SceneColorSpace = "srgb" | "linear" | "data";

/** A resource contract is descriptive data, not a Three.js texture hint. */
export type SceneColorContract = Readonly<{
  colorSpace: SceneColorSpace;
  alphaMode: string;
}>;

const convertibleAlpha = (value: string) => value === "straight" || value === "premultiplied";

/**
 * Whether an edge needs an explicit conversion pass. `data` intentionally
 * never undergoes gamma conversion: normal maps, LUT coordinates and masks
 * are values, not colours. Alpha conversion remains valid for colour data.
 */
export function requiresSceneColorConversion(from: SceneColorContract, to: SceneColorContract): boolean {
  const colorMismatch = from.colorSpace !== to.colorSpace && from.colorSpace !== "data" && to.colorSpace !== "data";
  const alphaMismatch = from.alphaMode !== to.alphaMode && convertibleAlpha(from.alphaMode) && convertibleAlpha(to.alphaMode);
  return colorMismatch || alphaMismatch;
}

/** Constants consumed by the graph's one conversion shader. */
export function sceneColorConversionConstants(from: SceneColorContract, to: SceneColorContract) {
  return { from: [from.colorSpace, from.alphaMode], to: [to.colorSpace, to.alphaMode] } as const;
}

/**
 * Wallpaper Engine serializes picker/user-property colours as display sRGB
 * channel values. SceneColor is a linear framebuffer contract, so constants
 * cross that boundary through the EOTF once, just like sampled sRGB images.
 */
export function wpeDisplayColorToLinear(color: readonly [number, number, number]): [number, number, number] {
  const decode = (value: number) => {
    const bounded = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
    return bounded <= 0.04045 ? bounded / 12.92 : ((bounded + 0.055) / 1.055) ** 2.4;
  };
  return [decode(color[0]), decode(color[1]), decode(color[2])];
}

/**
 * Color boundary between the render graph's framebuffer resources and the
 * canvas (see doc/WallpaperEngine_Scene_Shader_Pipeline.md §7).
 *
 * Graph FBOs carry RGBA8 bytes plus an explicit SceneColorContract. They are
 * never given an implicit `texture.colorSpace`: assigning colorSpace after
 * allocation does not change the WebGL internal format or sampling semantics,
 * it only smuggles a conversion into an arbitrary later draw. The compiler
 * inserts a colour-convert pass when two declared contracts differ.
 *
 * The final material deliberately does not apply an additional decode for
 * either backend until the graph contract says that it is required:
 *
 * - resource-graph backend: `uNanomusicDecodeSrgb = false`;
 * - legacy pipeline: `uNanomusicDecodeSrgb = false`.
 *
 * This keeps the legacy and graph presentation code from independently
 * guessing the state of an intermediate framebuffer.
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
