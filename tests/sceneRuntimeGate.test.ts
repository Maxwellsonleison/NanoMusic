import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";

import { SceneRuntime, allocateParticleInstanceCapacities, layerWaterWaveCapacity, legacyColorPassTargetSize, legacyEffectPipelineSurface, legacySceneCompositeLutVisible, legacyShakeFlowChannels, legacyWaterFlowVector, orderedShakePassBindings, particleAudioEmissionMultiplier, particleControlPointVelocityDelta, particleInstanceCapacity, pulseMaterialPassIsIsolated, resourceGraphOwnsAuthoredEffectChain, resourceGraphOwnsPuppetEffectChain, sceneCameraProjection, shouldApplyRootShake, wallpaperSceneEulerRadians, wallpaperShakeCyclePhase, wallpaperTextPointSizePixels, waterWaveShaderSlot } from "../src/lib/scene/sceneRuntime.ts";
import { constantSceneAudioFrame, silentSceneAudioFrame } from "../src/lib/scene/sceneAudioBridge.ts";
import { particleEmitterDemand, particleTrailSamples, sceneLiveFrameStep } from "../src/lib/scene/sceneRuntime.ts";

test("dense trail samples stay bounded by authored density and exclude directional bursts", () => {
  const node = {
    spawnMode: "independent",
    preset: { renderer: { kind: "sprite-trail" }, emitterShape: "sphere",
      emitterSpeed: [0, 0], trailRenderCount: 20000, maxCount: 5751 },
    instanceOverride: { count: 1 },
  } as Parameters<typeof particleTrailSamples>[0];
  assert.equal(particleTrailSamples(node), 3);
  assert.equal(particleTrailSamples({ ...node, preset: { ...node.preset, maxCount: 100 } }), 4);
  assert.equal(particleTrailSamples({ ...node, preset: { ...node.preset, instantaneous: 1 } }), 1);
  assert.equal(particleTrailSamples({ ...node, preset: { ...node.preset, emitterSign: [1, 0, 0] } }), 1);
  assert.equal(particleTrailSamples({ ...node, preset: { ...node.preset, trailRenderCount: undefined } }), 1);
});

test("only fixed-rate followers release unused particle slots for other emitters", () => {
  const node = {
    spawnMode: "event-follow",
    preset: { rate: 10, lifetime: [0.1, 0.7], instantaneous: 0 },
    instanceOverride: { count: 1, rate: 1, lifetime: 1 },
  } as Parameters<typeof particleEmitterDemand>[0];
  assert.equal(particleEmitterDemand(node, 100), 8);
  assert.equal(particleEmitterDemand(node, 4), 4);
  assert.equal(particleEmitterDemand({ ...node, spawnMode: "event-spawn" }, 100), 100);
  assert.equal(particleEmitterDemand({ ...node, preset: {
    ...node.preset, audioEmission: { mode: 3, bounds: [0, 2], frequency: [0, 1] },
  } }, 100), 100);
});

test("Mac host progress coalesces to one scene frame without extra graph draws", () => {
  let commits = 0, draws = 0, committedPosition = 0;
  const runtime = {
    macMediaCompatibility: true, playing: true, dynamicContent: true,
    nodes: new Map(), mediaFramePending: false, coalescedMediaUpdates: 0,
    scriptCore: { setMediaSnapshot: (value: {positionSeconds: number}) => { commits++; committedPosition = value.positionSeconds; return true; } },
    applyFrame: () => { draws++; }, render: () => { draws++; },
  };
  for (let i = 1; i <= 10; i++) SceneRuntime.prototype.setMediaSnapshot.call(runtime as never, { positionSeconds: i / 10, playing: true });
  assert.equal(commits, 0); assert.equal(draws, 0);
  const commit = (SceneRuntime.prototype as unknown as { commitMediaFrame(this: typeof runtime): void }).commitMediaFrame;
  commit.call(runtime);
  assert.equal(commits, 1); assert.equal(committedPosition, 1);
  commit.call(runtime); assert.equal(commits, 1);
  assert.equal(runtime.coalescedMediaUpdates, 10);
});

