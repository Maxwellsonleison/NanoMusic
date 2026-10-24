// Stateful CPU simulation. Inputs are one owned scene frame and numeric world
// transforms. Outputs are CPU arrays; no render objects or upload callbacks.
import { Matrix4, Vector3, MathUtils } from "three";
import { ImprovedNoise } from "three/examples/jsm/math/ImprovedNoise.js";
import { evaluateProperty, evaluateSceneParticleEnvironment, type ParticleNodeIR, type ParticlePresetIR, type SceneParticleEnvironmentIR } from "./sceneIr.ts";
import { createSceneFrameSnapshot, type SceneFrameSnapshot } from "./sceneScriptCompatibility.ts";
import type { SceneAudioFrame } from "./sceneAudioBridge.ts";
import { appendParticleTrail, PARTICLE_TRAIL_SEGMENTS, writeParticleTrailRow, type ParticleTrailSample } from "./sceneParticleTrail.ts";

export type SceneParticleState = {
  trail?: { samples: ParticleTrailSample[][]; pixels: Float32Array<ArrayBuffer> };
  source: ParticleNodeIR;
  visible: boolean;
  worldMatrix: Matrix4;
  colors: Float32Array<ArrayBuffer>;
  sizes: Float32Array<ArrayBuffer>;
  alphas: Float32Array<ArrayBuffer>;
  dirty: boolean;
  brightness: number;
  positions: Float32Array<ArrayBuffer>;
  basePositions: Float32Array<ArrayBuffer>;
  velocities: Float32Array<ArrayBuffer>;
  baseColors: Float32Array<ArrayBuffer>;
  ages: Float32Array<ArrayBuffer>;
  lifetimes: Float32Array<ArrayBuffer>;
  phases: Float32Array<ArrayBuffer>;
  frequencies: Float32Array<ArrayBuffer>;
  oscillationScales: Float32Array<ArrayBuffer>;
  turbulenceSpeeds: Float32Array<ArrayBuffer>;
  operatorTurbulenceSpeeds: Float32Array<ArrayBuffer>;
  operatorTurbulencePhases: Float32Array<ArrayBuffer>;
  baseSizes: Float32Array<ArrayBuffer>;
  rotations: Float32Array<ArrayBuffer>;
  tilts: Float32Array<ArrayBuffer>;
  tiltVelocities: Float32Array<ArrayBuffer>;
  angularVelocities: Float32Array<ArrayBuffer>;
  alphaFrequencies: Float32Array<ArrayBuffer>;
  alphaPhases: Float32Array<ArrayBuffer>;
  baseAlphas: Float32Array<ArrayBuffer>;
  sizeFrequencies: Float32Array<ArrayBuffer>;
  sizePhases: Float32Array<ArrayBuffer>;
  frameSeeds: Float32Array<ArrayBuffer>;
  frames: Float32Array<ArrayBuffer>;
  stretches: Float32Array<ArrayBuffer>;
  /** Event-follow is instanced per parent particle in Wallpaper Engine.  The
   * aggregate GPU mesh keeps that association explicitly so every live child
   * particle inherits its selected parent's displacement after birth. */
  followParentIndices: Int32Array<ArrayBuffer>;
  followParentPositions: Float32Array<ArrayBuffer>;
  activeCount: number;
  spawnAccumulator: number;
  /** Monotonic birth sequence used by spawn initializers. Unlike the live
   * array index, this continues when a dead slot is recycled. */
  spawnSequence: number;
  initialBurstPending: boolean;
  colorDirty: boolean;
  frameDirty: boolean;
  stretchDirty: boolean;
  /** Per-system deterministic PRNG state. Acceptance seeks reproduce the
   * exact same particle field after reset, not a merely similar random one. */
  randomState: number;
};

export function createSceneParticle(source: ParticleNodeIR): SceneParticleState {
  const count = source.preset.maxCount;
  const positions = new Float32Array(count * 3);
  const basePositions = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const baseColors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const alphas = new Float32Array(count);
  const ages = new Float32Array(count);
  const lifetimes = new Float32Array(count);
  const phases = new Float32Array(count);
  const frequencies = new Float32Array(count);
  const oscillationScales = new Float32Array(count);
  const turbulenceSpeeds = new Float32Array(count);
  const operatorTurbulenceSpeeds = new Float32Array(count);
  const operatorTurbulencePhases = new Float32Array(count);
  const baseSizes = new Float32Array(count);
  const rotations = new Float32Array(count);
  const tilts = new Float32Array(count * 2);
  const tiltVelocities = new Float32Array(count * 2);
  const angularVelocities = new Float32Array(count);
  const alphaFrequencies = new Float32Array(count);
  const alphaPhases = new Float32Array(count);
  const baseAlphas = new Float32Array(count);
  const sizeFrequencies = new Float32Array(count);
  const sizePhases = new Float32Array(count);
  const frameSeeds = new Float32Array(count);
  const frames = new Float32Array(count);
  const stretches = new Float32Array(count);
  const followParentIndices = new Int32Array(count);
  followParentIndices.fill(-1);
  const followParentPositions = new Float32Array(count * 3);
  const trail = source.preset.renderer.kind === "rope-trail" ? {
    samples: Array.from({ length: count }, () => [] as ParticleTrailSample[]),
    pixels: new Float32Array(count * (PARTICLE_TRAIL_SEGMENTS + 1) * 4),
  } : undefined;
  return {
    trail,
    source,
    colors, sizes, alphas, visible: true, worldMatrix: new Matrix4(), dirty: true, brightness: particleMaterialBrightness(source),
    positions,
    basePositions,
    velocities,
    baseColors,
    ages,
    lifetimes,
    phases,
    frequencies,
    oscillationScales,
    turbulenceSpeeds,
    operatorTurbulenceSpeeds,
    operatorTurbulencePhases,
    baseSizes,
    rotations,
    tilts,
    tiltVelocities,
    angularVelocities,
    alphaFrequencies,
    alphaPhases,
    baseAlphas,
    sizeFrequencies,
    sizePhases,
    frameSeeds,
    frames,
    stretches,
    followParentIndices,
    followParentPositions,
    activeCount: 0,
    spawnAccumulator: 0,
    spawnSequence: 0,
    initialBurstPending: true,
    colorDirty: true,
    frameDirty: true,
    stretchDirty: true,
    randomState: particleSeed(source.id),
  };
}

/** Stateful integration is intentionally separate from frame publication.
 * Rewind restores PRNG, clocks and all live-channel associations before replay. */
