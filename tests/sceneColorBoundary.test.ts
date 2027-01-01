import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";

import { createGraphRenderTarget, graphColorTargetType, graphTargetBytes, FINAL_COMPOSITE_DECODE_CACHE_KEY, injectFinalCompositeSrgbDecode, requiresSceneColorConversion, sceneColorConversionConstants, wpeDisplayColorToLinear } from "../src/lib/scene/sceneColorBoundary.ts";
import { baseTextureNeedsNodeLocalRaster, configureWpeLutTexture, evaluatedLayerTintOpacity, graphResourceRenderScale, graphTargetRenderScale, GRAPH_BACKEND_PASS_KINDS, wpeEffectiveCombos, normalizeWpePercentRange, normalizeWpeScalarValue, regionCaptureMatrix, regionCaptureUv, summarizeRgbaSpatialProbe, wpeEffectTextureProjectionMatrix, wpeLayerMvpAtPresent, wpeLayerProjectionTrace, unimplementedPassFallback, wpeEngineUniformFallback, wpeEngineUniformNeedsLiveHost, wpeFailureFallback, wpeFailureFallbackForPass, wpeScalarValueEncoding } from "../src/lib/scene/sceneGraphBackend.ts";

test("presentation decode is injected exactly once with an explicit toggle", () => {
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    fragmentShader: "#include <map_fragment>\nvoid main() {\n\tgl_FragColor = vec4(1.0);\n}\n",
  };
  injectFinalCompositeSrgbDecode(shader, true);
  assert.equal(shader.uniforms.uNanomusicDecodeSrgb.value, true);
  assert.ok(shader.fragmentShader.includes("uniform bool uNanomusicDecodeSrgb;"));
  assert.ok(shader.fragmentShader.includes("sRGBTransferEOTF"), "the optional presentation branch must remain available and idempotent");
  // Re-injection (program recompile) must not duplicate the branch.
  injectFinalCompositeSrgbDecode(shader, false);
  assert.equal(shader.uniforms.uNanomusicDecodeSrgb.value, false);
  assert.equal(shader.fragmentShader.match(/sRGBTransferEOTF/g)?.length, 1);
  assert.equal(FINAL_COMPOSITE_DECODE_CACHE_KEY, "nanomusic-final-composite-srgb-decode-v1");
});

test("WPE unmodulated material alpha keeps the engine ABI default", () => {
  assert.equal(wpeEngineUniformFallback("g_Alpha"), 1);
  assert.deepEqual(wpeEngineUniformFallback("g_Color4"), [1, 1, 1, 1]);
  assert.deepEqual(wpeEngineUniformFallback("g_ParallaxPosition"), [0.5, 0.5]);
  assert.deepEqual(wpeEngineUniformFallback("g_PointerPosition"), [0.5, 0.5]);
  assert.equal(wpeEngineUniformFallback("g_Unrelated"), undefined);
  assert.equal(wpeEngineUniformNeedsLiveHost("g_ParallaxPosition"), false);
  assert.equal(wpeEngineUniformNeedsLiveHost("g_PointerPosition"), false);
});

test("WPE material scalar codec preserves unknown sliders and converts the witnessed centre-distance ABI", () => {
  assert.equal(normalizeWpePercentRange(-12, [-1, 1]), -12, "range metadata alone is not a serialization codec");
  assert.equal(normalizeWpePercentRange(1, [-1, 1]), 1);
  assert.equal(normalizeWpePercentRange(1000, [-1, 1]), 1000);
  assert.equal(normalizeWpePercentRange(12, [0, 100]), 12);
  assert.equal(wpeScalarValueEncoding({ name: "u_CenterDistance", property: "distance" }), "legacy-center-distance");
  assert.equal(normalizeWpeScalarValue(-11.82, { name: "u_CenterDistance", property: "distance" }), -1.97);
  assert.equal(normalizeWpeScalarValue(-12, { name: "u_Other", property: "distance" }), -12);
});

