import * as THREE from "three";
import type { PuppetAnimation, PuppetModel } from "./scenePuppet.ts";
import type { PuppetAnimationLayerIR } from "./sceneIr.ts";

/**
 * MDLA angles are composed in the same order as Wallpaper Engine's reference
 * implementation: Z * Y * X.  Three's default `XYZ` produces the opposite
 * multiplication order for general (non-axis-aligned) rotations and pulls
 * independently skinned atlas pieces apart.
 */
export function puppetEulerToQuaternion(target: THREE.Quaternion, x: number, y: number, z: number) {
  return target.setFromEuler(new THREE.Euler(x, y, z, "ZYX"));
}

function puppetBoneOrder(model: PuppetModel, hierarchy: "bind" | "animation") {
  const state = new Uint8Array(model.bones.length);
  const order: number[] = [];
  const visit = (boneIndex: number) => {
    if (state[boneIndex] === 2) return;
    if (state[boneIndex] === 1) throw new Error(`Puppet 骨骼 ${boneIndex} 构成循环父链`);
    state[boneIndex] = 1;
    const bone = model.bones[boneIndex];
    const parent = hierarchy === "bind"
      ? bone.bindParent ?? bone.parent
      : bone.animationParent ?? bone.parent;
    if (parent >= 0) visit(parent);
    state[boneIndex] = 2;
    order.push(boneIndex);
  };
  for (let boneIndex = 0; boneIndex < model.bones.length; boneIndex += 1) visit(boneIndex);
  return order;
}

export function createPuppetBindPose(model: PuppetModel) {
  // Both known MDLS variants carry local reference transforms. Character-sheet
  // assembly is encoded by MDLA against this pose, so replacing it with frame
  // zero would leave old sheets in their deliberately scattered atlas layout.
  const localBindMatrices = model.bones.map(({ bindMatrix }) => new THREE.Matrix4().fromArray(bindMatrix));
  const boneOrder = puppetBoneOrder(model, "bind");
  // An MDLV0021 export may deliberately flatten the bind hierarchy while
  // preserving an animation hierarchy. Skinning must still visit animated
  // parents before their children even when the file's bone-array order does
  // not happen to be topological.
  const animationBoneOrder = puppetBoneOrder(model, "animation");
  const globalBindMatrices = model.bones.map(() => new THREE.Matrix4());
  for (const boneIndex of boneOrder) {
    const parent = model.bones[boneIndex].bindParent ?? model.bones[boneIndex].parent;
    if (parent >= 0) globalBindMatrices[boneIndex].multiplyMatrices(globalBindMatrices[parent], localBindMatrices[boneIndex]);
    else globalBindMatrices[boneIndex].copy(localBindMatrices[boneIndex]);
  }
  const inverseBindMatrices = globalBindMatrices.map((source) => {
    const matrix = source.clone();
    if (Math.abs(matrix.determinant()) < 1e-8) throw new Error("Puppet bind matrix 不可逆");
    return matrix.invert();
  });
  return { boneOrder, animationBoneOrder, localBindMatrices, globalBindMatrices, inverseBindMatrices };
}

export function calculatePuppetLayerBlendWeights(blends: readonly number[]) {
  const safeBlends = blends.map((value) => THREE.MathUtils.clamp(Number.isFinite(value) ? value : 0, 0, 1));
  const totalBlend = safeBlends.reduce((sum, value) => sum + value, 0);
  const baseWeights = new Array<number>(safeBlends.length).fill(0);
  let globalBlend = 1;
  if (totalBlend > 1) {
    globalBlend = 0;
    for (let index = 0; index < safeBlends.length; index += 1) baseWeights[index] = safeBlends[index] / totalBlend;
  } else {
    for (let index = safeBlends.length - 1; index >= 0; index -= 1) {
      baseWeights[index] = globalBlend * safeBlends[index];
      globalBlend *= 1 - safeBlends[index];
    }
  }
  return { globalBlend, baseWeights, deltaWeights: safeBlends };
}

/**
 * An MDAT attachment is a dynamic parent coordinate system. Scene children
 * retain their authored local transform below that parent; replacing the
 * child transform with the attachment alone loses its editor-authored pivot
 * and origin.
 */
export function composePuppetAttachmentLocal(attachmentLocal: THREE.Matrix4, childAuthoredLocal: THREE.Matrix4) {
  return attachmentLocal.clone().multiply(childAuthoredLocal);
}

/**
 * Resolve the complete Scene-local transform for a child attached to an MDAT
 * anchor. `boneWorldPose` is world only within the Puppet model; the Scene
 * object's own matrix is supplied later by Three's ordinary parent chain.
 *
 * Keeping the three factors explicit prevents two common attachment bugs:
 * using the final skin matrix (`pose * inverseBind`) drops the bind-space
 * anchor, while replacing the child matrix drops its authored origin/pivot.
 */
export function resolvePuppetAttachmentLocal(
  boneWorldPose: THREE.Matrix4,
  mdatBoneLocal: THREE.Matrix4,
  childAuthoredLocal: THREE.Matrix4,
) {
  return boneWorldPose.clone().multiply(mdatBoneLocal).multiply(childAuthoredLocal);
}

export type PuppetLayerPlayback = "running" | "paused" | "stopped";
export type PuppetLayerClock = { playback: PuppetLayerPlayback; elapsedSeconds: number };

export function initialPuppetLayerClock(
  layer: Pick<PuppetAnimationLayerIR, "initialFrameFraction" | "initialPlayback">,
  animation?: Pick<PuppetAnimation, "frameCount" | "fps">,
): PuppetLayerClock {
  return {
    playback: layer.initialPlayback ?? "running",
    elapsedSeconds: animation && layer.initialFrameFraction !== undefined ? layer.initialFrameFraction * animation.frameCount / animation.fps : 0,
  };
}

/** The MDLA0006 scalar table after the AABB is separate from blending.
 * It can be zero on moving bones or in the hundreds on an adjacent limb. */
export function puppetPoseWeight(
  animation: PuppetAnimation, boneIndex: number, frame: { left: number; right: number; blend: number }, strength: number,
) {
  const values = animation.blendCurves[boneIndex]?.values;
  if (!values?.length) return strength;
  const a = values[Math.min(frame.left, values.length - 1)];
  const b = values[Math.min(frame.right, values.length - 1)];
  const value = a + (b - a) * frame.blend;
  return Number.isFinite(value) ? Math.max(0, value) * strength : strength;
}

/**
 * Animation layers own a playback cursor. A Scene clock may continue while a
 * particular layer is paused or stopped, so layers cannot be sampled from one
 * shared elapsed value.
 */
export function advancePuppetLayerClock(clock: PuppetLayerClock, deltaSeconds: number, rate: number): PuppetLayerClock {
  if (clock.playback !== "running") return clock;
  const safeDelta = Number.isFinite(deltaSeconds) ? Math.max(0, deltaSeconds) : 0;
  const safeRate = Number.isFinite(rate) ? Math.max(0, rate) : 0;
  return { ...clock, elapsedSeconds: clock.elapsedSeconds + safeDelta * safeRate };
}

/** Applies the documented per-layer play/pause/stop cursor semantics. */
export function setPuppetLayerClockPlayback(clock: PuppetLayerClock, playback: PuppetLayerPlayback, frameSeconds?: number): PuppetLayerClock {
  const elapsedSeconds = Number.isFinite(frameSeconds)
    ? Math.max(0, frameSeconds!)
    : playback === "stopped" ? 0 : clock.elapsedSeconds;
  return { playback, elapsedSeconds };
}