export class SceneParticleSimulation {
  readonly particleNodes = new Map<string, SceneParticleState>();
  private readonly particleEventSpawnChildren = new Map<string, SceneParticleState[]>();
  private readonly particleEventDeathChildren = new Map<string, SceneParticleState[]>();
  private frame: SceneFrameSnapshot = createSceneFrameSnapshot({});
  private pointerWorld = new Vector3();
  private particleEnvironment: SceneParticleEnvironmentIR | undefined;
  private remainderSeconds = 0;
  setFrame(frame: SceneFrameSnapshot, pointerWorld: readonly [number, number, number], environment?: SceneParticleEnvironmentIR) {
    this.frame = frame;
    this.pointerWorld.set(...pointerWorld);
    this.particleEnvironment = environment;
  }
  private get elapsedSeconds() { return this.frame.runtimeSeconds; }
  private get userPropertyValues() { return this.frame.userProperties; }
  private get audioFrame() { return this.frame.audio; }
  resetClock() { this.remainderSeconds = 0; }
  clear() {
    this.particleNodes.clear(); this.particleEventSpawnChildren.clear(); this.particleEventDeathChildren.clear();
    this.resetClock(); this.frame = createSceneFrameSnapshot({}); this.particleEnvironment = undefined; this.pointerWorld.set(0, 0, 0);
  }
  advance(deltaSeconds: number) {
    const stepSeconds = 1 / 60;
    const maxSteps = 600;
    this.remainderSeconds += Math.min(Math.max(0, deltaSeconds), 10);
    const steps = Math.min(maxSteps, Math.floor(this.remainderSeconds / stepSeconds + 1e-8));
    for (let index = 0; index < steps; index += 1) this.update(stepSeconds);
    this.remainderSeconds = Math.max(0, this.remainderSeconds - steps * stepSeconds);
  }
  /** Reset one particle system to its authored prewarm state.  This is shared
   * by initial load and renderAtTime's deterministic rewind. */
  reset(node: SceneParticleState) {
    const { preset } = node.source;
    node.randomState = particleSeed(node.source.id);
    node.activeCount = 0;
    node.spawnAccumulator = 0;
    node.spawnSequence = 0;
    node.initialBurstPending = true;
    node.dirty = true;
    node.colorDirty = true;
    node.frameDirty = true;
    node.stretchDirty = true;
    if (node.trail) {
      for (const samples of node.trail.samples) samples.length = 0;
      node.trail.pixels.fill(0);

    }
    node.followParentIndices.fill(-1);
    node.followParentPositions.fill(0);
    // Prewarm must use exactly the same spawn, integration, fade and recycle
    // path as a live frame. Randomly assigning an initial age creates the
    // right count but the wrong positions/density, especially for fog.
    if (node.source.spawnMode === "independent" && preset.prewarmSeconds > 0) {
      const previousVisible = node.visible;
      node.visible = true;
      const fixedStep = 1 / 60;
      const fullSteps = Math.floor(preset.prewarmSeconds / fixedStep + 1e-8);
      for (let index = 0; index < fullSteps; index += 1) this.update(fixedStep, node);
      const remainder = preset.prewarmSeconds - fullSteps * fixedStep;
      if (remainder > 1e-8) this.update(remainder, node);
      node.visible = previousVisible;
    }
  }

  /** Index event children once their particle meshes have been parented.
   * The map avoids any name/path lookups in the fixed simulation loop. */
  rebuildEventChildren() {
    this.particleEventSpawnChildren.clear();
    this.particleEventDeathChildren.clear();
    for (const child of this.particleNodes.values()) {
      if (!child.source.parentId) continue;
      const childMap = child.source.spawnMode === "event-spawn"
        ? this.particleEventSpawnChildren
        : child.source.spawnMode === "event-death"
          ? this.particleEventDeathChildren
          : undefined;
      if (!childMap) continue;
      const children = childMap.get(child.source.parentId) ?? [];
      children.push(child);
      childMap.set(child.source.parentId, children);
    }
  }

  /** Spawn the bounded child burst authored by an event relation. Unlike
   * `eventfollow`, it never consumes the child's continuous emitter rate. */
  private spawnParticleEventChildren(parent: SceneParticleState, parentIndex: number, event: "spawn" | "death") {
    const children = (event === "spawn" ? this.particleEventSpawnChildren : this.particleEventDeathChildren).get(parent.source.id);
    if (!children || children.length === 0) return;
    const parentOffset = parentIndex * 3;
    const origin: [number, number, number] = [
      parent.positions[parentOffset],
      parent.positions[parentOffset + 1],
      parent.positions[parentOffset + 2],
    ];
    for (const child of children) {
      const probability = child.source.eventSpawn?.probability ?? 1;
      if (nextParticleRandom(child) > probability || child.activeCount >= child.source.preset.maxCount) continue;
      // Event child presets conventionally use rate=0 + instantaneous=N. A
      // legacy rate-only preset still receives one bounded representative
      // particle instead of silently disappearing.
      const burstCount = Math.max(1, child.source.preset.instantaneous);
      for (let burstIndex = 0; burstIndex < burstCount && child.activeCount < child.source.preset.maxCount; burstIndex += 1) {
        this.spawnParticle(child, child.activeCount, 0, origin);
        child.activeCount += 1;
        // Nested EventSpawn relations observe each real child birth too.
        this.spawnParticleEventChildren(child, child.activeCount - 1, "spawn");
      }

    }
  }

  private particleControlPointTarget(
    node: SceneParticleState,
    controlPointIndex: number,
    operatorOffset: readonly [number, number, number] = [0, 0, 0],
  ) {

    const controlPoint = node.source.preset.controlPoints?.[controlPointIndex];
    const baseOffset = new Vector3(...(controlPoint?.offset ?? [0, 0, 0]));
    let target: Vector3;
    if (controlPoint?.linkMouse) {
      const pointer = this.pointerWorld.clone();
      target = pointer.applyMatrix4(node.worldMatrix.clone().invert()).add(baseOffset);
    } else if (controlPoint?.worldSpace) {
      target = baseOffset.applyMatrix4(node.worldMatrix.clone().invert());
    } else {
      target = baseOffset;
    }
    return target.add(new Vector3(...operatorOffset));
  }

