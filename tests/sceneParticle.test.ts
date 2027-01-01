import assert from "node:assert/strict";
import test from "node:test";
import { Group, Matrix4, Vector3 } from "three";

import { particleSizeChangeMultiplier, particleRandomScalar, particleOrientationBasis, integrateParticleAngularVelocity, particleAlphaChangeMultiplier, particleAlphaFadeMultiplier, particleColorChangeMultiplier, particleEventFollowDelta, particleMapSequenceAroundControlPoint, particleMapSequenceBetweenControlPoints, particleRandomTrace, particleSpriteFrame, particleTurbulentBirthVelocity, particleSeedForId, particleTurbulenceVelocityDelta, particleVortexVelocityDelta, sampleSphereRandomOffset } from "../src/lib/scene/sceneRuntime.ts";
import { particleBoxDistance, particleCurlNoise, particleTurbulenceVelocityVector } from "../src/lib/scene/sceneRuntime.ts";
import { SceneRuntime } from "../src/lib/scene/sceneRuntime.ts";
import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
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
  assert.ok(Math.abs(integrateParticleAngularVelocity(3, 0, 2, .25) - 3 * Math.SQRT1_2) < 1e-10);
  let velocity = 3;
  for (let i = 0; i < 60; i++) velocity = integrateParticleAngularVelocity(velocity, 0, 1, 1 / 60);
  assert.ok(Math.abs(velocity - 1.5) < 1e-8);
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

