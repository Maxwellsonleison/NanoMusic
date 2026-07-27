import * as THREE from "three";
import type { PuppetModel } from "./scenePuppet.ts";

function puppetBoneOrder(model: PuppetModel) {
  const state = new Uint8Array(model.bones.length);
  const order: number[] = [];
  const visit = (boneIndex: number) => {
    if (state[boneIndex] === 2) return;
    if (state[boneIndex] === 1) throw new Error(`Puppet 骨骼 ${boneIndex} 构成循环父链`);
    state[boneIndex] = 1;
    const parent = model.bones[boneIndex].parent;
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
  const boneOrder = puppetBoneOrder(model);
  const globalBindMatrices = model.bones.map(() => new THREE.Matrix4());
  for (const boneIndex of boneOrder) {
    const parent = model.bones[boneIndex].parent;
    if (parent >= 0) globalBindMatrices[boneIndex].multiplyMatrices(globalBindMatrices[parent], localBindMatrices[boneIndex]);
    else globalBindMatrices[boneIndex].copy(localBindMatrices[boneIndex]);
  }
  const inverseBindMatrices = globalBindMatrices.map((source) => {
    const matrix = source.clone();
    if (Math.abs(matrix.determinant()) < 1e-8) throw new Error("Puppet bind matrix 不可逆");
    return matrix.invert();
  });
  return { boneOrder, localBindMatrices, globalBindMatrices, inverseBindMatrices };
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
