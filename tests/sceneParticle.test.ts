import assert from "node:assert/strict";
import test from "node:test";
import { Matrix4, Vector3 } from "three";

import { particleSizeChangeMultiplier, particleRandomSize, particleOrientationBasis, integrateParticleAngularVelocity, particleAlphaChangeMultiplier, particleAlphaFadeMultiplier, particleColorChangeMultiplier, particleEventFollowDelta, particleMapSequenceAroundControlPoint, particleMapSequenceBetweenControlPoints, particleRandomTrace, particleSpriteFrame, particleTurbulentBirthVelocity, particleSeedForId, particleTurbulenceVelocityDelta, particleVortexVelocityDelta, sampleSphereRandomOffset } from "../src/lib/scene/sceneRuntime.ts";
import { particleCurlNoise, particleTurbulenceVelocityVector } from "../src/lib/scene/sceneRuntime.ts";
import { SceneParticleSimulation, createSceneParticle } from "../src/lib/scene/sceneParticleSimulation.ts";
import { createSceneFrameSnapshot } from "../src/lib/scene/sceneScriptCompatibility.ts";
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

// Exercise the production CPU owner without a renderer, DOM or GPU attributes.
function particleSimulation(preset: Record<string, unknown>, instanceoverride: Record<string, unknown> = {}) {
  const ir = parseSceneIr({ objects: [{ id: "probe", particle: "particles/probe.json", instanceoverride }] }, undefined, {
    "particles/probe.json": {
      emitter: [{ name: "boxrandom", rate: 2, min: "0 0 0", max: "0 0 0" }],
      initializer: [{ name: "lifetimerandom", min: 0.4, max: 0.4 }],
      renderer: [{ name: "sprite" }], operator: [{ name: "movement" }], maxcount: 30,
      ...preset,
    },
  });
  const source = ir.nodes[0];
  assert.equal(source.kind, "particle");
  const simulation = new SceneParticleSimulation();
  const node = createSceneParticle(source);
  simulation.reset(node);
  simulation.particleNodes.set(source.id, node);
  let elapsedSeconds = 0, userProperties: Record<string, unknown> = {};
  const step = (delta: number) => {
    simulation.setFrame(createSceneFrameSnapshot({ runtimeSeconds: elapsedSeconds, userProperties }), [0, 0, 0]);
    simulation.update(delta);
  };
  const setInputs = (input: { time?: number; properties?: Record<string, unknown> }) => {
    if (input.time !== undefined) elapsedSeconds = input.time;
    if (input.properties !== undefined) userProperties = input.properties;
  };
  const advance = (seconds: number) => {
    for (let frame = 0; frame < Math.round(seconds * 60); frame++) { elapsedSeconds += 1 / 60; step(1 / 60); }
  };
  return { simulation, node, advance, step, setInputs };

}

test("particle opacity follows linked settings for living sprites without multiplying twice", () => {
  const { setInputs, node, advance } = particleSimulation({
    emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1 }],
    initializer: [{ name: "lifetimerandom", min: 10, max: 10 }],
    operator: [{ name: "movement" }],
  }, { alpha: { user: "lightOpacity", value: 0.16 } });
  assert.equal(node.source.instanceOverride.alpha, 0.16);
  advance(0.1);
  const alphas = node.alphas;
  assert.ok(Math.abs(alphas[0] - node.baseAlphas[0] * 0.16) < 1e-6);
  setInputs({ properties: { lightOpacity: 0.4 } });
  advance(0.1);
  assert.ok(Math.abs(alphas[0] - node.baseAlphas[0] * 0.4) < 1e-6);
});