  private spawnParticle(node: SceneParticleState, index: number, initialAge = 0, eventOrigin?: readonly [number, number, number]) {
    const { preset } = node.source;
    const random = () => nextParticleRandom(node);
    const offset = index * 3;
    if (node.trail) node.trail.samples[index]!.length = 0;
    const shapeOffset = preset.emitterShape === "sphere"
      ? sampleSphereRandomOffset(preset.emitterDistance, preset.emitterDirections, random)
      : [
        randomBetween(preset.emitterBox[0][0], preset.emitterBox[1][0], random),
        randomBetween(preset.emitterBox[0][1], preset.emitterBox[1][1], random),
        randomBetween(preset.emitterBox[0][2], preset.emitterBox[1][2], random),
      ] as [number, number, number];
    for (let axis = 0; axis < 3; axis += 1) {
      if (preset.emitterShape === "box") shapeOffset[axis] *= preset.emitterDirections[axis];
      const sign = preset.emitterSign?.[axis] ?? 0;
      if (sign !== 0) shapeOffset[axis] = Math.abs(shapeOffset[axis]) * Math.sign(sign);
    }
    const emitterControlPoint = preset.emitterControlPoint >= 0
      ? this.particleControlPointTarget(node, preset.emitterControlPoint)
      : new Vector3();
    let emitterX = (eventOrigin?.[0] ?? 0) + emitterControlPoint.x + preset.emitterOrigin[0] + shapeOffset[0];
    let emitterY = (eventOrigin?.[1] ?? 0) + emitterControlPoint.y + preset.emitterOrigin[1] + shapeOffset[1];
    let emitterZ = (eventOrigin?.[2] ?? 0) + emitterControlPoint.z + preset.emitterOrigin[2] + shapeOffset[2];
    let followParentIndex = -1;
    if (node.source.spawnMode === "event-follow" && node.source.parentId) {
      const parent = this.particleNodes.get(node.source.parentId);
      if (parent && parent.activeCount > 0) {
        followParentIndex = Math.min(parent.activeCount - 1, Math.floor(random() * parent.activeCount));
        const parentOffset = followParentIndex * 3;
        emitterX += parent.positions[parentOffset];
        emitterY += parent.positions[parentOffset + 1];
        emitterZ += parent.positions[parentOffset + 2];
        node.followParentPositions[offset] = parent.positions[parentOffset];
        node.followParentPositions[offset + 1] = parent.positions[parentOffset + 1];
        node.followParentPositions[offset + 2] = parent.positions[parentOffset + 2];
      }
    }
    node.followParentIndices[index] = followParentIndex;
    const lifetime = randomBetween(preset.lifetime[0], preset.lifetime[1], random) * node.source.instanceOverride.lifetime;
    const age = Math.min(initialAge, lifetime * 0.95);
    node.ages[index] = age;
    node.lifetimes[index] = lifetime;
    node.phases[index] = random() * Math.PI * 2;
    node.frequencies[index] = preset.oscillation ? randomBetween(preset.oscillation.frequency[0], preset.oscillation.frequency[1], random) : 0;
    node.oscillationScales[index] = preset.oscillation ? randomBetween(preset.oscillation.scale[0], preset.oscillation.scale[1], random) : 0;
    node.turbulenceSpeeds[index] = preset.turbulence ? randomBetween(preset.turbulence.speed[0], preset.turbulence.speed[1], random) : 0;
    node.operatorTurbulenceSpeeds[index] = preset.velocityTurbulence ? randomBetween(preset.velocityTurbulence.speed[0], preset.velocityTurbulence.speed[1], random) : 0;
    node.operatorTurbulencePhases[index] = preset.velocityTurbulence
      ? randomBetween(preset.velocityTurbulence.phase[0], preset.velocityTurbulence.phase[1], random)
      : 0;
    node.rotations[index] = randomBetween(preset.rotation[0], preset.rotation[1], random);
    for (let axis = 0; axis < 2; axis += 1) {
      const bounds = preset.rotation3D;
      node.tilts[index * 2 + axis] = bounds ? bounds[0][axis] === bounds[1][axis] ? bounds[0][axis] : randomBetween(bounds[0][axis], bounds[1][axis], random) : 0;
      const velocityBounds = preset.angularVelocity3D;
      node.tiltVelocities[index * 2 + axis] = velocityBounds ? velocityBounds[0][axis] === velocityBounds[1][axis] ? velocityBounds[0][axis] : randomBetween(velocityBounds[0][axis], velocityBounds[1][axis], random) : 0;
    }
    node.angularVelocities[index] = randomBetween(preset.angularVelocity[0], preset.angularVelocity[1], random);
    node.alphaFrequencies[index] = preset.alphaOscillation ? randomBetween(preset.alphaOscillation.frequency[0], preset.alphaOscillation.frequency[1], random) : 0;
    node.alphaPhases[index] = random() * Math.PI * 2;
    node.sizeFrequencies[index] = preset.sizeOscillation ? randomBetween(preset.sizeOscillation.frequency[0], preset.sizeOscillation.frequency[1], random) : 0;
    node.sizePhases[index] = random() * Math.PI * 2;
    node.frameSeeds[index] = node.source.sequence ? Math.floor(random() * node.source.sequence.frameCount) : 0;
    node.frames[index] = node.source.sequence ? particleSpriteFrame(node.source.sequence, age, lifetime, node.source.sequenceMultiplier ?? 1, node.frameSeeds[index]) : 0;
    node.stretches[index] = 1;
    node.dirty = true;
    node.colorDirty = true;
    node.frameDirty = true;
    node.stretchDirty = true;
    const hsv = preset.hsvColor ? hsvToRgb(
      randomBetween(preset.hsvColor.hue[0], preset.hsvColor.hue[1], random),
      randomBetween(preset.hsvColor.saturation[0], preset.hsvColor.saturation[1], random),
      randomBetween(preset.hsvColor.value[0], preset.hsvColor.value[1], random),
    ) : undefined;
    const radialLength = Math.hypot(...shapeOffset);
    const radialSpeed = randomBetween(preset.emitterSpeed[0], preset.emitterSpeed[1], random);
    let spawnVelocity: [number, number, number] = [0, 1, 2].map((axis) => (
      randomBetween(preset.velocity[0][axis], preset.velocity[1][axis], random)
      + (radialLength > 1e-9 ? shapeOffset[axis] / radialLength * radialSpeed : 0)
    )) as [number, number, number];
    if (preset.turbulence) {
      const phase = randomBetween(preset.turbulence.phase?.[0] ?? 0, preset.turbulence.phase?.[1] ?? Math.PI * 2, random);
      const birthVelocity = particleTurbulentBirthVelocity(preset.turbulence, node.turbulenceSpeeds[index], phase, [emitterX, emitterY, emitterZ], this.elapsedSeconds);
      spawnVelocity = spawnVelocity.map((value, axis) => value + birthVelocity[axis]) as [number, number, number];
    }
    let spawnPosition: [number, number, number] = [emitterX, emitterY, emitterZ];
    if (preset.mapSequenceAroundControlPoint) {
      const center = this.particleControlPointTarget(node, preset.mapSequenceAroundControlPoint.controlPoint);
      const mapped = particleMapSequenceAroundControlPoint(
        spawnPosition,
        spawnVelocity,
        [
          center.x + (eventOrigin?.[0] ?? 0),
          center.y + (eventOrigin?.[1] ?? 0),
          center.z + (eventOrigin?.[2] ?? 0),
        ],
        node.spawnSequence,
        preset.mapSequenceAroundControlPoint,
        random,
      );
      spawnPosition = mapped.position;
      spawnVelocity = mapped.velocity;
    }
    if (preset.mapSequenceBetweenControlPoints) {
      const start = this.particleControlPointTarget(node, preset.mapSequenceBetweenControlPoints.controlPointStart);
      const end = this.particleControlPointTarget(node, preset.mapSequenceBetweenControlPoints.controlPointEnd);
      const eventOffset: [number, number, number] = [eventOrigin?.[0] ?? 0, eventOrigin?.[1] ?? 0, eventOrigin?.[2] ?? 0];
      spawnPosition = particleMapSequenceBetweenControlPoints(
        spawnPosition,
        [start.x + eventOffset[0], start.y + eventOffset[1], start.z + eventOffset[2]],
        [end.x + eventOffset[0], end.y + eventOffset[1], end.z + eventOffset[2]],
        node.spawnSequence,
        preset.mapSequenceBetweenControlPoints,
      );
    }
    node.spawnSequence += 1;
    const instanceColor = node.source.instanceOverride.colorProperty
      ? evaluateProperty(node.source.instanceOverride.colorProperty, this.elapsedSeconds, this.userPropertyValues) : node.source.instanceOverride.color;
    for (let axis = 0; axis < 3; axis += 1) {
      const velocity = spawnVelocity[axis] * node.source.instanceOverride.speed;
      node.velocities[offset + axis] = velocity;
      node.basePositions[offset + axis] = spawnPosition[axis] + velocity * age;
      node.positions[offset + axis] = node.basePositions[offset + axis];
      const presetColor = hsv?.[axis] ?? randomBetween(preset.color[0][axis], preset.color[1][axis], random) / 255;
      const baseColor = presetColor * instanceColor[axis];
      node.baseColors[offset + axis] = baseColor;
      node.colors[offset + axis] = baseColor;
    }
    if (node.trail && preset.renderer.kind === "rope-trail") {
      appendParticleTrail(node.trail.samples[index]!, age, node.positions.subarray(offset, offset + 3), preset.renderer.length);
    }
    node.baseSizes[index] = particleRandomSize(preset.size, preset.sizeExponent ?? 1, random()) * node.source.instanceOverride.size;
    node.baseAlphas[index] = randomBetween(preset.alpha[0], preset.alpha[1], random);
    node.sizes[index] = node.baseSizes[index];
    node.alphas[index] = 0;
    node.stretches[index] = 1;
  }