test("overlapping AlphaFade ramps retain native peaks before opacity modulation", () => {
  // WE 2.9.74, white sprites at 1/8 opacity on black. Two workshop timings.
  for (const [fadeIn, fadeOut, ...samples] of [
    [0.6, 0.1, 61, 55, 25, 24, 22, 28],
    [0.5, 0.01, 56, 24, 24, 24, 27, 30],
  ]) {
    for (const [i, level] of samples.entries()) {
      const gain = particleAlphaFadeMultiplier(fadeIn, fadeOut, 21 + 5 * i, 100);
      assert.ok(Math.abs(Math.round(gain * 255 / 8) - level) <= 1);
    }
  }
  assert.equal(particleAlphaFadeMultiplier(1, 0, 0, 4), 0);
  assert.equal(particleAlphaFadeMultiplier(1, 0, 4, 4), 0);
  assert.equal(particleAlphaFadeMultiplier(0.5, 0.5, 2, 4), 1);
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

test("scalar exponents preserve authored endpoints and range direction", () => {
  assert.equal(particleRandomScalar([10, 100], 2, 0), 10);
  assert.equal(particleRandomScalar([10, 100], 2, 1), 100);
  assert.equal(particleRandomScalar([10, 100], 2, 0.5), 32.5);
  assert.equal(particleRandomScalar([10, 100], 1, 0.5), 55);
  assert.equal(particleRandomScalar([1, 0], 2, 0.5), 0.75);
  assert.equal(particleRandomScalar([0, 1], 0, 0.25), 1);
  assert.equal(particleRandomScalar([0, 1], 0.5, 0.25), 0.5);
  assert.equal(particleRandomScalar([0, 1], 100, 0.99), 0.99 ** 100);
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

// Exercise the actual CPU simulation and Three attributes without needing a
// WebGL context. No alternate lifecycle implementation is used by this test.
function particleSimulation(
  preset: Record<string, unknown>, instanceoverride: Record<string, unknown> = {},
  userProperties: Parameters<typeof parseSceneIr>[3] = {},
) {
  const ir = parseSceneIr({ objects: [{ id: "probe", particle: "particles/probe.json", instanceoverride }] }, undefined, {
    "particles/probe.json": {
      emitter: [{ name: "boxrandom", rate: 2, min: "0 0 0", max: "0 0 0" }],
      initializer: [{ name: "lifetimerandom", min: 0.4, max: 0.4 }],
      renderer: [{ name: "sprite" }], operator: [{ name: "movement" }], maxcount: 30,
      ...preset,
    },
  }, userProperties);
  const source = ir.nodes[0];
  assert.equal(source.kind, "particle");
  const runtime = Object.create(SceneRuntime.prototype);
  Object.assign(runtime, {
    renderer: { getPixelRatio: () => 1 }, height: 180, designSize: [320, 180],
    userPropertyValues: {}, elapsedSeconds: 0, particleNodes: new Map(),
    particleEventSpawnChildren: new Map(), particleEventDeathChildren: new Map(), textures: new Set(),
  });
  const node = runtime.createParticleNode(source);
  runtime.particleNodes.set(source.id, node);
  runtime.resetParticleNode(node);
  const advance = (seconds: number) => {
    for (let frame = 0; frame < Math.round(seconds * 60); frame++) {
      runtime.elapsedSeconds += 1 / 60;
      runtime.updateParticles(1 / 60);
    }
  };
  return { runtime, node, advance };
}

test("a world emitter transforms its control point at birth but not the sprite's own offset", () => {
  for (const flags of [0, 1]) {
    const { node, advance } = particleSimulation({
      flags, controlpoint: [{ id: 0, offset: "15 0 0" }],
      emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1, origin: "20 0 0", distancemax: "0 0 0" }],
    });
    const parent = new Group();
    parent.position.set(140, 360, 0);
    parent.rotation.z = Math.PI / 2;
    parent.scale.set(2, 1, 1);
    node.points.position.set(0, 0, 0);
    parent.add(node.points);
    advance(1 / 60);
    const center = () => {
      const p = new Vector3().fromArray(node.positions);
      return flags ? p : node.points.localToWorld(p);
    };
    assert.ok(center().distanceTo(flags ? new Vector3(160, 390, 0) : new Vector3(140, 430, 0)) < 0.001);
    parent.position.x += 70;
    advance(1 / 60);
    assert.equal(Math.round(center().x), flags ? 160 : 210);
  }
});

test("box emission excludes the inner interval on each axis and keeps flattened axes fixed", () => {
  assert.deepEqual([-40, -20, 20, 40].map(x => particleBoxDistance(x, 10, 40)), [-40, -25, 25, 40]);
  const { node, advance } = particleSimulation({
    emitter: [{ name: "boxrandom", rate: 0, instantaneous: 30, directions: "1 0 1",
      distancemin: "40 30 0", distancemax: "40 30 0", min: "99 99 99", max: "99 99 99" }],
  });
  advance(1 / 60);
  const xs = new Set<number>();
  for (let i = 0; i < node.activeCount; i++) {
    xs.add(node.positions[i * 3]);
    assert.equal(Math.abs(node.positions[i * 3 + 1]), 0);
    assert.equal(Math.abs(node.positions[i * 3 + 2]), 0);
  }
  assert.deepEqual(xs, new Set([-40, 40]));
});

test("display particle tint distinguishes absent, white and green birth color initializers", () => {
  for (const color of [undefined, "255 255 255", "0 255 0"]) {
    const { node, advance } = particleSimulation({
      emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1 }],
      initializer: color ? [{ name: "colorrandom", min: color, max: color }] : [],
    }, { colorn: "0.447059 0.086275 0.086275" });
    node.points.material.userData.particleDisplayBlend = 2;
    advance(1 / 60);
    assert.deepEqual(Array.from(node.baseColors.slice(0, 3), (v: number) => Math.round(v * 255)),
      color ? [51, 2, 2] : [114, 22, 22]);
  }
});

test("particle overrides use slider values before allocation and native sprite sizing", () => {
  const { node } = particleSimulation({ flags: 4 }, {
    count: { user: "snow", value: 0.3 }, size: { value: 2 }, lifetime: 0.5, speed: 0,
  });
  const { count, size, lifetime, speed } = node.source.instanceOverride;
  assert.deepEqual([count, size, lifetime, speed], [0.3, 2, 0.5, 0]);
  assert.equal(node.points.material.uniforms.uParticleQuadScale.value, 0.5);
  const snow = particleSimulation({}, { count: { user: "density", value: 1 } },
    { density: { type: "slider", value: 0.3 } });
  assert.equal(snow.node.source.instanceOverride.count, 0.3);
});

