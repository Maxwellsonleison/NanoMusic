// CPU-only state: math objects and owned numeric arrays; no geometry, renderer,
// materials, DOM, device clock or GPU upload flags cross this boundary.
import { Matrix4, Vector3, Quaternion, MathUtils } from "three";
import { evaluateProperty, type PuppetAnimationLayerIR } from "./sceneIr.ts";
import { genericImage2PuppetSurfaceBasis, samplePuppetTrack, samplePuppetTrackFrames, type PuppetAnimation, type PuppetAnimationEvent, type PuppetModel } from "./scenePuppet.ts";
import { advancePuppetLayerClock, createPuppetBindPose, puppetEulerToQuaternion, setPuppetLayerClockPlayback, type PuppetLayerClock } from "./scenePuppetPose.ts";

export type ScenePuppetState = {
  model: PuppetModel;
  positions: Float32Array<ArrayBuffer>;
  normals: Float32Array<ArrayBuffer>;
  tangents: Float32Array<ArrayBuffer>;
  boneOrder: number[];
  animationBoneOrder: number[];
  localBindMatrices: Matrix4[];
  /** Global bind-space transforms are retained for attachment conformance
   * diagnostics. They are deliberately separate from the inverse matrices
   * used by CPU skinning. */
  globalBindMatrices: Matrix4[];
  inverseBindMatrices: Matrix4[];
  animationById: Map<number, PuppetAnimation>;
  layers: Array<{ source: PuppetAnimationLayerIR; clock: PuppetLayerClock; consumedAnimationEvents: Set<string> }>;
  lastAnimationEvents: Array<{ animationId: number; name: string; timeSeconds: number }>;
  worldPoseMatrices: Matrix4[];
  poseMatrices: Matrix4[];
};

export function createScenePuppet(model: PuppetModel, layers: PuppetAnimationLayerIR[]): ScenePuppetState {
  const animationById = new Map(model.animations.map((animation) => [animation.id, animation]));
  const { boneOrder, animationBoneOrder, localBindMatrices, globalBindMatrices, inverseBindMatrices } = createPuppetBindPose(model);
  return {
    model,
    positions: new Float32Array(model.positions),
    normals: new Float32Array(model.positions.length),
    tangents: new Float32Array(model.positions.length),
    boneOrder,
    animationBoneOrder,
    localBindMatrices,
    globalBindMatrices,
    inverseBindMatrices,
    animationById,
    layers: layers.map((source) => ({
      source,
      clock: { playback: source.initialPlayback === "stopped" ? "stopped" : "running", elapsedSeconds: 0 },
      consumedAnimationEvents: new Set<string>(),
    })),
    lastAnimationEvents: [],
    worldPoseMatrices: model.bones.map(() => new Matrix4()),
    poseMatrices: model.bones.map(() => new Matrix4()),
  };
}

function crossedPuppetAnimationEvents(animation: PuppetAnimation, previousSeconds: number, nextSeconds: number) {
  if (nextSeconds <= previousSeconds || animation.events.length === 0) return [] as PuppetAnimationEvent[];
  const cycleSeconds = animation.frameCount / animation.fps;
  if (!Number.isFinite(cycleSeconds) || cycleSeconds <= 0) return [] as PuppetAnimationEvent[];
  const periodSeconds = animation.mode === "mirror" ? cycleSeconds * 2 : cycleSeconds;
  const firstCycle = Math.max(0, Math.floor(previousSeconds / periodSeconds));
  const lastCycle = Math.min(firstCycle + 128, Math.floor(nextSeconds / periodSeconds));
  const crossings: PuppetAnimationEvent[] = [];
  for (let cycle = firstCycle; cycle <= lastCycle; cycle += 1) {
    for (const event of animation.events) {
      const eventSeconds = Math.min(Math.max(0, event.timeSeconds), cycleSeconds);
      const absoluteSeconds = cycle * periodSeconds + eventSeconds;
      if (absoluteSeconds > previousSeconds + 1e-8 && absoluteSeconds <= nextSeconds + 1e-8) crossings.push(event);
    }
  }
  return crossings;
}