  update(deltaSeconds: number, onlyNode?: SceneParticleState) {
    // Audio changes motion only through authored bindings and particle modules.
    const motionRate = 1;
    const environment = this.particleEnvironment
      ? evaluateSceneParticleEnvironment(this.particleEnvironment, this.elapsedSeconds, this.userPropertyValues)
      : { gravity: [0, 0, 0] as [number, number, number], wind: [0, 0, 0] as [number, number, number] };
    const nodes: Iterable<SceneParticleState> = onlyNode ? [onlyNode] : this.particleNodes.values();
    for (const node of nodes) {
      const { preset } = node.source;
      if (!node.visible) continue;
      const instanceAlpha = node.source.instanceOverride.alphaProperty
        ? evaluateProperty(node.source.instanceOverride.alphaProperty, this.elapsedSeconds, this.userPropertyValues)
        : node.source.instanceOverride.alpha;


      const attractors = (preset.attractors ?? (preset.attractor ? [preset.attractor] : [])).map((source) => ({
        source, target: this.particleControlPointTarget(node, source.controlPoint, source.origin),
      }));
      const vortexTarget = preset.vortex
        ? this.particleControlPointTarget(node, preset.vortex.controlPoint, preset.vortex.offset)
        : undefined;
      if (node.source.spawnMode !== "event-spawn" && node.source.spawnMode !== "event-death") {
        const instanceRate = node.source.instanceOverride.rateProperty
          ? evaluateProperty(node.source.instanceOverride.rateProperty, this.elapsedSeconds, this.userPropertyValues)
          : node.source.instanceOverride.rate;
        const audioRate = particleAudioEmissionMultiplier(preset.audioEmission, this.audioFrame);
        node.spawnAccumulator += preset.rate * node.source.instanceOverride.count * instanceRate * audioRate * deltaSeconds;
      }
      const eventParent = node.source.spawnMode === "event-follow" && node.source.parentId
        ? this.particleNodes.get(node.source.parentId)
        : undefined;
      const canSpawn = node.source.spawnMode === "independent"
        || (node.source.spawnMode === "event-follow" && eventParent !== undefined && eventParent.activeCount > 0);
      if (!canSpawn) node.spawnAccumulator = Math.min(1, node.spawnAccumulator);
      if (canSpawn && node.initialBurstPending) {
        for (let burstIndex = 0; burstIndex < preset.instantaneous && node.activeCount < preset.maxCount; burstIndex += 1) {
          this.spawnParticle(node, node.activeCount);
          node.activeCount += 1;
          this.spawnParticleEventChildren(node, node.activeCount - 1, "spawn");
        }
        node.initialBurstPending = false;

      }
      while (canSpawn && node.spawnAccumulator >= 1 && node.activeCount < preset.maxCount) {
        this.spawnParticle(node, node.activeCount);
        node.activeCount += 1;
        this.spawnParticleEventChildren(node, node.activeCount - 1, "spawn");
        node.spawnAccumulator -= 1;

      }
      // A full emitter drops this frame's births. It must not bank an
      // unbounded backlog and burst when a lifetime frees a slot.
      if (node.spawnAccumulator >= 1) node.spawnAccumulator %= 1;
      for (let index = 0; index < node.activeCount; index += 1) {
        const offset = index * 3;
        const followParentIndex = node.followParentIndices[index];
        if (eventParent && !preset.worldSpace && followParentIndex >= 0 && followParentIndex < eventParent.activeCount) {
          const parentOffset = followParentIndex * 3;
          const delta = particleEventFollowDelta(
            [
              eventParent.positions[parentOffset],
              eventParent.positions[parentOffset + 1],
              eventParent.positions[parentOffset + 2],
            ],
            [
              node.followParentPositions[offset],
              node.followParentPositions[offset + 1],
              node.followParentPositions[offset + 2],
            ],
          );
          node.basePositions[offset] += delta[0];
          node.basePositions[offset + 1] += delta[1];
          node.basePositions[offset + 2] += delta[2];
          node.followParentPositions[offset] = eventParent.positions[parentOffset];
          node.followParentPositions[offset + 1] = eventParent.positions[parentOffset + 1];
          node.followParentPositions[offset + 2] = eventParent.positions[parentOffset + 2];
        }
        node.ages[index] += deltaSeconds * motionRate;
        if (node.ages[index] >= node.lifetimes[index]) {
          this.spawnParticleEventChildren(node, index, "death");
          this.retireParticle(node, index);
          index -= 1;
          continue;
        }
        const age = node.ages[index];
        const lifetime = node.lifetimes[index];
        const dragFactor = Math.exp(-preset.drag * deltaSeconds);
        for (const { source: attractor, target: attractorTarget } of attractors) {
          const velocityDelta = particleControlPointVelocityDelta(
            [node.basePositions[offset], node.basePositions[offset + 1], node.basePositions[offset + 2]],
            [attractorTarget.x, attractorTarget.y, attractorTarget.z],
            attractor.scale,
            attractor.threshold,
            deltaSeconds,
          );
          node.velocities[offset] += velocityDelta[0];
          node.velocities[offset + 1] += velocityDelta[1];
          node.velocities[offset + 2] += velocityDelta[2];
        }
        if (vortexTarget && preset.vortex) {
          const velocityDelta = particleVortexVelocityDelta(
            [node.basePositions[offset], node.basePositions[offset + 1], node.basePositions[offset + 2]],
            [vortexTarget.x, vortexTarget.y, vortexTarget.z],
            preset.vortex,
            deltaSeconds * node.source.instanceOverride.speed,
            particleAudioEmissionMultiplier(preset.vortex.audio, this.audioFrame),
          );
          node.velocities[offset] += velocityDelta[0];
          node.velocities[offset + 1] += velocityDelta[1];
          node.velocities[offset + 2] += velocityDelta[2];
        }
        const forcePosition: [number, number, number] = [node.basePositions[offset], node.basePositions[offset + 1], node.basePositions[offset + 2]];
        const turbulenceDelta = preset.velocityTurbulence ? particleTurbulenceVelocityVector(
          this.elapsedSeconds, node.operatorTurbulenceSpeeds[index] * node.source.instanceOverride.speed,
          node.operatorTurbulencePhases[index], preset.velocityTurbulence.scale,
          preset.velocityTurbulence.timeScale, preset.velocityTurbulence.mask, deltaSeconds, forcePosition,
        ) : [0, 0, 0];
        for (let axis = 0; axis < 3; axis += 1) {
          node.velocities[offset + axis] += turbulenceDelta[axis];
          if (preset.movementEnabled !== false) {
            const acceleration = preset.gravity[axis] + environment.gravity[axis] + environment.wind[axis];
            node.velocities[offset + axis] = (node.velocities[offset + axis] + acceleration * deltaSeconds) * dragFactor;
            node.basePositions[offset + axis] += node.velocities[offset + axis] * deltaSeconds * motionRate;
          }
          const oscillation = preset.oscillation
            ? Math.sin(age * node.frequencies[index] * Math.PI * 2 + node.phases[index]) * node.oscillationScales[index] * preset.oscillation.mask[axis]
            : 0;
          node.positions[offset + axis] = node.basePositions[offset + axis] + oscillation;
        }
        if (node.trail && preset.renderer.kind === "rope-trail") {
          const samples = node.trail.samples[index]!;
          appendParticleTrail(samples, age, node.positions.subarray(offset, offset + 3), preset.renderer.length);
          writeParticleTrailRow(node.trail.pixels, index, samples, age, preset.renderer.length);
        }
        const alphaFade = particleAlphaFadeMultiplier(preset.fadeInTime, preset.fadeOutTime, age, lifetime);
        const alphaOscillation = preset.alphaOscillation
          ? randomWave(age, node.alphaFrequencies[index], node.alphaPhases[index], preset.alphaOscillation.scale)
          : 1;
        node.alphas[index] = node.baseAlphas[index] * instanceAlpha * alphaFade * alphaOscillation
          * (preset.alphaChange ? particleAlphaChangeMultiplier(preset.alphaChange, age, lifetime) : 1);
        const sizeOscillation = preset.sizeOscillation
          ? randomWave(age, node.sizeFrequencies[index], node.sizePhases[index], preset.sizeOscillation.scale)
          : 1;
        const sizeOverLife = preset.sizeChanges?.length
          ? particleSizeChangeMultiplier(preset.sizeChanges, age, lifetime)
          : preset.sizeChange ? particleAlphaChangeMultiplier(preset.sizeChange, age, lifetime) : preset.sizeOverLife ? Math.max(0, 1 - age / lifetime) : 1;
        node.sizes[index] = node.baseSizes[index] * sizeOscillation * sizeOverLife;
        if (preset.colorChange) {
          const multiplier = particleColorChangeMultiplier(preset.colorChange, age, lifetime);
          node.colors[offset] = node.baseColors[offset] * multiplier[0];
          node.colors[offset + 1] = node.baseColors[offset + 1] * multiplier[1];
          node.colors[offset + 2] = node.baseColors[offset + 2] * multiplier[2];
          node.colorDirty = true;
        }
        if (preset.renderer.kind === "sprite-trail") {
          const velocityX = node.velocities[offset];
          const velocityY = node.velocities[offset + 1];
          const speed = Math.hypot(velocityX, velocityY, node.velocities[offset + 2]);
          node.rotations[index] = Math.hypot(velocityX, velocityY) > 0.001 ? Math.atan2(velocityY, velocityX) - Math.PI / 2 : 0;
          node.stretches[index] = Math.max(0.05, MathUtils.clamp(speed * preset.renderer.length, preset.renderer.minLength, preset.renderer.maxLength));
        } else {
          // angularvelocityrandom only seeds state. It is the authored
          // angularmovement operator that permits the state to advance.
          if (preset.angularMotion) {
            for (let axis = 0; axis < 2; axis += 1) {
              const slot = index * 2 + axis;
              node.tiltVelocities[slot] = integrateParticleAngularVelocity(node.tiltVelocities[slot], preset.angularMotion.force3D?.[axis] ?? 0, preset.angularMotion.drag, deltaSeconds * motionRate);
              node.tilts[slot] += node.tiltVelocities[slot] * deltaSeconds * motionRate;
            }
            node.angularVelocities[index] = integrateParticleAngularVelocity(
              node.angularVelocities[index],
              preset.angularMotion.force,
              preset.angularMotion.drag,
              deltaSeconds * motionRate,
            );
            node.rotations[index] += node.angularVelocities[index] * deltaSeconds * motionRate;
          }
          node.stretches[index] = 1;
        }
        if (node.source.sequence) {
          node.frames[index] = particleSpriteFrame(node.source.sequence, age, lifetime, node.source.sequenceMultiplier ?? 1, node.frameSeeds[index]);
        }
      }
      node.brightness = particleMaterialBrightness(node.source);
      node.dirty = true;
    }
  }

