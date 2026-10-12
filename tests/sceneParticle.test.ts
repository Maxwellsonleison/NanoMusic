import assert from "node:assert/strict";
import test from "node:test";
import { Matrix4, Vector3 } from "three";

import { particleSizeChangeMultiplier, particleRandomSize, particleOrientationBasis, integrateParticleAngularVelocity, particleAlphaChangeMultiplier, particleAlphaFadeMultiplier, particleColorChangeMultiplier, particleEventFollowDelta, particleMapSequenceAroundControlPoint, particleMapSequenceBetweenControlPoints, particleRandomTrace, particleSpriteFrame, particleTurbulentBirthVelocity, particleSeedForId, particleTurbulenceVelocityDelta, particleVortexVelocityDelta, sampleSphereRandomOffset } from "../src/lib/scene/sceneRuntime.ts";
import { GRAPH_BACKEND_PASS_KINDS } from "../src/lib/scene/sceneGraphBackend.ts";

test("particle sequence completes one cycle per lifetime regardless of TEX fps", () => {
  const sequence = { frameCount: 30, columns: 6, rows: 5, fps: 60, mode: "sequence" as const };
  assert.equal(particleSpriteFrame(sequence, 0, 10, 1, 17), 0);
  assert.equal(particleSpriteFrame(sequence, 2.5, 10, 1, 17), 7.5);
  assert.equal(particleSpriteFrame({ ...sequence, fps: 1 }, 2.5, 10, 1, 17), 7.5);
  assert.equal(particleSpriteFrame(sequence, 5, 10, 2, 17), 0);
  assert.equal(particleSpriteFrame(sequence, 2.5, 10, 0, 17), 0);
});

test("random particle sheets keep their birth frame when aging or replaying", () => {
  const sequence = { frameCount: 30, columns: 6, rows: 5, fps: 60, mode: "random-frame" as const };
  assert.equal(particleSpriteFrame(sequence, 0, 10, 1, 17), 17);
  assert.equal(particleSpriteFrame(sequence, 9, 10, 100, 17), 17);
});

test("particle systems use a stable per-node random trace after reset", () => {
  assert.equal(particleSeedForId("rain-42"), particleSeedForId("rain-42"));
  assert.notEqual(particleSeedForId("rain-42"), particleSeedForId("rain-43"));
  assert.deepEqual(particleRandomTrace("rain-42", 6), particleRandomTrace("rain-42", 6));
  assert.notDeepEqual(particleRandomTrace("rain-42", 6), particleRandomTrace("rain-43", 6));
});

test("event-follow children inherit the selected parent particle displacement", () => {
  assert.deepEqual(particleEventFollowDelta([20, -15, 3], [8, -10, 1]), [12, -5, 2]);
  assert.deepEqual(particleEventFollowDelta([Number.NaN, 4, 5], [1, Number.POSITIVE_INFINITY, 2]), [0, 0, 3]);
});

test("map-sequence initializer distributes births around a control point and rotates its speed", () => {
  const mapped = particleMapSequenceAroundControlPoint(
    [1, 0, 0],
    [1, 2, 3],
    [0, 0, 0],
    1,
    {
      controlPoint: 0,
      count: 4,
      bounds: [0, 1],
      axis: [0, 0, 1],
      speed: [[0, 100, 0], [0, 100, 0]],
    },
    () => 0.5,
  );
  assert.ok(Math.abs(mapped.position[0] - 1) < 1e-9);
  assert.ok(Math.abs(mapped.position[1]) < 1e-9);
  assert.ok(Math.abs(mapped.position[2]) < 1e-9);
  assert.ok(Math.abs(mapped.velocity[0] - 101) < 1e-9);
  assert.ok(Math.abs(mapped.velocity[1] - 2) < 1e-9);
  assert.ok(Math.abs(mapped.velocity[2] - 3) < 1e-9);
});