test("Mac script alpha bounds prevent runaway fades from extrapolating cover colours", () => {
  const alpha = { name: "g_AlphaMultiply", property: "alpha" };
  assert.equal(normalizeWpeScalarValue(-69, alpha, true), 0);
  assert.equal(normalizeWpeScalarValue(25, alpha, true), 1);
  assert.equal(normalizeWpeScalarValue(0.25, alpha, true), 0.25);
  assert.equal(normalizeWpeScalarValue(-69, alpha), -69, "the default Windows/literal path keeps its existing contract");
  assert.equal(normalizeWpeScalarValue(-12, { name: "u_Offset", property: "offset" }, true), -12);
});

test("graph render targets stay RGBA8 with no implicit colorSpace assignment", () => {
  const target = createGraphRenderTarget(320, 180);
  assert.equal(target.texture.format, THREE.RGBAFormat);
  assert.equal(target.texture.type, THREE.UnsignedByteType);
  assert.notEqual(target.texture.colorSpace, THREE.SRGBColorSpace, "implicit FBO colorSpace is the forbidden alternative to explicit decode");
  target.dispose();
});

test("linear intermediates retain shadow precision without changing authored byte/data FBOs", () => {
  assert.equal(graphColorTargetType({ colorSpace: "linear" }, true), THREE.HalfFloatType);
  assert.equal(graphColorTargetType({ colorSpace: "linear", format: "rgba8888" }, true), THREE.UnsignedByteType);
  assert.equal(graphColorTargetType({ colorSpace: "data" }, true), THREE.UnsignedByteType);
  assert.equal(graphColorTargetType({ colorSpace: "srgb" }, true), THREE.UnsignedByteType);
  assert.equal(graphColorTargetType({ colorSpace: "linear" }, false), THREE.UnsignedByteType);
  const target = createGraphRenderTarget(320, 180, THREE.HalfFloatType);
  assert.equal(graphTargetBytes(target), 320 * 180 * 8);
  assert.equal(target.texture.colorSpace, THREE.NoColorSpace);
  const darkLevels = [1, 2, 3, 4, 5, 6].map(v => wpeDisplayColorToLinear([v / 255, 0, 0])[0]);
  assert.equal(new Set(darkLevels.map(v => Math.round(v * 255))).size, 1, "RGBA8 linear storage loses these distinct source levels");
  assert.equal(new Set(darkLevels.map(v => THREE.DataUtils.toHalfFloat(v))).size, 6);
  target.dispose();
});

test("region capture projects local UV through rotation, mirror and offscreen geometry", () => {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(400, 200));
  mesh.position.set(30, -20, 0);
  mesh.scale.set(1.2, -1.5, 1);
  mesh.rotation.z = Math.PI / 5;
  const camera = new THREE.OrthographicCamera(0, 1000, 500, 0, -1, 1);
  camera.updateProjectionMatrix();
  const capture = regionCaptureMatrix(mesh, camera)!;
  for (const [u, v] of [[0, 0], [1, 1], [0.2, 0.8]]) {
    const expected = new THREE.Vector3((u - 0.5) * 400, (v - 0.5) * 200, 0).applyMatrix4(mesh.matrixWorld).project(camera);
    const actual = new THREE.Vector3(u, v, 0).applyMatrix4(capture);
    assert.ok(Math.abs(actual.x - (expected.x * 0.5 + 0.5)) < 1e-9);
    assert.ok(Math.abs(actual.y - (expected.y * 0.5 + 0.5)) < 1e-9);
  }
  assert.ok(new THREE.Vector3(0, 0, 0).applyMatrix4(capture).x < 0, "offscreen UV must not be clamped and stretched onto the layer");
  mesh.geometry.dispose();
});

test("WPE LUT tables retain native UNORM data-space sampling semantics", () => {
  const texture = new THREE.Texture();
  configureWpeLutTexture(texture, 4);
  assert.equal(texture.colorSpace, THREE.NoColorSpace);
  assert.equal(texture.flipY, false);
  assert.equal(texture.wrapS, THREE.ClampToEdgeWrapping);
  assert.equal(texture.wrapT, THREE.ClampToEdgeWrapping);
  assert.equal(texture.minFilter, THREE.LinearFilter);
  assert.equal(texture.magFilter, THREE.LinearFilter);
  assert.equal(texture.anisotropy, 4, "native requests 8x; runtime must clamp to GPU support");
  assert.equal(texture.generateMipmaps, false);
});

