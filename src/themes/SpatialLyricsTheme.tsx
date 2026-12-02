import { startVisualAnimation, visualPixelRatio, observeVisualPixelRatio, applyMacVisualPixelRatio, getMacVisualPolicy } from "../lib/macVisualPolicy";
import { spatialLyricsUpdate } from "../lib/macLyrics";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { RefObject } from "react";
import type { AnalysisFrame, LyricLine } from "../types";

type Props = { analysisRef: RefObject<AnalysisFrame>; lyrics: LyricLine[]; lyricIndex: number };
type Bar = {
  group: THREE.Group;
  mesh: THREE.Mesh;
  edgesMaterial: THREE.LineBasicMaterial;
  main: boolean;
  len: number;
  line: string;
  tilt: number;
};
type Tween = {
  t: number;
  duration: number;
  delay: number;
  dead: boolean;
  update: (value: number) => void;
  ease?: (value: number) => number;
  complete?: () => void;
};

const BAR_H = 2.35;
const BAR_D = 1.55;
const BASE_CAMERA_DISTANCE = 30;
const FONT_STACK = `"Inter","SF Pro Display","PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif`;
const offsets = [0, 1, -1, 2, 3, -2] as const;

// Front-to-back spacing includes the tilted corners and the floating motion.
const barDepths = [0, -4.5, -16.2, -12.25, -8.35, -20.05] as const;
const presets = [
  [
    { x: 0.5, y: 0.8, rz: -0.17, ry: 0.036, rx: 0.22, len: 46 },
    { x: 2.9, y: 7.2, rz: 1.05, ry: -0.045, rx: -0.22, len: 30 },
    { x: 9.5, y: 6, rz: 0.32, ry: 0.06, rx: 0.22, len: 26 },
    { x: -10.5, y: -4, rz: 0.55, ry: -0.03, rx: -0.22, len: 24 },
    { x: 7.5, y: -5.7, rz: -0.55, ry: 0.045, rx: -0.22, len: 26 },
    { x: -5, y: 10.4, rz: -1.1, ry: 0.03, rx: 0.22, len: 22 },
  ],
  [
    { x: -1, y: 1.2, rz: -0.42, ry: 0.024, rx: 0.22, len: 52 },
    { x: 3, y: 5.6, rz: -0.35, ry: -0.036, rx: -0.22, len: 34 },
    { x: -6, y: -3.6, rz: -0.45, ry: 0.03, rx: 0.22, len: 30 },
    { x: 3.5, y: -8.5, rz: 0.9, ry: -0.06, rx: -0.22, len: 24 },
    { x: -13, y: -2, rz: 1, ry: 0.045, rx: -0.22, len: 20 },
    { x: 14, y: -10, rz: -0.3, ry: 0, rx: 0.22, len: 26 },
  ],
  [
    { x: 0, y: -0.5, rz: 0.05, ry: -0.03, rx: 0.22, len: 48 },
    { x: -7, y: 5.1, rz: 0.7, ry: 0.03, rx: -0.22, len: 28 },
    { x: 7, y: 6.9, rz: -0.65, ry: -0.03, rx: 0.22, len: 28 },
    { x: -9, y: -6.1, rz: -0.25, ry: 0.015, rx: -0.22, len: 26 },
    { x: 9.5, y: -5, rz: 0.35, ry: 0.036, rx: -0.22, len: 26 },
    { x: -1, y: 5.1, rz: 0.15, ry: 0, rx: 0.22, len: 24 },
  ],
  [
    { x: 0, y: 1, rz: -0.3, ry: 0.045, rx: 0.22, len: 44 },
    { x: 6, y: 6.8, rz: 1.35, ry: 0.03, rx: -0.22, len: 34 },
    { x: -6.5, y: 8.6, rz: -0.1, ry: -0.045, rx: 0.22, len: 24 },
    { x: 13.5, y: 4.9, rz: 0.5, ry: 0.06, rx: -0.22, len: 24 },
    { x: -8.5, y: -5, rz: 0.75, ry: -0.015, rx: -0.22, len: 26 },
    { x: 12, y: -9.5, rz: -0.9, ry: 0.03, rx: 0.22, len: 22 },
  ],
] as const;