  /** Death frees capacity; only an emitter or event is allowed to create a
   * replacement. Compact every per-particle channel together so the GPU and
   * EventFollow children retain the surviving particle's identity. */
  private retireParticle(node: SceneParticleState, index: number) {
    const last = node.activeCount - 1;
    const copy = (array: Float32Array | Int32Array, width = 1) => {
      if (index !== last) array.copyWithin(index * width, last * width, (last + 1) * width);
    };
    for (const array of [node.positions, node.basePositions, node.velocities, node.baseColors, node.followParentPositions]) copy(array, 3);
    for (const array of [node.tilts, node.tiltVelocities]) copy(array, 2);
    for (const array of [node.ages, node.lifetimes, node.phases, node.frequencies, node.oscillationScales,
      node.turbulenceSpeeds, node.operatorTurbulenceSpeeds, node.operatorTurbulencePhases, node.baseSizes,
      node.rotations, node.angularVelocities, node.alphaFrequencies, node.alphaPhases, node.baseAlphas,
      node.sizeFrequencies, node.sizePhases, node.frameSeeds, node.frames, node.stretches, node.followParentIndices]) copy(array);
    copy(node.colors, 3); copy(node.sizes); copy(node.alphas);
    if (node.trail) {
      node.trail.samples[index] = node.trail.samples[last];
      node.trail.samples[last] = [];
      const width = (PARTICLE_TRAIL_SEGMENTS + 1) * 4;
      copy(node.trail.pixels, width);
      node.trail.pixels.fill(0, last * width, (last + 1) * width);
    }
    for (const child of this.particleNodes.values()) {
      if (child.source.parentId !== node.source.id || child.source.spawnMode !== "event-follow") continue;
      for (let slot = 0; slot < child.activeCount; slot++) {
        const parent = child.followParentIndices[slot];
        if (parent === index) child.followParentIndices[slot] = -1;
        else if (parent === last) child.followParentIndices[slot] = index;
      }
    }
    node.activeCount = last;

    node.dirty = node.colorDirty = node.frameDirty = node.stretchDirty = true;
  }

}

export function particleSpriteFrame(sequence: NonNullable<ParticleNodeIR["sequence"]>, age: number, lifetime: number, multiplier: number, seed: number): number {
  if (sequence.mode === "random-frame") return Math.min(sequence.frameCount - 1, Math.max(0, Math.floor(seed)));
  const phase = Math.max(0, Number.isFinite(age) ? age : 0) / Math.max(0.001, lifetime) * Math.max(0, Number.isFinite(multiplier) ? multiplier : 1);
  return (phase - Math.floor(phase)) * sequence.frameCount;
}

/** Bounded turbulent birth direction; the native noise kernel remains unverified. */
const particleNoise = new ImprovedNoise();

export function particleRandomSize(bounds: readonly [number, number], exponent: number, unitRandom: number) {
  return bounds[0] + (bounds[1] - bounds[0]) * Math.pow(MathUtils.clamp(unitRandom, 0, 1), Math.max(0.01, exponent));
}

export function particleOrientationBasis(orientation?: ParticlePresetIR["orientation"], worldToLocal?: Matrix4) {
  const axis = new Vector3(...(orientation?.axis ?? [0, 1, 0]));
  if (axis.lengthSq() < 1e-9) axis.set(0, 1, 0);
  axis.normalize();
  let right = new Vector3(1, 0, 0), up = new Vector3(0, 1, 0), forward = new Vector3(0, 0, 1);
  if (orientation?.mode === "upright") {
    up = axis;
    right.crossVectors(up, forward);
    if (right.lengthSq() < 1e-9) right.set(1, 0, 0);
    right.normalize();
    forward.crossVectors(right, up).normalize();
  } else if (orientation?.mode === "fixed") {
    forward = axis;
    right.crossVectors(Math.abs(axis.y) < 0.9 ? up : new Vector3(0, 0, 1), axis).normalize();
    up.crossVectors(forward, right).normalize();
  }
  if (orientation?.worldSpace && worldToLocal) {
    right.transformDirection(worldToLocal);
    up.transformDirection(worldToLocal);
    forward.transformDirection(worldToLocal);
  }
  return { right: right.toArray() as [number, number, number], up: up.toArray() as [number, number, number], forward: forward.toArray() as [number, number, number] };
}