test("cover-fit graph targets retain one physical pixel for every visible output pixel", () => {
  // A 5120x1440 ultra-wide scene cover-cropped into 1280x720 shows a
  // 2560x1440 window.  Scale 0.5 makes that window 1280x720; the former 0.25
  // minimum-ratio rule produced 1280x360 then magnified it vertically.
  assert.equal(graphTargetRenderScale(5120, 1440, 1280, 720), 0.5);
  assert.equal(graphTargetRenderScale(1920, 1080, 1280, 720), 2 / 3);
  assert.equal(graphTargetRenderScale(640, 360, 1920, 1080), 1, "never exceed authored resolution");
});

test("only SceneColor follows presentation scale; authored effect FBOs retain their declared size", () => {
  const sceneScale = 0.625;
  assert.equal(graphResourceRenderScale({ kind: "scene-output" }, sceneScale), sceneScale);
  assert.equal(graphResourceRenderScale({ kind: "temporary" }, sceneScale), 1);
  assert.equal(graphResourceRenderScale({ kind: "target" }, sceneScale), 1);
});

test("base textures are rasterized before reachable node-local WPE effects", () => {
  const graph = {
    passes: [
      { id: "base", kind: "base-texture", nodeId: "eye", inputs: ["external:eye"], output: "node:eye:base" },
      { id: "copy", kind: "copy", nodeId: "eye", inputs: ["node:eye:base"], output: "node:eye:copy" },
      { id: "effect", kind: "opacity-effect", nodeId: "eye", inputs: ["node:eye:copy"], output: "node:eye:opacity" },
    ],
  } as never;
  assert.equal(baseTextureNeedsNodeLocalRaster(graph, "node:eye:base", "eye"), true);
  assert.equal(baseTextureNeedsNodeLocalRaster(graph, "node:eye:base", "other"), false);
  assert.equal(baseTextureNeedsNodeLocalRaster({
    passes: [{ id: "final", kind: "final-composite", nodeId: "eye", inputs: ["node:eye:base"], output: "scene:color:1" }],
  } as never, "node:eye:base", "eye"), false);
});

test("colour contracts convert colour and alpha edges but never gamma-convert data", () => {
  assert.equal(requiresSceneColorConversion({ colorSpace: "srgb", alphaMode: "straight" }, { colorSpace: "linear", alphaMode: "straight" }), true);
  assert.equal(requiresSceneColorConversion({ colorSpace: "data", alphaMode: "straight" }, { colorSpace: "linear", alphaMode: "straight" }), false);
  assert.equal(requiresSceneColorConversion({ colorSpace: "linear", alphaMode: "straight" }, { colorSpace: "linear", alphaMode: "premultiplied" }), true);
  assert.deepEqual(
    sceneColorConversionConstants({ colorSpace: "srgb", alphaMode: "straight" }, { colorSpace: "linear", alphaMode: "premultiplied" }),
    { from: ["srgb", "straight"], to: ["linear", "premultiplied"] },
  );
});

test("Wallpaper Engine authored display colours enter linear SceneColor exactly once", () => {
  const encoded: [number, number, number] = [91 / 255, 167 / 255, 254 / 255];
  const linear = wpeDisplayColorToLinear(encoded);
  assert.deepEqual(linear.map((value) => Number(value.toFixed(6))), [0.104616, 0.386429, 0.991102]);
  const roundTrip = linear.map((value) => value <= 0.0031308
    ? value * 12.92
    : 1.055 * value ** (1 / 2.4) - 0.055);
  assert.deepEqual(roundTrip.map((value) => Math.round(value * 255)), [91, 167, 254]);
});

test("spatial probe exposes alpha coverage and stable grid positions without another readback", () => {
  const pixels = new Uint8Array([
    1, 2, 3, 0, 4, 5, 6, 255,
    7, 8, 9, 128, 10, 11, 12, 255,
  ]);
  const probe = summarizeRgbaSpatialProbe(pixels, 2, 2);
  assert.deepEqual(probe.min, [1, 2, 3, 0]);
  assert.deepEqual(probe.max, [10, 11, 12, 255]);
  assert.equal(probe.alphaCoverage, 0.75);
  assert.equal(probe.grid3x3.length, 9);
  assert.deepEqual(probe.grid3x3[0], [1, 2, 3, 0]);
  assert.deepEqual(probe.grid3x3[8], [10, 11, 12, 255]);
});