function trackHasAuthoredTransform(track: PuppetAnimation["tracks"][number]) {
  const values = track.keyframes;
  for (let offset = 0; offset < values.length; offset += 9) {
    const positionOrRotation = Math.max(
      Math.abs(values[offset]), Math.abs(values[offset + 1]), Math.abs(values[offset + 2]),
      Math.abs(values[offset + 3]), Math.abs(values[offset + 4]), Math.abs(values[offset + 5]),
    );
    const scaleIsZero = Math.max(Math.abs(values[offset + 6]), Math.abs(values[offset + 7]), Math.abs(values[offset + 8])) <= 1e-6;
    const scaleIsOne = Math.max(Math.abs(values[offset + 6] - 1), Math.abs(values[offset + 7] - 1), Math.abs(values[offset + 8] - 1)) <= 1e-6;
    if (positionOrRotation > 1e-6 || (!scaleIsZero && !scaleIsOne)) return true;
  }
  return false;
}

function samplePuppetCurve(curves: PuppetAnimation["blendCurves"], boneIndex: number, left: number, right: number, blend: number) {
  const values = curves[boneIndex]?.values;
  if (!values || values.length === 0) return 1;
  const a = values[Math.min(left, values.length - 1)];
  const b = values[Math.min(right, values.length - 1)];
  const value = a + (b - a) * blend;
  return Number.isFinite(value) ? Math.max(0, value) : 1;
}

