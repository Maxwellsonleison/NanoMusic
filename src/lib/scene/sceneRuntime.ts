import * as THREE from "three";
import type { AudioNodeIR, BuiltinEffectIR, GroupNodeIR, ImageNodeIR, ParticleNodeIR, PuppetAnimationLayerIR, RuntimeProperty, SceneIR, SceneDiagnostic } from "./sceneIr";
import { evaluateIrisOffset, evaluateProperty, evaluateScrollUv, evaluateSpriteSequenceFrame, isBuiltinEffectEnabled, partitionLocalShakeEffects, segmentOrderedLayerEffects } from "./sceneIr";
import { evaluateDynamicText } from "./sceneDynamicText.ts";
import type { SceneAudioFrame } from "./sceneAudioBridge";
import { silentSceneAudioFrame } from "./sceneAudioBridge";
import { buildSceneScriptCoverageReport, SceneScriptCoreRuntime } from "./sceneScriptCore.ts";
import type { SceneScriptCoverageReport, SceneScriptRuntimeHealthReport } from "./sceneScriptCore.ts";
import { createSceneScriptMediaSnapshot } from "./sceneScriptCompatibility.ts";
import type { SceneScriptMediaSnapshot } from "./sceneScriptCompatibility.ts";
import { PUPPET_ATLAS_FLIP_Y, parsePuppetModel, samplePuppetTrack, samplePuppetTrackFrames } from "./scenePuppet.ts";
import type { PuppetAnimation, PuppetModel } from "./scenePuppet.ts";
import { calculatePuppetLayerBlendWeights, createPuppetBindPose } from "./scenePuppetPose.ts";

export type TextureArtifact = {
  id: string;
  url: string;
  channelUrl?: string;
  colorSpace: string;
};

export type RuntimeLoadResult = {
  renderedNodes: number;
  renderedImageNodes: number;
  renderedParticleNodes: number;
  hasPrimaryLayer: boolean;
  overlayOnly: boolean;
  scriptCoverage: SceneScriptCoverageReport;
  scriptHealth: SceneScriptRuntimeHealthReport;
  diagnostics: SceneDiagnostic[];
};

type IrisEffectIR = Extract<BuiltinEffectIR, { kind: "iris" }>;
type WaterWaveEffectIR = Extract<BuiltinEffectIR, { kind: "water-wave" }>;
type FoliageSwayEffectIR = Extract<BuiltinEffectIR, { kind: "foliage-sway" }>;
type SwingEffectIR = Extract<BuiltinEffectIR, { kind: "swing" }>;
type WaterRippleEffectIR = Extract<BuiltinEffectIR, { kind: "water-ripple" }>;
type WaterFlowEffectIR = Extract<BuiltinEffectIR, { kind: "water-flow" }>;
type ShakeLocalEffectIR = Extract<BuiltinEffectIR, { kind: "shake-local" }>;
type GlitterEffectIR = Extract<BuiltinEffectIR, { kind: "glitter" }>;
type GodRaysEffectIR = Extract<BuiltinEffectIR, { kind: "god-rays" }>;
type BlurEffectIR = Extract<BuiltinEffectIR, { kind: "blur" }>;
type BlurPreciseEffectIR = Extract<BuiltinEffectIR, { kind: "blur-precise" }>;
type ScrollEffectIR = Extract<BuiltinEffectIR, { kind: "scroll" }>;
type LayerDisplacementOrder =
  | { kind: "iris"; index: number }
  | { kind: "water-wave"; index: number }
  | { kind: "foliage-sway" }
  | { kind: "swing" }
  | { kind: "water-ripple" };
type ShakeTextureBinding = { effect: ShakeLocalEffectIR; effectIndex: number; flowMap: THREE.Texture; opacityMask?: THREE.Texture };
type WaterFlowTextureBinding = { effect: WaterFlowEffectIR; flowMap: THREE.Texture; phase: THREE.Texture };
type GlitterTextureBinding = { effect: GlitterEffectIR; effectIndex: number; mask?: THREE.Texture };
type GodRaysTextureBinding = { effect: GodRaysEffectIR; effectIndex: number; mask?: THREE.Texture };
type BlurTextureBinding = { effect: BlurEffectIR; effectIndex: number; mask?: THREE.Texture };
type BlurPreciseTextureBinding = { effect: BlurPreciseEffectIR; effectIndex: number; mask?: THREE.Texture };
type LayerPipelineSegment =
  | { kind: "shake"; bindings: ShakeTextureBinding[] }
  | { kind: "displacement"; order: LayerDisplacementOrder[] }
  | { kind: "water-flow"; binding: WaterFlowTextureBinding }
  | { kind: "glitter"; binding: GlitterTextureBinding }
  | { kind: "god-rays"; binding: GodRaysTextureBinding }
  | { kind: "blur"; binding: BlurTextureBinding }
  | { kind: "blur-precise"; binding: BlurPreciseTextureBinding };

type RuntimeColorPass = {
  scene: THREE.Scene;
  camera: THREE.OrthographicCamera;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial | THREE.ShaderMaterial;
  target: THREE.WebGLRenderTarget;
};

type RuntimeNode = {
  id: string;
  source: ImageNodeIR;
  root: THREE.Object3D;
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial | THREE.ShaderMaterial>;
  texture: THREE.Texture;
  scrollEffect?: ScrollEffectIR;
  irisEffects: IrisEffectIR[];
  waterWaveEffects: WaterWaveEffectIR[];
  foliageSwayEffect?: FoliageSwayEffectIR;
  waterRippleEffect?: WaterRippleEffectIR;
  waterFlowEffect?: WaterFlowEffectIR;
  shakeEffects: ShakeLocalEffectIR[];
  shakeMaterials: THREE.ShaderMaterial[];
  glitterMaterials: THREE.ShaderMaterial[];
  godRaysMaterials: THREE.ShaderMaterial[];
  animationMaterials: THREE.ShaderMaterial[];
  waterFlowMaterial?: THREE.ShaderMaterial;
  colorPasses: RuntimeColorPass[];
  animatedImage: boolean;
  audioPrimary: boolean;
  dynamicText?: { lastValue: string; nextCheckAt: number };
  scriptText?: { property: RuntimeProperty<string>; lastValue: string };
  puppet?: RuntimePuppet;
};

type RuntimePuppet = {
  model: PuppetModel;
  geometry: THREE.BufferGeometry;
  positionAttribute: THREE.BufferAttribute;
  boneOrder: number[];
  localBindMatrices: THREE.Matrix4[];
  inverseBindMatrices: THREE.Matrix4[];
  animationById: Map<number, PuppetAnimation>;
  layers: PuppetAnimationLayerIR[];
  worldPoseMatrices: THREE.Matrix4[];
  poseMatrices: THREE.Matrix4[];
};

type RuntimeParticleNode = {
  source: ParticleNodeIR;
  points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  positions: Float32Array<ArrayBuffer>;
  basePositions: Float32Array<ArrayBuffer>;
  velocities: Float32Array<ArrayBuffer>;
  ages: Float32Array<ArrayBuffer>;
  lifetimes: Float32Array<ArrayBuffer>;
  phases: Float32Array<ArrayBuffer>;
  frequencies: Float32Array<ArrayBuffer>;
  oscillationScales: Float32Array<ArrayBuffer>;
  turbulenceSpeeds: Float32Array<ArrayBuffer>;
  baseSizes: Float32Array<ArrayBuffer>;
  rotations: Float32Array<ArrayBuffer>;
  angularVelocities: Float32Array<ArrayBuffer>;
  alphaFrequencies: Float32Array<ArrayBuffer>;
  alphaPhases: Float32Array<ArrayBuffer>;
  sizeFrequencies: Float32Array<ArrayBuffer>;
  sizePhases: Float32Array<ArrayBuffer>;
  frameSeeds: Float32Array<ArrayBuffer>;
  frames: Float32Array<ArrayBuffer>;
  stretches: Float32Array<ArrayBuffer>;
  activeCount: number;
  spawnAccumulator: number;
};

type RuntimeGroupNode = { source: GroupNodeIR; root: THREE.Object3D };
type RuntimeAudioNode = { source: AudioNodeIR; audio: HTMLAudioElement };

export type SceneAudioProvider = (deltaSeconds: number) => SceneAudioFrame;
export type SceneRuntimeOptions = { enableParticles?: boolean };