test("Windows host media updates retain immediate script and draw behavior", () => {
  const calls: string[] = [];
  const runtime = { macMediaCompatibility: false, playing: true, nodes: new Map(),
    scriptCore: { setMediaSnapshot: () => { calls.push("media"); return true; } },
    applyFrame: () => calls.push("apply"), render: () => calls.push("render"),
  };
  SceneRuntime.prototype.setMediaSnapshot.call(runtime as never, { positionSeconds: 1 });
  assert.deepEqual(calls, ["media", "apply", "render"]);
});

test("Mac dropped frames preserve timeline speed while simulation and Windows keep the integration cap", () => {
  assert.deepEqual(sceneLiveFrameStep(180, true), { delta: 0.1, elapsed: 0.18 });
  assert.deepEqual(sceneLiveFrameStep(180), { delta: 0.1, elapsed: 0.1 });
  assert.deepEqual(sceneLiveFrameStep(16, true), { delta: 0.016, elapsed: 0.016 });
  assert.deepEqual(sceneLiveFrameStep(NaN, true), { delta: 0, elapsed: 0 });
  assert.deepEqual(sceneLiveFrameStep(-1, true), { delta: 0, elapsed: 0 });
});

test("visible text uses 300 dpi while effect buffers retain their four pixels per point", () => {
  assert.equal(wallpaperTextPointSizePixels(18), 75);
  assert.equal(wallpaperTextPointSizePixels(9, 2), 75);
  assert.equal(wallpaperTextPointSizePixels(Number.NaN), 300 / 72);
  assert.equal(wallpaperTextPointSizePixels(32, 1, true), 128);
});

test("preserves Wallpaper Engine scene angles already authored in radians", () => {
  const radians = wallpaperSceneEulerRadians([Math.PI / 2, -Math.PI, Math.PI / 4]);
  assert.deepEqual(radians, [Math.PI / 2, -Math.PI, Math.PI / 4]);
  assert.deepEqual(wallpaperSceneEulerRadians([Number.NaN, Number.POSITIVE_INFINITY, 0.25]), [0, 0, 0.25]);
});

test("particle Count instance override bounds the live particle pool", () => {
  assert.equal(particleInstanceCapacity(50, 0.63), 31);
  assert.equal(particleInstanceCapacity(200, 0.49), 98);
  assert.equal(particleInstanceCapacity(64, 0), 0);
  assert.equal(particleInstanceCapacity(64, Number.NaN), 0);
});

test("controlpointattract attenuates linearly to zero at the threshold", () => {
  assert.deepEqual(particleControlPointVelocityDelta([0, 0, 0], [10, 0, 0], 20, 100, 0.5), [6, 0, 0]);
  assert.deepEqual(particleControlPointVelocityDelta([0, 0, 0], [10, 0, 0], -20, 100, 0.5), [-6, 0, 0]);
  assert.deepEqual(particleControlPointVelocityDelta([0, 0, 0], [0, 50, 0], 30, 100, 0.5), [0, 5, 0]);
  assert.deepEqual(particleControlPointVelocityDelta([0, 0, 0], [0, 0, 0], 30, 100, 0.5), [0, 0, 0]);
  assert.deepEqual(particleControlPointVelocityDelta([0, 0, 0], [10, 0, 0], 20, 10, 0.5), [0, 0, 0]);
});

test("particle audio-processing mode 3 gates emission from the player spectrum", () => {
  const processing = { mode: 3 as const, bounds: [0.3, 0.7] as [number, number], frequency: [0, 0.5] as [number, number] };
  assert.equal(particleAudioEmissionMultiplier(undefined, silentSceneAudioFrame()), 1);
  assert.equal(particleAudioEmissionMultiplier(processing, silentSceneAudioFrame()), 0);
  assert.ok(Math.abs(particleAudioEmissionMultiplier(processing, constantSceneAudioFrame(0.5)) - 0.5) < 1e-6);
  assert.equal(particleAudioEmissionMultiplier(processing, constantSceneAudioFrame(0.9)), 1);
  const narrowBand = silentSceneAudioFrame();
  narrowBand.left[3] = 0.5;
  assert.ok(Math.abs(particleAudioEmissionMultiplier(processing, narrowBand) - 0.5) < 1e-6);
});