export function advanceScenePuppet(
  puppet: ScenePuppetState,
  deltaSeconds: number,
  sceneElapsedSeconds: number,
  userPropertyValues: Readonly<Record<string, unknown>>,
  freezePose = false,
) {
  // MDLV0023 uses the same bind-pose/inverse-bind skinning convention as the
  // other supported MDL profiles.  Its earlier static shortcut skipped the
  // final affine chain entirely, so attached body parts could never follow
  // their animation layers.
  const emittedEvents: Array<{ animationId: number; name: string; timeSeconds: number }> = [];
  // MDLA event delivery belongs to the producer layer's cursor. Advance all
  // visible producers first, then release any statically-mapped consumers.
  for (const runtimeLayer of puppet.layers) {
    const { source: layer } = runtimeLayer;
    if (!evaluateProperty(layer.visible, sceneElapsedSeconds, userPropertyValues)) continue;
    const animation = puppet.animationById.get(layer.animationId);
    if (!animation || runtimeLayer.clock.playback !== "running") continue;
    const previousSeconds = runtimeLayer.clock.elapsedSeconds;
    runtimeLayer.clock = advancePuppetLayerClock(runtimeLayer.clock, deltaSeconds, evaluateProperty(layer.rate, sceneElapsedSeconds, userPropertyValues));
    for (const event of crossedPuppetAnimationEvents(animation, previousSeconds, runtimeLayer.clock.elapsedSeconds)) {
      emittedEvents.push({ animationId: animation.id, name: event.name, timeSeconds: event.timeSeconds });
    }
  }
  const emittedNames = new Set(emittedEvents.map((event) => event.name));
  for (const runtimeLayer of puppet.layers) {
    const trigger = runtimeLayer.source.startOnAnimationEvent;
    if (!trigger || !emittedNames.has(trigger.name)) continue;
    const key = `${trigger.name}:${runtimeLayer.source.animationId}`;
    if (trigger.once && runtimeLayer.consumedAnimationEvents.has(key)) continue;
    runtimeLayer.clock = setPuppetLayerClockPlayback(runtimeLayer.clock, "running");
    if (trigger.once) runtimeLayer.consumedAnimationEvents.add(key);
  }
  puppet.lastAnimationEvents = emittedEvents;
  const activeLayers = puppet.layers.flatMap((runtimeLayer) => {
    const { source: layer } = runtimeLayer;
    // A statically declared SceneScript init() may intentionally hold an
    // animation layer at its reference frame until an engine event resumes
    // it. `stop()` freezes that layer at frame zero; it does not remove its
    // pose from the skeleton. Dropping it changes the bind chain and can pull
    // independently attached head/hair meshes apart.
    if (!evaluateProperty(layer.visible, sceneElapsedSeconds, userPropertyValues)) return [];
    const animation = puppet.animationById.get(layer.animationId);
    if (!animation) return [];
    const blend = MathUtils.clamp(evaluateProperty(layer.blend, sceneElapsedSeconds, userPropertyValues), 0, 1);
    if (blend <= 0) return [];
    // A sprite-sheet Puppet has two authored animation channels: MDLA changes
    // mesh pose while TEXS changes the sampled cell.  Keeping the layer clock
    // running but sampling pose at t=0 is an acceptance-only isolation mode;
    // it is not a fallback and cannot affect ordinary playback.
    return [{ layer, animation, blend, sampleElapsedSeconds: freezePose ? 0 : runtimeLayer.clock.elapsedSeconds }];
  });
  // MDLA layers are not averaged pose clips. A non-additive layer supplies
  // one absolute frame-zero replacement pose for each authored bone; every
  // visible layer then contributes only its frame-zero delta. Additive layers
  // therefore cannot dilute the body anchor before their own event starts.
  // This is the same replacement-plus-delta model used by open-wallpaper-
  // engine's WPPuppet runtime and preserves stopped layers at their frame 0.
  const localPosition = new Vector3();
  const localRotation = new Quaternion();
  const localScale = new Vector3();
  const targetPosition = new Vector3();
  const targetRotation = new Quaternion();
  const targetScale = new Vector3();
  const basePosition = new Vector3();
  const baseScale = new Vector3();
  const leftRotation = new Quaternion();
  const rightRotation = new Quaternion();
  const baseRotation = new Quaternion();
  const inverseBaseRotation = new Quaternion();
  const deltaRotation = new Quaternion();
  const weightedRotation = new Quaternion();
  const localPose = new Matrix4();
  for (const boneIndex of puppet.animationBoneOrder) {
    puppet.localBindMatrices[boneIndex].decompose(localPosition, localRotation, localScale);
    const replacement = activeLayers.find(({ layer, animation, blend, sampleElapsedSeconds }) => {
      if (layer.additive) return false;
      const track = animation.tracks[boneIndex];
      if (!track || !trackHasAuthoredTransform(track)) return false;
      // A non-additive MDLA track becomes the frame-zero replacement only
      // while its own sampled blend/scalar curves actually contribute.  The
      // Wallpaper Engine layer contract is per-bone: an authored track whose
      // curve is at zero must not replace a lower layer's base pose merely
      // because it exists in the animation file.
      const frameSample = samplePuppetTrackFrames(animation, track, sampleElapsedSeconds);
      return Math.max(0,
        blend
        * samplePuppetCurve(animation.blendCurves, boneIndex, frameSample.left, frameSample.right, frameSample.blend)
        * samplePuppetCurve(animation.scalarCurves, boneIndex, frameSample.left, frameSample.right, frameSample.blend),
      ) > 0;
    });
    if (replacement) {
      const track = replacement.animation.tracks[boneIndex];
      basePosition.set(track.keyframes[0], track.keyframes[1], track.keyframes[2]);
      baseScale.set(track.keyframes[6], track.keyframes[7], track.keyframes[8]);
      puppetEulerToQuaternion(baseRotation, track.keyframes[3], track.keyframes[4], track.keyframes[5]);
      localPosition.copy(basePosition);
      localScale.copy(baseScale);
      localRotation.copy(baseRotation);
    }
    for (let layerIndex = 0; layerIndex < activeLayers.length; layerIndex += 1) {
      const { layer, animation, blend, sampleElapsedSeconds } = activeLayers[layerIndex];
      const track = animation?.tracks[boneIndex];
      if (!track || track.keyframes.length < 9 || !trackHasAuthoredTransform(track)) continue;
      const transform = samplePuppetTrack(animation, track, sampleElapsedSeconds);
      const frameSample = samplePuppetTrackFrames(animation, track, sampleElapsedSeconds);
      targetPosition.set(transform[0], transform[1], transform[2]);
      targetScale.set(transform[6], transform[7], transform[8]);
      const keyframes = track.keyframes;
      const leftOffset = frameSample.left * 9;
      const rightOffset = frameSample.right * 9;
      puppetEulerToQuaternion(leftRotation, keyframes[leftOffset + 3], keyframes[leftOffset + 4], keyframes[leftOffset + 5]);
      puppetEulerToQuaternion(rightRotation, keyframes[rightOffset + 3], keyframes[rightOffset + 4], keyframes[rightOffset + 5]);
      targetRotation.copy(leftRotation).slerp(rightRotation, frameSample.blend);
      basePosition.set(keyframes[0], keyframes[1], keyframes[2]);
      baseScale.set(keyframes[6], keyframes[7], keyframes[8]);
      puppetEulerToQuaternion(baseRotation, keyframes[3], keyframes[4], keyframes[5]);
      // MDLA blend/scalar curves are contribution weights, not a normalized
      // layer mix.  The reference implementation only clamps the lower bound;
      // authored values above one are meaningful and must not be flattened.
      const deltaWeight = Math.max(0,
        blend
        * samplePuppetCurve(animation.blendCurves, boneIndex, frameSample.left, frameSample.right, frameSample.blend)
        * samplePuppetCurve(animation.scalarCurves, boneIndex, frameSample.left, frameSample.right, frameSample.blend),
      );
      targetPosition.sub(basePosition);
      targetScale.sub(baseScale);
      localPosition.addScaledVector(targetPosition, deltaWeight);
      localScale.addScaledVector(targetScale, deltaWeight);
      inverseBaseRotation.copy(baseRotation).invert();
      deltaRotation.copy(targetRotation).multiply(inverseBaseRotation);
      weightedRotation.identity().slerp(deltaRotation, deltaWeight);
      localRotation.multiply(weightedRotation);
    }
    localPose.compose(localPosition, localRotation, localScale);
    const parent = puppet.model.bones[boneIndex].animationParent ?? puppet.model.bones[boneIndex].parent;
    if (parent >= 0) puppet.worldPoseMatrices[boneIndex].multiplyMatrices(puppet.worldPoseMatrices[parent], localPose);
    else puppet.worldPoseMatrices[boneIndex].copy(localPose);
    puppet.poseMatrices[boneIndex].multiplyMatrices(puppet.worldPoseMatrices[boneIndex], puppet.inverseBindMatrices[boneIndex]);
  }
  const output = puppet.positions;
  const normalOutput = puppet.normals;
  const tangentOutput = puppet.tangents;
  const { positions, skinIndices, skinWeights } = puppet.model;
  const genericImageBasis = genericImage2PuppetSurfaceBasis();
  for (let vertexIndex = 0; vertexIndex < positions.length / 3; vertexIndex += 1) {
    const x = positions[vertexIndex * 3];
    const y = positions[vertexIndex * 3 + 1];
    const z = positions[vertexIndex * 3 + 2];
    let skinnedX = 0;
    let skinnedY = 0;
    let skinnedZ = 0;
    const [normalX, normalY, normalZ] = genericImageBasis.normal;
    const [tangentX, tangentY, tangentZ] = genericImageBasis.tangent;
    let skinnedNormalX = 0;
    let skinnedNormalY = 0;
    let skinnedNormalZ = 0;
    let skinnedTangentX = 0;
    let skinnedTangentY = 0;
    let skinnedTangentZ = 0;
    for (let influence = 0; influence < 4; influence += 1) {
      const weight = skinWeights[vertexIndex * 4 + influence];
      if (weight <= 1e-6) continue;
      const elements = puppet.poseMatrices[skinIndices[vertexIndex * 4 + influence]].elements;
      skinnedX += (elements[0] * x + elements[4] * y + elements[8] * z + elements[12]) * weight;
      skinnedY += (elements[1] * x + elements[5] * y + elements[9] * z + elements[13]) * weight;
      skinnedZ += (elements[2] * x + elements[6] * y + elements[10] * z + elements[14]) * weight;
      skinnedNormalX += (elements[0] * normalX + elements[4] * normalY + elements[8] * normalZ) * weight;
      skinnedNormalY += (elements[1] * normalX + elements[5] * normalY + elements[9] * normalZ) * weight;
      skinnedNormalZ += (elements[2] * normalX + elements[6] * normalY + elements[10] * normalZ) * weight;
      skinnedTangentX += (elements[0] * tangentX + elements[4] * tangentY + elements[8] * tangentZ) * weight;
      skinnedTangentY += (elements[1] * tangentX + elements[5] * tangentY + elements[9] * tangentZ) * weight;
      skinnedTangentZ += (elements[2] * tangentX + elements[6] * tangentY + elements[10] * tangentZ) * weight;
    }
    output[vertexIndex * 3] = skinnedX;
    output[vertexIndex * 3 + 1] = skinnedY;
    output[vertexIndex * 3 + 2] = skinnedZ;
    normalOutput[vertexIndex * 3] = skinnedNormalX;
    normalOutput[vertexIndex * 3 + 1] = skinnedNormalY;
    normalOutput[vertexIndex * 3 + 2] = skinnedNormalZ;
    tangentOutput[vertexIndex * 3] = skinnedTangentX;
    tangentOutput[vertexIndex * 3 + 1] = skinnedTangentY;
    tangentOutput[vertexIndex * 3 + 2] = skinnedTangentZ;
  }
}

/** Restore a Puppet's animation cursors and skinned geometry to authored t=0. */
export function resetScenePuppet(puppet: ScenePuppetState, userPropertyValues: Readonly<Record<string, unknown>>) {
  for (const layer of puppet.layers) {
    layer.clock = {
      playback: layer.source.initialPlayback === "stopped" ? "stopped" : "running",
      elapsedSeconds: 0,
    };
    layer.consumedAnimationEvents.clear();
  }
  puppet.lastAnimationEvents = [];
  advanceScenePuppet(puppet, 0, 0, userPropertyValues);
}