function makeLongTexture(
  text: string,
  length: number,
  faceSpan: number,
  frontFace: boolean,
  main: boolean,
  maxAnisotropy: number,
) {
  const height = 192;
  const width = Math.max(512, Math.min(8192, Math.round(height * (length / faceSpan))));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = frontFace ? "#ffffff" : "#060609";
  context.fillRect(0, 0, width, height);
  const content = text.trim();
  if (content) {
    let size = main ? 116 : 104;
    const maxWidth = width * 0.88;
    do {
      context.font = `800 ${size}px ${FONT_STACK}`;
      if (context.measureText(content).width <= maxWidth) break;
      size -= 4;
    } while (size > 28);
    context.textBaseline = "middle";
    context.textAlign = "center";
    context.fillStyle = frontFace ? "#060609" : "#ffffff";
    context.fillText(content, width / 2, height / 2 + size * 0.04);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  return texture;
}

function disposeBarTextures(bar: Bar) {
  const materials = bar.mesh.material as THREE.MeshBasicMaterial[];
  const disposed = new Set<THREE.Texture>();
  materials.forEach((material) => {
    if (material.map && !disposed.has(material.map)) {
      disposed.add(material.map);
      material.map.dispose();
    }
    material.map = null;
  });
}

export default function SpatialLyricsTheme({ analysisRef, lyrics, lyricIndex }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const lyricsRef = useRef(lyrics);
  const indexRef = useRef(lyricIndex);
  lyricsRef.current = lyrics;
  indexRef.current = lyricIndex;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(visualPixelRatio(Math.min(window.devicePixelRatio, 2)));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const scene = new THREE.Scene();
    const fog = new THREE.Fog(0x07070b, 34, 80);
    scene.fog = fog;
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 260);
    camera.position.set(0, 0, BASE_CAMERA_DISTANCE);
    const world = new THREE.Group();
    scene.add(world);

    const bars: Bar[] = [];
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const edgesGeometry = new THREE.EdgesGeometry(geometry);

    const refreshTexture = (bar: Bar) => {
      disposeBarTextures(bar);
      const materials = bar.mesh.material as THREE.MeshBasicMaterial[];
      // BoxGeometry face material indices:
      // 0: +X (right cap), 1: -X (left cap), 2: +Y (top), 3: -Y (bottom), 4: +Z (front), 5: -Z (back)
      const frontTexture = makeLongTexture(bar.line, bar.len, BAR_H, true, bar.main, maxAnisotropy);
      const horizontalDarkTexture = makeLongTexture(bar.line, bar.len, BAR_D, false, bar.main, maxAnisotropy);
      const backDarkTexture = makeLongTexture(bar.line, bar.len, BAR_H, false, bar.main, maxAnisotropy);

      materials[2].map = horizontalDarkTexture;
      materials[3].map = horizontalDarkTexture;
      materials[4].map = frontTexture;
      materials[5].map = backDarkTexture;
      materials.forEach((material) => {
        material.needsUpdate = true;
      });
    };

    const setOpacity = (bar: Bar, value: number) => {
      bar.group.visible = value > 0;
      (bar.mesh.material as THREE.MeshBasicMaterial[]).forEach((material) => {
        material.opacity = value;
      });
      bar.edgesMaterial.opacity = (bar.main ? 0.7 : 0.52) * value;
    };

    for (let index = 0; index < 6; index += 1) {
      const group = new THREE.Group();
      // Composite fading prisms from back to front, including their edges.
      group.renderOrder = barDepths[index];
      const materials = Array.from(
        { length: 6 },
        (_, face) =>
          new THREE.MeshBasicMaterial({
            color: face < 2 ? 0x303038 : 0xffffff,
            transparent: true,
            depthWrite: true,
            polygonOffset: true,
            polygonOffsetFactor: 1,
            polygonOffsetUnits: 1,
          }),
      );
      const mesh = new THREE.Mesh(geometry, materials);
      const edgesMaterial = new THREE.LineBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: index === 0 ? 0.7 : 0.52,
      });
      const edges = new THREE.LineSegments(edgesGeometry, edgesMaterial);
      mesh.add(edges);
      group.add(mesh);
      world.add(group);
      bars.push({ group, mesh, edgesMaterial, main: index === 0, len: 31, line: "", tilt: 0 });
    }

    const tweens: Tween[] = [];
    const tween = (item: Omit<Tween, "t" | "dead">) => tweens.push({ ...item, t: -item.delay, dead: false });
    const stepTweens = (delta: number) => {
      tweens.forEach((item) => {
        item.t += delta;
        if (item.t < 0) return;
        const progress = Math.min(item.t / item.duration, 1);
        item.update(item.ease ? item.ease(progress) : progress);
        if (progress >= 1) {
          item.dead = true;
          item.complete?.();
        }
      });
      for (let index = tweens.length - 1; index >= 0; index -= 1) {
        if (tweens[index].dead) tweens.splice(index, 1);
      }
    };

    let currentLyrics = lyricsRef.current;
    let currentIndex = getMacVisualPolicy() ? indexRef.current : 0;
    let presetIndex = 0;

    const assignLine = (barIndex: number) => {
      const list = lyricsRef.current;
      if (!list.length) return "";
      const count = list.length;
      const start = (((currentIndex + offsets[barIndex]) % count) + count) % count;
      if (list[start]?.text.trim()) return list[start].text;
      for (let step = 1; step < count; step += 1) {
        const candidate = list[(start + step) % count]?.text;
        if (candidate?.trim()) return candidate;
      }
      return "";
    };

    const applyLayout = (preset: number, transition: boolean) => {
      tweens.length = 0;
      bars.forEach((bar, index) => {
        const target = presets[preset][index];
        const direction = index % 2 ? 1 : -1;
        const group = bar.group;
        const settle = () => {
          group.position.set(target.x, target.y, barDepths[index]);
          // Sliding follows the diagonal in the layout plane. Tilting only the
          // prism keeps its full travel within the same depth layer.
          group.rotation.z = target.rz;
          bar.tilt = target.rx;
          bar.mesh.rotation.set(target.rx, target.ry, 0, "YXZ");
          bar.len = target.len;
          bar.mesh.scale.set(target.len, BAR_H, BAR_D);
          bar.line = assignLine(index);
          refreshTexture(bar);
        };
        if (!transition) {
          settle();
          bar.mesh.position.set(0, 0, 0);
          setOpacity(bar, 1);
          return;
        }
        const startX = bar.mesh.position.x;
        const startOpacity = (bar.mesh.material as THREE.MeshBasicMaterial[])[4].opacity;
        tween({
          duration: 0.4,
          delay: index * 0.07,
          ease: (value) => value * value * value,
          update: (value) => {
            bar.mesh.position.x = THREE.MathUtils.lerp(startX, direction * 42, value);
            setOpacity(bar, startOpacity * (1 - value));
          },
          complete: () => {
            settle();
            tween({
              duration: 0.55,
              delay: 0,
              ease: (value) => 1 - Math.pow(1 - value, 3),
              update: (value) => {
                bar.mesh.position.x = -direction * 42 * (1 - value);
                setOpacity(bar, value);
              },
            });
          },
        });
      });
    };

    applyLayout(0, false);

    let cameraDistance = BASE_CAMERA_DISTANCE;
    const resize = () => {
      const bounds = host.getBoundingClientRect();
      applyMacVisualPixelRatio(renderer, Math.min(window.devicePixelRatio, 2));
      camera.aspect = Math.max(bounds.width / Math.max(1, bounds.height), 0.1);
      // Widen the framing smoothly as the viewport narrows.
      cameraDistance =
        camera.aspect >= 1.48 ? BASE_CAMERA_DISTANCE : (BASE_CAMERA_DISTANCE * 1.48) / camera.aspect;
      camera.far = Math.max(240, cameraDistance + 120);
      fog.near = cameraDistance + 4;
      fog.far = cameraDistance + 50;
      camera.updateProjectionMatrix();
      renderer.setSize(bounds.width, bounds.height);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();
    const stopRatio = observeVisualPixelRatio(resize);

    let pointerX = 0;
    let pointerY = 0;
    let smoothX = 0;
    let smoothY = 0;
    const onMove = (event: PointerEvent) => {
      const bounds = host.getBoundingClientRect();
      pointerX = ((event.clientX - bounds.left) / Math.max(1, bounds.width) - 0.5) * 2;
      pointerY = ((event.clientY - bounds.top) / Math.max(1, bounds.height) - 0.5) * 2;
    };
    host.addEventListener("pointermove", onMove);

    let last = performance.now();
    let clock = 0;
    const render = (now: number) => {
      const delta = Math.min((now - last) / 1000, 0.05);
      last = now;
      clock += delta;
      const update = spatialLyricsUpdate(
        Boolean(getMacVisualPolicy()),
        currentLyrics,
        currentIndex,
        lyricsRef.current,
        indexRef.current,
      );
      if (update === "replace") {
        currentLyrics = lyricsRef.current;
        currentIndex = indexRef.current;
        applyLayout(presetIndex, false);
      } else if (update === "advance") {
        currentIndex = indexRef.current;
        presetIndex = (presetIndex + 1) % presets.length;
        applyLayout(presetIndex, true);
      }

      const energy = analysisRef.current?.energy ?? 0;
      smoothX += (pointerX - smoothX) * 0.04;
      smoothY += (pointerY - smoothY) * 0.04;
      camera.position.x = smoothX * 2.4;
      camera.position.y = -smoothY * 1.5;
      camera.position.z = cameraDistance - energy * 2.2;
      camera.lookAt(0, 0, 0);

      world.rotation.y = Math.sin(clock * 0.1) * 0.05 + smoothX * 0.08;
      world.rotation.x = Math.sin(clock * 0.13) * 0.03 - smoothY * 0.05;
      world.scale.setScalar(1 + energy * 0.05);

      bars.forEach((bar, index) => {
        bar.mesh.position.y = Math.sin(clock * 0.7 + index * 1.31) * 0.22;
        bar.mesh.position.z = Math.cos(clock * 0.5 + index * 1.97) * 0.15;
        bar.mesh.rotation.x = bar.tilt + Math.sin(clock * 0.4 + index) * 0.03;
      });

      stepTweens(delta);
      renderer.render(scene, camera);
    };

    const stopAnimation = startVisualAnimation(render);
    return () => {
      stopAnimation();
      observer.disconnect();
      stopRatio();
      host.removeEventListener("pointermove", onMove);
      bars.forEach((bar) => {
        disposeBarTextures(bar);
        (bar.mesh.material as THREE.MeshBasicMaterial[]).forEach((material) => material.dispose());
        bar.edgesMaterial.dispose();
      });
      edgesGeometry.dispose();
      geometry.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [analysisRef]);

  return <div ref={hostRef} className="visual-stage" aria-label="空间歌词特效" />;
}
