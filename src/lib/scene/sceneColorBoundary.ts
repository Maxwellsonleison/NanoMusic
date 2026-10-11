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
 * canvas (see docs/WallpaperEngine_Scene_Rendering_ADR.md).
 *
 * Graph FBOs carry an explicit SceneColorContract and storage precision. They are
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
 * Preserve authored byte/data targets. Engine-owned linear intermediates need
 * half floats: quantizing linear shadows to RGBA8 before the display transfer
 * discards most of the original dark sRGB levels, even in an SDR scene.
 */
export function graphColorTargetType(resource: { colorSpace?: SceneColorSpace; format?: string }, halfFloatSupported: boolean): THREE.TextureDataType {
  return halfFloatSupported && resource.colorSpace === "linear" && (!resource.format || resource.format === "rgba16f")
    ? THREE.HalfFloatType : THREE.UnsignedByteType;
}

export function supportsGraphHalfFloat(renderer: THREE.WebGLRenderer): boolean {
  return renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float");
}

export function graphTargetBytes(target: THREE.WebGLRenderTarget): number {
  return target.width * target.height * (target.texture.type === THREE.HalfFloatType ? 8 : 4);
}

/** Diagnostic quantization only; presentation continues sampling the full precision texture. */
export function readGraphTargetRgba8(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, x = 0, y = 0, width = target.width, height = target.height): Uint8Array {
  const pixels = new Uint8Array(width * height * 4);
  if (target.texture.type !== THREE.HalfFloatType) {
    renderer.readRenderTargetPixels(target, x, y, width, height, pixels);
    return pixels;
  }
  const values = new Uint16Array(pixels.length);
  renderer.readRenderTargetPixels(target, x, y, width, height, values);
  for (let i = 0; i < pixels.length; i++) pixels[i] = Math.round(Math.max(0, Math.min(1, THREE.DataUtils.fromHalfFloat(values[i]))) * 255);
  return pixels;
}

/** No implicit colorSpace assignment: graph conversion passes own that boundary. */
export function createGraphRenderTarget(width: number, height: number, type: THREE.TextureDataType = THREE.UnsignedByteType): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    format: THREE.RGBAFormat,
    type,
    depthBuffer: false,
    stencilBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  });
}