test("authored alpha and lifetime exponents bias the same birth samples independently", () => {
  const burst = (alpha: number | undefined, lifetime: number | undefined) => {
    const { node, advance } = particleSimulation({
      emitter: [{ name: "boxrandom", rate: 0, instantaneous: 8 }],
      initializer: [
        { name: "lifetimerandom", min: 2, max: 4, exponent: lifetime },
        { name: "alpharandom", min: 0.1, max: 0.2, exponent: alpha },
      ],
    });
    advance(0.1);
    assert.equal(node.activeCount, 8);
    return node;
  };
  const uniform = burst(undefined, undefined);
  const biased = burst(2, 4);
  for (let i = 0; i < uniform.activeCount; i++) {
    const alphaUnit = (uniform.baseAlphas[i] - 0.1) / 0.1;
    const lifeUnit = (uniform.lifetimes[i] - 2) / 2;
    assert.ok(Math.abs(biased.baseAlphas[i] - (0.1 + 0.1 * alphaUnit ** 2)) < 1e-6);
    assert.ok(Math.abs(biased.lifetimes[i] - (2 + 2 * lifeUnit ** 4)) < 1e-6);
  }
});

test("particle opacity follows linked settings for living sprites without multiplying twice", () => {
  const { runtime, node, advance } = particleSimulation({
    emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1 }],
    initializer: [{ name: "lifetimerandom", min: 10, max: 10 }],
    operator: [{ name: "movement" }],
  }, { alpha: { user: "lightOpacity", value: 0.16 } });
  assert.equal(node.source.instanceOverride.alpha, 0.16);
  advance(0.1);
  const alphas = node.points.geometry.getAttribute("particleAlpha");
  assert.ok(Math.abs(alphas.array[0] - node.baseAlphas[0] * 0.16) < 1e-6);
  runtime.userPropertyValues = { lightOpacity: 0.4 };
  advance(0.1);
  assert.ok(Math.abs(alphas.array[0] - node.baseAlphas[0] * 0.4) < 1e-6);
});

test("a low-rate emitter stays at rate times lifetime instead of accumulating immortal respawns", () => {
  const { node, advance } = particleSimulation({});
  for (let second = 0; second < 20; second++) {
    advance(1);
    assert.ok(node.activeCount <= 1, `second ${second}: ${node.activeCount}`);
    assert.equal(node.points.geometry.instanceCount, node.activeCount);
  }
});

test("an instantaneous burst dies once and a saturated emitter does not bank future births", () => {
  const burst = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 3 }] });
  burst.advance(0.1);
  assert.equal(burst.node.activeCount, 3);
  burst.advance(2);
  assert.equal(burst.node.activeCount, 0);
  assert.equal(burst.node.spawnSequence, 3);
  const saturated = particleSimulation({ maxcount: 2, emitter: [{ name: "boxrandom", rate: 120 }] });
  saturated.advance(2);
  assert.ok(saturated.node.spawnAccumulator < 1);
  saturated.node.source.instanceOverride.rate = 0;
  saturated.advance(2);
  assert.equal(saturated.node.activeCount, 0);
});

test("retiring a particle moves all GPU state and remaps EventFollow parent slots", () => {
  const { runtime, node } = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 3 }] });
  runtime.updateParticles(1 / 60);
  node.positions.set([1, 2, 3], 6);
  node.tilts.set([0.7, 0.8], 4);
  const colors = node.points.geometry.getAttribute("particleColor");
  colors.array.set([0.1, 0.2, 0.3], 6);
  const child = { source: { id: "child", parentId: "probe", spawnMode: "event-follow" },
    follow: { clocks: new Float64Array([.25, .5, .75]) },
    activeCount: 3, followParentIndices: new Int32Array([0, 1, 2]) };
  runtime.particleNodes.set("child", child);
  runtime.retireParticle(node, 0);
  assert.equal(node.activeCount, 2);
  assert.deepEqual([...child.followParentIndices], [-1, 1, 0]);
  assert.deepEqual([...child.follow.clocks], [.75, .5, -1]);
  for (const [actual, expected] of [[node.positions[0], 1], [node.tilts[0], 0.7], [colors.array[0], 0.1]]) {
    assert.ok(Math.abs(actual - expected) < 1e-6);
  }
  assert.equal(node.colorDirty && node.frameDirty && node.stretchDirty, true);
});

