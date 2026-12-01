import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import * as THREE from "three";
import { SceneRuntime, legacyColorPassTargetSize } from "../src/lib/scene/sceneRuntime.ts";
import { ResourceGraphBackend, graphResourceRenderScale, graphTargetRenderScale, scenePresentationUv } from "../src/lib/scene/sceneGraphBackend.ts";
import { fitSceneLegacyTargets, normalizeSceneRenderScale, sceneResolutionLimits, sceneHighResolutionPixelRatio, SCENE_HD_GRAPH_BYTES, SCENE_HD_MAX_PIXELS, SCENE_LEGACY_MAX_PIXELS } from "../src/lib/scene/sceneResolution.ts";
import { observeSceneResolution, observeVisualPixelRatio, resolveMacVisualPolicy, setMacVisualPolicy, visualPixelRatio } from "../src/lib/macVisualPolicy.ts";

afterEach(() => setMacVisualPolicy(undefined));
const system = { visible: true, reduceMotion: false, lowPower: false, scaleFactor: 1 };
const options = { mode: "auto" as const, player: true, playing: true, reduceMotion: false, documentVisible: true };

test("cover presentation samples whole texels at display density and centres genuine upscales", () => {
  assert.deepEqual(scenePresentationUv(2277, 1281, 1872, 1281), { scale: [1872 / 2277, 1], offset: [203 / 2277, 0] });
  assert.deepEqual(scenePresentationUv(720, 1281, 720, 920), { scale: [1, 920 / 1281], offset: [0, 181 / 1281] });
  assert.deepEqual(scenePresentationUv(640, 360, 960, 720), { scale: [0.75, 1], offset: [0.125, 0] });
});

test("resolution preferences migrate the switch once and preserve an explicit Default choice", () => {
  assert.equal(normalizeSceneRenderScale(undefined, true), 2);
  assert.equal(normalizeSceneRenderScale(undefined, false), 0);
  assert.equal(normalizeSceneRenderScale(0, true), 0);
  assert.equal(normalizeSceneRenderScale(3, true), 3);
  for (const invalid of [1, 8, -1, "4", NaN, null]) assert.equal(normalizeSceneRenderScale(invalid), 0);
});

test("2x, 3x and 4x use the actual logical viewport and increase budgets within hard limits", () => {
  for (const scale of [2, 3, 4] as const) {
    const ratio = sceneHighResolutionPixelRatio(1600, 900, 16384, [1920, 1080], 1920 * 1080 * 32, scale);
    assert.equal(ratio, scale);
    assert.deepEqual([1600 * ratio, 900 * ratio], [1600 * scale, 900 * scale]);
    const limits = sceneResolutionLimits(scale);
    const limited = sceneHighResolutionPixelRatio(7680, 4320, 16384, [1920, 1080], 1920 * 1080 * 32, scale);
    assert.ok(7680 * 4320 * limited * limited <= limits.pixels + 1);
    assert.ok(limits.graphBytes <= 768 * 1024 * 1024);
    assert.ok(limits.pixels <= 33_554_432);
  }
});

test("HD is opt-in, updates scenes even at unchanged desktop DPI, and leaves other visuals alone", () => {
  const normal = resolveMacVisualPolicy(system, options);
  assert.equal(normal.sceneRenderScale, 0);
  setMacVisualPolicy(normal);
  let scenes = 0, others = 0;
  const stopScene = observeSceneResolution(() => scenes++);
  const stopOther = observeVisualPixelRatio(() => others++);
  try {
    setMacVisualPolicy(resolveMacVisualPolicy(system, { ...options, sceneRenderScale: 2 }));
    assert.equal(scenes, 1); assert.equal(others, 0);
    assert.equal(visualPixelRatio(1.75), 1);
    setMacVisualPolicy(normal);
    assert.equal(scenes, 2); assert.equal(others, 0);
    for (const scale of [2, 3, 4] as const) setMacVisualPolicy({ ...normal, sceneRenderScale: scale });
    assert.equal(scenes, 5); assert.equal(others, 0);
    setMacVisualPolicy(undefined);
    assert.equal(visualPixelRatio(1.75), 1.75);
  } finally { stopScene(); stopOther(); }
});

test("HD retains energy, visibility, reduced motion and frame-rate controls", () => {
  const policy = resolveMacVisualPolicy({ ...system, lowPower: true }, { ...options, sceneRenderScale: 2 });
  assert.equal(policy.sceneRenderScale, 2);
  assert.equal(policy.pixelRatio, 1);
  assert.equal(policy.fps, 30);
  assert.equal(resolveMacVisualPolicy({ ...system, visible: false }, { ...options, sceneRenderScale: 2 }).active, false);
  assert.equal(resolveMacVisualPolicy(system, { ...options, reduceMotion: true, sceneRenderScale: 2 }).active, false);
});

test("ordinary 1080p windows render at 2x; oversized and cover-cropped scenes respect budgets", () => {
  assert.equal(sceneHighResolutionPixelRatio(1920, 1080, 16384, [1920, 1080], 1920 * 1080 * 32), 2);
  for (const [w, h, dw, dh, maximum, bytes] of [
    [3840, 2160, 3840, 2160, 16384, 3840 * 2160 * 32],
    [1280, 720, 32768, 512, 8192, 32768 * 512 * 32],
    [1920, 1080, 1920, 1080, 2048, 1920 * 1080 * 32],
    [960, 640, 1920, 1080, 8192, 1920 * 1080 * 256],
  ]) {
    const ratio = sceneHighResolutionPixelRatio(w, h, maximum, [dw, dh], bytes);
    const cover = Math.max(w * ratio / dw, h * ratio / dh);
    assert.ok(ratio > 0 && ratio <= 2);
    assert.ok(w * h * ratio * ratio <= SCENE_HD_MAX_PIXELS + 1);
    assert.ok(Math.max(w, h, dw * Math.max(w / dw, h / dh), dh * Math.max(w / dw, h / dh)) * ratio <= Math.min(maximum, 8192) + 1e-6);
    assert.ok(bytes * cover * cover <= SCENE_HD_GRAPH_BYTES + 1);
  }
});