test("a missing framebuffer sampler fails a generator effect as transparent", () => {
  assert.equal(wpeFailureFallback({ property: "framebuffer" }, true), "transparent");
  assert.equal(wpeFailureFallback({ property: "framebuffer" }, false), "transparent");
});

test("a missing non-framebuffer sampler fails a processor effect as passthrough", () => {
  assert.equal(wpeFailureFallback({ property: "noise" }, true), "passthrough");
  assert.equal(wpeFailureFallback(undefined, true), "passthrough");
  assert.equal(wpeFailureFallback({ property: "noise" }, false), "transparent");
});

test("a missing mask-like sampler is isolated instead of leaking an unmasked layer", () => {
  assert.equal(wpeFailureFallback({ property: "opacity_mask" }, true), "transparent");
  assert.equal(wpeFailureFallback({ property: "cliptexture" }, true), "transparent");
});

test("an explicitly classified overlay generator stays transparent for a missing auxiliary sampler", () => {
  assert.equal(wpeFailureFallback({ property: "textbuffer" }, true, true), "transparent");
});

test("a framebuffer-consuming processor preserves its image when an auxiliary sampler is missing", () => {
  assert.equal(wpeFailureFallback({ property: "gradient_map" }, true, false), "passthrough");
});

test("a failed generator preserves previous at its explicit terminal composite", () => {
  assert.equal(wpeFailureFallbackForPass("transparent", false, true), "transparent");
  assert.equal(wpeFailureFallbackForPass("transparent", true, false), "transparent");
  assert.equal(wpeFailureFallbackForPass("transparent", true, true), "passthrough");
  assert.equal(wpeFailureFallbackForPass("passthrough", true, true), "passthrough");
});

test("an unavailable procedural generator is transparent while processors retain their input", () => {
  assert.equal(unimplementedPassFallback("procedural-worley"), "transparent");
  assert.equal(unimplementedPassFallback("spin"), "passthrough");
});

test("procedural Worley is admitted through the generic WPE backend", () => {
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("procedural-worley"), true);
});

test("multi-stage-wave keeps the resolved count when inactive control points are serialized", () => {
  const pass = { samplers: [], constants: { center1: "0 0", size1: 0.4, center6: "1 1", size6: 0.2 } } as Parameters<typeof wpeEffectiveCombos>[0];
  assert.equal(wpeEffectiveCombos(pass, [], { NODE_COUNT: 2 }).NODE_COUNT, 2);
  assert.equal(wpeEffectiveCombos(pass, [], { NODE_COUNT: 6 }).NODE_COUNT, 6);
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("multi-stage-wave"), true);
});

test("compiler-gated standard WPE profiles execute through the generic graph ABI", () => {
  for (const kind of ["iris", "opacity-effect", "pulse", "spin", "fisheye", "uv-displacement", "water-ripple", "scroll", "shake", "swing"]) {
    assert.equal(GRAPH_BACKEND_PASS_KINDS.has(kind), true, `${kind} must not bypass the resource graph`);
  }
});

test("verified image-level color blend is admitted as an explicit scene ping-pong pass", () => {
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("color-blend"), true);
});

test("effect-backed layers preserve SceneRuntime's evaluated tint at the graph boundary", () => {
  const material = new THREE.ShaderMaterial({
    uniforms: { uTint: { value: new THREE.Color(0.49412, 0.06667, 0.05098) }, uOpacity: { value: 0.75 } },
  });
  const state = evaluatedLayerTintOpacity(material, [1, 1, 1], 1);
  assert.deepEqual(state.color.toArray().map((value) => Number(value.toFixed(5))), [0.20864, 0.00561, 0.00402]);
  assert.equal(state.opacity, 0.75);
  material.dispose();
});