test("distributes the global particle budget without starving later child systems", () => {
  const allocated = allocateParticleInstanceCapacities([8_000, 4_000, 2_000, 1, 0], 8_192);
  assert.equal(allocated.reduce((sum, capacity) => sum + capacity, 0), 8_192);
  assert.ok(allocated[0]! > allocated[1]! && allocated[1]! > allocated[2]!);
  assert.equal(allocated[3], 1);
  assert.equal(allocated[4], 0);
  assert.deepEqual(allocateParticleInstanceCapacities([2, 3], 10), [2, 3]);
  assert.deepEqual(allocateParticleInstanceCapacities([10, 10, 10], 2), [1, 1, 0]);
});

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

test("Pulse isolation diagnostics follow the validated graph instead of the authored effect name", () => {
  const pulse = { kind: "pulse" } as const;
  assert.equal(pulseMaterialPassIsIsolated([pulse], new Set(["pulse"])), false);
  assert.equal(pulseMaterialPassIsIsolated([pulse], new Set()), true);
  assert.equal(pulseMaterialPassIsIsolated([], new Set()), false);
});

test("a fully compiled mesh-raster-first Puppet chain is owned by the Resource Graph", () => {
  assert.equal(resourceGraphOwnsPuppetEffectChain(true, new Set(["puppet-raster", "uv-displacement"]), false), true);
  assert.equal(resourceGraphOwnsPuppetEffectChain(true, new Set(["uv-displacement"]), false), false);
  assert.equal(resourceGraphOwnsPuppetEffectChain(true, new Set(["puppet-raster", "uv-displacement"]), true), false);
  assert.equal(resourceGraphOwnsPuppetEffectChain(false, new Set(["puppet-raster", "uv-displacement"]), false), false);
});

test("a fully compiled generic WPE chain supersedes a conservative manifest fallback", () => {
  assert.equal(resourceGraphOwnsAuthoredEffectChain(new Set(["base-texture", "wpe-shader"]), false), true);
  assert.equal(resourceGraphOwnsAuthoredEffectChain(new Set(["base-texture", "water-ripple"]), false), true);
  assert.equal(resourceGraphOwnsAuthoredEffectChain(new Set(["base-texture", "spin"]), false), true);
  assert.equal(resourceGraphOwnsAuthoredEffectChain(new Set(["base-texture"]), false), false);
  assert.equal(resourceGraphOwnsAuthoredEffectChain(new Set(["base-texture", "water-flow"]), true), false);
});

test("each ordered Shake retains its own opacity mask and pass boundary", () => {
  const first = { id: "lower-lid", opacityMask: "lower-mask" };
  const second = { id: "upper-lid", opacityMask: "upper-mask" };
  const groups = orderedShakePassBindings([first, second]);

  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0], [first]);
  assert.deepEqual(groups[1], [second]);
});

