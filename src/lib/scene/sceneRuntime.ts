import * as THREE from "three";
import type { SceneIR, SceneDiagnostic } from "./sceneIr";
import { evaluateProperty } from "./sceneIr";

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
  root: THREE.Object3D;
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
};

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

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.camera.position.set(0, 0, 10_000);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(this.debugRoot);
  }

  async load(ir: SceneIR, artifacts: Map<string, TextureArtifact>): Promise<RuntimeLoadResult> {
    this.clearScene();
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
      const image = texture.image as { width?: number; height?: number } | undefined;
      const imageWidth = image?.width || node.size[0];
      const imageHeight = image?.height || node.size[1];
      const [planeWidth, planeHeight] = fittedSize(node.size[0], node.size[1], imageWidth, imageHeight, node.fitMode);
      const geometry = new THREE.PlaneGeometry(planeWidth, planeHeight);
      const color = evaluateProperty(node.color);
      const brightness = Math.max(0, evaluateProperty(node.brightness));
      const material = new THREE.MeshBasicMaterial({
        map: texture,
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
      this.nodes.set(node.id, { id: node.id, root, mesh });
    }
    for (const node of imageNodes) {
      const runtimeNode = this.nodes.get(node.id);
      if (!runtimeNode) continue;
      const parent = node.parentId ? this.nodes.get(node.parentId) : undefined;
      (parent?.root ?? this.scene).add(runtimeNode.root);
    }
    this.rebuildDebugOverlay();
    this.resize(this.width, this.height);
    return { renderedNodes: this.nodes.size, diagnostics };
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
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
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
    this.clearDebugOverlay();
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

function fittedSize(boxWidth: number, boxHeight: number, imageWidth: number, imageHeight: number, mode: "cover" | "contain" | "stretch"): [number, number] {
  if (mode === "stretch" || imageWidth <= 0 || imageHeight <= 0) return [boxWidth, boxHeight];
  const scale = mode === "cover"
    ? Math.max(boxWidth / imageWidth, boxHeight / imageHeight)
    : Math.min(boxWidth / imageWidth, boxHeight / imageHeight);
  return [imageWidth * scale, imageHeight * scale];
}