test("a low-rate emitter stays at rate times lifetime instead of accumulating immortal respawns", () => {
  const { node, advance } = particleSimulation({});
  for (let second = 0; second < 20; second++) {
    advance(1);
    assert.ok(node.activeCount <= 1, `second ${second}: ${node.activeCount}`);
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

test("retiring a particle moves all CPU output channels and remaps EventFollow parent slots", () => {
  const { simulation, step, node } = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 3 }] });
  step(1 / 60);
  node.positions.set([1, 2, 3], 6);
  node.tilts.set([0.7, 0.8], 4);
  const colors = node.colors;
  colors.set([0.1, 0.2, 0.3], 6);
  const child = { source: { id: "child", parentId: "probe", spawnMode: "event-follow" },
    activeCount: 3, followParentIndices: new Int32Array([0, 1, 2]) };
  simulation.particleNodes.set("child", child);
  simulation.retireParticle(node, 0);
  assert.equal(node.activeCount, 2);
  assert.deepEqual([...child.followParentIndices], [-1, 1, 0]);
  for (const [actual, expected] of [[node.positions[0], 1], [node.tilts[0], 0.7], [colors[0], 0.1]]) {
    assert.ok(Math.abs(actual - expected) < 1e-6);
  }
  assert.equal(node.colorDirty && node.frameDirty && node.stretchDirty, true);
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

test("EventDeath creates one finite child burst instead of an autonomous repeating source", () => {
  const parent = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1 }],
    initializer: [{ name: "lifetimerandom", min: 0.2, max: 0.2 }] });
  const child = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 3 }],
    initializer: [{ name: "lifetimerandom", min: 0.3, max: 0.3 }] }).node;
  child.source.id = "child";
  child.source.parentId = "probe";
  child.source.spawnMode = "event-death";
  parent.simulation.particleNodes.set("child", child);
  parent.simulation.rebuildEventChildren();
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
    result.step(0);
    result.node.ages[0] = 0.1; result.node.ages[1] = 2;
    result.node.source.instanceOverride.speed = speed;
    result.setInputs({ time: 4 });
    result.step(0.01);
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
  const mac=parseSceneIr(scene,undefined,presets,properties,{macSceneCompatibility:true});
  const old=parseSceneIr(scene,undefined,presets,properties);
  assert.equal(mac.nodes[0].kind,"particle");
  if(mac.nodes[0].kind==="particle" && old.nodes[0].kind==="particle") {
    assert.equal(mac.nodes[0].visible.kind,"script");
    assert.equal('defaultValue' in mac.nodes[0].visible && mac.nodes[0].visible.defaultValue,true);
    assert.equal('defaultValue' in old.nodes[0].visible && old.nodes[0].visible.defaultValue,false);
  }
});

test("CPU particle rewind restores births, PRNG and output without consulting ambient time or randomness", () => {
  const { simulation, node } = particleSimulation({ emitter: [{ name: "boxrandom", rate: 25, min: "-2 -3 -4", max: "2 3 4" }],
    initializer: [{ name: "lifetimerandom", min: 0.5, max: 1.5 }, { name: "velocityrandom", min: "-5 0 1", max: "5 8 2" }] });
  const previousRandom = Math.random, previousNow = Date.now;
  Math.random = () => { throw Error("ambient random"); }; Date.now = () => { throw Error("ambient clock"); };
  const capture = () => ({ births: node.spawnSequence, random: node.randomState, active: node.activeCount,
    positions: [...node.positions.slice(0, node.activeCount * 3)], ages: [...node.ages.slice(0, node.activeCount)],
    colors: [...node.colors.slice(0, node.activeCount * 3)], alpha: [...node.alphas.slice(0, node.activeCount)] });
  try {
    simulation.setFrame(createSceneFrameSnapshot({ runtimeSeconds: 3 }), [0, 0, 0]);
    simulation.advance(3); const expected = capture();
    assert.ok(expected.births > expected.active && expected.active > 0);
    simulation.resetClock(); simulation.reset(node); simulation.advance(3);
    assert.deepEqual(capture(), expected);
    const retained = node.positions.slice(); simulation.advance(1);
    assert.notDeepEqual(node.positions, retained);
  } finally { Math.random = previousRandom; Date.now = previousNow; }
});

test("particle render adapter copies CPU channels and does not return GPU backing arrays to simulation", () => {
  const { node: cpu } = particleSimulation({ emitter: [{ name: "boxrandom", rate: 0, instantaneous: 1 }] });
  const runtime = Object.create(SceneRuntime.prototype);
  const simulation = new SceneParticleSimulation();
  Object.assign(runtime, { renderer: { getPixelRatio: () => 1 }, height: 180, designSize: [320, 180],
    userPropertyValues: {}, elapsedSeconds: 0, textures: new Set(), particleSimulation: simulation,
    frameSnapshot: createSceneFrameSnapshot({}), pointerActive: false, camera: { left: 0, right: 320, top: 180, bottom: 0 } });
  const adapter = runtime.createParticleNode(cpu.source);
  const state = adapter.state;
  simulation.update(1 / 60); runtime.uploadParticleState(adapter);
  assert.equal(adapter.points.geometry.instanceCount, state.activeCount);
  const uploaded = adapter.points.geometry.getAttribute("particlePosition").array;
  assert.notEqual(uploaded.buffer, state.positions.buffer);
  assert.deepEqual(uploaded, state.positions);
  const value = state.positions[0]; uploaded[0] = 1234;
  assert.equal(state.positions[0], value);
  state.positions[0] = 42; state.dirty = true; runtime.uploadParticleState(adapter);
  assert.equal(uploaded[0], 42);
  adapter.points.geometry.dispose(); adapter.points.material.dispose();
  simulation.clear(); assert.equal(simulation.particleNodes.size, 0);
});