test("position waves accumulate masked displacement from birth and gate only on velocity", () => {
  const wave = { name: "oscillateposition", mask: "1 0 0", frequencymin: 0.75, frequencymax: 0.75,
    phasemin: 1, phasemax: 1, scalemin: 24, scalemax: 24 };
  const make = (onlywhenmoving: boolean) => particleSimulation({
    emitter: [{ name: "boxrandom", instantaneous: 1, rate: 0, min: "0 0 0", max: "0 0 0" }],
    initializer: [{ name: "lifetimerandom", min: 10, max: 10 }],
    operator: [{ name: "movement" }, { ...wave, onlywhenmoving }, { ...wave, mask: "-0.5 0 0", onlywhenmoving }],
  });
  const free = make(false);
  free.advance(2);
  assert.ok(Math.abs(free.node.positions[0] - 12 * (Math.sin(2.25) - Math.sin(0.75))) < 0.001);
  const gated = make(true);
  gated.advance(1);
  assert.equal(gated.node.positions[0], 0);
  gated.node.velocities[1] = 1;
  gated.advance(1);
  assert.ok(Math.abs(gated.node.positions[0] - 12 * (Math.sin(2.25) - Math.sin(1.5))) < 0.001);
});

test("per-particle oscillation peaks survive retirement and do not perturb unrelated initializers", () => {
  const make = (operator: unknown[]) => particleSimulation({
    emitter: [{ name: "boxrandom", instantaneous: 3, rate: 0 }],
    initializer: [{ name: "lifetimerandom", min: 8, max: 10 }, { name: "alpharandom", min: 0.3, max: 1 }],
    operator,
  });
  const alpha = { name: "oscillatealpha", scalemin: 0.2, scalemax: 0.95, frequencymin: 1, frequencymax: 1,
    phasemin: 0.25, phasemax: 0.25 };
  const motion = { name: "oscillateposition", scalemin: 20, scalemax: 20 };
  const single = make([alpha, motion]);
  const stacked = make([alpha, alpha, motion, motion]);
  single.advance(1);
  stacked.advance(1);
  const { node, runtime } = stacked;
  assert.deepEqual(node.baseAlphas, single.node.baseAlphas);
  assert.deepEqual(node.lifetimes, single.node.lifetimes);
  const peaks = node.alphaWaves.map((wave: { peak: Float32Array }) => wave.peak[2]);
  const displacement = node.waveOffsets.slice(6, 9);
  runtime.retireParticle(node, 0);
  assert.deepEqual(node.waveOffsets.slice(0, 3), displacement);
  stacked.advance(1);
  let expected = node.baseAlphas[0];
  for (const peak of peaks) expected *= 0.2 + (peak - 0.2) * (1 + Math.sin(2.25)) / 2;
  assert.ok(Math.abs(node.points.geometry.getAttribute("particleAlpha").array[0] - expected) < 1e-5);
});

test("stacked particle curves multiply the original alpha and color without frame feedback", () => {
  const fade = { name: "alphafade", fadeintime: 0.5, fadeouttime: 0.5 };
  const { node, advance } = particleSimulation({
    emitter: [{ name: "boxrandom", instantaneous: 1, rate: 0 }],
    initializer: [{ name: "lifetimerandom", min: 4, max: 4 },
      { name: "alpharandom", min: 0.5, max: 0.5 },
      { name: "colorrandom", min: "255 255 255", max: "255 255 255" }],
    operator: [fade, { name: "alphachange", startvalue: 0, endvalue: 1 }, fade, { name: "alphachange" },
      { name: "colorchange", startvalue: "10 1 0.5", endvalue: "10 1 0.5" }, { name: "colorchange" }],
  });
  for (const t of [0.25, 0.5, 0.75]) {
    advance(1);
    const alpha = node.points.geometry.getAttribute("particleAlpha").array[0];
    const rgb = node.points.geometry.getAttribute("particleColor").array;
    assert.ok(Math.abs(alpha - 0.5 * t * (1 - t) * (2 * Math.min(t, 1 - t)) ** 2) < 1e-5);
    for (const [channel, gain] of [10, 1, 0.5].entries()) {
      assert.ok(Math.abs(rgb[channel] - gain * (1 - t)) < 1e-4);
    }
  }
});

