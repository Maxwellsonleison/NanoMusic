import * as THREE from "three";
import type { ImageNodeIR, ParticleNodeIR, SceneIR, SceneDiagnostic } from "./sceneIr";
import { evaluateProperty } from "./sceneIr";
import type { SceneAudioFrame } from "./sceneAudioBridge";
import { silentSceneAudioFrame } from "./sceneAudioBridge";

export type TextureArtifact = {
  id: string;
  url: string;
  colorSpace: string;
};

export type RuntimeLoadResult = {
  renderedNodes: number;
  renderedImageNodes: number;
  renderedParticleNodes: number;
  hasPrimaryLayer: boolean;
  overlayOnly: boolean;
  diagnostics: SceneDiagnostic[];
};

type RuntimeNode = {
  id: string;
  source: ImageNodeIR;
  root: THREE.Object3D;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  texture: THREE.Texture;
  animatedImage: boolean;
  audioPrimary: boolean;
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
  activeCount: number;
  spawnAccumulator: number;
};

export type SceneAudioProvider = (deltaSeconds: number) => SceneAudioFrame;

export class SceneRuntime {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20_000);
  private readonly nodes = new Map<string, RuntimeNode>();
  private readonly particleNodes = new Map<string, RuntimeParticleNode>();
  private readonly textures = new Set<THREE.Texture>();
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
  private readonly visibilityHandler = () => {
    if (document.hidden) this.stopLoop();
    else this.startLoop();
  };

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.camera.position.set(0, 0, 10_000);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.debugRoot);
    document.addEventListener("visibilitychange", this.visibilityHandler);
  }

  async load(ir: SceneIR, artifacts: Map<string, TextureArtifact>): Promise<RuntimeLoadResult> {
    this.clearScene();
    this.stopLoop();
    this.elapsedSeconds = 0;
    this.designSize = ir.designSize;
    this.scene.background = ir.clearColor[3] > 0
      ? new THREE.Color(ir.clearColor[0], ir.clearColor[1], ir.clearColor[2])
      : null;
    const diagnostics = [...ir.diagnostics];
    const imageNodes = ir.nodes.filter((node) => node.kind === "image").slice(0, 512);
    const sourceParticleNodes = ir.nodes.filter((node) => node.kind === "particle").slice(0, 128);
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
    if (imageNodes.length < ir.nodes.filter((node) => node.kind === "image").length) {
      diagnostics.push({ code: "SceneNodeLimit", severity: "warning", message: "静态图层超过 512 个，超出部分已忽略。" });
    }
    const loader = new THREE.TextureLoader();
    const loadedByUrl = new Map<string, THREE.Texture>();
    for (const node of imageNodes) {
      const artifact = artifacts.get(node.textureId.toLocaleLowerCase());
      if (!artifact) {
        diagnostics.push({ code: "TextureArtifactMissing", severity: "warning", nodeId: node.id, message: `节点 ${node.name ?? node.id} 缺少可显示纹理。` });
        continue;
      }
      let texture = loadedByUrl.get(artifact.url);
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
          diagnostics.push({ code: "TextureLoadFailed", severity: "warning", nodeId: node.id, message: `纹理 ${node.textureId} 加载失败：${String(error)}` });
          continue;
        }
      }
      let nodeTexture = texture;
      if (node.sequence) {
        nodeTexture = texture.clone();
        nodeTexture.needsUpdate = true;
        nodeTexture.repeat.set(1 / node.sequence.columns, 1 / node.sequence.rows);
        this.textures.add(nodeTexture);
      }
      const image = nodeTexture.image as { width?: number; height?: number } | undefined;
      const imageWidth = image?.width || node.size[0];
      const imageHeight = image?.height || node.size[1];
      const [planeWidth, planeHeight] = fittedSize(node.size[0], node.size[1], imageWidth, imageHeight, node.fitMode);
      const geometry = new THREE.PlaneGeometry(planeWidth, planeHeight);
      const color = evaluateProperty(node.color);
      const brightness = Math.max(0, evaluateProperty(node.brightness));
      const material = new THREE.MeshBasicMaterial({
        map: nodeTexture,
        color: new THREE.Color(color[0] * brightness, color[1] * brightness, color[2] * brightness),
        opacity: THREE.MathUtils.clamp(evaluateProperty(node.opacity), 0, 1),
        transparent: true,
        blending: node.blendMode === "additive" ? THREE.AdditiveBlending : THREE.NormalBlending,
        depthTest: false,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      if (node.blendMode === "screen") {
        material.premultipliedAlpha = true;
        material.blending = THREE.CustomBlending;
        material.blendEquation = THREE.AddEquation;
        material.blendSrc = THREE.OneMinusDstColorFactor;
        material.blendDst = THREE.OneFactor;
        material.blendEquationAlpha = THREE.AddEquation;
        material.blendSrcAlpha = THREE.OneFactor;
        material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
      }
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = node.zIndex;
      const root = new THREE.Object3D();
      root.name = node.name ?? node.id;
      root.visible = evaluateProperty(node.visible);
      const position = evaluateProperty(node.position);
      const scale = evaluateProperty(node.scale);
      const rotation = evaluateProperty(node.rotation);
      root.position.set(position[0], position[1], position[2]);
      root.scale.set(scale[0], scale[1], scale[2]);
      root.rotation.set(
        THREE.MathUtils.degToRad(rotation[0]),
        THREE.MathUtils.degToRad(rotation[1]),
        THREE.MathUtils.degToRad(rotation[2]),
      );
      root.add(mesh);
      this.nodes.set(node.id, { id: node.id, source: node, root, mesh, texture: nodeTexture, animatedImage: /embedded\.gif(?:$|[?#])/i.test(artifact.url), audioPrimary: false });
    }
    for (const node of particleNodes) {
      try {
        this.particleNodes.set(node.id, this.createParticleNode(node));
      } catch (error) {
        diagnostics.push({ code: "ParticleRuntimeFailed", severity: "warning", nodeId: node.id, message: `粒子节点 ${node.name ?? node.id} 创建失败：${String(error)}` });
      }
    }
    for (const node of imageNodes) {
      const runtimeNode = this.nodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId ? this.nodes.get(node.parentId) : undefined;
      (parent?.root ?? this.scene).add(runtimeNode.root);
    }
    for (const node of particleNodes) {
      const runtimeNode = this.particleNodes.get(node.id);
      if (!runtimeNode) continue;
      const imageParent = node.parentId ? this.nodes.get(node.parentId) : undefined;
      (imageParent?.root ?? this.scene).add(runtimeNode.points);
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
    if (!hasPrimaryLayer) diagnostics.push({ code: "PrimaryVisualLayerMissing", severity: "warning", message: "缺少可覆盖画布的基础图片层，保持项目预览回退。" });
    this.suppressImageLayers = !hasPrimaryLayer;
    const overlayOnly = this.suppressImageLayers && this.particleNodes.size > 0;
    if (this.suppressImageLayers) this.scene.background = null;
    this.rebuildDebugOverlay();
    this.dynamicContent = this.particleNodes.size > 0 || (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage }) => animatedImage
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    this.applyFrame();
    this.resize(this.width, this.height);
    this.startLoop();
    return {
      renderedNodes: this.nodes.size + this.particleNodes.size,
      renderedImageNodes: this.nodes.size,
      renderedParticleNodes: this.particleNodes.size,
      hasPrimaryLayer,
      overlayOnly,
      diagnostics,
    };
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
    this.dynamicContent = this.particleNodes.size > 0 || (provider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage }) => animatedImage
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    if (provider) this.startLoop();
  }

  setAudioIntensity(intensity: number) {
    this.audioIntensity = THREE.MathUtils.clamp(Number.isFinite(intensity) ? intensity : 1, 0, 2);
    if (this.audioIntensity === 0) this.audioFrame = silentSceneAudioFrame();
    this.dynamicContent = this.particleNodes.size > 0 || (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage }) => animatedImage
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    if (this.dynamicContent) this.startLoop();
    else this.stopLoop();
    this.applyFrame();
    this.render();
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
    if (this.debug) {
      this.debugRoot.traverse((object) => {
        if (object instanceof THREE.BoxHelper) object.update();
      });
    }
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.stopLoop();
    document.removeEventListener("visibilitychange", this.visibilityHandler);
    this.audioProvider = undefined;
    this.audioFrame = silentSceneAudioFrame();
    this.clearScene();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }

  private clearScene() {
    for (const node of this.nodes.values()) {
      node.mesh.geometry.dispose();
      node.mesh.material.dispose();
      node.root.removeFromParent();
    }
    this.nodes.clear();
    this.suppressImageLayers = false;
    for (const node of this.particleNodes.values()) {
      node.points.geometry.dispose();
      node.points.material.dispose();
      node.points.removeFromParent();
    }
    this.particleNodes.clear();
    for (const texture of this.textures) texture.dispose();
    this.textures.clear();
    this.dynamicContent = this.audioProvider !== undefined && this.audioIntensity > 0;
    this.clearDebugOverlay();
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
    for (const runtimeNode of this.nodes.values()) {
      const node = runtimeNode.source;
      const position = evaluateProperty(node.position, this.elapsedSeconds);
      const scale = evaluateProperty(node.scale, this.elapsedSeconds);
      const rotation = evaluateProperty(node.rotation, this.elapsedSeconds);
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
      runtimeNode.root.visible = !this.suppressImageLayers && evaluateProperty(node.visible, this.elapsedSeconds);
      runtimeNode.root.position.set(position[0] + offsetX, position[1] + offsetY, position[2]);
      runtimeNode.root.scale.set(scale[0] * scaleMultiplier, scale[1] * scaleMultiplier, scale[2]);
      runtimeNode.root.rotation.set(
        THREE.MathUtils.degToRad(rotation[0]),
        THREE.MathUtils.degToRad(rotation[1]),
        THREE.MathUtils.degToRad(rotation[2] + rotationOffsetZ),
      );
      const color = evaluateProperty(node.color, this.elapsedSeconds);
      const audioBrightness = runtimeNode.audioPrimary ? 1 + this.audioIntensity * (this.audioFrame.energy * 0.08 + this.audioFrame.beat * 0.025) : 1;
      const brightness = Math.max(0, evaluateProperty(node.brightness, this.elapsedSeconds)) * audioBrightness * effectBrightness;
      runtimeNode.mesh.material.color.setRGB(color[0] * brightness, color[1] * brightness, color[2] * brightness);
      const additiveAudio = node.blendMode === "additive" ? 1 + this.audioIntensity * (-0.28 + this.audioFrame.highMid * 0.28 + this.audioFrame.beat * 0.12) : 1;
      runtimeNode.mesh.material.opacity = THREE.MathUtils.clamp(evaluateProperty(node.opacity, this.elapsedSeconds) * additiveAudio, 0, 1);
      if (node.sequence) {
        const rawFrame = Math.floor(this.elapsedSeconds * node.sequence.fps);
        const frame = node.sequence.loop ? rawFrame % node.sequence.frameCount : Math.min(rawFrame, node.sequence.frameCount - 1);
        const column = frame % node.sequence.columns;
        const row = Math.floor(frame / node.sequence.columns);
        runtimeNode.texture.offset.set(column / node.sequence.columns, 1 - (row + 1) / node.sequence.rows);
      }
      if (runtimeNode.animatedImage) runtimeNode.texture.needsUpdate = true;
    }
    if (deltaSeconds > 0) this.updateParticles(deltaSeconds);
  }

  private createParticleNode(source: ParticleNodeIR): RuntimeParticleNode {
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
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("particleColor", new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute("particleSize", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute("particleAlpha", new THREE.BufferAttribute(alphas, 1));
    const material = new THREE.ShaderMaterial({
      uniforms: {
        uViewportScale: { value: this.height / this.designSize[1] * this.renderer.getPixelRatio() },
        uBrightness: { value: 1 },
      },
      vertexShader: `
        attribute vec3 particleColor;
        attribute float particleSize;
        attribute float particleAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uViewportScale;
        void main() {
          vColor = particleColor;
          vAlpha = particleAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(particleSize * uViewportScale, 1.0, 96.0);
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uBrightness;
        void main() {
          float distanceToCenter = length(gl_PointCoord - vec2(0.5));
          float softEdge = 1.0 - smoothstep(0.28, 0.5, distanceToCenter);
          gl_FragColor = vec4(vColor * uBrightness, vAlpha * softEdge);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
    });
    const points = new THREE.Points(geometry, material);
    points.name = source.name ?? source.id;
    points.position.set(source.position[0], source.position[1], source.position[2]);
    points.renderOrder = source.zIndex;
    points.frustumCulled = false;
    const averageLifetime = (source.preset.lifetime[0] + source.preset.lifetime[1]) / 2;
    const activeCount = Math.min(count, Math.ceil(source.preset.rate * Math.min(source.preset.prewarmSeconds, averageLifetime)));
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
    const emitterX = preset.emitterOrigin[0] + Math.cos(angle) * radius;
    const emitterY = preset.emitterOrigin[1] + Math.sin(angle) * radius;
    const emitterZ = preset.emitterOrigin[2];
    const lifetime = randomBetween(preset.lifetime[0], preset.lifetime[1]);
    const age = Math.min(initialAge, lifetime * 0.95);
    node.ages[index] = age;
    node.lifetimes[index] = lifetime;
    node.phases[index] = Math.random() * Math.PI * 2;
    node.frequencies[index] = preset.oscillation ? randomBetween(preset.oscillation.frequency[0], preset.oscillation.frequency[1]) : 0;
    node.oscillationScales[index] = preset.oscillation ? randomBetween(preset.oscillation.scale[0], preset.oscillation.scale[1]) : 0;
    for (let axis = 0; axis < 3; axis += 1) {
      const velocity = randomBetween(preset.velocity[0][axis], preset.velocity[1][axis]);
      node.velocities[offset + axis] = velocity;
      const emitter = axis === 0 ? emitterX : axis === 1 ? emitterY : emitterZ;
      node.basePositions[offset + axis] = emitter + velocity * age;
      node.positions[offset + axis] = node.basePositions[offset + axis];
      const colorAttribute = node.points.geometry.getAttribute("particleColor") as THREE.BufferAttribute;
      colorAttribute.array[offset + axis] = randomBetween(preset.color[0][axis], preset.color[1][axis]) / 255;
    }
    const sizeAttribute = node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute;
    const alphaAttribute = node.points.geometry.getAttribute("particleAlpha") as THREE.BufferAttribute;
    sizeAttribute.array[index] = randomBetween(preset.size[0], preset.size[1]);
    alphaAttribute.array[index] = 0;
  }

  private updateParticles(deltaSeconds: number) {
    const motionRate = 1 + this.audioIntensity * this.audioFrame.energy * 0.12;
    for (const node of this.particleNodes.values()) {
      const { preset } = node.source;
      node.spawnAccumulator += preset.rate * deltaSeconds;
      while (node.spawnAccumulator >= 1 && node.activeCount < preset.maxCount) {
        this.spawnParticle(node, node.activeCount);
        node.activeCount += 1;
        node.spawnAccumulator -= 1;
        node.points.geometry.setDrawRange(0, node.activeCount);
      }
      const alphaAttribute = node.points.geometry.getAttribute("particleAlpha") as THREE.BufferAttribute;
      for (let index = 0; index < node.activeCount; index += 1) {
        const offset = index * 3;
        node.ages[index] += deltaSeconds * motionRate;
        if (node.ages[index] >= node.lifetimes[index]) this.spawnParticle(node, index);
        const age = node.ages[index];
        const lifetime = node.lifetimes[index];
        for (let axis = 0; axis < 3; axis += 1) {
          node.basePositions[offset + axis] += node.velocities[offset + axis] * deltaSeconds * motionRate;
          const oscillation = preset.oscillation
            ? Math.sin(age * node.frequencies[index] * Math.PI * 2 + node.phases[index]) * node.oscillationScales[index] * preset.oscillation.mask[axis]
            : 0;
          node.positions[offset + axis] = node.basePositions[offset + axis] + oscillation;
        }
        const fadeIn = preset.fadeInTime > 0 ? Math.min(1, age / preset.fadeInTime) : 1;
        const fadeOut = Math.min(1, Math.max(0, lifetime - age));
        alphaAttribute.array[index] = fadeIn * fadeOut;
      }
      node.points.material.uniforms.uBrightness.value = 1 + this.audioIntensity * (this.audioFrame.treble * 0.2 + this.audioFrame.beat * 0.08);
      (node.points.geometry.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (node.points.geometry.getAttribute("particleColor") as THREE.BufferAttribute).needsUpdate = true;
      (node.points.geometry.getAttribute("particleSize") as THREE.BufferAttribute).needsUpdate = true;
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

function hashPhase(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
  return (hash >>> 0) / 0xffffffff * Math.PI * 2;
}

function randomBetween(left: number, right: number) {
  const minimum = Math.min(left, right);
  return minimum + Math.random() * Math.abs(right - left);
}

function fittedSize(boxWidth: number, boxHeight: number, imageWidth: number, imageHeight: number, mode: "cover" | "contain" | "stretch"): [number, number] {
  if (mode === "stretch" || imageWidth <= 0 || imageHeight <= 0) return [boxWidth, boxHeight];
  const scale = mode === "cover"
    ? Math.max(boxWidth / imageWidth, boxHeight / imageHeight)
    : Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  return [imageWidth * scale, imageHeight * scale];
}