export function particleTurbulentBirthVelocity(config: NonNullable<ParticlePresetIR["turbulence"]>, speed: number, phase: number, position: readonly [number, number, number] = [0, 0, 0], time = 0): [number, number, number] {
  const forward = new Vector3(...(config.forward ?? [0, 1, 0]));
  if (forward.lengthSq() < 1e-9) forward.set(0, 1, 0);
  forward.normalize();
  const normal = new Vector3(...(config.normal ?? [0, 0, 1]));
  const right = new Vector3().crossVectors(normal, forward);
  if (right.lengthSq() < 1e-9) right.crossVectors(Math.abs(forward.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0), forward);
  right.normalize();
  const noise = particleNoise.noise(position[0] * 0.01 + phase, position[1] * 0.01 + time * (config.timeScale ?? 0.1), position[2] * 0.01 + phase * 0.7);
  // Scale controls angular spread, not velocity amplitude; Offset rotates
  // the stream around its normal. This preserves the documented scale=0
  // straight stream and lets offset=3 turn falling petals downward.
  const angle = noise * Math.PI * config.scale + config.offset;
  const direction = forward.multiplyScalar(Math.cos(angle)).addScaledVector(right, Math.sin(angle));
  return direction.normalize().multiplyScalar(Math.max(0, Number.isFinite(speed) ? speed : 0)).toArray() as [number, number, number];
}

export function particleSeedForId(id: string) {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) hash = Math.imul(hash ^ id.charCodeAt(index), 16777619);
  // xorshift/LCG generators cannot use zero as their only state.
  return (hash >>> 0) || 0x6d2b79f5;
}

/** A WPE Event Follow child system remains attached to the same parent
 * particle after creation.  This is the local-space displacement inherited
 * by every child particle for one simulation step. */
export function particleEventFollowDelta(
  current: readonly [number, number, number],
  previous: readonly [number, number, number],
): [number, number, number] {
  return [0, 1, 2].map((axis) => {
    const next = current[axis];
    const prior = previous[axis];
    return Number.isFinite(next) && Number.isFinite(prior) ? next - prior : 0;
  }) as [number, number, number];
}

/** Exact spawn-time geometry of WPE's MapSequenceAroundControlPoint
 * initializer. It rotates the emitter offset around the authored axis and
 * adds a correspondingly rotated random velocity vector. */
export function particleMapSequenceAroundControlPoint(
  position: readonly [number, number, number],
  velocity: readonly [number, number, number],
  center: readonly [number, number, number],
  spawnSequence: number,
  config: NonNullable<ParticlePresetIR["mapSequenceAroundControlPoint"]>,
  random: () => number = Math.random,
): { position: [number, number, number]; velocity: [number, number, number] } {
  const axis = new Vector3(...config.axis);
  if (axis.lengthSq() <= 1e-12) axis.set(0, 0, 1);
  axis.normalize();
  const basis = Math.abs(axis.z) > 0.5
    ? new Vector3(0, 1, 0)
    : new Vector3(1, 0, 0);
  basis.addScaledVector(axis, -basis.dot(axis)).normalize();
  const tangent = basis.clone().cross(axis).normalize();
  const safeSequence = Number.isFinite(spawnSequence) ? Math.max(0, Math.floor(spawnSequence)) : 0;
  const angle = Math.PI * 2 * safeSequence / Math.max(1e-6, config.count)
    * (config.bounds[1] - config.bounds[0])
    + Math.PI * 2 * config.bounds[0];
  const relative = new Vector3(
    position[0] - center[0],
    position[1] - center[1],
    position[2] - center[2],
  );
  const parallel = axis.clone().multiplyScalar(relative.dot(axis));
  const radius = relative.clone().sub(parallel).length();
  const mappedPosition = new Vector3(...center)
    .add(parallel)
    .addScaledVector(basis, radius * Math.cos(angle))
    .addScaledVector(tangent, radius * Math.sin(angle));
  const initializerVelocity = new Vector3(
    randomBetween(config.speed[0][0], config.speed[1][0], random),
    randomBetween(config.speed[0][1], config.speed[1][1], random),
    randomBetween(config.speed[0][2], config.speed[1][2], random),
  ).applyAxisAngle(axis, -angle);
  const mappedVelocity = new Vector3(...velocity).add(initializerVelocity);
  return {
    position: mappedPosition.toArray() as [number, number, number],
    velocity: mappedVelocity.toArray() as [number, number, number],
  };
}

/** Exact spawn-time geometry of WPE's MapSequenceBetweenControlPoints
 * initializer. The particle keeps only its perpendicular emitter offset and
 * is advanced through the authored control-point line by birth sequence. */
export function particleMapSequenceBetweenControlPoints(
  position: readonly [number, number, number],
  start: readonly [number, number, number],
  end: readonly [number, number, number],
  spawnSequence: number,
  config: NonNullable<ParticlePresetIR["mapSequenceBetweenControlPoints"]>,
): [number, number, number] {
  const count = Math.max(2, Math.floor(config.count));
  const sequence = Number.isFinite(spawnSequence) ? Math.max(0, Math.floor(spawnSequence)) : 0;
  let index: number;
  if (config.limitBehavior === "clamp") index = Math.min(sequence, count - 1);
  else if (config.limitBehavior === "mirror") {
    const period = (count - 1) * 2;
    const value = sequence % period;
    index = value < count ? value : period - value;
  } else index = sequence % count;
  const amount = index / (count - 1);
  const path = new Vector3(end[0] - start[0], end[1] - start[1], end[2] - start[2]);
  const relative = new Vector3(position[0] - start[0], position[1] - start[1], position[2] - start[2]);
  if (path.lengthSq() > 1e-12) {
    const direction = path.clone().normalize();
    relative.addScaledVector(direction, -relative.dot(direction));
  }
  return new Vector3(...start).addScaledVector(path, amount).add(relative).toArray() as [number, number, number];
}

/** Wallpaper Engine's instance Count multiplier bounds the live pool as well
 * as its emission envelope. Keeping the authored pool unchanged allows a
 * low-count system to fill back to maxcount after a long seek. */
export function particleInstanceCapacity(maxCount: number, countMultiplier: number) {
  if (!Number.isFinite(maxCount) || !Number.isFinite(countMultiplier)) return 0;
  return Math.max(0, Math.floor(Math.max(0, maxCount) * Math.max(0, countMultiplier)));
}

/**
 * Distribute the bounded global particle pool without allowing early large
 * systems to starve later child graphs. Wallpaper Engine particle trees often
 * place zero-emission carrier/root systems before the visually useful
 * children; sequential first-come allocation removes the effect while still
 * spending the full budget. This remains deterministic and never exceeds the
 * caller's hard cap.
 */
export function allocateParticleInstanceCapacities(capacities: readonly number[], budget: number) {
  const normalized = capacities.map((capacity) => Number.isFinite(capacity) ? Math.max(0, Math.floor(capacity)) : 0);
  const hardBudget = Number.isFinite(budget) ? Math.max(0, Math.floor(budget)) : 0;
  const total = normalized.reduce((sum, capacity) => sum + capacity, 0);
  if (total <= hardBudget) return normalized;
  const active = normalized.flatMap((capacity, index) => capacity > 0 ? [index] : []);
  const result = normalized.map(() => 0);
  if (hardBudget <= 0 || active.length === 0) return result;
  if (hardBudget < active.length) {
    for (let index = 0; index < hardBudget; index += 1) result[active[index]!] = 1;
    return result;
  }
  for (const index of active) result[index] = 1;
  let remaining = hardBudget - active.length;
  const residualTotal = active.reduce((sum, index) => sum + normalized[index]! - 1, 0);
  if (remaining <= 0 || residualTotal <= 0) return result;
  const remainders: { index: number; fraction: number }[] = [];
  for (const index of active) {
    const exact = (normalized[index]! - 1) * remaining / residualTotal;
    const addition = Math.min(normalized[index]! - 1, Math.floor(exact));
    result[index] += addition;
    remainders.push({ index, fraction: exact - addition });
  }
  remaining = hardBudget - result.reduce((sum, capacity) => sum + capacity, 0);
  remainders.sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (const candidate of remainders) {
    if (remaining <= 0) break;
    if (result[candidate.index]! >= normalized[candidate.index]!) continue;
    result[candidate.index]! += 1;
    remaining -= 1;
  }
  return result;
}

