import * as THREE from "three";
import type { ImageNodeIR, SceneIR, SceneDiagnostic } from "./sceneIr";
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

export type SceneAudioProvider = (deltaSeconds: number) => SceneAudioFrame;

export class SceneRuntime {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 20_000);
  private readonly nodes = new Map<string, RuntimeNode>();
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
    for (const node of imageNodes) {
      const runtimeNode = this.nodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId ? this.nodes.get(node.parentId) : undefined;
      (parent?.root ?? this.scene).add(runtimeNode.root);
    }
    const primary = this.nodes.values().next().value as RuntimeNode | undefined;
    if (primary) primary.audioPrimary = true;
    this.rebuildDebugOverlay();
    this.dynamicContent = (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage }) => animatedImage
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    this.applyFrame();
    this.resize(this.width, this.height);
    this.startLoop();
    return { renderedNodes: this.nodes.size, diagnostics };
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
    this.dynamicContent = (provider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage }) => animatedImage
      || source.sequence !== undefined
      || source.effects.length > 0
      || [source.visible, source.position, source.scale, source.rotation, source.opacity, source.color, source.brightness].some((property) => property.kind === "timeline"));
    if (provider) this.startLoop();
  }

  setAudioIntensity(intensity: number) {
    this.audioIntensity = THREE.MathUtils.clamp(Number.isFinite(intensity) ? intensity : 1, 0, 2);
    if (this.audioIntensity === 0) this.audioFrame = silentSceneAudioFrame();
    this.dynamicContent = (this.audioProvider !== undefined && this.audioIntensity > 0) || [...this.nodes.values()].some(({ source, animatedImage }) => animatedImage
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
    for (const texture of this.textures) texture.dispose();
    this.textures.clear();
    this.dynamicContent = this.audioProvider !== undefined;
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
    if (this.lastFrameTime !== undefined) {
      const delta = Math.min(0.1, Math.max(0, (now - this.lastFrameTime) / 1000));
      this.elapsedSeconds += delta;
      if (this.audioProvider && this.audioIntensity > 0) this.audioFrame = this.audioProvider(delta);
    } else if (this.audioProvider && this.audioIntensity > 0) {
      this.audioFrame = this.audioProvider(1 / 60);
    }
    this.lastFrameTime = now;
    this.applyFrame();
    this.render();
    this.frameHandle = requestAnimationFrame(this.tick);
  };

  private applyFrame() {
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
      runtimeNode.root.visible = evaluateProperty(node.visible, this.elapsedSeconds);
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

function fittedSize(boxWidth: number, boxHeight: number, imageWidth: number, imageHeight: number, mode: "cover" | "contain" | "stretch"): [number, number] {
  if (mode === "stretch" || imageWidth <= 0 || imageHeight <= 0) return [boxWidth, boxHeight];
  const scale = mode === "cover"
    ? Math.max(boxWidth / imageWidth, boxHeight / imageHeight)
    : Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  return [imageWidth * scale, imageHeight * scale];
}