test("WaterWaves use three RGBA mask atlases without dropping an authored twelve-pass chain", () => {
  assert.equal(layerWaterWaveCapacity, 12);
  assert.deepEqual(waterWaveShaderSlot(0), { atlas: 0, channel: "r" });
  assert.deepEqual(waterWaveShaderSlot(7), { atlas: 1, channel: "a" });
  assert.deepEqual(waterWaveShaderSlot(8), { atlas: 2, channel: "r" });
  assert.deepEqual(waterWaveShaderSlot(11), { atlas: 2, channel: "a" });
  assert.throws(() => waterWaveShaderSlot(12), /outside the supported range/);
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

test("legacy WaterFlow reads reconstructed RG88 data instead of the opaque upload alpha channel", () => {
  const neutral = 127 / 255;
  const reconstructed: [number, number, number, number] = [neutral, neutral, 0, 1];
  const [x, y] = legacyWaterFlowVector(reconstructed, true);

  assert.ok(Math.abs(x) < 0.005);
  assert.ok(Math.abs(y) < 0.005, "G carries the native Y vector; opaque A must not become a full-strength downward flow");
  assert.deepEqual(legacyWaterFlowVector([0.45, 0, 0, 0.17], false), [
    (0.45 - 0.498) * 2,
    -(0.17 - 0.498) * 2,
  ]);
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
  assert.equal(surface.sourceTargetRole, "dedicated");
  assert.equal(surface.firstEffectTargetIndex, 0);
  assert.deepEqual(surface.sourceUv, { scale: [349 / 384, 204 / 256], offset: [0, 1 - 204 / 256] });
  assert.deepEqual(surface.finalUv, { scale: [1, 1], offset: [0, 0] });
});

test("legacy source materialization never consumes a reusable effect ping-pong slot", () => {
  const surface = legacyEffectPipelineSurface(
    [3840, 2160],
    [3840, 2160],
    { scale: [1, 1], offset: [0, 0] },
    true,
    false,
  );

  assert.equal(surface.materializeSourceWindow, true);
  assert.equal(surface.sourceTargetRole, "dedicated");
  assert.equal(surface.firstEffectTargetIndex, 0, "the first Effect still writes T0; the immutable source is not T0");
});

test("legacy compatibility passes keep presentation detail without duplicating authored 4K graph targets", () => {
  assert.deepEqual(legacyColorPassTargetSize(3840, 2160, 8192, 1280, 720), [1536, 864]);
  assert.deepEqual(legacyColorPassTargetSize(1777, 1780, 8192, 1280, 720), [1533, 1536]);
  assert.deepEqual(legacyColorPassTargetSize(3840, 2160, 8192, 1920, 1080), [1920, 1080]);
  assert.deepEqual(legacyColorPassTargetSize(3840, 2160, 8192, 3840, 2160), [2048, 1152]);
  assert.deepEqual(legacyColorPassTargetSize(640, 360, 8192, 1280, 720), [640, 360]);
  assert.deepEqual(legacyColorPassTargetSize(640, 360, 1024, 1280, 720), [640, 360]);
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


test("resize and frame submission cannot execute a loading or disposed scene graph", () => {
  for (const state of [{ disposed: false, loadReady: false }, { disposed: true, loadReady: true }]) {
    let checked = false;
    const runtime = { ...state, hasUsableContext: () => { checked = true; throw new Error("partial graph was executed"); } };
    SceneRuntime.prototype.render.call(runtime as unknown as SceneRuntime, true);
    assert.equal(checked, false);
  }
});

test("exact video seeks invalidate every UV clone before capture on Windows and Mac", async () => {
  for (const mac of [true, false]) {
    const video = new THREE.VideoTexture({} as HTMLVideoElement), clone = video.clone();
    const calls: string[] = [], versions = [video.version, clone.version];
    const runtime = { macMediaCompatibility: mac, textures: new Set([video, clone]),
      videoSurfaces: new Map([["video", { seek: async () => { calls.push("seek"); } }]]),
      renderAtTime: () => { calls.push("render"); assert.equal(video.version, versions[0]! + 1); assert.equal(clone.version, versions[1]! + 1); },
    };
    await SceneRuntime.prototype.renderAtTimeAsync.call(runtime as never, 1);
    assert.deepEqual(calls, ["seek", "render"]);
    video.dispose(); clone.dispose();
  }
});

test("Windows absolute captures use deterministic script ticks even for repeated draws", () => {
  const calls: unknown[][] = [];
  const runtime = { macMediaCompatibility: false, elapsedSeconds: 5, audioIntensity: 0,
    applyFrame: (...args: unknown[]) => calls.push(args), render: () => {},
  };
  SceneRuntime.prototype.renderAtTime.call(runtime as never, 5);
  SceneRuntime.prototype.renderAtTime.call(runtime as never, 5);
  assert.deepEqual(calls, [[0, true], [0, true]]);
});