function particleSeed(id: string) {
  return particleSeedForId(id);
}

function nextParticleRandomState(state: number) {
  return (Math.imul(state, 1664525) + 1013904223) >>> 0;
}

function nextParticleRandom(node: SceneParticleState) {
  node.randomState = nextParticleRandomState(node.randomState);
  return node.randomState / 0x1_0000_0000;
}

/** Deterministic PRNG trace used by unit tests and acceptance diagnostics. */
export function particleRandomTrace(id: string, count: number) {
  let state = particleSeedForId(id);
  const values: number[] = [];
  for (let index = 0; index < Math.max(0, Math.floor(count)); index += 1) {
    state = nextParticleRandomState(state);
    values.push(state / 0x1_0000_0000);
  }
  return values;
}

/** Exact controlpointattract velocity increment used by WPE replicas:
 * positive scale attracts, negative scale repels, and the threshold is a
 * strict local-space radius. */
export function particleControlPointVelocityDelta(
  position: readonly [number, number, number],
  target: readonly [number, number, number],
  scale: number,
  threshold: number,
  deltaSeconds: number,
): [number, number, number] {
  const difference: [number, number, number] = [
    target[0] - position[0],
    target[1] - position[1],
    target[2] - position[2],
  ];
  const distance = Math.hypot(...difference);
  if (!(distance > 1e-9) || distance >= Math.max(0, threshold)) return [0, 0, 0];
  const amount = (Number.isFinite(scale) ? scale : 0)
    * Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0) / distance;
  return difference.map((component) => component === 0 ? 0 : component * amount) as [number, number, number];
}

/** Vortex velocity increment from WE's serialized operator contract. The
 * runtime stores particle Y in screen-oriented local space, so the reference
 * y-up cross product is reflected before it reaches the renderer. */