function createPuppetGeometry(model: PuppetModel) {
  const displayPositions = new Float32Array(model.positions.length);
  for (let index = 0; index < model.positions.length; index += 3) {
    displayPositions[index] = model.positions[index];
    displayPositions[index + 1] = -model.positions[index + 1];
    displayPositions[index + 2] = model.positions[index + 2];
  }
  const geometry = new THREE.BufferGeometry();
  const positionAttribute = new THREE.BufferAttribute(displayPositions, 3);
  positionAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute("position", positionAttribute);
  geometry.setAttribute("uv", new THREE.BufferAttribute(model.uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(model.indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, positionAttribute };
}

function createRuntimePuppet(model: PuppetModel, layers: PuppetAnimationLayerIR[]): RuntimePuppet {
  const { geometry, positionAttribute } = createPuppetGeometry(model);
  const animationById = new Map(model.animations.map((animation) => [animation.id, animation]));
  const { boneOrder, localBindMatrices, inverseBindMatrices } = createPuppetBindPose(model);
  return {
    model,
    positionAttribute,
    boneOrder,
    localBindMatrices,
    inverseBindMatrices,
    animationById,
    layers,
    worldPoseMatrices: model.bones.map(() => new THREE.Matrix4()),
    poseMatrices: model.bones.map(() => new THREE.Matrix4()),
    geometry,
  };
}

function updateRuntimePuppet(puppet: RuntimePuppet, elapsedSeconds: number, userPropertyValues: Readonly<Record<string, unknown>>) {
  const activeLayers = puppet.layers.flatMap((layer) => {
    if (!evaluateProperty(layer.visible, elapsedSeconds, userPropertyValues)) return [];
    const animation = puppet.animationById.get(layer.animationId);
    if (!animation) return [];
    const blend = THREE.MathUtils.clamp(evaluateProperty(layer.blend, elapsedSeconds, userPropertyValues), 0, 1);
    if (blend <= 0) return [];
    return [{ layer, animation, blend }];
  });
  const layerBlend = calculatePuppetLayerBlendWeights(activeLayers.map(({ blend }) => blend));
  const localPosition = new THREE.Vector3();
  const localRotation = new THREE.Quaternion();
  const localScale = new THREE.Vector3();
  const targetPosition = new THREE.Vector3();
  const targetRotation = new THREE.Quaternion();
  const targetScale = new THREE.Vector3();
  const basePosition = new THREE.Vector3();
  const baseScale = new THREE.Vector3();
  const leftRotation = new THREE.Quaternion();
  const rightRotation = new THREE.Quaternion();
  const baseRotation = new THREE.Quaternion();
  const inverseBaseRotation = new THREE.Quaternion();
  const deltaRotation = new THREE.Quaternion();
  const weightedRotation = new THREE.Quaternion();
  const identityRotation = new THREE.Quaternion();
  const localPose = new THREE.Matrix4();
  for (const boneIndex of puppet.boneOrder) {
    puppet.localBindMatrices[boneIndex].decompose(localPosition, localRotation, localScale);
    localPosition.multiplyScalar(layerBlend.globalBlend);
    localRotation.identity();
    localScale.setScalar(layerBlend.globalBlend);
    for (let layerIndex = 0; layerIndex < activeLayers.length; layerIndex += 1) {
      const { layer, animation } = activeLayers[layerIndex];
      const track = animation?.tracks[boneIndex];
      if (!track || track.keyframes.length < 9) continue;
      const rate = evaluateProperty(layer.rate, elapsedSeconds, userPropertyValues);
      const transform = samplePuppetTrack(animation, track, elapsedSeconds, rate);
      const frameSample = samplePuppetTrackFrames(animation, track, elapsedSeconds, rate);
      targetPosition.set(transform[0], transform[1], transform[2]);
      targetScale.set(transform[6], transform[7], transform[8]);
      const keyframes = track.keyframes;
      const leftOffset = frameSample.left * 9;
      const rightOffset = frameSample.right * 9;
      leftRotation.setFromEuler(new THREE.Euler(keyframes[leftOffset + 3], keyframes[leftOffset + 4], keyframes[leftOffset + 5], "XYZ"));
      rightRotation.setFromEuler(new THREE.Euler(keyframes[rightOffset + 3], keyframes[rightOffset + 4], keyframes[rightOffset + 5], "XYZ"));
      targetRotation.copy(leftRotation).slerp(rightRotation, frameSample.blend);
      basePosition.set(keyframes[0], keyframes[1], keyframes[2]);
      baseScale.set(keyframes[6], keyframes[7], keyframes[8]);
      baseRotation.setFromEuler(new THREE.Euler(keyframes[3], keyframes[4], keyframes[5], "XYZ"));
      const baseWeight = layerBlend.baseWeights[layerIndex];
      const deltaWeight = layerBlend.deltaWeights[layerIndex];
      localPosition.addScaledVector(targetPosition, deltaWeight);
      localPosition.addScaledVector(basePosition, baseWeight - deltaWeight);
      localScale.addScaledVector(targetScale, deltaWeight);
      localScale.addScaledVector(baseScale, baseWeight - deltaWeight);
      inverseBaseRotation.copy(baseRotation).invert();
      deltaRotation.copy(targetRotation).multiply(inverseBaseRotation);
      weightedRotation.identity().slerp(deltaRotation, deltaWeight);
      localRotation.multiply(weightedRotation);
      weightedRotation.identity().slerp(baseRotation, baseWeight);
      localRotation.multiply(weightedRotation);
    }
    localRotation.slerp(identityRotation, layerBlend.globalBlend);
    localPose.compose(localPosition, localRotation, localScale);
    const parent = puppet.model.bones[boneIndex].parent;
    if (parent >= 0) puppet.worldPoseMatrices[boneIndex].multiplyMatrices(puppet.worldPoseMatrices[parent], localPose);
    else puppet.worldPoseMatrices[boneIndex].copy(localPose);
    puppet.poseMatrices[boneIndex].multiplyMatrices(puppet.worldPoseMatrices[boneIndex], puppet.inverseBindMatrices[boneIndex]);
  }
  const output = puppet.positionAttribute.array as Float32Array;
  const { positions, skinIndices, skinWeights } = puppet.model;
  for (let vertexIndex = 0; vertexIndex < positions.length / 3; vertexIndex += 1) {
    const x = positions[vertexIndex * 3];
    const y = positions[vertexIndex * 3 + 1];
    const z = positions[vertexIndex * 3 + 2];
    let skinnedX = 0;
    let skinnedY = 0;
    let skinnedZ = 0;
    for (let influence = 0; influence < 4; influence += 1) {
      const weight = skinWeights[vertexIndex * 4 + influence];
      if (weight <= 1e-6) continue;
      const elements = puppet.poseMatrices[skinIndices[vertexIndex * 4 + influence]].elements;
      skinnedX += (elements[0] * x + elements[4] * y + elements[8] * z + elements[12]) * weight;
      skinnedY += (elements[1] * x + elements[5] * y + elements[9] * z + elements[13]) * weight;
      skinnedZ += (elements[2] * x + elements[6] * y + elements[10] * z + elements[14]) * weight;
    }
    output[vertexIndex * 3] = skinnedX;
    output[vertexIndex * 3 + 1] = -skinnedY;
    output[vertexIndex * 3 + 2] = skinnedZ;
  }
  puppet.positionAttribute.needsUpdate = true;
}

export class SceneRuntime {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20_000);
  private readonly nodes = new Map<string, RuntimeNode>();
  private readonly groupNodes = new Map<string, RuntimeGroupNode>();
  private readonly particleNodes = new Map<string, RuntimeParticleNode>();
  private readonly audioNodes = new Map<string, RuntimeAudioNode>();
  private readonly textures = new Set<THREE.Texture>();
  private readonly renderTargets = new Set<THREE.WebGLRenderTarget>();
  private atlasPixels = 0;
  private colorPassPixels = 0;
  private designSize: [number, number] = [1920, 1080];
  private width = 1;
  private height = 1;
  private debug = false;
  private debugRoot = new THREE.Group();
  private frameHandle: number | undefined;
  private lastFrameTime: number | undefined;
  private elapsedSeconds = 0;
  private playing = true;
  private dynamicContent = false;
  private suppressImageLayers = false;
  private audioProvider: SceneAudioProvider | undefined;
  private audioIntensity = 1;
  private audioFrame = silentSceneAudioFrame();
  private userPropertyValues: Record<string, unknown> = {};
  private readonly scriptCore = new SceneScriptCoreRuntime({ clockMode: "render-synchronized" });
  private mediaSnapshot = createSceneScriptMediaSnapshot({});
  private readonly enableParticles: boolean;
  private contextLost = false;
  private readonly pointerWorld = new THREE.Vector3();
  private readonly pointerScreen = new THREE.Vector2();
  private pointerActive = false;
  private pointerInsideCanvas = false;
  private updatePointerPosition(event: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    this.pointerInsideCanvas = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    const x = THREE.MathUtils.clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const y = THREE.MathUtils.clamp((event.clientY - rect.top) / rect.height, 0, 1);
    this.pointerScreen.set(x * this.designSize[0], y * this.designSize[1]);
    this.pointerWorld.set(
      this.camera.left + x * (this.camera.right - this.camera.left),
      this.camera.top - y * (this.camera.top - this.camera.bottom),
      0,
    );
    this.pointerActive = true;
    return true;
  }
  private readonly pointerMoveHandler = (event: PointerEvent) => {
    if (!this.updatePointerPosition(event)) return;
    const world = [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z] as const;
    const screen = [this.pointerScreen.x, this.pointerScreen.y] as const;
    const hoverChanged = this.scriptCore.pointerHover(this.pointerInsideCanvas ? this.hoverableNodeAtPointer() : undefined, world, screen);
    const dragChanged = this.scriptCore.pointerMove(world, this.designSize, screen);
    if (hoverChanged || dragChanged) {
      this.applyFrame();
      this.render();
    }
  };
  private readonly pointerDownHandler = (event: PointerEvent) => {
    if (event.button !== 0 || !this.updatePointerPosition(event)) return;
    const clickNodeId = this.clickableNodeAtPointer();
    const clickAction = clickNodeId ? this.scriptCore.pointerClick(
      clickNodeId,
      event.timeStamp / 1_000,
      [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z],
      [this.pointerScreen.x, this.pointerScreen.y],
    ) : undefined;
    if (clickAction?.kind === "toggle-scene-audio") this.toggleSceneAudio(clickAction.layerName);
    const dragNodeId = this.draggableNodeAtPointer();
    const inputHandled = dragNodeId && this.scriptCore.pointerDown(
      dragNodeId,
      [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z],
      [this.pointerScreen.x, this.pointerScreen.y],
      event.button,
    );
    if (inputHandled) {
      event.preventDefault();
      this.renderer.domElement.setPointerCapture?.(event.pointerId);
    }
    if (inputHandled || clickAction?.kind === "input-updated") { this.applyFrame(); this.render(); }
  };
  private readonly pointerUpHandler = (event: PointerEvent) => {
    const changed = this.scriptCore.pointerUp(
      [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z],
      [this.pointerScreen.x, this.pointerScreen.y],
      event.button,
    );
    if (this.renderer.domElement.hasPointerCapture?.(event.pointerId)) this.renderer.domElement.releasePointerCapture(event.pointerId);
    if (changed) { this.applyFrame(); this.render(); }
  };
  private readonly pointerLeaveHandler = () => {
    this.pointerActive = false;
    this.pointerInsideCanvas = false;
    if (this.scriptCore.pointerHover(undefined, [this.pointerWorld.x, this.pointerWorld.y, this.pointerWorld.z], [this.pointerScreen.x, this.pointerScreen.y])) { this.applyFrame(); this.render(); }
  };
  private readonly contextLostHandler = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.stopLoop();
  };
  private readonly contextRestoredHandler = () => {
    this.contextLost = false;
    this.render();
    this.startLoop();
  };
  private readonly visibilityHandler = () => {
    if (document.hidden) this.stopLoop();
    else this.startLoop();
  };

  constructor(canvas: HTMLCanvasElement, options: SceneRuntimeOptions = {}) {
    this.enableParticles = options.enableParticles !== false;
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.camera.position.set(0, 0, 10_000);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.debugRoot);
    canvas.addEventListener("webglcontextlost", this.contextLostHandler);
    canvas.addEventListener("webglcontextrestored", this.contextRestoredHandler);
    document.addEventListener("visibilitychange", this.visibilityHandler);
    window.addEventListener("pointermove", this.pointerMoveHandler, { passive: true });
    canvas.addEventListener("pointerdown", this.pointerDownHandler);
    canvas.addEventListener("pointerleave", this.pointerLeaveHandler);
    window.addEventListener("pointerup", this.pointerUpHandler);
    window.addEventListener("pointercancel", this.pointerUpHandler);
    window.addEventListener("blur", this.pointerLeaveHandler);
  }

  hasUsableContext() {
    return !this.contextLost && !this.renderer.getContext().isContextLost();
  }

  async load(ir: SceneIR, artifacts: Map<string, TextureArtifact>): Promise<RuntimeLoadResult> {
    this.clearScene();
    this.stopLoop();
    this.elapsedSeconds = 0;
    this.designSize = ir.designSize;
    this.userPropertyValues = { ...ir.userPropertyValues };
    this.scene.background = ir.clearColor[3] > 0
      ? new THREE.Color(ir.clearColor[0], ir.clearColor[1], ir.clearColor[2])
      : null;
    const diagnostics = [...ir.diagnostics];
    const imageNodes: ImageNodeIR[] = ir.nodes
      .filter((node): node is ImageNodeIR => node.kind === "image")
      .slice(0, 512)
      .map((node) => ({ ...node, effects: node.effects.filter((effect) => effect.kind === "scroll" || isBuiltinEffectEnabled(effect, ir.userPropertyValues)) }));
    const groupNodes = ir.nodes.filter((node): node is GroupNodeIR => node.kind === "group").slice(0, 512);
    const allParticleNodes = ir.nodes.filter((node) => node.kind === "particle").slice(0, 128);
    const audioNodes = ir.nodes.filter((node): node is AudioNodeIR => node.kind === "audio").slice(0, 32);
    const sourceParticleNodes = this.enableParticles ? allParticleNodes : [];
    const particleNodes: ParticleNodeIR[] = [];
    let particleBudget = 8_192;
    for (const node of sourceParticleNodes) {
      if (particleBudget <= 0) break;
      const maxCount = Math.min(node.preset.maxCount, particleBudget);
      particleNodes.push(maxCount === node.preset.maxCount ? node : { ...node, preset: { ...node.preset, maxCount } });
      particleBudget -= maxCount;
    }
    if (particleNodes.length < sourceParticleNodes.length || particleBudget === 0) {
      diagnostics.push({ code: "SceneParticleLimit", severity: "warning", message: "粒子数量达到全场 8192 个上限，超出部分已忽略。" });
    }
    if (!this.enableParticles && allParticleNodes.length > 0) {
      diagnostics.push({ code: "SceneParticlesDeferred", severity: "warning", message: `当前图层动画阶段已暂停 ${allParticleNodes.length} 个粒子节点。` });
    }
    if (imageNodes.length < ir.nodes.filter((node) => node.kind === "image").length) {
      diagnostics.push({ code: "SceneNodeLimit", severity: "warning", message: "静态图层超过 512 个，超出部分已忽略。" });
    }
    this.scriptCore.reset(ir.scriptInventory, ir.userPropertyValues);
    this.scriptCore.setMediaSnapshot(this.mediaSnapshot);
    const registeredNodeIds = new Set([
      ...imageNodes.map((node) => node.id),
      ...groupNodes.map((node) => node.id),
      ...particleNodes.map((node) => node.id),
      ...audioNodes.map((node) => node.id),
    ]);
    for (const node of ir.nodes) {
      if (registeredNodeIds.has(node.id)) this.scriptCore.registerNodeIdentity(node.id, node.name, {}, node.kind);
    }
    for (const node of imageNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {
      visible: evaluateProperty(node.visible, 0, this.userPropertyValues),
      origin: evaluateProperty(node.position, 0, this.userPropertyValues),
      scale: evaluateProperty(node.scale, 0, this.userPropertyValues),
      angles: evaluateProperty(node.rotation, 0, this.userPropertyValues),
      opacity: evaluateProperty(node.opacity, 0, this.userPropertyValues),
      color: evaluateProperty(node.color, 0, this.userPropertyValues),
      brightness: evaluateProperty(node.brightness, 0, this.userPropertyValues),
    }, node.kind);
    for (const node of groupNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {
      visible: evaluateProperty(node.visible, 0, this.userPropertyValues),
      origin: evaluateProperty(node.position, 0, this.userPropertyValues),
      scale: evaluateProperty(node.scale, 0, this.userPropertyValues),
      angles: evaluateProperty(node.rotation, 0, this.userPropertyValues),
    }, node.kind);
    for (const node of particleNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {
      visible: evaluateProperty(node.visible, 0, this.userPropertyValues),
      origin: evaluateProperty(node.position, 0, this.userPropertyValues),
    }, node.kind);
    for (const node of audioNodes) this.scriptCore.registerNodeIdentity(node.id, node.name, {}, node.kind);
    const scriptRegistrations = imageNodes.flatMap((node) => [
      this.scriptCore.register(node.id, ["visible"], node.visible),
      this.scriptCore.register(node.id, ["position", "origin"], node.position),
      this.scriptCore.register(node.id, ["scale"], node.scale),
      this.scriptCore.register(node.id, ["angles", "rotation"], node.rotation),
      this.scriptCore.register(node.id, ["alpha", "opacity"], node.opacity),
      this.scriptCore.register(node.id, ["color"], node.color),
      this.scriptCore.register(node.id, ["brightness"], node.brightness),
      node.rasterText ? this.scriptCore.register(node.id, ["text"], node.rasterText.valueProperty) : undefined,
      ...node.effects.flatMap((effect) => (effect.scriptBindings ?? []).map((binding) => this.scriptCore.register(node.id, [binding.bindingPath], binding.value))),
    ]).concat(groupNodes.flatMap((node) => [
      this.scriptCore.register(node.id, ["visible"], node.visible),
      this.scriptCore.register(node.id, ["position", "origin"], node.position),
      this.scriptCore.register(node.id, ["scale"], node.scale),
      this.scriptCore.register(node.id, ["angles", "rotation"], node.rotation),
    ]), particleNodes.flatMap((node) => [
      this.scriptCore.register(node.id, ["visible"], node.visible),
      this.scriptCore.register(node.id, ["position", "origin"], node.position),
    ])).filter((registration) => registration !== undefined);
    const mappedScripts = scriptRegistrations.filter((registration) => registration.status === "mapped");
    const mappedAudioScripts = mappedScripts.filter((registration) => registration.profile === "audio-host-vm");
    const mappedInputScripts = mappedScripts.filter((registration) => registration.profile === "origin-drag" || registration.profile === "input-event-vm");
    const mappedHoverScripts = mappedScripts.filter((registration) => registration.profile === "hover-scale");
    const mappedMediaScripts = mappedScripts.filter((registration) => registration.profile === "media-text" || registration.profile === "media-playback" || registration.profile === "media-timeline" || registration.profile === "media-event-vm");
    const mappedAudioClickScripts = mappedScripts.filter((registration) => registration.profile === "double-click-audio");
    const deferredScripts = scriptRegistrations.filter((registration) => registration.status === "deferred");
    const rejectedScripts = scriptRegistrations.filter((registration) => registration.status === "rejected");
    const scriptCoverage = buildSceneScriptCoverageReport(ir.scriptInventory, scriptRegistrations);
    if (mappedScripts.length > 0) diagnostics.push({ code: "SceneScriptCoreMapped", severity: "warning", message: `已将 ${mappedScripts.length} 个属性绑定映射到受限 SceneScript Core；支持用户属性事件、有界 shared 和只读 getLayer，仍仅允许绑定级写回。` });
    if (mappedAudioScripts.length > 0) diagnostics.push({ code: "SceneScriptAudioMapped", severity: "warning", message: `其中 ${mappedAudioScripts.length} 个绑定通过只读 Audio Host Adapter 进入 Opcode VM，支持 16/32/64 频段且仅使用 NanoMusic 当前曲目频谱。` });
    if (mappedInputScripts.length > 0) diagnostics.push({ code: "SceneScriptInputMapped", severity: "warning", message: `其中 ${mappedInputScripts.length} 个绑定使用受限拖拽或输入事件 VM；仅命中所属图层时分发指针事件，thisLayer 写入仅能进入绑定所有权队列。` });
    if (mappedHoverScripts.length > 0) diagnostics.push({ code: "SceneScriptHoverMapped", severity: "warning", message: `其中 ${mappedHoverScripts.length} 个 scale 绑定已将 WEMath 悬停插值编译为 Opcode VM Intrinsic。` });
    if (mappedMediaScripts.length > 0) diagnostics.push({ code: "SceneScriptMediaMapped", severity: "warning", message: `其中 ${mappedMediaScripts.length} 个媒体绑定通过只读 Media Host 与事件进入 Opcode VM，仅使用 NanoMusic 应用内媒体快照，不读取系统媒体会话。` });
    if (mappedAudioClickScripts.length > 0) diagnostics.push({ code: "SceneScriptAudioClickMapped", severity: "warning", message: `其中 ${mappedAudioClickScripts.length} 个双击绑定通过 Input Event VM Action Queue 切换独立 Scene 音效；该音效不会进入 NanoMusic 音乐频谱。` });
    if (deferredScripts.length > 0) diagnostics.push({ code: "SceneScriptCoreDeferred", severity: "warning", message: `${deferredScripts.length} 个脚本绑定超出首版 Core 语法或 Host API 白名单，继续使用静态值。` });
    if (rejectedScripts.length > 0) diagnostics.push({ code: "SceneScriptCoreRejected", severity: "warning", message: `${rejectedScripts.length} 个脚本绑定命中拒绝策略，未进入执行器。` });
    if (scriptCoverage.inventoryBindings > 0) diagnostics.push({
      code: "SceneScriptCoverage",
      severity: "warning",
      message: `SceneScript 覆盖：${scriptCoverage.mappedBindings}/${scriptCoverage.inventoryBindings} 映射（Opcode VM ${scriptCoverage.opcodeVmBindings}，Legacy Runtime ${scriptCoverage.legacyRuntimeBindings}，profile 编译器 ${scriptCoverage.profileFastCompilerBindings}，静态翻译 ${scriptCoverage.translatedStaticFallback}，延后 ${scriptCoverage.deferredBindings}，拒绝 ${scriptCoverage.rejectedBindings}）。`,
    });
    const sceneQueryDiagnostics = this.scriptCore.sceneQueryDiagnostics;
    if (sceneQueryDiagnostics.duplicateLayerNames.length > 0) diagnostics.push({
      code: "SceneScriptDuplicateLayerNames",
      severity: "warning",
      message: `${sceneQueryDiagnostics.duplicateLayerNames.length} 个 Scene 图层名称重复；getLayer(name) 按原始场景顺序返回首个图层。`,
    });
    if (sceneQueryDiagnostics.truncated) diagnostics.push({
      code: "SceneScriptLayerQueryLimit",
      severity: "warning",
      message: `SceneScript 图层查询限制为前 ${sceneQueryDiagnostics.indexedLayers} 层，共 ${sceneQueryDiagnostics.totalLayers} 层；超出部分不暴露给脚本。`,
    });
    this.scriptCore.advance(0, new Date(), this.audioFrame, this.audioIntensity);
    const scriptHealth = this.scriptCore.runtimeHealth;
    if (scriptHealth.status !== "healthy") {
      const latest = scriptHealth.recentFaults.at(-1);
      diagnostics.push({
        code: scriptHealth.status === "isolated" ? "SceneScriptRuntimeIsolated" : "SceneScriptRuntimeDegraded",
        severity: "warning",
        nodeId: latest?.nodeId,
        message: `SceneScript 运行健康度 ${scriptHealth.status}：${scriptHealth.faultedBindings} 个绑定累计 ${scriptHealth.totalFaultEvents} 次故障，${scriptHealth.disabledBindings} 个绑定禁用，${scriptHealth.isolatedHandlers} 个处理器隔离${latest ? `；最近故障 ${latest.domain}/${latest.handler ?? "unknown"}: ${latest.message}` : ""}。`,
      });
    }
    for (const node of imageNodes) applyEffectScriptBindings(node, 0, this.userPropertyValues);
    const loader = new THREE.TextureLoader();
    const loadedByUrl = new Map<string, THREE.Texture>();
    const loadedPuppetBuffers = new Map<string, ArrayBuffer>();
    for (const node of audioNodes) {
      const path = node.sourcePaths[0];
      const artifact = artifacts.get(path.toLocaleLowerCase());
      if (!artifact) {
        diagnostics.push({ code: "SceneAudioArtifactMissing", severity: "warning", nodeId: node.id, message: `Scene 音效 ${path} 缺少缓存资源，已跳过。` });
        continue;
      }
      const audio = new Audio(artifact.url);
      audio.preload = "none";
      audio.volume = node.volume;
      audio.loop = node.loop;
      this.audioNodes.set(node.id, { source: node, audio });
      if (!node.startSilent) diagnostics.push({ code: "SceneAudioAutoplaySuppressed", severity: "warning", nodeId: node.id, message: `Scene 音效 ${node.name ?? node.id} 的自动播放已禁用，仅允许用户手势触发。` });
    }
    const loadMaskTexture = async (maskTextureId: string, nodeId: string, effectName: "Iris" | "WaterWave" | "FoliageSway" | "Swing" | "WaterRipple" | "Shake" | "Glitter" | "GodRays" | "Blur" | "BlurPrecise") => {
      const maskArtifact = artifacts.get(maskTextureId.toLocaleLowerCase());
      if (!maskArtifact) {
        diagnostics.push({ code: `${effectName}MaskArtifactMissing`, severity: "warning", nodeId, message: `${effectName} 遮罩 ${maskTextureId} 缺少转换文件，该局部效果已隔离。` });
        return undefined;
      }
      const maskUrl = maskArtifact.channelUrl ?? maskArtifact.url;
      let mask = loadedByUrl.get(maskUrl);
      if (mask) return mask;
      try {
        mask = await loader.loadAsync(maskUrl);
        mask.colorSpace = THREE.LinearSRGBColorSpace;
        mask.minFilter = THREE.LinearFilter;
        mask.magFilter = THREE.LinearFilter;
        mask.generateMipmaps = false;
        loadedByUrl.set(maskUrl, mask);
        this.textures.add(mask);
        return mask;
      } catch (error) {
        diagnostics.push({ code: `${effectName}MaskLoadFailed`, severity: "warning", nodeId, message: `${effectName} 遮罩 ${maskTextureId} 加载失败：${String(error)}` });
        return undefined;
      }
    };
    const loadEffectTexture = async (textureId: string, nodeId: string, effectName: string, repeat = true) => {
      const artifact = artifacts.get(textureId.toLocaleLowerCase());
      if (!artifact) {
        diagnostics.push({ code: `${effectName}TextureArtifactMissing`, severity: "warning", nodeId, message: `${effectName} 纹理 ${textureId} 缺少转换文件，该局部效果已隔离。` });
        return undefined;
      }
      const cacheKey = `effect-data:${repeat ? "repeat" : "clamp"}:${artifact.url}`;
      let texture = loadedByUrl.get(cacheKey);
      if (texture) return texture;
      try {
        texture = await loader.loadAsync(artifact.url);
        texture.colorSpace = THREE.NoColorSpace;
        texture.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        texture.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        texture.minFilter = THREE.LinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.generateMipmaps = false;
        loadedByUrl.set(cacheKey, texture);
        this.textures.add(texture);
        return texture;
      } catch (error) {
        diagnostics.push({ code: `${effectName}TextureLoadFailed`, severity: "warning", nodeId, message: `${effectName} 纹理 ${textureId} 加载失败：${String(error)}` });
        return undefined;
      }
    };
    for (const node of groupNodes) {
      const root = new THREE.Object3D();
      root.name = node.name ?? node.id;
      root.visible = evaluateProperty(node.visible, 0, this.userPropertyValues);
      const position = evaluateProperty(node.position, 0, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, 0, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, 0, this.userPropertyValues);
      root.position.set(position[0], position[1], position[2]);
      root.scale.set(scale[0], scale[1], scale[2]);
      root.rotation.set(THREE.MathUtils.degToRad(rotation[0]), THREE.MathUtils.degToRad(rotation[1]), THREE.MathUtils.degToRad(rotation[2]));
      this.groupNodes.set(node.id, { source: node, root });
    }
    for (const node of imageNodes) {
      const artifact = node.rasterText ? undefined : artifacts.get(node.textureId.toLocaleLowerCase());
      if (!node.rasterText && !artifact) {
        const primary = node.id === ir.primaryLayerId;
        diagnostics.push({
          code: primary ? "PrimaryTextureArtifactMissing" : "TextureArtifactMissing",
          severity: "warning",
          nodeId: node.id,
          message: primary
            ? `主背景节点 ${node.name ?? node.id} 的纹理 ${node.textureId} 未生成可显示缓存，已保持项目预览回退。`
            : `节点 ${node.name ?? node.id} 缺少可显示纹理。`,
        });
        continue;
      }
      let texture: THREE.Texture | undefined;
      let initialDynamicTextValue: string | undefined;
      if (node.rasterText) {
        try {
          const fontArtifact = node.rasterText.fontPath ? artifacts.get(node.rasterText.fontPath.toLocaleLowerCase()) : undefined;
          initialDynamicTextValue = node.rasterText.dynamicBinding
            ? evaluateDynamicText(node.rasterText.dynamicBinding, new Date())
            : evaluateProperty(node.rasterText.valueProperty, 0, this.userPropertyValues);
          texture = await createRasterTextTexture(node, fontArtifact, initialDynamicTextValue);
          texture.minFilter = THREE.LinearFilter;
          texture.magFilter = THREE.LinearFilter;
          texture.generateMipmaps = false;
          this.textures.add(texture);
        } catch (error) {
          diagnostics.push({ code: "TextRasterFailed", severity: "warning", nodeId: node.id, message: `文本节点 ${node.name ?? node.id} 栅格化失败：${String(error)}` });
          continue;
        }
      } else if (artifact) {
        texture = loadedByUrl.get(artifact.url);
        if (!texture) {
          try {
            texture = await loader.loadAsync(artifact.url);
            texture.colorSpace = artifact.colorSpace === "linear" ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
            texture.minFilter = THREE.LinearFilter;
            texture.magFilter = THREE.LinearFilter;
            texture.generateMipmaps = false;
            loadedByUrl.set(artifact.url, texture);
            this.textures.add(texture);
          } catch (error) {
            const primary = node.id === ir.primaryLayerId;
            diagnostics.push({
              code: primary ? "PrimaryTextureLoadFailed" : "TextureLoadFailed",
              severity: "warning",
              nodeId: node.id,
              message: `${primary ? "主背景" : ""}纹理 ${node.textureId} 加载失败：${String(error)}`,
            });
            continue;
          }
        }
      }
      if (!texture) continue;
      const scrollEffects = node.effects.filter((effect): effect is ScrollEffectIR => effect.kind === "scroll");
      if (scrollEffects.length > 1) {
        diagnostics.push({ code: "ScrollEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 包含 ${scrollEffects.length} 个 Scroll；当前仅执行第一组。` });
      }
      let nodeTexture = texture;
      if (node.sequence || scrollEffects.length > 0) {
        nodeTexture = texture.clone();
        nodeTexture.needsUpdate = true;
        if (node.sequence) {
          const initialFrame = evaluateSpriteSequenceFrame(node.sequence, 0).frame;
          const textureSize = node.sequence.textureSize;
          if (initialFrame && textureSize) {
            nodeTexture.repeat.set(initialFrame.width / textureSize[0], initialFrame.height / textureSize[1]);
            nodeTexture.offset.set(initialFrame.x / textureSize[0], 1 - (initialFrame.y + initialFrame.height) / textureSize[1]);
          } else {
            nodeTexture.repeat.set(1 / node.sequence.columns, 1 / node.sequence.rows);
          }
        }
        if (scrollEffects.length > 0) {
          nodeTexture.wrapS = THREE.RepeatWrapping;
          nodeTexture.wrapT = THREE.RepeatWrapping;
        }
        this.textures.add(nodeTexture);
      }
      const image = nodeTexture.image as { width?: number; height?: number } | undefined;
      const firstSequenceFrame = node.sequence ? evaluateSpriteSequenceFrame(node.sequence, 0).frame : undefined;
      const imageWidth = firstSequenceFrame?.width ?? (image?.width || node.size[0]) / (node.sequence?.columns ?? 1);
      const imageHeight = firstSequenceFrame?.height ?? (image?.height || node.size[1]) / (node.sequence?.rows ?? 1);
      const [planeWidth, planeHeight] = fittedSize(node.size[0], node.size[1], imageWidth, imageHeight, node.fitMode);
      let geometry: THREE.BufferGeometry = new THREE.PlaneGeometry(planeWidth, planeHeight);
      let puppet: RuntimePuppet | undefined;
      let skipPuppetNode = false;
      if (node.puppetPath && !node.sequence) {
        const puppetArtifact = artifacts.get(node.puppetPath.toLocaleLowerCase());
        if (!puppetArtifact) {
          skipPuppetNode = true;
          diagnostics.push({ code: "PuppetArtifactMissing", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 Puppet ${node.puppetPath} 缺少缓存资源；为避免显示完整 atlas，已跳过该节点。` });
        } else {
          try {
            let source = loadedPuppetBuffers.get(puppetArtifact.url);
            if (!source) {
              const response = await fetch(puppetArtifact.url);
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              source = await response.arrayBuffer();
              loadedPuppetBuffers.set(puppetArtifact.url, source);
            }
            const layers = node.puppetAnimationLayers ?? [];
            const model = parsePuppetModel(source, layers.map((layer) => layer.animationId));
            puppet = createRuntimePuppet(model, layers);
            updateRuntimePuppet(puppet, 0, this.userPropertyValues);
            geometry.dispose();
            geometry = puppet.geometry;
            const mappedAnimationIds = new Set(model.animations.map((animation) => animation.id));
            const missingAnimationIds = layers.map((layer) => layer.animationId).filter((id) => !mappedAnimationIds.has(id));
            diagnostics.push({
              code: layers.length > 0 && missingAnimationIds.length === 0 ? "PuppetAnimationMapped" : "PuppetMeshMapped",
              severity: "warning",
              nodeId: node.id,
              message: layers.length > 0 && missingAnimationIds.length === 0
                ? `节点 ${node.name ?? node.id} 已按 ${model.version}/${model.skeletonVersion}/${model.animationVersion}（${model.codecProfile}）映射 Puppet 网格、${model.bones.length} 根骨骼和 ${model.animations.length} 组稠密动画。`
                : `节点 ${node.name ?? node.id} 已按 ${model.version}/${model.skeletonVersion}/${model.animationVersion}（${model.codecProfile}）映射 Puppet 变形网格；${missingAnimationIds.length > 0 ? `动画 ${missingAnimationIds.join(", ")} 无法解析，` : ""}保持安全静态姿态。`,
            });
            if (layers.some((layer) => layer.additive)) diagnostics.push({ code: "PuppetAdditiveLayerMapped", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的叠加 Puppet 动画已按参考姿态增量合成。` });
            if (node.puppetCropOffset && (Math.abs(node.puppetCropOffset[0]) > 1e-6 || Math.abs(node.puppetCropOffset[1]) > 1e-6)) diagnostics.push({ code: "PuppetCropMetadataPreserved", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 cropoffset 已保留为资产诊断元数据；渲染按 MDLS/MDLA 网格空间执行，不把编辑器裁剪元数据重复施加到顶点。` });
          } catch (error) {
            puppet = undefined;
            skipPuppetNode = true;
            diagnostics.push({ code: "PuppetDecodeFailed", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 Puppet 解码失败；为避免显示完整 atlas，已隔离该节点：${String(error)}` });
          }
        }
      }
      if (skipPuppetNode) {
        geometry.dispose();
        continue;
      }
      const color = evaluateProperty(node.color, 0, this.userPropertyValues);
      const brightness = Math.max(0, evaluateProperty(node.brightness, 0, this.userPropertyValues));
      const sourceIrisEffects = node.effects.filter((effect): effect is IrisEffectIR => effect.kind === "iris");
      if (sourceIrisEffects.length > 2) {
        diagnostics.push({ code: "IrisEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的遮罩位移超过 2 层，超出部分已隔离。` });
      }
      const irisBindings: { effect: IrisEffectIR; mask: THREE.Texture }[] = [];
      for (const irisEffect of sourceIrisEffects.slice(0, 2)) {
        const mask = await loadMaskTexture(irisEffect.maskTextureId, node.id, "Iris");
        if (mask) irisBindings.push({ effect: irisEffect, mask });
      }
      const sourceWaterWaveEffects = node.effects.filter((effect): effect is WaterWaveEffectIR => effect.kind === "water-wave");
      if (sourceWaterWaveEffects.length > 8) {
        diagnostics.push({ code: "WaterWaveEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 包含 ${sourceWaterWaveEffects.length} 组 WaterWaves；当前兼容上限为 8 组。` });
      }
      const waterWaveBindings: { effect: WaterWaveEffectIR; mask: THREE.Texture }[] = [];
      for (const waveEffect of sourceWaterWaveEffects.slice(0, 8)) {
        const mask = await loadMaskTexture(waveEffect.maskTextureId, node.id, "WaterWave");
        if (mask) waterWaveBindings.push({ effect: waveEffect, mask });
      }
      const waterWaveTargets: THREE.WebGLRenderTarget[] = [];
      if (waterWaveBindings.length > 0) {
        try {
          for (let offset = 0; offset < waterWaveBindings.length; offset += 4) {
            waterWaveTargets.push(this.createMaskAtlas(waterWaveBindings.slice(offset, offset + 4).map(({ mask }) => mask)));
          }
        } catch (error) {
          for (const target of waterWaveTargets) {
            this.renderTargets.delete(target);
            this.atlasPixels -= target.width * target.height;
            target.dispose();
          }
          waterWaveBindings.length = 0;
          waterWaveTargets.length = 0;
          diagnostics.push({ code: "WaterWaveAtlasFailed", severity: "warning", nodeId: node.id, message: `WaterWaves 遮罩打包失败，已隔离该节点的波动效果：${String(error)}` });
        }
      }
      if (waterWaveTargets.length > 0) {
        diagnostics.push({ code: "WaterWaveAtlasPacked", severity: "warning", nodeId: node.id, message: `已将 ${waterWaveBindings.length} 组 WaterWaves 遮罩打包为 ${waterWaveTargets.length} 张 RGBA 图集。` });
      }
      const sourceFoliageEffects = node.effects.filter((effect): effect is FoliageSwayEffectIR => effect.kind === "foliage-sway");
      if (sourceFoliageEffects.length > 1) diagnostics.push({ code: "FoliageSwayEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 FoliageSway UV 效果。" });
      const foliageEffect = sourceFoliageEffects[0];
      const foliageMask = foliageEffect ? await loadMaskTexture(foliageEffect.maskTextureId, node.id, "FoliageSway") : undefined;
      const foliageBinding = foliageEffect && foliageMask ? { effect: foliageEffect, mask: foliageMask } : undefined;
      const sourceSwingEffects = node.effects.filter((effect): effect is SwingEffectIR => effect.kind === "swing");
      if (sourceSwingEffects.length > 1) diagnostics.push({ code: "SwingEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 Swing 位移效果。" });
      const swingEffect = sourceSwingEffects[0];
      const swingMask = swingEffect ? await loadMaskTexture(swingEffect.maskTextureId, node.id, "Swing") : undefined;
      const swingBinding = swingEffect && swingMask ? { effect: swingEffect, mask: swingMask } : undefined;
      const sourceRippleEffects = node.effects.filter((effect): effect is WaterRippleEffectIR => effect.kind === "water-ripple");
      if (sourceRippleEffects.length > 1) diagnostics.push({ code: "WaterRippleEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 WaterRipple 效果。" });
      const rippleEffect = sourceRippleEffects[0];
      const rippleMask = rippleEffect ? await loadMaskTexture(rippleEffect.maskTextureId, node.id, "WaterRipple") : undefined;
      const rippleNormal = rippleEffect ? await loadEffectTexture(rippleEffect.normalTextureId, node.id, "WaterRippleNormal") : undefined;
      const rippleBinding = rippleEffect && rippleMask && rippleNormal ? { effect: rippleEffect, mask: rippleMask, normal: rippleNormal } : undefined;
      const sourceGlitterEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "glitter" ? [{ effect, effectIndex }] : []);
      if (sourceGlitterEntries.length > 4) diagnostics.push({ code: "GlitterEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 4 组 Glitter，超出部分已隔离。" });
      const glitterBindings: GlitterTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceGlitterEntries.slice(0, 4)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "Glitter") : undefined;
        if (effect.maskTextureId && !mask) continue;
        glitterBindings.push({ effect, effectIndex, mask });
      }
      const sourceGodRaysEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "god-rays" ? [{ effect, effectIndex }] : []);
      if (sourceGodRaysEntries.length > 2) diagnostics.push({ code: "GodRaysEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 2 组 GodRays，超出部分已隔离。" });
      const godRaysBindings: GodRaysTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceGodRaysEntries.slice(0, 2)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "GodRays") : undefined;
        if (effect.maskTextureId && !mask) continue;
        godRaysBindings.push({ effect, effectIndex, mask });
      }
      const sourceBlurEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "blur" ? [{ effect, effectIndex }] : []);
      if (sourceBlurEntries.length > 2) diagnostics.push({ code: "BlurEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 2 组标准 Blur，超出部分已隔离。" });
      const blurBindings: BlurTextureBinding[] = [];
      for (const { effect, effectIndex } of sourceBlurEntries.slice(0, 2)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "Blur") : undefined;
        if (effect.maskTextureId && !mask) continue;
        blurBindings.push({ effect, effectIndex, mask });
      }
      const sourcePreciseBlurEntries = node.effects.flatMap((effect, effectIndex) => effect.kind === "blur-precise" ? [{ effect, effectIndex }] : []);
      if (sourcePreciseBlurEntries.length > 2) diagnostics.push({ code: "BlurPreciseEffectLimit", severity: "warning", nodeId: node.id, message: "每图层最多启用 2 组 BlurPrecise，超出部分已隔离。" });
      const preciseBlurBindings: BlurPreciseTextureBinding[] = [];
      for (const { effect, effectIndex } of sourcePreciseBlurEntries.slice(0, 2)) {
        const mask = effect.maskTextureId ? await loadMaskTexture(effect.maskTextureId, node.id, "BlurPrecise") : undefined;
        if (effect.maskTextureId && !mask) continue;
        preciseBlurBindings.push({ effect, effectIndex, mask });
      }
      const shakePartition = partitionLocalShakeEffects(node.effects);
      const sourceShakeEntries = [...shakePartition.before, ...shakePartition.after].sort((left, right) => left.effectIndex - right.effectIndex);
      if (sourceShakeEntries.length > 5) {
        diagnostics.push({ code: "ShakeEffectChainLimit", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 包含 ${sourceShakeEntries.length} 组 Shake；当前局部位移上限为 5 组。` });
      }
      const shakeBindings: ShakeTextureBinding[] = [];
      for (const { effect: shakeEffect, effectIndex } of sourceShakeEntries.slice(0, 5)) {
        const flowMap = await loadEffectTexture(shakeEffect.flowTextureId, node.id, "ShakeFlowMap", false);
        if (!flowMap) continue;
        let opacityMask: THREE.Texture | undefined;
        if (shakeEffect.opacityTextureId) {
          opacityMask = await loadMaskTexture(shakeEffect.opacityTextureId, node.id, "Shake");
          if (!opacityMask) continue;
        }
        shakeBindings.push({ effect: shakeEffect, effectIndex, flowMap, opacityMask });
      }
      const sourceFlowEffects = node.effects.filter((effect): effect is WaterFlowEffectIR => effect.kind === "water-flow");
      if (sourceFlowEffects.length > 1) diagnostics.push({ code: "WaterFlowEffectLimit", severity: "warning", nodeId: node.id, message: "每图层仅启用首个 WaterFlow 颜色 Pass。" });
      const flowEffect = sourceFlowEffects[0];
      const flowMap = flowEffect ? await loadEffectTexture(flowEffect.flowTextureId, node.id, "WaterFlowMap", false) : undefined;
      const flowPhase = flowEffect ? await loadEffectTexture(flowEffect.phaseTextureId, node.id, "WaterFlowPhase") : undefined;
      const flowBinding = flowEffect && flowMap && flowPhase ? { effect: flowEffect, flowMap, phase: flowPhase } : undefined;
      const flowEffectIndex = shakePartition.waterFlowIndex;
      const tint = new THREE.Color(color[0] * brightness, color[1] * brightness, color[2] * brightness);
      const opacity = THREE.MathUtils.clamp(evaluateProperty(node.opacity, 0, this.userPropertyValues), 0, 1);
      const hasDisplacementEffects = irisBindings.length > 0 || waterWaveBindings.length > 0 || foliageBinding !== undefined || swingBinding !== undefined || rippleBinding !== undefined;
      const displacementByEffectIndex = new Map<number, LayerDisplacementOrder>();
      irisBindings.forEach(({ effect }, index) => displacementByEffectIndex.set(node.effects.indexOf(effect), { kind: "iris", index }));
      waterWaveBindings.forEach(({ effect }, index) => displacementByEffectIndex.set(node.effects.indexOf(effect), { kind: "water-wave", index }));
      if (foliageBinding) displacementByEffectIndex.set(node.effects.indexOf(foliageBinding.effect), { kind: "foliage-sway" });
      if (swingBinding) displacementByEffectIndex.set(node.effects.indexOf(swingBinding.effect), { kind: "swing" });
      if (rippleBinding) displacementByEffectIndex.set(node.effects.indexOf(rippleBinding.effect), { kind: "water-ripple" });
      const allDisplacementOrder = [...displacementByEffectIndex.entries()].sort(([left], [right]) => left - right).map(([, order]) => order);
      const shakeByEffectIndex = new Map(shakeBindings.map((binding) => [binding.effectIndex, binding]));
      const glitterByEffectIndex = new Map(glitterBindings.map((binding) => [binding.effectIndex, binding]));
      const godRaysByEffectIndex = new Map(godRaysBindings.map((binding) => [binding.effectIndex, binding]));
      const blurByEffectIndex = new Map(blurBindings.map((binding) => [binding.effectIndex, binding]));
      const preciseBlurByEffectIndex = new Map(preciseBlurBindings.map((binding) => [binding.effectIndex, binding]));
      const enabledEffectIndexes = new Set([...shakeByEffectIndex.keys(), ...displacementByEffectIndex.keys(), ...glitterByEffectIndex.keys(), ...godRaysByEffectIndex.keys(), ...blurByEffectIndex.keys(), ...preciseBlurByEffectIndex.keys()]);
      if (flowBinding && flowEffectIndex >= 0) enabledEffectIndexes.add(flowEffectIndex);
      const pipelineSegments: LayerPipelineSegment[] = [];
      for (const segment of segmentOrderedLayerEffects(node.effects, enabledEffectIndexes)) {
        if (segment.kind === "shake") {
          const bindings = segment.effectIndexes.flatMap((effectIndex) => {
            const binding = shakeByEffectIndex.get(effectIndex);
            return binding ? [binding] : [];
          }).filter((binding, index) => {
            if (index === 0 || !binding.opacityMask) return true;
            diagnostics.push({ code: "ShakeOpacitySamplerLimit", severity: "warning", nodeId: node.id, message: "连续 Shake 分段仅首组支持独立不透明度混合，后续带遮罩效果已隔离。" });
            return false;
          });
          if (bindings.length > 0) pipelineSegments.push({ kind: "shake", bindings });
        } else if (segment.kind === "displacement") {
          const order = segment.effectIndexes.flatMap((effectIndex) => {
            const displacement = displacementByEffectIndex.get(effectIndex);
            return displacement ? [displacement] : [];
          });
          if (order.length > 0) pipelineSegments.push({ kind: "displacement", order });
        } else if (segment.kind === "glitter") {
          const binding = glitterByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "glitter", binding });
        } else if (segment.kind === "god-rays") {
          const binding = godRaysByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "god-rays", binding });
        } else if (segment.kind === "blur") {
          const binding = blurByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "blur", binding });
        } else if (segment.kind === "blur-precise") {
          const binding = preciseBlurByEffectIndex.get(segment.effectIndexes[0]);
          if (binding) pipelineSegments.push({ kind: "blur-precise", binding });
        } else if (flowBinding) {
          pipelineSegments.push({ kind: "water-flow", binding: flowBinding });
        }
      }
      const mappedShakeBindings = pipelineSegments.flatMap((segment) => segment.kind === "shake" ? segment.bindings : []);
      let material: THREE.MeshBasicMaterial | THREE.ShaderMaterial | undefined;
      let waterFlowMaterial: THREE.ShaderMaterial | undefined;
      const shakeMaterials: THREE.ShaderMaterial[] = [];
      const glitterMaterials: THREE.ShaderMaterial[] = [];
      const godRaysMaterials: THREE.ShaderMaterial[] = [];
      const blurMaterials: THREE.ShaderMaterial[] = [];
      const animationMaterials: THREE.ShaderMaterial[] = [];
      const colorPasses: RuntimeColorPass[] = [];
      let layerInputBaseTexture = nodeTexture;
      const layerPassWidth = puppet ? node.size[0] : imageWidth;
      const layerPassHeight = puppet ? node.size[1] : imageHeight;
      if (puppet) {
        nodeTexture.flipY = PUPPET_ATLAS_FLIP_Y;
        nodeTexture.needsUpdate = true;
        // Wallpaper Engine keeps effects in character-sheet UV space and uses
        // the skinned Puppet mesh only for the final draw. Assembling to a full
        // rectangular layer before the effects makes transparent atlas padding
        // visible whenever an effect changes RGB/alpha, and clips animated
        // vertices at the temporary canvas boundary.
        diagnostics.push({
          code: "PuppetAtlasPipelineMapped",
          severity: "warning",
          nodeId: node.id,
          message: `节点 ${node.name ?? node.id} 已按“图集效果链 → Puppet 最终网格”顺序渲染，避免透明图集底色和本地画布裁剪泄漏。`,
        });
        diagnostics.push({ code: "PuppetTextureOriginMapped", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 的 Puppet 图集已按 MDL 底左 UV 约定采样，并保留图片加载器的行方向转换。` });
      }
      const persistentPassCount = 0;
      const requiresPipeline = pipelineSegments.some((segment) => segment.kind === "shake" || segment.kind === "water-flow" || segment.kind === "glitter" || segment.kind === "god-rays" || segment.kind === "blur" || segment.kind === "blur-precise")
        || (puppet !== undefined && pipelineSegments.length > 0);
      if (requiresPipeline) {
        const pipelineTargets: THREE.WebGLRenderTarget[] = [];
        const auxiliaryTargets: THREE.WebGLRenderTarget[] = [];
        try {
          let layerInputTexture = layerInputBaseTexture;
          let fullPassCount = 0;
          const appendPass = (passMaterial: THREE.ShaderMaterial) => {
            const targetIndex = fullPassCount % 2;
            let target = pipelineTargets[targetIndex];
            if (!target) {
              target = this.createColorPassTarget(layerPassWidth, layerPassHeight);
              pipelineTargets[targetIndex] = target;
            }
            colorPasses.push(createRuntimeColorPass(passMaterial, target));
            layerInputTexture = target.texture;
            fullPassCount += 1;
            return target;
          };
          for (const segment of pipelineSegments) {
            if (segment.kind === "shake") {
              const shakeMaterial = createShakeMaterial(layerInputTexture, segment.bindings);
              shakeMaterials.push(shakeMaterial);
              appendPass(shakeMaterial);
            } else if (segment.kind === "displacement") {
              const animationMaterial = createLayerAnimationMaterial(layerInputTexture, irisBindings.map(({ mask }) => mask), waterWaveBindings.map(({ effect }) => effect), waterWaveTargets.map(({ texture: atlas }) => atlas), foliageBinding, swingBinding, rippleBinding, layerPassWidth / layerPassHeight, segment.order, new THREE.Color(1, 1, 1), 1, true);
              animationMaterials.push(animationMaterial);
              appendPass(animationMaterial);
            } else if (segment.kind === "water-flow") {
              waterFlowMaterial = createWaterFlowMaterial(layerInputTexture, segment.binding.flowMap, segment.binding.phase, segment.binding.effect, new THREE.Color(1, 1, 1), 1, true);
              appendPass(waterFlowMaterial);
            } else if (segment.kind === "glitter") {
              const glitterMaterial = createGlitterMaterial(layerInputTexture, segment.binding.effect, segment.binding.mask, layerPassWidth / layerPassHeight);
              glitterMaterials.push(glitterMaterial);
              appendPass(glitterMaterial);
            } else if (segment.kind === "god-rays") {
              const sourceTexture = layerInputTexture;
              let halfTargetA = auxiliaryTargets[0];
              let halfTargetB = auxiliaryTargets[1];
              if (!halfTargetA) {
                halfTargetA = this.createColorPassTarget(layerPassWidth / 2, layerPassHeight / 2);
                auxiliaryTargets[0] = halfTargetA;
              }
              if (!halfTargetB) {
                halfTargetB = this.createColorPassTarget(layerPassWidth / 2, layerPassHeight / 2);
                auxiliaryTargets[1] = halfTargetB;
              }
              const prepareMaterial = createGodRaysPrepareMaterial(sourceTexture, segment.binding.effect, segment.binding.mask);
              godRaysMaterials.push(prepareMaterial);
              const castMaterial = createGodRaysCastMaterial(halfTargetA.texture, segment.binding.effect);
              godRaysMaterials.push(castMaterial);
              const blurHorizontalMaterial = createGaussianBlurMaterial(halfTargetB.texture, 1 / halfTargetB.width, 0);
              godRaysMaterials.push(blurHorizontalMaterial);
              const blurVerticalMaterial = createGaussianBlurMaterial(halfTargetA.texture, 0, 1 / halfTargetA.height);
              godRaysMaterials.push(blurVerticalMaterial);
              const combineMaterial = createGodRaysCombineMaterial(sourceTexture, halfTargetB.texture);
              godRaysMaterials.push(combineMaterial);
              colorPasses.push(createRuntimeColorPass(prepareMaterial, halfTargetA));
              colorPasses.push(createRuntimeColorPass(castMaterial, halfTargetB));
              colorPasses.push(createRuntimeColorPass(blurHorizontalMaterial, halfTargetA));
              colorPasses.push(createRuntimeColorPass(blurVerticalMaterial, halfTargetB));
              appendPass(combineMaterial);
            } else if (segment.kind === "blur-precise") {
              const sourceTexture = layerInputTexture;
              const horizontalMaterial = createGaussianBlurMaterial(sourceTexture, 0, 0, segment.binding.effect.kernel);
              blurMaterials.push(horizontalMaterial);
              const horizontalTarget = appendPass(horizontalMaterial);
              horizontalMaterial.uniforms.uStep.value.set(segment.binding.effect.scale[0] / horizontalTarget.width, 0);
              const verticalMaterial = segment.binding.mask || !segment.binding.effect.blurAlpha
                ? createPreciseBlurMaterial(horizontalTarget.texture, sourceTexture, segment.binding.mask, 0, segment.binding.effect.scale[1] / horizontalTarget.height, segment.binding.effect.kernel, segment.binding.effect.blurAlpha)
                : createGaussianBlurMaterial(horizontalTarget.texture, 0, segment.binding.effect.scale[1] / horizontalTarget.height, segment.binding.effect.kernel);
              blurMaterials.push(verticalMaterial);
              appendPass(verticalMaterial);
            } else {
              const sourceTexture = layerInputTexture;
              let quarterTargetA = auxiliaryTargets[2];
              let quarterTargetB = auxiliaryTargets[3];
              if (!quarterTargetA) {
                quarterTargetA = this.createColorPassTarget(layerPassWidth / 4, layerPassHeight / 4);
                auxiliaryTargets[2] = quarterTargetA;
              }
              if (!quarterTargetB) {
                quarterTargetB = this.createColorPassTarget(layerPassWidth / 4, layerPassHeight / 4);
                auxiliaryTargets[3] = quarterTargetB;
              }
              const copyMaterial = createTextureCopyMaterial(sourceTexture);
              const blurHorizontalMaterial = createGaussianBlurMaterial(quarterTargetA.texture, segment.binding.effect.scale[0] / quarterTargetA.width, 0, segment.binding.effect.kernel);
              const blurVerticalMaterial = createGaussianBlurMaterial(quarterTargetB.texture, 0, segment.binding.effect.scale[1] / quarterTargetB.height, segment.binding.effect.kernel);
              const combineMaterial = createBlurCombineMaterial(sourceTexture, quarterTargetA.texture, segment.binding.mask, segment.binding.effect.blurAlpha);
              blurMaterials.push(copyMaterial, blurHorizontalMaterial, blurVerticalMaterial, combineMaterial);
              colorPasses.push(createRuntimeColorPass(copyMaterial, quarterTargetA));
              colorPasses.push(createRuntimeColorPass(blurHorizontalMaterial, quarterTargetB));
              colorPasses.push(createRuntimeColorPass(blurVerticalMaterial, quarterTargetA));
              appendPass(combineMaterial);
            }
          }
          material = new THREE.MeshBasicMaterial({ map: layerInputTexture, color: tint, opacity, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
          const auxiliaryTargetCount = auxiliaryTargets.filter(Boolean).length;
          diagnostics.push({ code: "OrderedLayerEffectPipelineMapped", severity: "warning", nodeId: node.id, message: `已按原始顺序映射 ${pipelineSegments.length} 个图层动画分段，共用 ${pipelineTargets.length} 张全分辨率及 ${auxiliaryTargetCount} 张半/四分之一分辨率辅助目标。` });
        } catch (error) {
          for (const pass of colorPasses.slice(persistentPassCount)) {
            pass.geometry.dispose();
          }
          const failedMaterials = new Set<THREE.ShaderMaterial>(shakeMaterials);
          for (const glitterMaterial of glitterMaterials) failedMaterials.add(glitterMaterial);
          for (const godRaysMaterial of godRaysMaterials) failedMaterials.add(godRaysMaterial);
          for (const blurMaterial of blurMaterials) failedMaterials.add(blurMaterial);
          for (const animationMaterial of animationMaterials) failedMaterials.add(animationMaterial);
          if (waterFlowMaterial) failedMaterials.add(waterFlowMaterial);
          for (const failedMaterial of failedMaterials) failedMaterial.dispose();
          colorPasses.length = persistentPassCount;
          for (const target of [...pipelineTargets, ...auxiliaryTargets].filter((candidate): candidate is THREE.WebGLRenderTarget => candidate !== undefined)) {
            this.renderTargets.delete(target);
            this.colorPassPixels -= target.width * target.height;
            target.dispose();
          }
          shakeMaterials.length = 0;
          glitterMaterials.length = 0;
          godRaysMaterials.length = 0;
          animationMaterials.length = 0;
          waterFlowMaterial = undefined;
          material = undefined;
          diagnostics.push({ code: "LayerAnimationPipelineFailed", severity: "warning", nodeId: node.id, message: `图层动画 Ping-Pong Pass 创建失败，已回退安全基础动画：${String(error)}` });
        }
      }
      if (!material) {
        material = hasDisplacementEffects && !puppet
          ? createLayerAnimationMaterial(nodeTexture, irisBindings.map(({ mask }) => mask), waterWaveBindings.map(({ effect }) => effect), waterWaveTargets.map(({ texture: atlas }) => atlas), foliageBinding, swingBinding, rippleBinding, imageWidth / imageHeight, allDisplacementOrder, tint, opacity, false)
          : new THREE.MeshBasicMaterial({ map: layerInputBaseTexture, color: tint, opacity, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
        if (material instanceof THREE.ShaderMaterial) animationMaterials.push(material);
      }
      configureBlendMode(material, node.blendMode);
      const mesh = new THREE.Mesh(geometry, material);
      // Puppet vertices can move far outside their atlas/reference-pose bounds.
      // A stale static bounding sphere would make correctly reassembled parts
      // disappear when Three.js performs frustum culling.
      if (puppet) mesh.frustumCulled = false;
      mesh.renderOrder = node.zIndex;
      const root = new THREE.Object3D();
      root.name = node.name ?? node.id;
      root.visible = evaluateProperty(node.visible, 0, this.userPropertyValues);
      const position = evaluateProperty(node.position, 0, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, 0, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, 0, this.userPropertyValues);
      const anchorOffset = textAnchorOffset(node);
      root.position.set(position[0] + anchorOffset[0], position[1] + anchorOffset[1], position[2]);
      root.scale.set(scale[0], scale[1], scale[2]);
      root.rotation.set(
        THREE.MathUtils.degToRad(rotation[0]),
        THREE.MathUtils.degToRad(rotation[1]),
        THREE.MathUtils.degToRad(rotation[2]),
      );
      root.add(mesh);
      this.nodes.set(node.id, {
        id: node.id,
        source: node,
        root,
        mesh,
        texture: nodeTexture,
        scrollEffect: scrollEffects[0],
        irisEffects: irisBindings.map(({ effect }) => effect),
        waterWaveEffects: waterWaveBindings.map(({ effect }) => effect),
        foliageSwayEffect: foliageBinding?.effect,
        waterRippleEffect: rippleBinding?.effect,
        waterFlowEffect: flowBinding?.effect,
        shakeEffects: mappedShakeBindings.map(({ effect }) => effect),
        shakeMaterials,
        glitterMaterials,
        godRaysMaterials,
        animationMaterials,
        waterFlowMaterial,
        colorPasses,
        animatedImage: artifact ? /embedded\.gif(?:$|[?#])/i.test(artifact.url) : false,
        audioPrimary: false,
        dynamicText: node.rasterText?.dynamicBinding && initialDynamicTextValue !== undefined
          ? { lastValue: initialDynamicTextValue, nextCheckAt: 0 }
          : undefined,
        scriptText: node.rasterText && this.scriptCore.isMapped(node.rasterText.valueProperty) && initialDynamicTextValue !== undefined
          ? { property: node.rasterText.valueProperty, lastValue: initialDynamicTextValue }
          : undefined,
        puppet,
      });
    }
    for (const node of particleNodes) {
      try {
        let spriteTexture: THREE.Texture | undefined;
        let skipParticle = false;
        if (!node.textureId && node.fallbackShape === "skip") {
          diagnostics.push({ code: "ParticleTextureRequiredMissing", severity: "warning", nodeId: node.id, message: `粒子节点 ${node.name ?? node.id} 未解析到纹理且没有可靠替代，已跳过。` });
          skipParticle = true;
        }
        if (node.textureId) {
          const artifact = artifacts.get(node.textureId.toLocaleLowerCase());
          if (!artifact) {
            if (node.fallbackShape === "skip") {
              diagnostics.push({ code: "ParticleTextureRequiredMissing", severity: "warning", nodeId: node.id, message: `粒子纹理 ${node.textureId} 缺失且没有可靠替代，节点 ${node.name ?? node.id} 已跳过。` });
              skipParticle = true;
            } else {
              const fallbackName = node.fallbackShape === "soft-trail" ? "柔边拖尾" : "柔光圆点";
              diagnostics.push({ code: "ParticleTextureArtifactMissing", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 缺少转换文件，将使用${fallbackName}降级。` });
            }
          } else {
            spriteTexture = loadedByUrl.get(artifact.url);
            if (!spriteTexture) {
              try {
                spriteTexture = await loader.loadAsync(artifact.url);
                spriteTexture.colorSpace = artifact.colorSpace === "linear" ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
                spriteTexture.minFilter = THREE.LinearFilter;
                spriteTexture.magFilter = THREE.LinearFilter;
                spriteTexture.generateMipmaps = false;
                loadedByUrl.set(artifact.url, spriteTexture);
                this.textures.add(spriteTexture);
              } catch (error) {
                if (node.fallbackShape === "skip") {
                  diagnostics.push({ code: "ParticleTextureLoadFailed", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 加载失败且没有可靠替代，节点已跳过：${String(error)}` });
                  skipParticle = true;
                } else {
                  diagnostics.push({ code: "ParticleTextureLoadFailed", severity: "warning", nodeId: node.id, message: `粒子 Sprite ${node.textureId} 加载失败，将使用语义化降级：${String(error)}` });
                }
              }
            }
          }
        }
        if (skipParticle) continue;
        this.particleNodes.set(node.id, this.createParticleNode(node, spriteTexture));
      } catch (error) {
        diagnostics.push({ code: "ParticleRuntimeFailed", severity: "warning", nodeId: node.id, message: `粒子节点 ${node.name ?? node.id} 创建失败：${String(error)}` });
      }
    }
    for (const node of groupNodes) {
      const runtimeNode = this.groupNodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId ? this.groupNodes.get(node.parentId)?.root ?? this.nodes.get(node.parentId)?.root : undefined;
      (parent ?? this.scene).add(runtimeNode.root);
    }
    for (const node of imageNodes) {
      const runtimeNode = this.nodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId ? this.nodes.get(node.parentId)?.root ?? this.groupNodes.get(node.parentId)?.root : undefined;
      (parent ?? this.scene).add(runtimeNode.root);
    }
    for (const node of particleNodes) {
      const runtimeNode = this.particleNodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId
        ? this.nodes.get(node.parentId)?.root ?? this.groupNodes.get(node.parentId)?.root ?? this.particleNodes.get(node.parentId)?.points
        : undefined;
      (parent ?? this.scene).add(runtimeNode.points);
    }
    const primary = (ir.primaryLayerId ? this.nodes.get(ir.primaryLayerId) : undefined) ?? [...this.nodes.values()].sort((left, right) => {
      const leftArea = left.source.size[0] * left.source.size[1];
      const rightArea = right.source.size[0] * right.source.size[1];
      return rightArea - leftArea;
    })[0];
    if (primary) primary.audioPrimary = true;
    const hasPrimaryLayer = ir.primaryLayerId
      ? this.nodes.has(ir.primaryLayerId)
      : [...this.nodes.values()].some(({ source }) => source.size[0] >= this.designSize[0] * 0.7 && source.size[1] >= this.designSize[1] * 0.7);
    if (!hasPrimaryLayer && !diagnostics.some((diagnostic) => diagnostic.code === "PrimaryTextureArtifactMissing" || diagnostic.code === "PrimaryTextureLoadFailed")) {
      diagnostics.push({ code: "PrimaryVisualLayerMissing", severity: "warning", message: "缺少可覆盖画布的基础图片层，保持项目预览回退。" });
    }
    this.suppressImageLayers = !hasPrimaryLayer;
    const overlayOnly = this.suppressImageLayers && this.particleNodes.size > 0;
    if (this.suppressImageLayers) this.scene.background = null;
    this.rebuildDebugOverlay();
    this.dynamicContent = this.scriptCore.animatedBindings > 0 || this.particleNodes.size > 0 || (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage, puppet }) => animatedImage
      || puppet !== undefined
      || source.rasterText?.dynamicBinding !== undefined
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline" || (property.kind === "script" && property.timeline !== undefined)));
    this.applyFrame();
    this.resize(this.width, this.height);
    this.startLoop();
    return {
      renderedNodes: this.nodes.size + this.particleNodes.size,
      renderedImageNodes: this.nodes.size,
      renderedParticleNodes: this.particleNodes.size,
      hasPrimaryLayer,
      overlayOnly,
      scriptCoverage,
      scriptHealth,
      diagnostics,
    };
  }

  getSceneScriptHealth() {
    return this.scriptCore.runtimeHealth;
  }

  setPlaying(playing: boolean) {
    this.playing = playing;
    if (playing) this.startLoop();
    else {
      this.stopLoop();
      this.audioFrame = silentSceneAudioFrame();
      this.applyFrame();
      this.render();
    }
  }

  setAudioProvider(provider: SceneAudioProvider | undefined) {
    this.audioProvider = provider;
    this.dynamicContent = this.scriptCore.animatedBindings > 0 || this.particleNodes.size > 0 || (provider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage, puppet }) => animatedImage
      || puppet !== undefined
      || source.rasterText?.dynamicBinding !== undefined
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    if (provider) this.startLoop();
  }

  setAudioIntensity(intensity: number) {
    this.audioIntensity = THREE.MathUtils.clamp(Number.isFinite(intensity) ? intensity : 1, 0, 2);
    if (this.audioIntensity === 0) this.audioFrame = silentSceneAudioFrame();
    this.dynamicContent = this.scriptCore.animatedBindings > 0 || this.particleNodes.size > 0 || (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage, puppet }) => animatedImage
      || puppet !== undefined
      || source.rasterText?.dynamicBinding !== undefined
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    if (this.dynamicContent) this.startLoop();
    else this.stopLoop();
    this.applyFrame();
    this.render();
  }

  setMediaSnapshot(snapshot: Partial<SceneScriptMediaSnapshot>) {
    this.mediaSnapshot = createSceneScriptMediaSnapshot(snapshot);
    if (this.scriptCore.setMediaSnapshot(this.mediaSnapshot)) {
      this.applyFrame();
      this.render();
    }
  }

  setUserPropertyValues(values: Readonly<Record<string, unknown>>) {
    this.userPropertyValues = { ...values };
    this.syncSceneScriptNodeHosts();
    if (this.scriptCore.setUserPropertyValues(this.userPropertyValues)) {
      this.applyFrame();
      this.render();
    }
  }

  private syncSceneScriptNodeHosts() {
    for (const { source } of this.nodes.values()) this.scriptCore.registerNodeIdentity(source.id, source.name, {
      visible: evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      origin: evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues),
      scale: evaluateProperty(source.scale, this.elapsedSeconds, this.userPropertyValues),
      angles: evaluateProperty(source.rotation, this.elapsedSeconds, this.userPropertyValues),
      opacity: evaluateProperty(source.opacity, this.elapsedSeconds, this.userPropertyValues),
      color: evaluateProperty(source.color, this.elapsedSeconds, this.userPropertyValues),
      brightness: evaluateProperty(source.brightness, this.elapsedSeconds, this.userPropertyValues),
    }, source.kind);
    for (const { source } of this.groupNodes.values()) this.scriptCore.registerNodeIdentity(source.id, source.name, {
      visible: evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      origin: evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues),
      scale: evaluateProperty(source.scale, this.elapsedSeconds, this.userPropertyValues),
      angles: evaluateProperty(source.rotation, this.elapsedSeconds, this.userPropertyValues),
    }, source.kind);
    for (const { source } of this.particleNodes.values()) this.scriptCore.registerNodeIdentity(source.id, source.name, {
      visible: evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues),
      origin: evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues),
    }, source.kind);
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.renderer.setSize(this.width, this.height, false);
    const viewportAspect = this.width / this.height;
    const designAspect = this.designSize[0] / this.designSize[1];
    let viewWidth: number;
    let viewHeight: number;
    if (viewportAspect > designAspect) {
      viewWidth = this.designSize[0];
      viewHeight = viewWidth / viewportAspect;
    } else {
      viewHeight = this.designSize[1];
      viewWidth = viewHeight * viewportAspect;
    }
    const centerX = this.designSize[0] / 2;
    const centerY = this.designSize[1] / 2;
    this.camera.left = centerX - viewWidth / 2;
    this.camera.right = centerX + viewWidth / 2;
    this.camera.bottom = centerY - viewHeight / 2;
    this.camera.top = centerY + viewHeight / 2;
    this.camera.updateProjectionMatrix();
    const particleScale = this.height / this.designSize[1] * this.renderer.getPixelRatio();
    for (const node of this.particleNodes.values()) node.points.material.uniforms.uViewportScale.value = particleScale;
    this.render();
  }

  setDebug(enabled: boolean) {
    this.debug = enabled;
    this.rebuildDebugOverlay();
    this.render();
  }

  render() {
    if (!this.hasUsableContext()) return;
    if (this.debug) {
      this.debugRoot.traverse((object) => {
        if (object instanceof THREE.BoxHelper) object.update();
      });
    }
    const previousTarget = this.renderer.getRenderTarget();
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    this.renderer.setClearColor(0x000000, 0);
    for (const node of this.nodes.values()) {
      for (const colorPass of node.colorPasses) {
        this.renderer.setRenderTarget(colorPass.target);
        this.renderer.clear(true, false, false);
        this.renderer.render(colorPass.scene, colorPass.camera);
      }
    }
    this.renderer.setRenderTarget(previousTarget);
    this.renderer.setClearColor(previousClearColor, previousClearAlpha);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.stopLoop();
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    window.removeEventListener("pointermove", this.pointerMoveHandler);
    this.renderer.domElement.removeEventListener("pointerdown", this.pointerDownHandler);
    this.renderer.domElement.removeEventListener("pointerleave", this.pointerLeaveHandler);
    window.removeEventListener("pointerup", this.pointerUpHandler);
    window.removeEventListener("pointercancel", this.pointerUpHandler);
    window.removeEventListener("blur", this.pointerLeaveHandler);
    this.renderer.domElement.removeEventListener("webglcontextlost", this.contextLostHandler);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.contextRestoredHandler);
    this.audioProvider = undefined;
    this.audioFrame = silentSceneAudioFrame();
    this.clearScene();
    this.renderer.dispose();
  }

  private clearScene() {
    for (const node of this.nodes.values()) {
      node.mesh.geometry.dispose();
      node.mesh.material.dispose();
      for (const colorPass of node.colorPasses) {
        colorPass.geometry.dispose();
        colorPass.material.dispose();
      }
      node.root.removeFromParent();
    }
    this.nodes.clear();
    for (const node of this.groupNodes.values()) node.root.removeFromParent();
    this.groupNodes.clear();
    this.suppressImageLayers = false;
    for (const node of this.particleNodes.values()) {
      node.points.geometry.dispose();
      node.points.material.dispose();
      node.points.removeFromParent();
    }
    this.particleNodes.clear();
    for (const node of this.audioNodes.values()) {
      node.audio.pause();
      node.audio.removeAttribute("src");
      node.audio.load();
    }
    this.audioNodes.clear();
    for (const target of this.renderTargets) target.dispose();
    this.renderTargets.clear();
    this.atlasPixels = 0;
    this.colorPassPixels = 0;
    for (const texture of this.textures) texture.dispose();
    this.textures.clear();
    this.dynamicContent = this.audioProvider !== undefined && this.audioIntensity > 0;
    this.clearDebugOverlay();
  }

  private draggableNodeAtPointer() {
    const point = this.pointerWorld;
    return [...this.nodes.values()]
      .filter((node) => node.root.visible && this.scriptCore.hasInputBinding(node.id))
      .flatMap((node) => {
        const bounds = new THREE.Box3().setFromObject(node.root);
        return point.x >= bounds.min.x && point.x <= bounds.max.x && point.y >= bounds.min.y && point.y <= bounds.max.y
          ? [node]
          : [];
      })
      .sort((left, right) => right.source.zIndex - left.source.zIndex)[0]?.id;
  }

  private hoverableNodeAtPointer() {
    const point = this.pointerWorld;
    return [...this.nodes.values()]
      .filter((node) => node.root.visible && this.scriptCore.hasHoverBinding(node.id))
      .flatMap((node) => {
        const bounds = new THREE.Box3().setFromObject(node.root);
        return point.x >= bounds.min.x && point.x <= bounds.max.x && point.y >= bounds.min.y && point.y <= bounds.max.y ? [node] : [];
      })
      .sort((left, right) => right.source.zIndex - left.source.zIndex)[0]?.id;
  }

  private clickableNodeAtPointer() {
    const point = this.pointerWorld;
    return [...this.nodes.values()]
      .filter((node) => node.root.visible && this.scriptCore.hasClickBinding(node.id))
      .flatMap((node) => {
        const bounds = new THREE.Box3().setFromObject(node.root);
        return point.x >= bounds.min.x && point.x <= bounds.max.x && point.y >= bounds.min.y && point.y <= bounds.max.y ? [node] : [];
      })
      .sort((left, right) => right.source.zIndex - left.source.zIndex)[0]?.id;
  }

  private toggleSceneAudio(layerName: string) {
    const normalized = layerName.toLocaleLowerCase();
    const node = [...this.audioNodes.values()].find(({ source }) => source.id.toLocaleLowerCase() === normalized
      || source.name?.toLocaleLowerCase() === normalized
      || source.sourcePaths.some((path) => path.split("/").at(-1)?.toLocaleLowerCase() === normalized));
    if (!node) return false;
    if (node.audio.paused || node.audio.ended) {
      node.audio.currentTime = 0;
      void node.audio.play().catch(() => undefined);
    } else {
      node.audio.pause();
      node.audio.currentTime = 0;
    }
    return true;
  }

  private startLoop() {
    if (!this.playing || !this.dynamicContent || document.hidden || this.frameHandle !== undefined) return;
    this.lastFrameTime = undefined;
    this.frameHandle = requestAnimationFrame(this.tick);
  }

  private stopLoop() {
    if (this.frameHandle !== undefined) cancelAnimationFrame(this.frameHandle);
    this.frameHandle = undefined;
    this.lastFrameTime = undefined;
  }

  private readonly tick = (now: number) => {
    this.frameHandle = undefined;
    if (!this.playing || document.hidden) return;
    let delta = 0;
    if (this.lastFrameTime !== undefined) {
      delta = Math.min(0.1, Math.max(0, (now - this.lastFrameTime) / 1000));
      this.elapsedSeconds += delta;
      if (this.audioProvider && this.audioIntensity > 0) this.audioFrame = this.audioProvider(delta);
    } else if (this.audioProvider && this.audioIntensity > 0) {
      this.audioFrame = this.audioProvider(1 / 60);
    }
    this.lastFrameTime = now;
    this.applyFrame(delta);
    this.render();
    this.frameHandle = requestAnimationFrame(this.tick);
  };

  private applyFrame(deltaSeconds = 0) {
    this.syncSceneScriptNodeHosts();
    this.scriptCore.advance(this.elapsedSeconds, new Date(), this.audioFrame, this.audioIntensity, deltaSeconds);
    for (const runtimeGroup of this.groupNodes.values()) {
      const { source } = runtimeGroup;
      const position = evaluateProperty(source.position, this.elapsedSeconds, this.userPropertyValues);
      const scale = evaluateProperty(source.scale, this.elapsedSeconds, this.userPropertyValues);
      const rotation = evaluateProperty(source.rotation, this.elapsedSeconds, this.userPropertyValues);
      runtimeGroup.root.visible = evaluateProperty(source.visible, this.elapsedSeconds, this.userPropertyValues);
      runtimeGroup.root.position.set(position[0], position[1], position[2]);
      runtimeGroup.root.scale.set(scale[0], scale[1], scale[2]);
      runtimeGroup.root.rotation.set(THREE.MathUtils.degToRad(rotation[0]), THREE.MathUtils.degToRad(rotation[1]), THREE.MathUtils.degToRad(rotation[2]));
    }
    for (const runtimeNode of this.nodes.values()) {
      const node = runtimeNode.source;
      if (runtimeNode.puppet) updateRuntimePuppet(runtimeNode.puppet, this.elapsedSeconds, this.userPropertyValues);
      applyEffectScriptBindings(node, this.elapsedSeconds, this.userPropertyValues);
      if (runtimeNode.dynamicText && node.rasterText?.dynamicBinding) {
        const now = Date.now();
        if (now >= runtimeNode.dynamicText.nextCheckAt) {
          const value = evaluateDynamicText(node.rasterText.dynamicBinding, new Date(now));
          if (value !== runtimeNode.dynamicText.lastValue) {
            const canvas = runtimeNode.texture.image;
            if (canvas instanceof HTMLCanvasElement) {
              drawRasterTextCanvas(node, canvas, value);
              runtimeNode.texture.needsUpdate = true;
              runtimeNode.dynamicText.lastValue = value;
            }
          }
          runtimeNode.dynamicText.nextCheckAt = now + Math.min(1_000, node.rasterText.dynamicBinding.refreshMs);
        }
      }
      if (runtimeNode.scriptText) {
        const value = evaluateProperty(runtimeNode.scriptText.property, this.elapsedSeconds, this.userPropertyValues);
        if (value !== runtimeNode.scriptText.lastValue) {
          const canvas = runtimeNode.texture.image;
          if (canvas instanceof HTMLCanvasElement) {
            drawRasterTextCanvas(node, canvas, value);
            runtimeNode.texture.needsUpdate = true;
            runtimeNode.scriptText.lastValue = value;
          }
        }
      }
      const position = evaluateProperty(node.position, this.elapsedSeconds, this.userPropertyValues);
      const scale = evaluateProperty(node.scale, this.elapsedSeconds, this.userPropertyValues);
      const rotation = evaluateProperty(node.rotation, this.elapsedSeconds, this.userPropertyValues);
      let offsetX = 0;
      let offsetY = 0;
      let scaleMultiplier = 1;
      let rotationOffsetZ = 0;
      let effectBrightness = 1;
      if (runtimeNode.audioPrimary) {
        scaleMultiplier *= 1 + this.audioIntensity * (this.audioFrame.bass * 0.008 + this.audioFrame.beat * 0.006);
      }
      for (const effect of node.effects) {
        if (effect.kind === "shake") {
          const audioStrength = 0.55 + this.audioIntensity * (this.audioFrame.energy * 0.8 + this.audioFrame.beat * 0.35);
          const amplitude = Math.min(node.size[0], node.size[1]) * Math.min(effect.strength, 2) * 0.01 * audioStrength;
          const phase = this.elapsedSeconds * effect.speed * Math.PI * 2 + hashPhase(node.id);
          offsetX += Math.sin(phase * 1.73) * amplitude;
          offsetY += Math.cos(phase * 2.17) * amplitude;
        } else if (effect.kind === "pulse") {
          const audioAmount = Math.min(0.5, effect.amount * (0.65 + this.audioIntensity * this.audioFrame.bass * 0.7));
          scaleMultiplier *= 1 + Math.sin(this.elapsedSeconds * effect.speed * Math.PI * 2) * audioAmount;
        } else if (effect.kind === "sway") {
          const phase = this.elapsedSeconds * Math.min(effect.speed, 12) * Math.PI * 0.2 + hashPhase(node.id);
          const audioAmount = 0.65 + this.audioIntensity * (this.audioFrame.mid * 0.55 + this.audioFrame.highMid * 0.25);
          rotationOffsetZ += Math.sin(phase) * Math.min(effect.amount, 1) * 1.5 * audioAmount;
        } else if (effect.kind === "luminance") {
          const phase = this.elapsedSeconds * Math.min(effect.speed, 8) * Math.PI * 2 + hashPhase(node.id);
          const audioAmount = 0.6 + this.audioIntensity * (this.audioFrame.highMid * 0.55 + this.audioFrame.beat * 0.35);
          effectBrightness *= 1 + Math.sin(phase) * Math.min(effect.amount, 0.25) * audioAmount;
        }
      }
      runtimeNode.root.visible = !this.suppressImageLayers && evaluateProperty(node.visible, this.elapsedSeconds, this.userPropertyValues);
      const anchorOffset = textAnchorOffset(node);
      runtimeNode.root.position.set(position[0] + anchorOffset[0] + offsetX, position[1] + anchorOffset[1] + offsetY, position[2]);
      runtimeNode.root.scale.set(scale[0] * scaleMultiplier, scale[1] * scaleMultiplier, scale[2]);
      runtimeNode.root.rotation.set(
        THREE.MathUtils.degToRad(rotation[0]),
        THREE.MathUtils.degToRad(rotation[1]),
        THREE.MathUtils.degToRad(rotation[2] + rotationOffsetZ),
      );
      const color = evaluateProperty(node.color, this.elapsedSeconds, this.userPropertyValues);
      const audioBrightness = runtimeNode.audioPrimary ? 1 + this.audioIntensity * (this.audioFrame.energy * 0.08 + this.audioFrame.beat * 0.025) : 1;
      const brightness = Math.max(0, evaluateProperty(node.brightness, this.elapsedSeconds, this.userPropertyValues)) * audioBrightness * effectBrightness;
      const additiveAudio = node.blendMode === "additive" ? 1 + this.audioIntensity * (-0.28 + this.audioFrame.highMid * 0.28 + this.audioFrame.beat * 0.12) : 1;
      const opacity = THREE.MathUtils.clamp(evaluateProperty(node.opacity, this.elapsedSeconds, this.userPropertyValues) * additiveAudio, 0, 1);
      for (const shakeMaterial of runtimeNode.shakeMaterials) shakeMaterial.uniforms.uTime.value = this.elapsedSeconds;
      for (const glitterMaterial of runtimeNode.glitterMaterials) glitterMaterial.uniforms.uTime.value = this.elapsedSeconds;
      for (const godRaysMaterial of runtimeNode.godRaysMaterials) {
        if (godRaysMaterial.uniforms.uTime) godRaysMaterial.uniforms.uTime.value = this.elapsedSeconds;
      }
      const firstEffect = runtimeNode.irisEffects[0];
      const firstOffset = firstEffect ? evaluateIrisOffset(firstEffect, this.elapsedSeconds) : [0, 0];
      const secondEffect = runtimeNode.irisEffects[1];
      const secondOffset = secondEffect ? evaluateIrisOffset(secondEffect, this.elapsedSeconds) : [0, 0];
      for (const animationMaterial of runtimeNode.animationMaterials) {
        animationMaterial.uniforms.uTint.value.setRGB(
          runtimeNode.colorPasses.length > 0 ? 1 : color[0] * brightness,
          runtimeNode.colorPasses.length > 0 ? 1 : color[1] * brightness,
          runtimeNode.colorPasses.length > 0 ? 1 : color[2] * brightness,
        );
        animationMaterial.uniforms.uOpacity.value = runtimeNode.colorPasses.length > 0 ? 1 : opacity;
        animationMaterial.uniforms.uTime.value = this.elapsedSeconds;
        animationMaterial.uniforms.uIrisOffset0.value.set(firstOffset[0], firstOffset[1]);
        animationMaterial.uniforms.uIrisOffset1.value.set(secondOffset[0], secondOffset[1]);
        for (let index = 0; index < Math.min(8, runtimeNode.waterWaveEffects.length); index += 1) {
          const wave = runtimeNode.waterWaveEffects[index];
          const motion = animationMaterial.uniforms[`uWaveMotion${index}`]?.value as THREE.Vector4 | undefined;
          const shape = animationMaterial.uniforms[`uWaveShape${index}`]?.value as THREE.Vector2 | undefined;
          motion?.set(-Math.sin(wave.direction), Math.cos(wave.direction), wave.speed, wave.scale);
          shape?.set(wave.exponent, wave.strength);
        }
      }
      if (runtimeNode.waterFlowMaterial) runtimeNode.waterFlowMaterial.uniforms.uTime.value = this.elapsedSeconds;
      if (runtimeNode.mesh.material instanceof THREE.MeshBasicMaterial) {
        runtimeNode.mesh.material.color.setRGB(color[0] * brightness, color[1] * brightness, color[2] * brightness);
        runtimeNode.mesh.material.opacity = opacity;
      }
      let frameOffsetX = 0;
      let frameOffsetY = 0;
      let frameRepeatX = 1;
      let frameRepeatY = 1;
      if (node.sequence) {
        const selected = evaluateSpriteSequenceFrame(node.sequence, this.elapsedSeconds);
        if (selected.frame && node.sequence.textureSize) {
          const [textureWidth, textureHeight] = node.sequence.textureSize;
          frameRepeatX = selected.frame.width / textureWidth;
          frameRepeatY = selected.frame.height / textureHeight;
          frameOffsetX = selected.frame.x / textureWidth;
          frameOffsetY = 1 - (selected.frame.y + selected.frame.height) / textureHeight;
        } else {
          const column = selected.index % node.sequence.columns;
          const row = Math.floor(selected.index / node.sequence.columns);
          frameRepeatX = 1 / node.sequence.columns;
          frameRepeatY = 1 / node.sequence.rows;
          frameOffsetX = column / node.sequence.columns;
          frameOffsetY = 1 - (row + 1) / node.sequence.rows;
        }
        runtimeNode.texture.repeat.set(frameRepeatX, frameRepeatY);
        runtimeNode.texture.offset.set(frameOffsetX, frameOffsetY);
      }
      if (runtimeNode.scrollEffect) {
        const scroll = evaluateScrollUv(runtimeNode.scrollEffect, this.elapsedSeconds, this.userPropertyValues);
        runtimeNode.texture.repeat.set(scroll.repeat[0] * frameRepeatX, scroll.repeat[1] * frameRepeatY);
        runtimeNode.texture.offset.set(frameOffsetX + scroll.offset[0] * frameRepeatX, frameOffsetY + scroll.offset[1] * frameRepeatY);
      }
      for (const animationMaterial of runtimeNode.animationMaterials) {
        animationMaterial.uniforms.uUvRepeat?.value.set(runtimeNode.texture.repeat.x, runtimeNode.texture.repeat.y);
        animationMaterial.uniforms.uUvOffset?.value.set(runtimeNode.texture.offset.x, runtimeNode.texture.offset.y);
      }
      if (runtimeNode.animatedImage) runtimeNode.texture.needsUpdate = true;
    }
    for (const runtimeParticle of this.particleNodes.values()) {
      runtimeParticle.points.visible = evaluateProperty(runtimeParticle.source.visible, this.elapsedSeconds, this.userPropertyValues);
      const position = evaluateProperty(runtimeParticle.source.position, this.elapsedSeconds, this.userPropertyValues);
      runtimeParticle.points.position.set(position[0], position[1], position[2]);
    }
    if (deltaSeconds > 0) this.updateParticles(deltaSeconds);
  }

  private createColorPassTarget(sourceWidth: number, sourceHeight: number) {
    const safeWidth = Math.max(1, Number.isFinite(sourceWidth) ? sourceWidth : 1);
    const safeHeight = Math.max(1, Number.isFinite(sourceHeight) ? sourceHeight : 1);
    const maximumDimension = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    const scale = Math.min(1, maximumDimension / Math.max(safeWidth, safeHeight));
    const width = Math.max(1, Math.floor(safeWidth * scale));
    const height = Math.max(1, Math.floor(safeHeight * scale));
    const pixels = width * height;
    const maximumColorPassPixels = 33_554_432;
    if (!Number.isSafeInteger(pixels) || pixels <= 0 || this.colorPassPixels + pixels > maximumColorPassPixels) {
      throw new Error(`颜色 Pass 超过 ${maximumColorPassPixels} 像素的全场上限。`);
    }
    const target = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    target.texture.name = `scene-color-pass-${this.renderTargets.size}`;
    this.renderTargets.add(target);
    this.colorPassPixels += pixels;
    return target;
  }

  private createMaskAtlas(masks: THREE.Texture[]) {
    if (masks.length === 0 || masks.length > 4) throw new Error("遮罩打包 Pass 仅接受 1 至 4 张纹理。");
    const dimensions = masks.map((mask) => mask.image as { width?: number; height?: number } | undefined);
    const maxTextureSize = Math.min(4096, this.renderer.capabilities.maxTextureSize);
    const width = Math.min(maxTextureSize, Math.max(1, ...dimensions.map((image) => image?.width ?? 1)));
    const height = Math.min(maxTextureSize, Math.max(1, ...dimensions.map((image) => image?.height ?? 1)));
    const pixels = width * height;
    const maximumAtlasPixels = 16_777_216;
    if (!Number.isSafeInteger(pixels) || pixels <= 0 || this.atlasPixels + pixels > maximumAtlasPixels) {
      throw new Error(`遮罩图集超过 ${maximumAtlasPixels} 像素的全场上限。`);
    }
    const fallback = masks[0];
    const target = new THREE.WebGLRenderTarget(width, height, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
    });
    target.texture.colorSpace = THREE.NoColorSpace;
    target.texture.name = `scene-mask-atlas-${this.renderTargets.size}`;
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uMask0: { value: masks[0] ?? fallback },
        uMask1: { value: masks[1] ?? fallback },
        uMask2: { value: masks[2] ?? fallback },
        uMask3: { value: masks[3] ?? fallback },
        uMaskCount: { value: masks.length },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMask0;
        uniform sampler2D uMask1;
        uniform sampler2D uMask2;
        uniform sampler2D uMask3;
        uniform float uMaskCount;
        varying vec2 vUv;
        void main() {
          float r = texture2D(uMask0, vUv).r;
          float g = uMaskCount > 1.5 ? texture2D(uMask1, vUv).r : 0.0;
          float b = uMaskCount > 2.5 ? texture2D(uMask2, vUv).r : 0.0;
          float a = uMaskCount > 3.5 ? texture2D(uMask3, vUv).r : 0.0;
          gl_FragColor = vec4(r, g, b, a);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    const geometry = new THREE.PlaneGeometry(2, 2);
    const atlasScene = new THREE.Scene();
    atlasScene.add(new THREE.Mesh(geometry, material));
    const atlasCamera = new THREE.Camera();
    const previousTarget = this.renderer.getRenderTarget();
    const previousAutoClear = this.renderer.autoClear;
    const previousClearColor = this.renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = this.renderer.getClearAlpha();
    try {
      this.renderer.autoClear = true;
      this.renderer.setRenderTarget(target);
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.clear(true, false, false);
      this.renderer.render(atlasScene, atlasCamera);
    } catch (error) {
      target.dispose();
      throw error;
    } finally {
      this.renderer.setRenderTarget(previousTarget);
      this.renderer.autoClear = previousAutoClear;
      this.renderer.setClearColor(previousClearColor, previousClearAlpha);
      geometry.dispose();
      material.dispose();
    }
    this.renderTargets.add(target);
    this.atlasPixels += pixels;
    return target;
  }

  private createParticleNode(source: ParticleNodeIR, spriteTexture?: THREE.Texture): RuntimeParticleNode {
    const count = source.preset.maxCount;
    const positions = new Float32Array(count * 3);
    const basePositions = new Float32Array(count * 3);
    const velocities = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const alphas = new Float32Array(count);
    const ages = new Float32Array(count);
    const lifetimes = new Float32Array(count);
    const phases = new Float32Array(count);
    const frequencies = new Float32Array(count);
    const oscillationScales = new Float32Array(count);
    const turbulenceSpeeds = new Float32Array(count);
    const baseSizes = new Float32Array(count);
    const rotations = new Float32Array(count);
    const angularVelocities = new Float32Array(count);
    const alphaFrequencies = new Float32Array(count);
    const alphaPhases = new Float32Array(count);
    const sizeFrequencies = new Float32Array(count);
    const sizePhases = new Float32Array(count);
    const frameSeeds = new Float32Array(count);
    const frames = new Float32Array(count);
    const stretches = new Float32Array(count);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("particleColor", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("particleSize", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute("particleAlpha", new THREE.BufferAttribute(alphas, 1));
    geometry.setAttribute("particleRotation", new THREE.BufferAttribute(rotations, 1));
    geometry.setAttribute("particleFrame", new THREE.BufferAttribute(frames, 1));
    geometry.setAttribute("particleStretch", new THREE.BufferAttribute(stretches, 1));
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uViewportScale: { value: this.height / this.designSize[1] * this.renderer.getPixelRatio() },
        uBrightness: { value: 1 },
        uMap: { value: spriteTexture ?? null },
        uUseMap: { value: spriteTexture ? 1 : 0 },
        uAtlasGrid: { value: new THREE.Vector2(source.sequence?.columns ?? 1, source.sequence?.rows ?? 1) },
        uTrailMode: { value: source.preset.renderer.kind === "sprite-trail" ? 1 : 0 },
      },
      vertexShader: `
        attribute vec3 particleColor;
        attribute float particleSize;
        attribute float particleAlpha;
        attribute float particleRotation;
        attribute float particleFrame;
        attribute float particleStretch;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vRotation;
        varying float vFrame;
        varying float vStretch;
        uniform float uViewportScale;
        void main() {
          vColor = particleColor;
          vAlpha = particleAlpha;
          vRotation = particleRotation;
          vFrame = particleFrame;
          vStretch = particleStretch;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(particleSize * max(1.0, particleStretch) * uViewportScale, 1.0, 192.0);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        varying float vRotation;
        varying float vFrame;
        varying float vStretch;
        uniform float uBrightness;
        uniform sampler2D uMap;
        uniform float uUseMap;
        uniform vec2 uAtlasGrid;
        uniform float uTrailMode;
        void main() {
          float distanceToCenter = length(gl_PointCoord - vec2(0.5));
          vec2 centered = gl_PointCoord - vec2(0.5);
          float cosine = cos(vRotation);
          float sine = sin(vRotation);
          vec2 rotated = mat2(cosine, -sine, sine, cosine) * centered + vec2(0.5);
          vec2 spriteUv = mix(rotated, vec2(rotated.x, (rotated.y - 0.5) * max(1.0, vStretch) + 0.5), uTrailMode);
          if (uTrailMode > 0.5 && (spriteUv.x < 0.0 || spriteUv.x > 1.0 || spriteUv.y < 0.0 || spriteUv.y > 1.0)) discard;
          float circleEdge = 1.0 - smoothstep(0.28, 0.5, distanceToCenter);
          float trailSide = 1.0 - smoothstep(0.32, 0.5, abs(spriteUv.y - 0.5) * 2.0);
          float trailEnds = 1.0 - smoothstep(0.38, 0.5, abs(spriteUv.x - 0.5));
          float softEdge = mix(circleEdge, trailSide * trailEnds, uTrailMode);
          float column = mod(floor(vFrame + 0.5), uAtlasGrid.x);
          float row = floor(floor(vFrame + 0.5) / uAtlasGrid.x);
          vec2 atlasUv = (vec2(spriteUv.x, 1.0 - spriteUv.y) + vec2(column, uAtlasGrid.y - row - 1.0)) / uAtlasGrid;
          vec4 sprite = texture2D(uMap, atlasUv);
          vec3 spriteColor = mix(vec3(1.0), sprite.rgb, uUseMap);
          float spriteAlpha = mix(softEdge, sprite.a, uUseMap);
          gl_FragColor = vec4(vColor * spriteColor * uBrightness, vAlpha * spriteAlpha);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    configureBlendMode(material, source.blendMode);
    const points = new THREE.Points(geometry, material);
    points.name = source.name ?? source.id;
    const position = evaluateProperty(source.position, 0, this.userPropertyValues);
    points.position.set(position[0], position[1], position[2]);
    points.visible = evaluateProperty(source.visible, 0, this.userPropertyValues);
    points.renderOrder = source.zIndex;
    points.frustumCulled = false;
    const averageLifetime = (source.preset.lifetime[0] + source.preset.lifetime[1]) / 2;
    const activeCount = source.spawnMode === "event-follow"
      ? 0
      : Math.min(count, Math.ceil(source.preset.rate * Math.min(source.preset.prewarmSeconds, averageLifetime)));
    const runtime: RuntimeParticleNode = {
      source,
      points,
      positions,
      basePositions,
      velocities,
      ages,
      lifetimes,
      phases,
      frequencies,
      oscillationScales,
      turbulenceSpeeds,
      baseSizes,
      rotations,
      angularVelocities,
      alphaFrequencies,
      alphaPhases,
      sizeFrequencies,
      sizePhases,
      frameSeeds,
      frames,
      stretches,
      activeCount,
      spawnAccumulator: 0,
    };
    for (let index = 0; index < activeCount; index += 1) {
      this.spawnParticle(runtime, index, Math.random() * Math.min(source.preset.prewarmSeconds, averageLifetime));
    }
    geometry.setDrawRange(0, activeCount);
    return runtime;
  }

  private spawnParticle(node: RuntimeParticleNode, index: number, initialAge = 0) {
    const { preset } = node.source;
    const offset = index * 3;
    const radius = randomBetween(preset.emitterDistance[0], preset.emitterDistance[1]);
    const angle = Math.random() * Math.PI * 2;
    let emitterX = preset.emitterOrigin[0] + (preset.emitterShape === "box" ? randomBetween(preset.emitterBox[0][0], preset.emitterBox[1][0]) : Math.cos(angle) * radius);
    let emitterY = preset.emitterOrigin[1] + (preset.emitterShape === "box" ? randomBetween(preset.emitterBox[0][1], preset.emitterBox[1][1]) : Math.sin(angle) * radius);
    let emitterZ = preset.emitterOrigin[2] + (preset.emitterShape === "box" ? randomBetween(preset.emitterBox[0][2], preset.emitterBox[1][2]) : 0);
    if (node.source.spawnMode === "event-follow" && node.source.parentId) {
      const parent = this.particleNodes.get(node.source.parentId);
      if (parent && parent.activeCount > 0) {
        const parentIndex = Math.min(parent.activeCount - 1, Math.floor(Math.random() * parent.activeCount));
        const parentOffset = parentIndex * 3;
        emitterX += parent.positions[parentOffset];
        emitterY += parent.positions[parentOffset + 1];
        emitterZ += parent.positions[parentOffset + 2];
      }
    }
    const lifetime = randomBetween(preset.lifetime[0], preset.lifetime[1]);
    const age = Math.min(initialAge, lifetime * 0.95);
    node.ages[index] = age;
    node.lifetimes[index] = lifetime;
    node.phases[index] = Math.random() * Math.PI * 2;
    node.frequencies[index] = preset.oscillation ? randomBetween(preset.oscillation.frequency[0], preset.oscillation.frequency[1]) : 0;
    node.oscillationScales[index] = preset.oscillation ? randomBetween(preset.oscillation.scale[0], preset.oscillation.scale[1]) : 0;
    node.turbulenceSpeeds[index] = preset.turbulence ? randomBetween(preset.turbulence.speed[0], preset.turbulence.speed[1]) : 0;
    node.rotations[index] = randomBetween(preset.rotation[0], preset.rotation[1]);
    node.angularVelocities[index] = randomBetween(preset.angularVelocity[0], preset.angularVelocity[1]);
    node.alphaFrequencies[index] = preset.alphaOscillation ? randomBetween(preset.alphaOscillation.frequency[0], preset.alphaOscillation.frequency[1]) : 0;
    node.alphaPhases[index] = Math.random() * Math.PI * 2;
    node.sizeFrequencies[index] = preset.sizeOscillation ? randomBetween(preset.sizeOscillation.frequency[0], preset.sizeOscillation.frequency[1]) : 0;
    node.sizePhases[index] = Math.random() * Math.PI * 2;
    node.frameSeeds[index] = node.source.sequence ? Math.floor(Math.random() * node.source.sequence.frameCount) : 0;
    node.frames[index] = node.frameSeeds[index];
    node.stretches[index] = 1;
    const hsv = preset.hsvColor ? hsvToRgb(
      randomBetween(preset.hsvColor.hue[0], preset.hsvColor.hue[1]),
      randomBetween(preset.hsvColor.saturation[0], preset.hsvColor.saturation[1]),
      randomBetween(preset.hsvColor.value[0], preset.hsvColor.value[1]),
    ) : undefined;
    for (let axis = 0; axis < 3; axis += 1) {
      const velocity = randomBetween(preset.velocity[0][axis], preset.velocity[1][axis]);
      node.velocities[offset + axis] = velocity;
      const emitter = axis === 0 ? emitterX : axis === 1 ? emitterY : emitterZ;
      node.basePositions[offset + axis] = emitter + velocity * age;
      node.positions[offset + axis] = node.basePositions[offset + axis];
      const colorAttribute = node.points.geometry.getAttribute("particleColor") as THREE.BufferAttribute;
      colorAttribute.array[offset + axis] = hsv?.[axis] ?? randomBetween(preset.color[0][axis], preset.color[1][axis]) / 255;
    }
    const sizeAttribute = node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute;
    const alphaAttribute = node.points.geometry.getAttribute("particleAlpha") as THREE.BufferAttribute;
    const stretchAttribute = node.points.geometry.getAttribute("particleStretch") as THREE.BufferAttribute;
    node.baseSizes[index] = randomBetween(preset.size[0], preset.size[1]);
    sizeAttribute.array[index] = node.baseSizes[index];
    alphaAttribute.array[index] = 0;
    stretchAttribute.array[index] = 1;
  }

  private updateParticles(deltaSeconds: number) {
    const motionRate = 1 + this.audioIntensity * this.audioFrame.energy * 0.12;
    for (const node of this.particleNodes.values()) {
      const { preset } = node.source;
      if (!node.points.visible) continue;
      let attractorTarget: THREE.Vector3 | undefined;
      if (this.pointerActive && preset.attractor) {
        node.points.updateWorldMatrix(true, false);
        attractorTarget = node.points.worldToLocal(this.pointerWorld.clone()).add(new THREE.Vector3(...preset.attractor.origin));
      }
      node.spawnAccumulator += preset.rate * deltaSeconds;
      const eventParent = node.source.spawnMode === "event-follow" && node.source.parentId
        ? this.particleNodes.get(node.source.parentId)
        : undefined;
      const canSpawn = node.source.spawnMode !== "event-follow" || (eventParent !== undefined && eventParent.activeCount > 0);
      if (!canSpawn) node.spawnAccumulator = Math.min(1, node.spawnAccumulator);
      while (canSpawn && node.spawnAccumulator >= 1 && node.activeCount < preset.maxCount) {
        this.spawnParticle(node, node.activeCount);
        node.activeCount += 1;
        node.spawnAccumulator -= 1;
        node.points.geometry.setDrawRange(0, node.activeCount);
      }
      const alphaAttribute = node.points.geometry.getAttribute("particleAlpha") as THREE.BufferAttribute;
      const sizeAttribute = node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute;
      const rotationAttribute = node.points.geometry.getAttribute("particleRotation") as THREE.BufferAttribute;
      const frameAttribute = node.points.geometry.getAttribute("particleFrame") as THREE.BufferAttribute;
      const stretchAttribute = node.points.geometry.getAttribute("particleStretch") as THREE.BufferAttribute;
      for (let index = 0; index < node.activeCount; index += 1) {
        const offset = index * 3;
        node.ages[index] += deltaSeconds * motionRate;
        if (node.ages[index] >= node.lifetimes[index]) this.spawnParticle(node, index);
        const age = node.ages[index];
        const lifetime = node.lifetimes[index];
        const dragFactor = Math.exp(-preset.drag * deltaSeconds);
        if (attractorTarget && preset.attractor) {
          const dx = attractorTarget.x - node.basePositions[offset];
          const dy = attractorTarget.y - node.basePositions[offset + 1];
          const dz = attractorTarget.z - node.basePositions[offset + 2];
          const distance = Math.max(1, Math.hypot(dx, dy, dz));
          if (preset.attractor.threshold <= 0 || distance <= preset.attractor.threshold) {
            const direction = preset.attractor.scale <= 0 ? 1 : -1;
            const acceleration = Math.min(500, Math.abs(preset.attractor.scale) / Math.max(32, distance));
            node.velocities[offset] += dx / distance * acceleration * direction * deltaSeconds;
            node.velocities[offset + 1] += dy / distance * acceleration * direction * deltaSeconds;
            node.velocities[offset + 2] += dz / distance * acceleration * direction * deltaSeconds;
          }
        }
        for (let axis = 0; axis < 3; axis += 1) {
          node.velocities[offset + axis] = (node.velocities[offset + axis] + preset.gravity[axis] * deltaSeconds) * dragFactor;
          node.basePositions[offset + axis] += node.velocities[offset + axis] * deltaSeconds * motionRate;
          const oscillation = preset.oscillation
            ? Math.sin(age * node.frequencies[index] * Math.PI * 2 + node.phases[index]) * node.oscillationScales[index] * preset.oscillation.mask[axis]
            : 0;
          const turbulence = preset.turbulence
            ? Math.sin(age * node.turbulenceSpeeds[index] * 0.1 + node.phases[index] + axis * 2.1 + preset.turbulence.offset) * preset.turbulence.scale * 20
            : 0;
          node.positions[offset + axis] = node.basePositions[offset + axis] + oscillation + turbulence;
        }
        const fadeIn = preset.fadeInTime > 0 ? Math.min(1, age / preset.fadeInTime) : 1;
        const fadeOut = preset.fadeOutTime > 0 ? Math.min(1, Math.max(0, (lifetime - age) / preset.fadeOutTime)) : 1;
        const alphaOscillation = preset.alphaOscillation
          ? randomWave(age, node.alphaFrequencies[index], node.alphaPhases[index], preset.alphaOscillation.scale)
          : 1;
        alphaAttribute.array[index] = fadeIn * fadeOut * alphaOscillation;
        const sizeOscillation = preset.sizeOscillation
          ? randomWave(age, node.sizeFrequencies[index], node.sizePhases[index], preset.sizeOscillation.scale)
          : 1;
        const sizeOverLife = preset.sizeOverLife ? Math.max(0, 1 - age / lifetime) : 1;
        sizeAttribute.array[index] = node.baseSizes[index] * sizeOscillation * sizeOverLife;
        if (preset.renderer.kind === "sprite-trail") {
          const velocityX = node.velocities[offset];
          const velocityY = node.velocities[offset + 1];
          const speed = Math.hypot(velocityX, velocityY, node.velocities[offset + 2]);
          node.rotations[index] = Math.hypot(velocityX, velocityY) > 0.001 ? Math.atan2(velocityY, velocityX) : -Math.PI / 2;
          stretchAttribute.array[index] = THREE.MathUtils.clamp(speed * preset.renderer.length, preset.renderer.minLength, preset.renderer.maxLength);
        } else {
          node.rotations[index] += node.angularVelocities[index] * deltaSeconds * motionRate;
          stretchAttribute.array[index] = 1;
        }
        rotationAttribute.array[index] = node.rotations[index];
        if (node.source.sequence) {
          frameAttribute.array[index] = node.source.sequence.mode === "random-frame"
            ? node.frameSeeds[index]
            : Math.floor(age * node.source.sequence.fps + node.frameSeeds[index]) % node.source.sequence.frameCount;
        }
      }
      node.points.material.uniforms.uBrightness.value = 1 + this.audioIntensity * (this.audioFrame.treble * 0.2 + this.audioFrame.beat * 0.08);
      (node.points.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (node.points.geometry.getAttribute("particleColor") as THREE.BufferAttribute).needsUpdate = true;
      (node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute).needsUpdate = true;
      rotationAttribute.needsUpdate = true;
      frameAttribute.needsUpdate = true;
      stretchAttribute.needsUpdate = true;
      alphaAttribute.needsUpdate = true;
    }
  }

  private rebuildDebugOverlay() {
    this.clearDebugOverlay();
    if (!this.debug) return;
    const boundary = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(this.designSize[0], this.designSize[1])),
      new THREE.LineBasicMaterial({ color: 0x70e1ff, depthTest: false }),
    );
    boundary.position.set(this.designSize[0] / 2, this.designSize[1] / 2, 100);
    boundary.renderOrder = 10_000;
    this.debugRoot.add(boundary);
    for (const node of this.nodes.values()) {
      const box = new THREE.BoxHelper(node.mesh, 0xffcf66);
      box.material.depthTest = false;
      box.renderOrder = 10_001;
      this.debugRoot.add(box);
    }
  }

  private clearDebugOverlay() {
    this.debugRoot.traverse((object) => {
      const drawable = object as THREE.Mesh | THREE.LineSegments;
      drawable.geometry?.dispose();
      const material = drawable.material;
      if (Array.isArray(material)) material.forEach((item) => item.dispose());
      else material?.dispose();
    });
    this.debugRoot.clear();
  }
}

function createRuntimeColorPass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget): RuntimeColorPass {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geometry, material));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  camera.position.z = 1;
  return { scene, camera, geometry, material, target };
}

function applyEffectScriptBindings(node: ImageNodeIR, timeSeconds: number, userPropertyValues: Readonly<Record<string, unknown>>) {
  for (const effect of node.effects) {
    for (const binding of effect.scriptBindings ?? []) {
      const value = evaluateProperty(binding.value, timeSeconds, userPropertyValues);
      if (!Number.isFinite(value)) continue;
      if (effect.kind === "water-wave" && binding.targetProperty === "direction") effect.direction = Math.atan2(Math.sin(value), Math.cos(value));
      else if (effect.kind === "water-wave" && binding.targetProperty === "strength") effect.strength = THREE.MathUtils.clamp(value, 0, 1);
    }
  }
}

function textAnchorOffset(node: ImageNodeIR): [number, number] {
  return node.rasterText?.anchor === "topleft" ? [node.size[0] / 2, -node.size[1] / 2] : [0, 0];
}

async function createRasterTextTexture(node: ImageNodeIR, fontArtifact?: TextureArtifact, value = node.rasterText?.value ?? "") {
  if (!node.rasterText) throw new Error("缺少文本栅格描述。");
  const safeWidth = Math.max(1, Math.min(16_384, node.size[0]));
  const safeHeight = Math.max(1, Math.min(16_384, node.size[1]));
  const maximumDimension = 2048;
  const rasterScale = Math.min(1, maximumDimension / Math.max(safeWidth, safeHeight));
  const width = Math.max(1, Math.floor(safeWidth * rasterScale));
  const height = Math.max(1, Math.floor(safeHeight * rasterScale));
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels <= 0 || pixels > 4_194_304) throw new Error("文本纹理超过 4194304 像素上限。");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const family = `NanoSceneText${node.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (fontArtifact && typeof FontFace !== "undefined") {
    try {
      const font = new FontFace(family, `url("${fontArtifact.url}")`);
      await font.load();
      document.fonts.add(font);
    } catch {
      // Font loading is optional; Canvas falls back to the local CJK/system stack.
    }
  }
  drawRasterTextCanvas(node, canvas, value);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.name = `scene-text-${node.id}`;
  return texture;
}

function drawRasterTextCanvas(node: ImageNodeIR, canvas: HTMLCanvasElement, value: string) {
  if (!node.rasterText) throw new Error("缺少文本栅格描述。");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建文本 Canvas 2D 上下文。");
  const safeWidth = Math.max(1, Math.min(16_384, node.size[0]));
  const safeHeight = Math.max(1, Math.min(16_384, node.size[1]));
  const rasterScale = Math.min(1, 2048 / Math.max(safeWidth, safeHeight));
  const width = canvas.width;
  const height = canvas.height;
  const family = `NanoSceneText${node.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const fontSize = Math.max(1, node.rasterText.pointSize * rasterScale);
  const lineHeight = fontSize * 1.2;
  const lines = value.slice(0, 8192).split(/\r?\n/).slice(0, 256);
  const paddingX = node.rasterText.padding[0] * rasterScale;
  const paddingY = node.rasterText.padding[1] * rasterScale;
  const contentHeight = lines.length * lineHeight;
  const firstCenterY = node.rasterText.verticalAlign === "top"
    ? paddingY + lineHeight / 2
    : node.rasterText.verticalAlign === "bottom"
      ? height - paddingY - contentHeight + lineHeight / 2
      : (height - contentHeight) / 2 + lineHeight / 2;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#ffffff";
  context.font = `${fontSize}px "${family}", "Microsoft YaHei", "PingFang SC", sans-serif`;
  context.textBaseline = "middle";
  context.textAlign = node.rasterText.horizontalAlign;
  const x = node.rasterText.horizontalAlign === "left" ? paddingX : node.rasterText.horizontalAlign === "right" ? width - paddingX : width / 2;
  lines.forEach((line, index) => context.fillText(line, x, firstCenterY + index * lineHeight, Math.max(1, width - paddingX * 2)));
}

function createShakeMaterial(
  map: THREE.Texture,
  bindings: { effect: ShakeLocalEffectIR; flowMap: THREE.Texture; opacityMask?: THREE.Texture }[],
) {
  if (bindings.length === 0 || bindings.length > 5) throw new Error("Shake Pass 仅接受 1 至 5 组局部位移。");
  const fallback = bindings[0];
  const at = (index: number) => bindings[index] ?? fallback;
  const motion = (index: number) => {
    const effect = at(index).effect;
    return new THREE.Vector4(effect.speed, effect.strength, effect.bounds[0], effect.bounds[1]);
  };
  const friction = (index: number) => new THREE.Vector2(...at(index).effect.friction);
  const direction = (index: number) => at(index).effect.direction;
  const opacityMask = bindings[0].opacityMask ?? fallback.flowMap;
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uFlowMap0: { value: at(0).flowMap },
      uFlowMap1: { value: at(1).flowMap },
      uFlowMap2: { value: at(2).flowMap },
      uFlowMap3: { value: at(3).flowMap },
      uFlowMap4: { value: at(4).flowMap },
      uOpacityMask: { value: opacityMask },
      uShakeMotion0: { value: motion(0) },
      uShakeMotion1: { value: motion(1) },
      uShakeMotion2: { value: motion(2) },
      uShakeMotion3: { value: motion(3) },
      uShakeMotion4: { value: motion(4) },
      uShakeFriction0: { value: friction(0) },
      uShakeFriction1: { value: friction(1) },
      uShakeFriction2: { value: friction(2) },
      uShakeFriction3: { value: friction(3) },
      uShakeFriction4: { value: friction(4) },
      uShakeDirection0: { value: direction(0) },
      uShakeDirection1: { value: direction(1) },
      uShakeDirection2: { value: direction(2) },
      uShakeDirection3: { value: direction(3) },
      uShakeDirection4: { value: direction(4) },
      uShakeCount: { value: bindings.length },
      uOpacityEnabled: { value: bindings[0].opacityMask ? 1 : 0 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uFlowMap0;
      uniform sampler2D uFlowMap1;
      uniform sampler2D uFlowMap2;
      uniform sampler2D uFlowMap3;
      uniform sampler2D uFlowMap4;
      uniform sampler2D uOpacityMask;
      uniform vec4 uShakeMotion0;
      uniform vec4 uShakeMotion1;
      uniform vec4 uShakeMotion2;
      uniform vec4 uShakeMotion3;
      uniform vec4 uShakeMotion4;
      uniform vec2 uShakeFriction0;
      uniform vec2 uShakeFriction1;
      uniform vec2 uShakeFriction2;
      uniform vec2 uShakeFriction3;
      uniform vec2 uShakeFriction4;
      uniform float uShakeDirection0;
      uniform float uShakeDirection1;
      uniform float uShakeDirection2;
      uniform float uShakeDirection3;
      uniform float uShakeDirection4;
      uniform float uShakeCount;
      uniform float uOpacityEnabled;
      uniform float uTime;
      varying vec2 vUv;
      vec2 applyShake(vec2 sourceUv, vec2 encodedFlow, vec4 motion, vec2 friction, float directionMode) {
        float phase = motion.x * uTime;
        float offsetValue = sin(fract(phase / 1.57079632679) * 1.57079632679) * 0.498 + 0.5;
        float directionBranch = step(0.0, cos(phase));
        float easedDown = 1.0 - pow(max(0.0, 1.0 - offsetValue), friction.x);
        float easedUp = pow(max(0.0, offsetValue), friction.y);
        offsetValue = mix(easedDown, easedUp, directionBranch);
        offsetValue = clamp((offsetValue - motion.z) / max(0.0001, motion.w - motion.z), 0.0, 1.0);
        if (directionMode < 0.5) offsetValue = offsetValue * 2.0 - 1.0;
        else if (directionMode > 1.5) offsetValue -= 1.0;
        vec2 flowVector = (encodedFlow - vec2(0.498)) * 2.0;
        return clamp(sourceUv + flowVector * offsetValue * motion.y * motion.y, vec2(0.0), vec2(1.0));
      }
      void main() {
        vec2 displacedUv = vUv;
        if (uShakeCount > 4.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap4, displacedUv).ra, uShakeMotion4, uShakeFriction4, uShakeDirection4);
        if (uShakeCount > 3.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap3, displacedUv).ra, uShakeMotion3, uShakeFriction3, uShakeDirection3);
        if (uShakeCount > 2.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap2, displacedUv).ra, uShakeMotion2, uShakeFriction2, uShakeDirection2);
        if (uShakeCount > 1.5) displacedUv = applyShake(displacedUv, texture2D(uFlowMap1, displacedUv).ra, uShakeMotion1, uShakeFriction1, uShakeDirection1);
        if (uShakeCount > 0.5) {
          vec2 baseUv = displacedUv;
          vec2 shiftedUv = applyShake(baseUv, texture2D(uFlowMap0, baseUv).ra, uShakeMotion0, uShakeFriction0, uShakeDirection0);
          if (uOpacityEnabled > 0.5) {
            float maskValue = texture2D(uOpacityMask, shiftedUv).r;
            gl_FragColor = mix(texture2D(uMap, baseUv), texture2D(uMap, shiftedUv), maskValue);
            return;
          }
          displacedUv = shiftedUv;
        }
        gl_FragColor = texture2D(uMap, displacedUv);
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function createGlitterMaterial(
  map: THREE.Texture,
  effect: GlitterEffectIR,
  mask: THREE.Texture | undefined,
  baseAspect: number,
) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uMask: { value: mask ?? map },
      uMaskEnabled: { value: mask ? 1 : 0 },
      uGlitterParams: { value: new THREE.Vector4(effect.speed, effect.density, effect.scale, effect.opacity) },
      uGlitterColor: { value: new THREE.Color(effect.color[0], effect.color[1], effect.color[2]) },
      uBaseAspect: { value: Number.isFinite(baseAspect) && baseAspect > 0 ? baseAspect : 1 },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uMask;
      uniform float uMaskEnabled;
      uniform vec4 uGlitterParams;
      uniform vec3 uGlitterColor;
      uniform float uBaseAspect;
      uniform float uTime;
      varying vec2 vUv;
      float randomValue(vec2 position) {
        return fract(sin(dot(position, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float smoothNoise(vec2 position) {
        vec2 cell = floor(position);
        vec2 local = fract(position);
        local = local * local * (3.0 - 2.0 * local);
        float a = randomValue(cell);
        float b = randomValue(cell + vec2(1.0, 0.0));
        float c = randomValue(cell + vec2(0.0, 1.0));
        float d = randomValue(cell + vec2(1.0, 1.0));
        return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
      }
      void main() {
        vec4 albedo = texture2D(uMap, vUv);
        vec2 glitterCoords = vec2(vUv.x * uBaseAspect, vUv.y) * uGlitterParams.z * 5.0;
        float noiseR = smoothNoise(glitterCoords);
        float noiseG = smoothNoise(glitterCoords + vec2(37.17, 91.53));
        noiseR *= 1.0 - noiseG;
        float density = uGlitterParams.y * uGlitterParams.y;
        float timer = fract(noiseR * 100.0 + uTime * uGlitterParams.x * density);
        float halfWidth = max(0.0001, density * 0.5);
        float glitter = smoothstep(0.5 - halfWidth, 0.5, timer) * (1.0 - smoothstep(0.5, 0.5 + halfWidth, timer));
        glitter = smoothstep(0.5, 1.0, glitter);
        glitter *= glitter;
        float maskValue = uMaskEnabled > 0.5 ? texture2D(uMask, vUv).r : 1.0;
        vec3 glitterColor = uGlitterColor * glitter;
        vec3 screenColor = vec3(1.0) - (vec3(1.0) - albedo.rgb) * (vec3(1.0) - glitterColor);
        albedo.rgb = mix(albedo.rgb, screenColor, uGlitterParams.w * maskValue);
        gl_FragColor = albedo;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function createGodRaysPrepareMaterial(map: THREE.Texture, effect: GodRaysEffectIR, mask: THREE.Texture | undefined) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uMask: { value: mask ?? map },
      uMaskEnabled: { value: mask ? 1 : 0 },
      uThresholdNoise: { value: new THREE.Vector4(effect.threshold, effect.noiseAmount, effect.noiseScale, effect.noiseSmoothness) },
      uNoiseSpeed: { value: effect.noiseSpeed },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uMask;
      uniform float uMaskEnabled;
      uniform vec4 uThresholdNoise;
      uniform float uNoiseSpeed;
      uniform float uTime;
      varying vec2 vUv;
      float randomValue(vec2 position) {
        return fract(sin(dot(position, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float smoothNoise(vec2 position) {
        vec2 cell = floor(position);
        vec2 local = fract(position);
        local = local * local * (3.0 - 2.0 * local);
        float a = randomValue(cell);
        float b = randomValue(cell + vec2(1.0, 0.0));
        float c = randomValue(cell + vec2(0.0, 1.0));
        float d = randomValue(cell + vec2(1.0, 1.0));
        return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
      }
      void main() {
        vec4 sourceColor = texture2D(uMap, vUv);
        float maskValue = uMaskEnabled > 0.5 ? texture2D(uMask, vUv).r : 1.0;
        vec2 timeOffset = vec2(uTime, -uTime * 0.5) * uNoiseSpeed;
        float noise0 = smoothNoise((vUv + timeOffset) * uThresholdNoise.z);
        float noise1 = smoothNoise((vec2(vUv.y, -vUv.x) + timeOffset.yx) * uThresholdNoise.z * 0.633);
        float noiseValue = mix(sourceColor.a, sourceColor.a * noise0 * noise1, uThresholdNoise.y);
        float noiseAlpha = smoothstep(0.5 - uThresholdNoise.w, 0.5 + uThresholdNoise.w, noiseValue);
        float luminance = dot(vec3(0.11, 0.59, 0.3), sourceColor.rgb * sourceColor.a);
        float active = step(uThresholdNoise.x, luminance) * maskValue;
        gl_FragColor = vec4(sourceColor.rgb * sourceColor.a * active, active * noiseAlpha);
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createGodRaysCastMaterial(map: THREE.Texture, effect: GodRaysEffectIR) {
  const sampleCount = effect.samples;
  const sampleDrop = sampleCount - 1;
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uCenterLength: { value: new THREE.Vector3(effect.center[0], effect.center[1], effect.rayLength) },
      uRayColor: { value: new THREE.Color(effect.color[0], effect.color[1], effect.color[2]) },
      uIntensity: { value: effect.intensity },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uCenterLength;
      uniform vec3 uRayColor;
      uniform float uIntensity;
      varying vec2 vUv;
      void main() {
        vec2 directionVector = uCenterLength.xy - vUv;
        float distanceValue = length(directionVector);
        vec2 direction = directionVector / max(0.00001, distanceValue);
        float rayDistance = distanceValue * uCenterLength.z;
        vec2 sampleUv = vUv + direction * rayDistance;
        vec2 sampleStep = direction * rayDistance / ${sampleDrop.toFixed(1)};
        vec4 rays = vec4(0.0);
        for (int index = 0; index < ${sampleCount}; index += 1) {
          rays += texture2D(uMap, clamp(sampleUv, vec2(0.0), vec2(1.0))) * (float(index) / ${sampleDrop.toFixed(1)});
          sampleUv -= sampleStep;
        }
        float scale = uIntensity * ${sampleCount === 50 ? "0.06" : "0.1"};
        gl_FragColor = vec4(rays.rgb * uRayColor * scale, clamp(rays.a * scale, 0.0, 1.0));
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createTextureCopyMaterial(map: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: { uMap: { value: map } },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec2 vUv;
      void main() { gl_FragColor = texture2D(uMap, vUv); }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function gaussianBlurSamples(kernel: 3 | 7 | 13) {
  const weights = kernel === 3
    ? [0.25, 0.5, 0.25]
    : kernel === 13
      ? [0.018544, 0.034167, 0.056332, 0.083333, 0.109719, 0.129618, 0.136574, 0.129618, 0.109719, 0.083333, 0.056332, 0.034167, 0.018544]
      : [0.071303, 0.131514, 0.189879, 0.214607, 0.189879, 0.131514, 0.071303];
  const radius = Math.floor(weights.length / 2);
  return weights.map((weight, index) => {
    const offset = index - radius;
    const uv = offset === 0 ? "vUv" : `vUv + uStep * ${offset.toFixed(1)}`;
    return `${index === 0 ? "vec4 color =" : "color +="} texture2D(uMap, ${uv}) * ${weight.toFixed(6)};`;
  }).join("\n        ");
}

function createGaussianBlurMaterial(map: THREE.Texture, stepX: number, stepY: number, kernel: 3 | 7 | 13 = 7) {
  const samples = gaussianBlurSamples(kernel);
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uStep: { value: new THREE.Vector2(stepX, stepY) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec2 uStep;
      varying vec2 vUv;
      void main() {
        ${samples}
        gl_FragColor = color;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createPreciseBlurMaterial(
  map: THREE.Texture,
  previousMap: THREE.Texture,
  mask: THREE.Texture | undefined,
  stepX: number,
  stepY: number,
  kernel: 3 | 7 | 13,
  blurAlpha: boolean,
) {
  const samples = gaussianBlurSamples(kernel);
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uPreviousMap: { value: previousMap },
      uMaskMap: { value: mask ?? previousMap },
      uStep: { value: new THREE.Vector2(stepX, stepY) },
      uHasMask: { value: mask ? 1 : 0 },
      uBlurAlpha: { value: blurAlpha ? 1 : 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uPreviousMap;
      uniform sampler2D uMaskMap;
      uniform vec2 uStep;
      uniform float uHasMask;
      uniform float uBlurAlpha;
      varying vec2 vUv;
      void main() {
        ${samples}
        vec4 previous = texture2D(uPreviousMap, vUv);
        float amount = uHasMask > 0.5 ? texture2D(uMaskMap, vUv).r : 1.0;
        color = mix(previous, color, clamp(amount, 0.0, 1.0));
        if (uBlurAlpha < 0.5) color.a = previous.a;
        gl_FragColor = color;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createBlurCombineMaterial(map: THREE.Texture, blurMap: THREE.Texture, mask: THREE.Texture | undefined, blurAlpha: boolean) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uBlurMap: { value: blurMap },
      uMaskMap: { value: mask ?? map },
      uHasMask: { value: mask ? 1 : 0 },
      uBlurAlpha: { value: blurAlpha ? 1 : 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uBlurMap;
      uniform sampler2D uMaskMap;
      uniform float uHasMask;
      uniform float uBlurAlpha;
      varying vec2 vUv;
      void main() {
        vec4 source = texture2D(uMap, vUv);
        vec4 blurred = texture2D(uBlurMap, vUv);
        if (uBlurAlpha < 0.5) blurred.a = source.a;
        float amount = uHasMask > 0.5 ? texture2D(uMaskMap, vUv).r : 1.0;
        gl_FragColor = mix(source, blurred, clamp(amount, 0.0, 1.0));
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createGodRaysCombineMaterial(map: THREE.Texture, raysMap: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uRaysMap: { value: raysMap },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uRaysMap;
      varying vec2 vUv;
      void main() {
        vec4 albedo = texture2D(uMap, vUv);
        vec4 rays = texture2D(uRaysMap, vUv);
        vec3 screenColor = vec3(1.0) - (vec3(1.0) - albedo.rgb) * (vec3(1.0) - clamp(rays.rgb, 0.0, 1.0));
        albedo.rgb = mix(albedo.rgb, screenColor, clamp(rays.a, 0.0, 1.0));
        albedo.a = clamp(albedo.a + rays.a, 0.0, 1.0);
        gl_FragColor = albedo;
      }
    `,
    transparent: false,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

function createLayerAnimationMaterial(
  map: THREE.Texture,
  irisMaskMaps: THREE.Texture[],
  waterWaves: WaterWaveEffectIR[],
  waterWaveAtlases: THREE.Texture[],
  foliage: { effect: FoliageSwayEffectIR; mask: THREE.Texture } | undefined,
  swing: { effect: SwingEffectIR; mask: THREE.Texture } | undefined,
  ripple: { effect: WaterRippleEffectIR; mask: THREE.Texture; normal: THREE.Texture } | undefined,
  baseAspect: number,
  effectOrder: LayerDisplacementOrder[],
  tint: THREE.Color,
  opacity: number,
  offscreen: boolean,
) {
  const fallbackMask = irisMaskMaps[0] ?? waterWaveAtlases[0] ?? foliage?.mask ?? ripple?.mask;
  const firstMask = irisMaskMaps[0] ?? fallbackMask;
  const secondMask = irisMaskMaps[1] ?? firstMask;
  const waveAt = (index: number) => waterWaves[index] ?? waterWaves[0];
  const waveMotion = (effect?: WaterWaveEffectIR) => {
    const direction = effect?.direction ?? 0;
    return new THREE.Vector4(-Math.sin(direction), Math.cos(direction), effect?.speed ?? 0, effect?.scale ?? 0);
  };
  const waveShape = (effect?: WaterWaveEffectIR) => new THREE.Vector2(effect?.exponent ?? 1, effect?.strength ?? 0);
  const waveChannels = ["r", "g", "b", "a"];
  const orderedUvOperations = [...effectOrder].reverse().map((effect, operationIndex) => {
    if (effect.kind === "iris") {
      const index = Math.min(1, Math.max(0, effect.index));
      return `float irisMask${operationIndex} = texture2D(uMaskMap${index}, displacedUv).r;\n        displacedUv = clamp(displacedUv + uIrisOffset${index} * irisMask${operationIndex}, vec2(0.0), vec2(1.0));`;
    }
    if (effect.kind === "water-wave") {
      const index = Math.min(7, Math.max(0, effect.index));
      const atlas = Math.floor(index / 4);
      const channel = waveChannels[index % 4];
      return `displacedUv = applyWaterWave(displacedUv, texture2D(uWaveAtlas${atlas}, displacedUv).${channel}, uWaveMotion${index}, uWaveShape${index});`;
    }
    if (effect.kind === "foliage-sway") return "displacedUv = applyFoliageSway(displacedUv);";
    if (effect.kind === "swing") return "displacedUv = applySwing(displacedUv);";
    return "displacedUv = applyWaterRipple(displacedUv);";
  }).join("\n        ");
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uMaskMap0: { value: firstMask },
      uMaskMap1: { value: secondMask },
      uIrisOffset0: { value: new THREE.Vector2() },
      uIrisOffset1: { value: new THREE.Vector2() },
      uIrisCount: { value: irisMaskMaps.length },
      uWaveAtlas0: { value: waterWaveAtlases[0] ?? fallbackMask },
      uWaveAtlas1: { value: waterWaveAtlases[1] ?? waterWaveAtlases[0] ?? fallbackMask },
      uWaveMotion0: { value: waveMotion(waveAt(0)) },
      uWaveMotion1: { value: waveMotion(waveAt(1)) },
      uWaveMotion2: { value: waveMotion(waveAt(2)) },
      uWaveMotion3: { value: waveMotion(waveAt(3)) },
      uWaveMotion4: { value: waveMotion(waveAt(4)) },
      uWaveMotion5: { value: waveMotion(waveAt(5)) },
      uWaveMotion6: { value: waveMotion(waveAt(6)) },
      uWaveMotion7: { value: waveMotion(waveAt(7)) },
      uWaveShape0: { value: waveShape(waveAt(0)) },
      uWaveShape1: { value: waveShape(waveAt(1)) },
      uWaveShape2: { value: waveShape(waveAt(2)) },
      uWaveShape3: { value: waveShape(waveAt(3)) },
      uWaveShape4: { value: waveShape(waveAt(4)) },
      uWaveShape5: { value: waveShape(waveAt(5)) },
      uWaveShape6: { value: waveShape(waveAt(6)) },
      uWaveShape7: { value: waveShape(waveAt(7)) },
      uWaveCount: { value: waterWaves.length },
      uFoliageMask: { value: foliage?.mask ?? fallbackMask },
      uFoliageEnabled: { value: foliage ? 1 : 0 },
      uFoliageMotion: { value: new THREE.Vector4(foliage?.effect.speed ?? 0, foliage?.effect.strength ?? 0, foliage?.effect.phase ?? 0, foliage?.effect.power ?? 1) },
      uFoliageSpace: { value: new THREE.Vector4(foliage?.effect.noiseScale ?? 0, foliage?.effect.ratio ?? 1, foliage?.effect.direction ?? 0, 0) },
      uSwingMask: { value: swing?.mask ?? fallbackMask },
      uSwingEnabled: { value: swing ? 1 : 0 },
      uSwingMotion: { value: new THREE.Vector4(swing?.effect.speed ?? 0, swing?.effect.amount ?? 0, swing?.effect.phase ?? 0, swing?.effect.center ?? 1) },
      uSwingPoints: { value: new THREE.Vector4(...(swing?.effect.point0 ?? [0.5, 0]), ...(swing?.effect.point1 ?? [0.5, 0])) },
      uSwingShape: { value: new THREE.Vector2(swing?.effect.size ?? 1, swing?.effect.feather ?? 0.01) },
      uRippleMask: { value: ripple?.mask ?? fallbackMask },
      uRippleNormal: { value: ripple?.normal ?? fallbackMask },
      uRippleEnabled: { value: ripple ? 1 : 0 },
      uRippleMotion: { value: new THREE.Vector4(ripple?.effect.animationSpeed ?? 0, ripple?.effect.scale ?? 1, ripple?.effect.scrollSpeed ?? 0, ripple?.effect.direction ?? 0) },
      uRippleShape: { value: new THREE.Vector2(ripple?.effect.ratio ?? 1, ripple?.effect.strength ?? 0) },
      uBaseAspect: { value: Number.isFinite(baseAspect) && baseAspect > 0 ? baseAspect : 1 },
      uTime: { value: 0 },
      uTint: { value: tint.clone() },
      uOpacity: { value: opacity },
      uUvRepeat: { value: map.repeat.clone() },
      uUvOffset: { value: map.offset.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uMaskMap0;
      uniform sampler2D uMaskMap1;
      uniform vec2 uIrisOffset0;
      uniform vec2 uIrisOffset1;
      uniform float uIrisCount;
      uniform sampler2D uWaveAtlas0;
      uniform sampler2D uWaveAtlas1;
      uniform vec4 uWaveMotion0;
      uniform vec4 uWaveMotion1;
      uniform vec4 uWaveMotion2;
      uniform vec4 uWaveMotion3;
      uniform vec4 uWaveMotion4;
      uniform vec4 uWaveMotion5;
      uniform vec4 uWaveMotion6;
      uniform vec4 uWaveMotion7;
      uniform vec2 uWaveShape0;
      uniform vec2 uWaveShape1;
      uniform vec2 uWaveShape2;
      uniform vec2 uWaveShape3;
      uniform vec2 uWaveShape4;
      uniform vec2 uWaveShape5;
      uniform vec2 uWaveShape6;
      uniform vec2 uWaveShape7;
      uniform float uWaveCount;
      uniform sampler2D uFoliageMask;
      uniform float uFoliageEnabled;
      uniform vec4 uFoliageMotion;
      uniform vec4 uFoliageSpace;
      uniform sampler2D uSwingMask;
      uniform float uSwingEnabled;
      uniform vec4 uSwingMotion;
      uniform vec4 uSwingPoints;
      uniform vec2 uSwingShape;
      uniform sampler2D uRippleMask;
      uniform sampler2D uRippleNormal;
      uniform float uRippleEnabled;
      uniform vec4 uRippleMotion;
      uniform vec2 uRippleShape;
      uniform float uBaseAspect;
      uniform float uTime;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform vec2 uUvRepeat;
      uniform vec2 uUvOffset;
      varying vec2 vUv;
      vec2 applyWaterWave(vec2 sourceUv, float maskValue, vec4 motion, vec2 shape) {
        float distanceValue = uTime * motion.z + dot(sourceUv, motion.xy) * motion.w;
        float wave = sin(distanceValue);
        float signedWave = sign(wave) * pow(abs(wave), shape.x);
        vec2 perpendicular = vec2(motion.y, -motion.x);
        return clamp(sourceUv + signedWave * perpendicular * shape.y * shape.y * maskValue, vec2(0.0), vec2(1.0));
      }
      vec2 rotateVector(vec2 value, float angle) {
        float sine = sin(angle);
        float cosine = cos(angle);
        return vec2(value.x * cosine - value.y * sine, value.x * sine + value.y * cosine);
      }
      float signedPower(float value, float powerValue) {
        return sign(value) * pow(abs(value), powerValue);
      }
      float randomValue(vec2 position) {
        return fract(sin(dot(position, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float smoothNoise(vec2 position) {
        vec2 cell = floor(position);
        vec2 local = fract(position);
        local = local * local * (3.0 - 2.0 * local);
        float a = randomValue(cell);
        float b = randomValue(cell + vec2(1.0, 0.0));
        float c = randomValue(cell + vec2(0.0, 1.0));
        float d = randomValue(cell + vec2(1.0, 1.0));
        return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
      }
      vec2 applyFoliageSway(vec2 sourceUv) {
        float maskValue = texture2D(uFoliageMask, sourceUv).r;
        float amplitude = uFoliageMotion.y * uFoliageMotion.y * 0.005 * maskValue;
        float noiseValue = smoothNoise(sourceUv * max(0.001, uFoliageSpace.x) * 16.0);
        vec2 rotatedUv = rotateVector(sourceUv, uFoliageSpace.z);
        float phaseValue = (noiseValue * 6.28318530718 + rotatedUv.x * 10.0 + rotatedUv.y * 5.0) * uFoliageMotion.z;
        float timeValue = uFoliageMotion.x * uTime;
        float sineSum = signedPower(sin(phaseValue + timeValue), uFoliageMotion.w)
          + signedPower(sin(phaseValue - timeValue * 0.16161616), uFoliageMotion.w)
          + signedPower(sin(phaseValue + timeValue * 0.0083333), uFoliageMotion.w)
          + signedPower(sin(phaseValue - timeValue * 0.00019841), uFoliageMotion.w);
        float cosineSum = signedPower(sin(0.4 + phaseValue - timeValue * 0.5), uFoliageMotion.w)
          + signedPower(sin(0.4 + phaseValue + timeValue * 0.041666666), uFoliageMotion.w)
          + signedPower(sin(0.4 + phaseValue - timeValue * 0.0013888889), uFoliageMotion.w)
          + signedPower(sin(0.4 + phaseValue + timeValue * 0.000024801587), uFoliageMotion.w);
        float aspect = max(0.001, uBaseAspect * uFoliageSpace.y);
        vec2 directionScale = rotateVector(vec2(1.0 / aspect, aspect), uFoliageSpace.z);
        return clamp(sourceUv + vec2(directionScale.x * sineSum, directionScale.y * cosineSum) * amplitude, vec2(0.0), vec2(1.0));
      }
      vec2 applySwing(vec2 sourceUv) {
        if (uSwingEnabled < 0.5) return sourceUv;
        vec2 pivot = (uSwingPoints.xy + uSwingPoints.zw) * 0.5;
        vec2 local = sourceUv - pivot;
        float reach = smoothstep(max(0.0, uSwingShape.x - uSwingShape.y), uSwingShape.x, length(local));
        reach = pow(clamp(reach, 0.0, 1.0), uSwingMotion.w);
        float maskValue = texture2D(uSwingMask, sourceUv).r;
        float angle = sin(uTime * uSwingMotion.x + uSwingMotion.z) * uSwingMotion.y;
        vec2 swung = pivot + rotateVector(local, angle);
        return clamp(mix(sourceUv, swung, clamp(maskValue * reach, 0.0, 1.0)), vec2(0.0), vec2(1.0));
      }
      vec2 applyWaterRipple(vec2 sourceUv) {
        float maskValue = texture2D(uRippleMask, sourceUv).r;
        float animation = uTime * uRippleMotion.x * uRippleMotion.x;
        vec2 scroll = rotateVector(vec2(0.0, 1.0), uRippleMotion.w) * uRippleMotion.z * uRippleMotion.z * uTime;
        vec2 rippleUv0 = (sourceUv + vec2(animation) + scroll) * uRippleMotion.y;
        vec2 rippleUv1 = (sourceUv * 1.333 - vec2(animation) + scroll) * uRippleMotion.y;
        rippleUv0 *= vec2(uBaseAspect, uRippleShape.x);
        rippleUv1 *= vec2(uBaseAspect, uRippleShape.x);
        vec3 normal0 = texture2D(uRippleNormal, rippleUv0).xyz * 2.0 - 1.0;
        vec3 normal1 = texture2D(uRippleNormal, rippleUv1).xyz * 2.0 - 1.0;
        vec3 rippleNormal = normalize(vec3(normal0.xy + normal1.xy, normal0.z));
        return clamp(sourceUv + rippleNormal.xy * uRippleShape.y * uRippleShape.y * maskValue, vec2(0.0), vec2(1.0));
      }
      void main() {
        vec2 displacedUv = vUv;
        ${orderedUvOperations}
        vec4 color = texture2D(uMap, displacedUv * uUvRepeat + uUvOffset);
        gl_FragColor = vec4(color.rgb * uTint, color.a * uOpacity);
        ${offscreen ? "" : "#include <tonemapping_fragment>\n#include <colorspace_fragment>"}
      }
    `,
    transparent: !offscreen,
    blending: offscreen ? THREE.NoBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function createWaterFlowMaterial(
  map: THREE.Texture,
  flowMap: THREE.Texture,
  phaseMap: THREE.Texture,
  effect: WaterFlowEffectIR,
  tint: THREE.Color,
  opacity: number,
  offscreen = false,
) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uFlowMap: { value: flowMap },
      uPhaseMap: { value: phaseMap },
      uFlowParams: { value: new THREE.Vector4(effect.speed, effect.feather, effect.phaseScale, effect.strength) },
      uTime: { value: 0 },
      uTint: { value: tint.clone() },
      uOpacity: { value: opacity },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform sampler2D uFlowMap;
      uniform sampler2D uPhaseMap;
      uniform vec4 uFlowParams;
      uniform float uTime;
      uniform vec3 uTint;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float cycle0Raw = fract(uTime * uFlowParams.x);
        float cycle1Raw = fract(uTime * uFlowParams.x + 0.5);
        float cycle2Raw = fract(0.25 + uTime * uFlowParams.x);
        float cycle3Raw = fract(0.75 + uTime * uFlowParams.x);
        vec2 smoothRange = vec2(0.5 - uFlowParams.y, 0.5 + uFlowParams.y);
        float blend0 = smoothstep(smoothRange.x, smoothRange.y, 2.0 * abs(cycle0Raw - 0.5));
        float blend1 = smoothstep(smoothRange.x, smoothRange.y, 2.0 * abs(cycle2Raw - 0.5));
        vec2 encodedFlow = texture2D(uFlowMap, vUv).ra;
        vec2 flowVector = (encodedFlow - vec2(0.498)) * 2.0;
        float flowAmount = length(flowVector);
        vec2 baseOffset = flowVector * uFlowParams.w * 0.1;
        vec4 albedo = texture2D(uMap, vUv);
        vec4 flow0 = mix(
          texture2D(uMap, clamp(vUv + baseOffset * (cycle0Raw - 0.5), vec2(0.0), vec2(1.0))),
          texture2D(uMap, clamp(vUv + baseOffset * (cycle1Raw - 0.5), vec2(0.0), vec2(1.0))),
          blend0
        );
        vec4 flow1 = mix(
          texture2D(uMap, clamp(vUv + baseOffset * (cycle2Raw - 0.5), vec2(0.0), vec2(1.0))),
          texture2D(uMap, clamp(vUv + baseOffset * (cycle3Raw - 0.5), vec2(0.0), vec2(1.0))),
          blend1
        );
        float phase = texture2D(uPhaseMap, vUv * uFlowParams.z).r;
        vec4 flowed = mix(flow0, flow1, smoothstep(0.2, 0.8, phase));
        vec4 color = mix(albedo, flowed, flowAmount);
        gl_FragColor = vec4(color.rgb * uTint, color.a * uOpacity);
        ${offscreen ? "" : "#include <tonemapping_fragment>\n#include <colorspace_fragment>"}
      }
    `,
    transparent: !offscreen,
    blending: offscreen ? THREE.NoBlending : THREE.NormalBlending,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function configureBlendMode(material: THREE.Material, blendMode: ImageNodeIR["blendMode"]) {
  material.blending = blendMode === "additive" ? THREE.AdditiveBlending : THREE.NormalBlending;
  if (blendMode !== "screen") return;
  material.premultipliedAlpha = true;
  material.blending = THREE.CustomBlending;
  material.blendEquation = THREE.AddEquation;
  material.blendSrc = THREE.OneMinusDstColorFactor;
  material.blendDst = THREE.OneFactor;
  material.blendEquationAlpha = THREE.AddEquation;
  material.blendSrcAlpha = THREE.OneFactor;
  material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
}

function hashPhase(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0) / 0xffffffff * Math.PI * 2;
}

function randomBetween(left: number, right: number) {
  const minimum = Math.min(left, right);
  return minimum + Math.random() * Math.abs(right - left);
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

function fittedSize(boxWidth: number, boxHeight: number, imageWidth: number, imageHeight: number, mode: "cover" | "contain" | "stretch"): [number, number] {
  if (mode === "stretch" || imageWidth <= 0 || imageHeight <= 0) return [boxWidth, boxHeight];
  const scale = mode === "cover"
    ? Math.max(boxWidth / imageWidth, boxHeight / imageHeight)
    : Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  return [imageWidth * scale, imageHeight * scale];
}