test("map-sequence initializer distributes births between control points with mirror limits", () => {
  const config = { controlPointStart: 0, controlPointEnd: 1, count: 3, limitBehavior: "mirror" as const };
  assert.deepEqual(particleMapSequenceBetweenControlPoints([2, 3, 4], [0, 0, 0], [0, 10, 0], 0, config), [2, 0, 4]);
  assert.deepEqual(particleMapSequenceBetweenControlPoints([2, 3, 4], [0, 0, 0], [0, 10, 0], 1, config), [2, 5, 4]);
  assert.deepEqual(particleMapSequenceBetweenControlPoints([2, 3, 4], [0, 0, 0], [0, 10, 0], 2, config), [2, 10, 4]);
  assert.deepEqual(particleMapSequenceBetweenControlPoints([2, 3, 4], [0, 0, 0], [0, 10, 0], 3, config), [2, 5, 4]);
});

test("vortex adds bounded tangential velocity around its control point", () => {
  const vortex = {
    controlPoint: 0, flags: 0, axis: [0, 0, 1] as [number, number, number], offset: [0, 0, 0] as [number, number, number],
    distanceInner: 500, distanceOuter: 650, speedInner: 100, speedOuter: 0, centerForce: 1,
    ringRadius: 300, ringWidth: 50, ringPullDistance: 50, ringPullForce: 10,
  };
  const delta = particleVortexVelocityDelta([10, 0, 0], [0, 0, 0], vortex, 0.1);
  assert.ok(Math.abs(delta[0]) < 1e-9);
  assert.ok(Math.abs(delta[1] + 10) < 1e-9);
  assert.ok(Math.abs(delta[2]) < 1e-9);
  assert.deepEqual(particleVortexVelocityDelta([10, 0, 0], [0, 0, 0], vortex, 0.1, 0), [0, 0, 0]);
});

test("sphere random emits a bounded three-dimensional ellipsoid instead of an XY ring", () => {
  const randomValues = [0.5, 0.75, 0.25];
  let index = 0;
  const offset = sampleSphereRandomOffset([0, 100], [2, 0.5, 3], () => randomValues[index++]!);
  assert.ok(Math.abs(offset[0]) <= 200);
  assert.ok(Math.abs(offset[1]) <= 50);
  assert.ok(Math.abs(offset[2]) <= 300);
  assert.notEqual(offset[2], 0);
  assert.deepEqual(sampleSphereRandomOffset([0, 100], [2, 0.5, 3], (() => {
    let replayIndex = 0;
    return () => randomValues[replayIndex++]!;
  })()), offset);
});

test("particle angular movement is opt-in and remains damped", () => {
  assert.equal(integrateParticleAngularVelocity(3, 0, 0, 0), 3);
  assert.ok(integrateParticleAngularVelocity(3, 0, 2, 1) < 2);
  assert.equal(particleAlphaChangeMultiplier(-1, 2), 0);
  assert.equal(particleAlphaChangeMultiplier(0.5, 2), 2);
});

test("evaluates WPE alpha curves against normalized particle lifetime", () => {
  const change = { startTime: 0, endTime: 0.8, startValue: 1, endValue: 0 };
  assert.equal(particleAlphaChangeMultiplier(change, 0, 10), 1);
  assert.equal(particleAlphaChangeMultiplier(change, 4, 10), 0.5);
  assert.equal(particleAlphaChangeMultiplier(change, 8, 10), 0);
  assert.equal(particleAlphaFadeMultiplier(0.2, 0.8, 1, 10), 0.5);
  assert.equal(particleAlphaFadeMultiplier(0.2, 0.8, 5, 10), 1);
  assert.ok(Math.abs(particleAlphaFadeMultiplier(0.2, 0.8, 9, 10) - 0.5) < 1e-12);
});

test("evaluates WPE colorchange as a normalized multiplier of the initializer color", () => {
  const change = {
    startTime: 0.2,
    endTime: 0.8,
    startValue: [1, 0.5, 0.25] as [number, number, number],
    endValue: [0.25, 0.75, 1] as [number, number, number],
  };
  assert.deepEqual(particleColorChangeMultiplier(change, 0, 10), [1, 0.5, 0.25]);
  for (const value of particleColorChangeMultiplier(change, 5, 10)) assert.ok(Math.abs(value - 0.625) < 1e-12);
  assert.deepEqual(particleColorChangeMultiplier(change, 10, 10), [0.25, 0.75, 1]);
});