test("audio effects on colored solids consume tint before blending while opacity stays on the composite", () => {
  const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.45, 0.3, 0.4), opacity: 0.7 });
  const fill = evaluatedLayerTintOpacity(material, [1, 1, 1], 1);
  assert.deepEqual(fill.color.toArray().map(value => Number(value.toFixed(4))), [0.1706, 0.0732, 0.1329]);
  const composite = evaluatedLayerTintOpacity(material, [1, 1, 1], 1, true);
  assert.deepEqual(composite.color.toArray(), [1, 1, 1]);
  assert.equal(composite.opacity, 0.7);
  assert.deepEqual(material.color.toArray(), [0.45, 0.3, 0.4]);
  material.dispose();
});

test("region capture UV maps the design-space quad into scene UV and clamps", () => {
  const bounds = new THREE.Box3(new THREE.Vector3(960, 270, 0), new THREE.Vector3(2880, 810, 0));
  assert.deepEqual(regionCaptureUv(bounds, [3840, 1080]), [0.25, 0.25, 0.5, 0.5]);
  // Partially offscreen quads clamp instead of wrapping.
  const clamped = regionCaptureUv(new THREE.Box3(new THREE.Vector3(-480, 0, 0), new THREE.Vector3(960, 540, 0)), [3840, 1080]);
  assert.deepEqual(clamped, [0, 0, 0.375, 0.5]);
});

test("degenerate region capture bounds are rejected instead of sampling the whole scene", () => {
  assert.equal(regionCaptureUv(new THREE.Box3(), [1920, 1080]), undefined);
  assert.equal(regionCaptureUv(new THREE.Box3(new THREE.Vector3(100, 100, 0), new THREE.Vector3(100, 500, 0)), [1920, 1080]), undefined);
});
test("terminal WPE projection trace reports top-left viewport bounds from its exact MVP", () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([
    -1, -1, 0,
     1, -1, 0,
    -1,  1, 0,
     1,  1, 0,
  ], 3));
  const trace = wpeLayerProjectionTrace(geometry, new THREE.Matrix4());
  assert.ok(trace);
  assert.deepEqual(trace.viewportTopLeftBounds, { min: [0, 0], max: [1, 1] });
  assert.equal(trace.visibleVertexCount, 4);
  assert.deepEqual(trace.vertices[0].viewportTopLeft, [0, 1]);
  geometry.dispose();
});

test("terminal WPE layers use the centred cover viewport MVP instead of the wider scene backing", () => {
  const designMvp = new THREE.Matrix4().set(
    0.5, 0, 0, 0.25,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  );
  const presentMvp = wpeLayerMvpAtPresent(designMvp, [0.5, 1]);
  const elements = presentMvp.elements;
  assert.deepEqual([
    [elements[0], elements[4], elements[8], elements[12]],
    [elements[1], elements[5], elements[9], elements[13]],
    [elements[2], elements[6], elements[10], elements[14]],
    [elements[3], elements[7], elements[11], elements[15]],
  ], [
    [1, 0, 0, 0.5],
    [0, 1, 0, 0],
    [0, 0, 1, 0],
    [0, 0, 0, 1],
  ]);
});

test("effect texture projection maps screen NDC into the centered local effect quad", () => {
  const projection = wpeEffectTextureProjectionMatrix(
    { left: 25, right: 75, bottom: 25, top: 75 },
    [100, 100],
  );
  assert.ok(projection);
  const inverse = projection.clone().invert();
  const center = new THREE.Vector4(0, 0, 0, 1).applyMatrix4(inverse);
  const upperRight = new THREE.Vector4(0.5, 0.5, 0, 1).applyMatrix4(inverse);
  assert.deepEqual([center.x, center.y, center.w].map((value) => Number(value.toFixed(6))), [0, 0, 1]);
  assert.deepEqual([upperRight.x, upperRight.y, upperRight.w].map((value) => Number(value.toFixed(6))), [1, 1, 1]);
});

test("effect texture projection includes the centered presentation crop", () => {
  const projection = wpeEffectTextureProjectionMatrix(
    { left: 25, right: 75, bottom: 0, top: 100 },
    [100, 100],
    [0.5, 1],
  );
  assert.ok(projection);
  const inverse = projection.clone().invert();
  // The half-width layer fills the cropped viewport, so its visible right
  // edge (screen NDC +1) is still local effect coordinate +1.
  assert.equal(Number(new THREE.Vector4(1, 0, 0, 1).applyMatrix4(inverse).x.toFixed(6)), 1);
});
