import assert from "node:assert/strict";
import test from "node:test";

import { legacyEffectPipelineSurface, legacySceneCompositeLutVisible, legacyShakeFlowChannels, orderedShakePassBindings, sceneCameraProjection, shouldApplyRootShake, wallpaperShakeCyclePhase } from "../src/lib/scene/sceneRuntime.ts";

test("legacy LUT adapter follows the compiler-owned user visibility gate", () => {
  const pass = {
    visibility: { kind: "user-property" as const, propertyName: "enable_lut", defaultValue: true },
  };
  assert.equal(legacySceneCompositeLutVisible(pass, 0, { enable_lut: true }), true);
  assert.equal(legacySceneCompositeLutVisible(pass, 0, { enable_lut: false }), false);
  assert.equal(legacySceneCompositeLutVisible(pass, 0, {}), true);
  assert.equal(legacySceneCompositeLutVisible(undefined, 0, { enable_lut: false }), true);
});

test("mapped shake pass owns local motion without a second root-space offset", () => {
  assert.equal(shouldApplyRootShake(0), true);
  assert.equal(shouldApplyRootShake(1), false);
  assert.equal(shouldApplyRootShake(2), false);
});

test("each ordered Shake retains its own opacity mask and pass boundary", () => {
  const first = { id: "lower-lid", opacityMask: "lower-mask" };
  const second = { id: "upper-lid", opacityMask: "upper-mask" };
  const groups = orderedShakePassBindings([first, second]);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0], [first]);
  assert.deepEqual(groups[1], [second]);
});

test("legacy Shake wraps on Wallpaper Engine's authored 2pi period", () => {
  assert.ok(Math.abs(wallpaperShakeCyclePhase(1.6, 1) - 1.6) < 1e-12);
  assert.ok(Math.abs(wallpaperShakeCyclePhase(Math.PI * 2 + 0.25, 1) - 0.25) < 1e-12);
});

test("legacy Shake reads reconstructed RG88 channels while retaining RA fallback compatibility", () => {
  const sample: [number, number, number, number] = [0.45, 0.82, 0, 0.17];
  assert.deepEqual(legacyShakeFlowChannels(sample, true), [0.45, 0.82]);
  assert.deepEqual(legacyShakeFlowChannels(sample, false), [0.45, 0.17]);
});

test("legacy raster effects materialize an autosized crop in logical layer space exactly once", () => {
  const surface = legacyEffectPipelineSurface(
    [349, 204],
    [384, 256],
    { scale: [349 / 384, 204 / 256], offset: [0, 1 - 204 / 256] },
    true,
    false,
  );

  assert.deepEqual(surface.targetSize, [349, 204]);
  assert.equal(surface.materializeSourceWindow, true);
  assert.deepEqual(surface.sourceUv, { scale: [349 / 384, 204 / 256], offset: [0, 1 - 204 / 256] });
  assert.deepEqual(surface.finalUv, { scale: [1, 1], offset: [0, 0] });
});

test("scene camera shake translates the whole projection without changing attachment separation", () => {
  const base = sceneCameraProjection([5381, 2306], [1920, 1080], [0, 0]);
  const shaken = sceneCameraProjection([5381, 2306], [1920, 1080], [12, -7]);
  const clip = (point: readonly [number, number], projection: typeof base) => [
    (point[0] - (projection.left + projection.right) / 2) * 2 / (projection.right - projection.left),
    (point[1] - (projection.bottom + projection.top) / 2) * 2 / (projection.top - projection.bottom),
  ];
  const head: [number, number] = [2600, 1200];
  const eye: [number, number] = [2680, 1240];
  const baseHead = clip(head, base);
  const baseEye = clip(eye, base);
  const shakenHead = clip(head, shaken);
  const shakenEye = clip(eye, shaken);

  assert.ok(Math.abs((shakenEye[0] - shakenHead[0]) - (baseEye[0] - baseHead[0])) < 1e-12);
  assert.ok(Math.abs((shakenEye[1] - shakenHead[1]) - (baseEye[1] - baseHead[1])) < 1e-12);
  assert.ok(Math.abs((shakenHead[0] - baseHead[0]) - (shakenEye[0] - baseEye[0])) < 1e-12);
  assert.ok(Math.abs((shakenHead[1] - baseHead[1]) - (shakenEye[1] - baseEye[1])) < 1e-12);
});