test("movement applies instance speed to gravity before damping, with independent angular drag", () => {
  for (const speed of [0, .5, 1, 1.5]) {
    const p = particleSimulation({
      emitter: [{ name: "boxrandom", instantaneous: 1, rate: 0 }],
      initializer: [{ name: "lifetimerandom", min: 5, max: 5 },
        { name: "velocityrandom", min: "12 0 0", max: "12 0 0" },
        { name: "angularvelocityrandom", min: "0 0 8", max: "0 0 8" }],
      operator: [{ name: "movement", gravity: "0 12 0", drag: 1 }, { name: "angularmovement", drag: 2 }],
    }, { speed });
    p.advance(1);
    assert.ok(Math.abs(p.node.velocities[0] - 6 * speed) < .001);
    assert.ok(Math.abs(p.node.velocities[1] - 12 * speed * .5 / (60 * (2 ** (1 / 60) - 1))) < .001);
    assert.ok(Math.abs(p.node.angularVelocities[0] - 2) < .001);
  }
});

test("force operators after movement affect the next step and ignore attractor origin", () => {
  const movement = { name: "movement" };
  const attract = { name: "controlpointattract", controlpoint: 1, origin: "-500 0 0", scale: 90, threshold: 200 };
  const vortex = { name: "vortex", offset: "100 0 0", distanceinner: 0, distanceouter: 200, speedinner: 90, speedouter: 0 };
  for (const before of [true, false]) {
    const p = particleSimulation({
      emitter: [{ name: "boxrandom", instantaneous: 1, rate: 0, min: "0 0 0", max: "0 0 0" }],
      controlpoint: [{ id: 0 }, { id: 1, offset: "100 0 0" }],
      operator: before ? [attract, vortex, movement] : [movement, attract, vortex],
    });
    p.advance(1 / 60);
    for (const axis of [0, 1]) {
      assert.ok(Math.abs(p.node.velocities[axis] - .5) < 1e-5);
      assert.ok(Math.abs(p.node.positions[axis] - (before ? .5 / 60 : 0)) < 1e-5);
    }
    assert.deepEqual(p.node.source.preset.capability.approximatedOperators, []);
  }
});

test("velocity initializers remain stationary without Movement but still age and die", () => {
  const initializer = [{ name: "lifetimerandom", min: 1, max: 1 },
    { name: "velocityrandom", min: "100 0 0", max: "100 0 0" }];
  const still = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1, min: "0 0 0", max: "0 0 0" }], initializer, operator: [] });
  still.advance(0.5);
  assert.equal(still.node.positions[0], 0);
  assert.ok(still.node.ages[0] > 0);
  const moving = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1, min: "0 0 0", max: "0 0 0" }], initializer });
  moving.advance(0.5);
  assert.ok(moving.node.positions[0] > 49);
  still.advance(1);
  assert.equal(still.node.activeCount, 0);
});

test("EventFollow births are capped independently and reset with the parent", () => {
  const parent = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 2 }] });
  const child = particleSimulation({ emitter: [{ name: "boxrandom", rate: 20, instantaneous: 2 }] }).node;
  Object.assign(child.source, { id: "child", parentId: "probe", spawnMode: "event-follow" });
  child.follow = { clocks: new Float64Array(30), counts: new Uint32Array(30), limit: 3 };
  parent.runtime.particleNodes.set("child", child);
  for (let replay = 0; replay < 2; replay++) {
    parent.runtime.resetParticleNode(parent.node);
    parent.runtime.resetParticleNode(child);
    parent.runtime.updateParticles(0);
    assert.equal(child.activeCount, 4);
    assert.deepEqual([...child.followParentIndices.slice(0, 4)], [0, 0, 1, 1]);
    parent.advance(.2);
    assert.equal(child.activeCount, 6);
    assert.deepEqual([...child.followParentIndices.slice(4, 6)], [0, 1]);
  }
});