export function particleVortexVelocityDelta(
  position: readonly [number, number, number],
  center: readonly [number, number, number],
  vortex: NonNullable<ParticlePresetIR["vortex"]>,
  deltaSeconds: number,
  audioMultiplier = 1,
): [number, number, number] {
  const dt = Math.min(0.25, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const audio = Math.min(1, Math.max(0, Number.isFinite(audioMultiplier) ? audioMultiplier : 0));
  if (dt === 0 || audio === 0) return [0, 0, 0];
  const axisLength = Math.hypot(vortex.axis[0], vortex.axis[1], vortex.axis[2]);
  const axis: [number, number, number] = axisLength > 1e-9
    ? [vortex.axis[0] / axisLength, -vortex.axis[1] / axisLength, vortex.axis[2] / axisLength]
    : [0, 0, 1];
  const toParticle: [number, number, number] = [
    position[0] - center[0],
    position[1] - center[1],
    position[2] - center[2],
  ];
  const projection = toParticle[0] * axis[0] + toParticle[1] * axis[1] + toParticle[2] * axis[2];
  const radial: [number, number, number] = (vortex.flags & 1) !== 0
    ? [
      toParticle[0] - axis[0] * projection,
      toParticle[1] - axis[1] * projection,
      toParticle[2] - axis[2] * projection,
    ]
    : toParticle;
  const distance = Math.hypot(...radial);
  if (!(distance > 1e-6)) return [0, 0, 0];
  const inverseDistance = 1 / distance;
  const tangentRaw: [number, number, number] = [
    -(axis[1] * radial[2] - axis[2] * radial[1]),
    -(axis[2] * radial[0] - axis[0] * radial[2]),
    -(axis[0] * radial[1] - axis[1] * radial[0]),
  ];
  const tangentLength = Math.hypot(...tangentRaw);
  const tangent = tangentLength > 1e-9
    ? tangentRaw.map((value) => value / tangentLength) as [number, number, number]
    : [0, 0, 0] as [number, number, number];
  let speed = 0;
  let radialForce: [number, number, number] = [0, 0, 0];
  if ((vortex.flags & 4) !== 0) {
    const ringInner = Math.max(0, vortex.ringRadius - vortex.ringWidth * 0.5);
    const ringOuter = vortex.ringRadius + vortex.ringWidth * 0.5;
    if (distance >= ringInner && distance <= ringOuter) {
      const t = (distance - ringInner) / Math.max(vortex.ringWidth, 1e-6);
      speed = vortex.speedInner + (vortex.speedOuter - vortex.speedInner) * t;
    } else if (distance > ringOuter && distance <= ringOuter + vortex.ringPullDistance) {
      const pull = (distance - ringOuter) / Math.max(vortex.ringPullDistance, 1e-6);
      speed = vortex.speedOuter * (1 - pull);
      const force = -vortex.ringPullForce * pull;
      radialForce = radial.map((value) => value * inverseDistance * force) as [number, number, number];
    }
  } else {
    const span = vortex.distanceOuter - vortex.distanceInner + 0.1;
    speed = span < 0 || distance < vortex.distanceInner
      ? vortex.speedInner
      : distance > vortex.distanceOuter
        ? vortex.speedOuter
        : vortex.speedInner + (vortex.speedOuter - vortex.speedInner) * ((distance - vortex.distanceInner) / span);
  }
  const amount = dt * audio;
  const result = tangent.map((component, axisIndex) => (component * speed + radialForce[axisIndex]!) * amount) as [number, number, number];
  if ((vortex.flags & 2) !== 0) {
    for (let axisIndex = 0; axisIndex < 3; axisIndex += 1) {
      result[axisIndex] -= radial[axisIndex]! * inverseDistance * vortex.centerForce * amount;
    }
  }
  return result;
}

function randomBetween(left: number, right: number, random: () => number = Math.random) {
  const minimum = Math.min(left, right);
  return minimum + random() * Math.abs(right - left);
}

/**
 * Sample a SphereRandom emitter as a uniform-volume ellipsoid.  The former
 * XY-only polar approximation put every particle into z=0 and concentrated
 * births around the centre, turning otherwise independent translucent sprites
 * into visibly stacked layers.  A zero direction component intentionally
 * collapses that axis for authored 2D emitters.
 */
export function sampleSphereRandomOffset(
  distance: readonly [number, number],
  directions: readonly [number, number, number],
  random: () => number = Math.random,
): [number, number, number] {
  const minimum = Math.max(0, Math.min(distance[0], distance[1]));
  const maximum = Math.max(minimum, Math.max(distance[0], distance[1]));
  const radius = Math.cbrt(minimum ** 3 + (maximum ** 3 - minimum ** 3) * random());
  const vertical = random() * 2 - 1;
  const azimuth = random() * Math.PI * 2;
  const planar = Math.sqrt(Math.max(0, 1 - vertical * vertical));
  return [
    Math.cos(azimuth) * planar * radius * directions[0],
    Math.sin(azimuth) * planar * radius * directions[1],
    vertical * radius * directions[2],
  ];
}

/** One bounded angularmovement integration step, kept pure for conformance. */
export function integrateParticleAngularVelocity(angularVelocity: number, force: number, drag: number, deltaSeconds: number) {
  const dt = Math.min(0.25, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const acceleration = Number.isFinite(force) ? force : 0;
  const damping = Math.max(0, Number.isFinite(drag) ? drag : 0);
  return (angularVelocity + acceleration * dt) * Math.exp(-damping * dt);
}

type ParticleAlphaChange = { startTime: number; endTime: number; startValue: number; endValue: number };
/** Compose authored growth and shrink windows from the birth size each frame. */
export function particleSizeChangeMultiplier(changes: readonly ParticleAlphaChange[], age: number, lifetime: number) {
  return changes.reduce((value, change) => value * particleAlphaChangeMultiplier(change, age, lifetime), 1);
}
type ParticleColorChange = {
  startTime: number;
  endTime: number;
  startValue: readonly [number, number, number];
  endValue: readonly [number, number, number];
};

function particleLifetimePosition(age: number, lifetime: number) {
  if (!Number.isFinite(age) || !Number.isFinite(lifetime) || lifetime <= 0) return 0;
  return MathUtils.clamp(age / lifetime, 0, 1);
}

function particleLifetimeCurve(position: number, start: number, end: number, startValue: number, endValue: number) {
  if (position <= start) return startValue;
  if (position > end || end <= start) return endValue;
  return MathUtils.lerp(startValue, endValue, (position - start) / (end - start));
}

/** WPE alphachange uses normalized lifetime. The numeric overload preserves
 * the old diagnostic helper contract for external callers only. */
export function particleAlphaChangeMultiplier(change: ParticleAlphaChange | number, age: number, lifetime = 1) {
  if (typeof change === "number") {
    const safeRate = Number.isFinite(change) ? change : 0;
    const safeAge = Math.max(0, Number.isFinite(age) ? age : 0);
    return Math.max(0, 1 + safeRate * safeAge);
  }
  return particleLifetimeCurve(
    particleLifetimePosition(age, lifetime),
    change.startTime,
    change.endTime,
    change.startValue,
    change.endValue,
  );
}

/** WPE colorchange multiplies the initializer color over normalized lifetime. */
export function particleColorChangeMultiplier(change: ParticleColorChange, age: number, lifetime: number): [number, number, number] {
  const position = particleLifetimePosition(age, lifetime);
  return [0, 1, 2].map((channel) => particleLifetimeCurve(
    position,
    change.startTime,
    change.endTime,
    change.startValue[channel],
    change.endValue[channel],
  )) as [number, number, number];
}

/** WPE alphafade fields are normalized transition boundaries, not seconds. */
export function particleAlphaFadeMultiplier(fadeIn: number, fadeOut: number, age: number, lifetime: number) {
  const position = particleLifetimePosition(age, lifetime);
  let multiplier = 1;
  if (fadeIn > 0 && position <= fadeIn) multiplier *= particleLifetimeCurve(position, 0, fadeIn, 0, 1);
  if (fadeOut < 1 && position > fadeOut) multiplier *= 1 - particleLifetimeCurve(position, fadeOut, 1, 0, 1);
  return MathUtils.clamp(multiplier, 0, 1);
}

/** Map WPE particle audio-processing mode 3 onto NanoMusic's player-owned
 * spectrum without reading system audio. WPE responds to the peak envelope
 * in the selected range: averaging all 64 bins incorrectly turns narrow-band
 * music into silence even though Native emits at the authored lower bound. */
export function particleAudioEmissionMultiplier(
  processing: { mode: 3; bounds: [number, number]; frequency: [number, number] } | undefined,
  frame: Readonly<SceneAudioFrame>,
) {
  if (!processing) return 1;
  const left = frame.left;
  if (!left.length) return 0;
  const frequencyStart = Math.min(processing.frequency[0], processing.frequency[1]);
  const frequencyEnd = Math.max(processing.frequency[0], processing.frequency[1]);
  const start = Math.min(left.length - 1, Math.floor(frequencyStart * left.length));
  const end = Math.min(left.length, Math.max(start + 1, Math.ceil(frequencyEnd * left.length)));
  let signal = 0;
  for (let index = start; index < end; index += 1) signal = Math.max(signal, left[index] ?? 0);
  if (signal <= 1e-6) return 0;
  const lower = processing.bounds[0];
  const upper = processing.bounds[1];
  if (Math.abs(upper - lower) <= 1e-6) return signal >= upper ? 1 : 0;
  return MathUtils.clamp((signal - lower) / (upper - lower), 0, 1);
}

/**
 * A deterministic, bounded force approximation for WE's noise-based
 * turbulence operator. It perturbs velocity rather than teleporting sprite
 * positions, so it composes with gravity/drag and remains frame-step safe.
 */
/** Curl of a coherent vector potential. Differentiating the same potential
 * across axes avoids unrelated scalar-noise pushes. This is a compatibility
 * kernel; WE's closed CPU noise kernel and random sequence remain unverified. */
export function particleCurlNoise(x: number, y: number, z: number): [number, number, number] {
  const epsilon = 0.01;
  const n = (component: number, a: number, b: number, c: number) => particleNoise.noise(
    a + component * 31.7, b + component * 17.3, c + component * 11.9,
  );
  const derivative = (component: number, axis: number) => {
    const p = [x, y, z], q = [x, y, z];
    p[axis] += epsilon; q[axis] -= epsilon;
    return (n(component, p[0], p[1], p[2]) - n(component, q[0], q[1], q[2])) / (2 * epsilon);
  };
  return [derivative(2, 1) - derivative(1, 2), derivative(0, 2) - derivative(2, 0), derivative(1, 0) - derivative(0, 1)];
}

export function particleTurbulenceVelocityVector(
  time: number, speed: number, phase: number, scale: number, timeScale: number,
  mask: readonly [number, number, number], deltaSeconds: number,
  position: readonly [number, number, number] = [0, 0, 0],
): [number, number, number] {
  const dt = Math.min(0.25, Math.max(0, Number.isFinite(deltaSeconds) ? deltaSeconds : 0));
  const amplitude = Math.max(0, Number.isFinite(speed) ? speed : 0);
  if (dt === 0 || amplitude === 0) return [0, 0, 0];
  const spatial = Number.isFinite(scale) ? scale : 0;
  const temporal = (Number.isFinite(time) ? time : 0) * (Number.isFinite(timeScale) ? timeScale : 1);
  const curl = particleCurlNoise(position[0] * spatial + temporal + phase, position[1] * spatial + phase * 0.7, position[2] * spatial + phase * 1.3);
  const length = Math.hypot(...curl);
  if (length < 1e-8) return [0, 0, 0];
  return curl.map((value, axis) => value / length * amplitude * Math.max(-1, Math.min(1, mask[axis] ?? 0)) * dt) as [number, number, number];
}

/** Scalar compatibility interface; the runtime evaluates the field once per
 * particle, using the scene clock rather than restarting noise at each birth. */
export function particleTurbulenceVelocityDelta(
  time: number, speed: number, phase: number, scale: number, timeScale: number,
  mask: readonly [number, number, number], axis: number, deltaSeconds: number,
  position: readonly [number, number, number] = [0, 0, 0],
) {
  return particleTurbulenceVelocityVector(time, speed, phase, scale, timeScale, mask, deltaSeconds, position)[axis] ?? 0;
}

function randomWave(age: number, frequency: number, phase: number, scale: [number, number]) {
  const amount = Math.sin(age * frequency * Math.PI * 2 + phase) * 0.5 + 0.5;
  return scale[0] + (scale[1] - scale[0]) * amount;
}

function hsvToRgb(hue: number, saturation: number, value: number): [number, number, number] {
  const h = ((hue % 1) + 1) % 1 * 6;
  const chroma = value * saturation;
  const x = chroma * (1 - Math.abs(h % 2 - 1));
  const match = value - chroma;
  const rgb = h < 1 ? [chroma, x, 0]
    : h < 2 ? [x, chroma, 0]
      : h < 3 ? [0, chroma, x]
        : h < 4 ? [0, x, chroma]
          : h < 5 ? [x, 0, chroma]
            : [chroma, 0, x];
  return rgb.map((channel) => Math.min(1, Math.max(0, channel + match))) as [number, number, number];
}


function particleMaterialBrightness(source: ParticleNodeIR) {
  const value = Number(source.material?.constants.ui_editor_properties_overbright ?? 1);
  return Number.isFinite(value) ? Math.max(0, value) : 1;
}