test("operator turbulence is deterministic, masked, and bounded", () => {
  const first = particleTurbulenceVelocityDelta(1, 50, 0.2, 0.005, 5, [1, 0, 0], 0, 1 / 60);
  assert.equal(first, particleTurbulenceVelocityDelta(1, 50, 0.2, 0.005, 5, [1, 0, 0], 0, 1 / 60));
  assert.equal(particleTurbulenceVelocityDelta(1, 50, 0.2, 0.005, 5, [1, 0, 0], 1, 1 / 60), 0);
  assert.ok(Math.abs(first) < 4);
});

test("verified generic-particle passes are graph-owned composition passes", () => {
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("particle-sprite"), true);
  assert.equal(GRAPH_BACKEND_PASS_KINDS.has("particle-refract"), true);
});

test("turbulent initializer contributes a birth velocity along its declared forward direction", () => {
  const config = { speed: [100, 100] as [number, number], scale: 0, offset: 0, forward: [1, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
  assert.deepEqual(particleTurbulentBirthVelocity(config, 100, 5), [100, 0, 0]);
  assert.deepEqual(particleTurbulentBirthVelocity(config, 0, 5), [0, 0, 0]);
  const velocity = particleTurbulentBirthVelocity({ ...config, scale: 1 }, 100, 1);
  assert.ok(Math.abs(Math.hypot(...velocity) - 100) < 1e-9);
});

test("size exponent biases the distribution without changing authored limits", () => {
  assert.equal(particleRandomSize([10, 100], 2, 0), 10);
  assert.equal(particleRandomSize([10, 100], 2, 1), 100);
  assert.equal(particleRandomSize([10, 100], 2, 0.5), 32.5);
  assert.equal(particleRandomSize([10, 100], 1, 0.5), 55);
});

test("upright rain splashes occupy the authored horizontal plane", () => {
  const basis = particleOrientationBasis({ mode: "upright", axis: [0, 0, 1], worldSpace: true });
  assert.deepEqual(basis.right, [1, 0, 0]);
  assert.deepEqual(basis.up, [0, 0, 1]);
  const inverse = new Matrix4().makeRotationZ(Math.PI / 2).invert();
  const world = particleOrientationBasis({ mode: "upright", axis: [0, 1, 0], worldSpace: true }, inverse);
  const local = particleOrientationBasis({ mode: "upright", axis: [0, 1, 0], worldSpace: false }, inverse);
  assert.ok(new Vector3(...world.up).distanceTo(new Vector3(1, 0, 0)) < 1e-9);
  assert.deepEqual(local.up, [0, 1, 0]);
});

test("turbulence speed sets force amplitude while signed timescale and position vary the field", () => {
  const force = (speed: number, timeScale = 0.2, x = 11) => particleTurbulenceVelocityDelta(1, speed, 0.13, 0.02, timeScale, [1, 1, 1], 0, 0.1, [x, 7, 5]);
  assert.ok(Math.abs(force(20) - force(10) * 2) < 1e-9);
  assert.notEqual(force(10), force(10, -0.2));
  assert.notEqual(force(10), force(10, 0.2, 41));
  const config = { speed: [100, 100] as [number, number], scale: 0, offset: Math.PI, forward: [0, 1, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
  const falling = particleTurbulentBirthVelocity(config, 100, 0);
  assert.ok(Math.abs(falling[0]) < 1e-9 && Math.abs(falling[1] + 100) < 1e-9);
});


test("two size windows grow petals after birth and shrink them before death", () => {
  const curves = [
    { startTime: 0, endTime: 0.05, startValue: 0, endValue: 1 },
    { startTime: 0.2, endTime: 1, startValue: 1, endValue: 0 },
  ];
  assert.equal(particleSizeChangeMultiplier(curves, 0, 10), 0);
  assert.equal(particleSizeChangeMultiplier(curves, 0.25, 10), 0.5);
  assert.equal(particleSizeChangeMultiplier(curves, 2, 10), 1);
  assert.equal(particleSizeChangeMultiplier(curves, 6, 10), 0.5);
  assert.equal(particleSizeChangeMultiplier(curves, 10, 10), 0);
});