test("HD grows SceneColor above authored design size while preserving authored effect targets", () => {
  assert.equal(graphTargetRenderScale(640, 360, 1280, 720), 1);
  assert.equal(graphTargetRenderScale(640, 360, 1280, 720, true), 2);
  assert.equal(graphResourceRenderScale({ kind: "temporary" }, 2), 1);
  assert.equal(graphResourceRenderScale({ kind: "target" }, 2), 1);
  assert.deepEqual(legacyColorPassTargetSize(3840, 2160, 8192, 3200, 1800, true), [3200, 1800]);
  assert.deepEqual(legacyColorPassTargetSize(3840, 2160, 8192, 1600, 900), [1600, 900]);
  const sizes = fitSceneLegacyTargets(Array.from({ length: 12 }, () => [3840, 2160] as const));
  assert.ok(sizes.every(([w, h]) => w > 0 && h > 0));
  assert.ok(sizes.reduce((total, [w, h]) => total + w * h, 0) <= SCENE_LEGACY_MAX_PIXELS);
});

test("live Scene resizing toggles 1x/2x, frees old buffers, and restores the non-Mac ratio", () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: { devicePixelRatio: 1.25 } });
  let ratio = 1, releases = 0, renders = 0;
  const canvas = { width: 1600, height: 900 };
  const target = new THREE.WebGLRenderTarget(1600, 900);
  const runtime = Object.assign(Object.create(SceneRuntime.prototype), {
    width: 1600, height: 900, designSize: [1920, 1080], playing: true,
    legacyHighResolutionApplied: false, colorPassSourceSizes: new Map([[target, [3840, 2160]]]),
    colorPassPixels: 1600 * 900, particleNodes: new Map(),
    renderer: {
      domElement: canvas, capabilities: { maxTextureSize: 8192 },
      getPixelRatio: () => ratio, setPixelRatio: () => { throw Error("HD must not allocate at the old window size"); },
      setDrawingBufferSize: (w: number, h: number, next: number) => { ratio = next; canvas.width = Math.floor(w * ratio); canvas.height = Math.floor(h * ratio); },
      setSize: (w: number, h: number) => { canvas.width = Math.floor(w * ratio); canvas.height = Math.floor(h * ratio); },
      getContext: () => ({ MAX_VIEWPORT_DIMS: 1, MAX_RENDERBUFFER_SIZE: 2, getParameter: (name: number) => name === 1 ? [8192, 8192] : 8192 }),
    },
    graphBackend: { presentationBytesAtDesignSize: 1920 * 1080 * 32, releasePresentationTargets: () => releases++ },
    ensureFinalCompositeTarget: () => {}, updateSceneCameraProjection: () => {}, render: () => renders++,
  });
  try {
    setMacVisualPolicy(resolveMacVisualPolicy(system, options));
    const stop = observeSceneResolution(() => runtime.resize(1600, 900));
    try {
      setMacVisualPolicy(resolveMacVisualPolicy(system, { ...options, sceneRenderScale: 2 }));
      assert.equal(ratio, 2); assert.deepEqual(canvas, { width: 3200, height: 1800 });
      assert.deepEqual([target.width, target.height], [3200, 1800]);
      runtime.resize(1600, 900); assert.equal(releases, 1, "unchanged resize retains the current pool");
      setMacVisualPolicy(resolveMacVisualPolicy(system, options));
      assert.equal(ratio, 1); assert.deepEqual([target.width, target.height], [1600, 900]);
      assert.equal(releases, 2);
      assert.ok(renders >= 3);
      // Retina High Quality already uses 2x, but enabling HD must still
      // invalidate graph targets because SceneColor can now exceed design size.
      ratio = 2;
      const quality = resolveMacVisualPolicy({ ...system, scaleFactor: 2 }, { ...options, mode: "quality" });
      setMacVisualPolicy(quality);
      setMacVisualPolicy({ ...quality, sceneRenderScale: 2 });
      assert.equal(releases, 3);
      setMacVisualPolicy(quality);
      assert.equal(releases, 4);
    } finally { stop(); }
    setMacVisualPolicy(undefined);
    ratio = 1.75;
    runtime.resize(1600, 900);
    assert.equal(ratio, 1.75, "non-Mac keeps the renderer's existing pixel ratio");
  } finally {
    target.dispose();
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("resolution changes release pooled and presentation buffers without deleting authored feedback", () => {
  const backend = new ResourceGraphBackend({ renderer: { getContext: () => ({ isContextLost: () => false }) } } as never);
  const state = backend as unknown as Record<string, any>;
  let disposals = 0;
  const target = () => { const t = new THREE.WebGLRenderTarget(64, 64); t.addEventListener("dispose", () => disposals++); return t; };
  state.targetPool.set("64x64", [target(), target()]);
  state.pooledBytes = 32768;
  state.pinnedSceneTarget = target(); state.historyTarget = target(); state.historyPendingTarget = target();
  const authoredFeedback = target();
  state.persistentEffectTargets.set("authored", authoredFeedback);
  backend.releasePresentationTargets();
  assert.equal(disposals, 5);
  assert.equal(state.targetPool.size, 0); assert.equal(state.pooledBytes, 0);
  assert.equal(state.persistentEffectTargets.get("authored"), authoredFeedback);
  backend.releasePresentationTargets(); assert.equal(disposals, 5);
  backend.dispose(); assert.equal(disposals, 6);
});