test("EventDeath creates one finite child burst instead of an autonomous repeating source", () => {
  const parent = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1 }],
    initializer: [{ name: "lifetimerandom", min: 0.2, max: 0.2 }] });
  const child = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 3 }],
    initializer: [{ name: "lifetimerandom", min: 0.3, max: 0.3 }] }).node;
  child.source.id = "child";
  child.source.parentId = "probe";
  child.source.spawnMode = "event-death";
  parent.runtime.particleNodes.set("child", child);
  parent.runtime.rebuildParticleEventSpawnChildren();
  parent.advance(0.3);
  assert.equal(parent.node.activeCount, 0);
  assert.equal(child.activeCount, 3);
  parent.advance(2);
  assert.equal(child.activeCount, 0);
  assert.equal(child.spawnSequence, 3);
});


test("coherent curl potential has negligible divergence and respects force speed/masks", () => {
  const point = [0.27, 0.63, 0.41], h = 0.01;
  let divergence = 0;
  for (let axis = 0; axis < 3; axis++) {
    const a = [...point], b = [...point]; a[axis] += h; b[axis] -= h;
    divergence += (particleCurlNoise(a[0], a[1], a[2])[axis] - particleCurlNoise(b[0], b[1], b[2])[axis]) / (2 * h);
  }
  assert.ok(Math.abs(divergence) < 1e-8);
  const force = particleTurbulenceVelocityVector(2, 100, 0.2, 0.005, 1, [1, 1, 1], 0.1, [5, 2, 3]);
  assert.ok(Math.abs(Math.hypot(...force) - 10) < 1e-8);
  const masked = particleTurbulenceVelocityVector(2, 100, 0.2, 0.005, 1, [1, 0, -1], 0.1, [5, 2, 3]);
  assert.equal(masked[1], 0); assert.equal(masked[2], -force[2]);
});

test("turbulence uses the scene clock for different particle ages and respects speed override", () => {
  const setup = (speed: number) => {
    const result = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 2, min: "0 0 0", max: "0 0 0" }],
      initializer: [{ name: "lifetimerandom", min: 10, max: 10 }], operator: [{ name: "movement" },
        { name: "turbulence", scale: 0.005, speedmin: 100, speedmax: 100, phasemin: 0, phasemax: 0 }] });
    result.runtime.updateParticles(0);
    result.node.ages[0] = 0.1; result.node.ages[1] = 2;
    result.node.source.instanceOverride.speed = speed;
    result.runtime.elapsedSeconds = 4;
    result.runtime.updateParticles(0.01);
    return result.node;
  };
  const node = setup(1);
  assert.deepEqual([...node.velocities.slice(0, 3)], [...node.velocities.slice(3, 6)]);
  assert.ok(Math.hypot(...node.velocities.slice(0, 3)) > 0);
  assert.deepEqual([...setup(0).velocities.slice(0, 6)], [0, 0, 0, 0, 0, 0]);
});

test("Mac particle toggles seed a user-linked script value before graph visibility selection", () => {
  const scene={objects:[{id:"matrix",particle:"particles/matrix.json",visible:{user:"matrixOn",value:false,script:"export function update(value){return value;}"}}]};
  const presets={"particles/matrix.json":{emitter:[{name:"boxrandom",rate:1}],renderer:[{name:"sprite"}],maxcount:10}};
  const properties={matrixOn:{value:true,type:"bool"}} as never;
  const mac=parseSceneIr(scene,undefined,presets,properties,{desktopParticleBindings:true});
  const old=parseSceneIr(scene,undefined,presets,properties);
  assert.equal(mac.nodes[0].kind,"particle");
  if(mac.nodes[0].kind==="particle" && old.nodes[0].kind==="particle") {
    assert.equal(mac.nodes[0].visible.kind,"script");
    assert.equal('defaultValue' in mac.nodes[0].visible && mac.nodes[0].visible.defaultValue,true);
    assert.equal('defaultValue' in old.nodes[0].visible && old.nodes[0].visible.defaultValue,false);
  }
});
