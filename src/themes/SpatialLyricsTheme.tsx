import { startVisualAnimation, visualPixelRatio, observeVisualPixelRatio, applyMacVisualPixelRatio, getMacVisualPolicy } from "../lib/macVisualPolicy";
import { spatialLyricsUpdate } from "../lib/macLyrics";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { RefObject } from "react";
import type { AnalysisFrame, LyricLine } from "../types";

type Props = { analysisRef: RefObject<AnalysisFrame>; lyrics: LyricLine[]; lyricIndex: number };
type Bar = { group: THREE.Group; mesh: THREE.Mesh; main: boolean; len: number; line: string; index: number };
type Tween = { t: number; duration: number; delay: number; dead: boolean; update: (value: number) => void; ease?: (value: number) => number; complete?: () => void };

// This is a direct React port of src/demo/index.html's spatial renderer.
const BAR_H = 2.4;
const offsets = [0, 1, -1, 2, 3, -2];
const presets = [
  [{ x: 0.5, y: 0.8, z: 0, rz: -0.17, ry: 0.12, rx: 0.02, len: 46 }, { x: -2.5, y: 0.4, z: -3, rz: 1.05, ry: -0.15, rx: -0.04, len: 30 }, { x: 5.5, y: 6.5, z: -7, rz: 0.32, ry: 0.2, rx: 0.03, len: 26 }, { x: -8.5, y: -4.5, z: -5, rz: 0.55, ry: -0.1, rx: 0, len: 24 }, { x: 7.5, y: -4.2, z: -4, rz: -0.55, ry: 0.15, rx: -0.03, len: 26 }, { x: -1.5, y: 4.4, z: -9, rz: -1.1, ry: 0.1, rx: 0.02, len: 22 }],
  [{ x: -1, y: 1.2, z: 0, rz: -0.42, ry: 0.08, rx: 0.03, len: 52 }, { x: 3, y: 5.6, z: -6, rz: -0.35, ry: -0.12, rx: -0.02, len: 34 }, { x: -6, y: -3.6, z: -4, rz: -0.45, ry: 0.1, rx: 0.02, len: 30 }, { x: 9, y: -1.5, z: -5, rz: 0.9, ry: -0.2, rx: 0, len: 24 }, { x: -10, y: 4, z: -8, rz: 1, ry: 0.15, rx: -0.03, len: 20 }, { x: 8, y: -6, z: -9, rz: -0.3, ry: 0, rx: 0.02, len: 26 }],
  [{ x: 0, y: -0.5, z: 0, rz: 0.05, ry: -0.1, rx: 0.02, len: 48 }, { x: -7, y: 3.6, z: -5, rz: 0.7, ry: 0.1, rx: -0.02, len: 28 }, { x: 7, y: 3.9, z: -6, rz: -0.65, ry: -0.1, rx: 0.03, len: 28 }, { x: -9, y: -4.6, z: -7, rz: -0.25, ry: 0.05, rx: 0, len: 26 }, { x: 9.5, y: -4, z: -5, rz: 0.35, ry: 0.12, rx: -0.03, len: 26 }, { x: 0, y: 6.6, z: -10, rz: 0.15, ry: 0, rx: 0.02, len: 24 }],
  [{ x: 0, y: 1, z: 0, rz: -0.3, ry: 0.15, rx: 0.03, len: 44 }, { x: 1, y: -0.5, z: -2, rz: 1.35, ry: 0.1, rx: -0.02, len: 34 }, { x: -8, y: 5.6, z: -8, rz: -0.1, ry: -0.15, rx: 0.02, len: 24 }, { x: 8.5, y: 5.9, z: -6, rz: 0.5, ry: 0.2, rx: 0, len: 24 }, { x: -8.5, y: -5, z: -5, rz: 0.75, ry: -0.05, rx: -0.03, len: 26 }, { x: 8, y: -5.5, z: -8, rz: -0.9, ry: 0.1, rx: 0.02, len: 22 }],
] as const;

function makeTextTexture(text: string, length: number, main: boolean) {
  const height = 160;
  const width = Math.max(256, Math.min(8192, Math.round(height * (length / BAR_H) * 0.92)));
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = main ? "#121218" : "#f4f4f7"; context.fillRect(0, 0, width, height);
  if (text) {
    let size = main ? 106 : 86; const maxWidth = width * 0.88;
    do { context.font = `800 ${size}px "PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif`; if (context.measureText(text).width <= maxWidth) break; size -= 4; } while (size > 26);
    context.textBaseline = "middle"; context.textAlign = "center"; context.fillStyle = main ? "#ffffff" : "#46464f";
    context.fillText(text, width / 2, height / 2 + size * 0.06);
  }
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace; texture.anisotropy = 8;
  return texture;
}

export default function SpatialLyricsTheme({ analysisRef, lyrics, lyricIndex }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const lyricsRef = useRef(lyrics); const indexRef = useRef(lyricIndex);
  lyricsRef.current = lyrics; indexRef.current = lyricIndex;

  useEffect(() => {
    const host = hostRef.current; if (!host) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(visualPixelRatio(Math.min(window.devicePixelRatio, 2))); renderer.outputColorSpace = THREE.SRGBColorSpace; host.appendChild(renderer.domElement);
    const scene = new THREE.Scene(); const fog = new THREE.Fog(0x07070b, 34, 80); scene.fog = fog;
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200); camera.position.set(0, 0, 30);
    const world = new THREE.Group(); scene.add(world);
    const bars: Bar[] = [];
    const geometry = new THREE.BoxGeometry(1, 1, 1);

    const applyTheme = (bar: Bar) => {
      const materials = bar.mesh.material as THREE.MeshBasicMaterial[];
      const colors = bar.main ? ["#26262e", "#26262e", "#2f2f3a", "#17171d"] : ["#cfcfda", "#cfcfda", "#ffffff", "#b6b6c4"];
      for (let index = 0; index < 4; index += 1) materials[index].color.set(colors[index]);
      materials[4].color.set("#ffffff"); materials[5].color.set("#ffffff");
    };
    const refreshTexture = (bar: Bar) => {
      const materials = bar.mesh.material as THREE.MeshBasicMaterial[];
      [materials[4].map, materials[5].map].forEach((texture) => texture?.dispose());
      const texture = makeTextTexture(bar.line, bar.len, bar.main);
      materials[4].map = texture; materials[5].map = texture; materials[4].needsUpdate = true; materials[5].needsUpdate = true;
    };
    const setOpacity = (bar: Bar, value: number) => (bar.mesh.material as THREE.MeshBasicMaterial[]).forEach((material) => { material.opacity = value; });
    for (let index = 0; index < 6; index += 1) {
      const group = new THREE.Group(); const materials = Array.from({ length: 6 }, () => new THREE.MeshBasicMaterial({ transparent: true }));
      const mesh = new THREE.Mesh(geometry, materials); group.add(mesh); world.add(group);
      const bar = { group, mesh, main: index === 0, len: 40, line: "", index }; applyTheme(bar); bars.push(bar);
    }

    const tweens: Tween[] = [];
    const tween = (item: Omit<Tween, "t" | "dead">) => tweens.push({ ...item, t: -item.delay, dead: false });
    const stepTweens = (delta: number) => {
      tweens.forEach((item) => { item.t += delta; if (item.t < 0) return; const progress = Math.min(item.t / item.duration, 1); item.update(item.ease ? item.ease(progress) : progress); if (progress >= 1) { item.dead = true; item.complete?.(); } });
      for (let index = tweens.length - 1; index >= 0; index -= 1) if (tweens[index].dead) tweens.splice(index, 1);
    };
    let currentLyrics = lyricsRef.current;
    let currentIndex = getMacVisualPolicy() ? indexRef.current : 0; let presetIndex = 0;
    const assignLine = (barIndex: number) => lyricsRef.current[currentIndex + offsets[barIndex]]?.text ?? "";
    const applyLayout = (preset: number, transition: boolean) => bars.forEach((bar, index) => {
      const target = presets[preset][index]; const direction = index % 2 ? 1 : -1; const group = bar.group;
      const settle = () => { group.position.set(target.x, target.y, target.z); group.rotation.set(target.rx, target.ry, target.rz); bar.len = target.len; bar.mesh.scale.set(target.len, BAR_H, BAR_H); bar.line = assignLine(index); refreshTexture(bar); };
      if (!transition) { settle(); bar.mesh.position.set(0, 0, 0); setOpacity(bar, 1); return; }
      tween({ duration: 0.4, delay: index * 0.07, ease: (value) => value * value * value, update: (value) => { bar.mesh.position.x = direction * 42 * value; setOpacity(bar, 1 - value); }, complete: () => { settle(); tween({ duration: 0.55, delay: 0, ease: (value) => 1 - Math.pow(1 - value, 3), update: (value) => { bar.mesh.position.x = -direction * 42 * (1 - value); setOpacity(bar, value); } }); } });
    });
    applyLayout(0, false);
    let cameraDistance = 30;
    const resize = () => { const bounds = host.getBoundingClientRect(); applyMacVisualPixelRatio(renderer, Math.min(window.devicePixelRatio, 2)); camera.aspect = Math.max(bounds.width / Math.max(1, bounds.height), 0.1);
      // Preserve the desktop composition; portrait view needs a wider frustum
      // to fit the existing 44–52 unit lyric bars instead of clipping them.
      cameraDistance = camera.aspect >= 1 ? 30 : 68 / camera.aspect;
      camera.far = Math.max(200, cameraDistance + 100);
      // Fog is measured from the camera too. Keep lyric contrast when the
      // portrait camera moves back, while preserving the desktop distances.
      fog.near = cameraDistance + 4; fog.far = cameraDistance + 50;
      camera.updateProjectionMatrix(); renderer.setSize(bounds.width, bounds.height); };
    const observer = new ResizeObserver(resize); observer.observe(host); resize(); const stopRatio = observeVisualPixelRatio(resize);
    let pointerX = 0; let pointerY = 0; let smoothX = 0; let smoothY = 0;
    const onMove = (event: PointerEvent) => { const bounds = host.getBoundingClientRect(); pointerX = ((event.clientX - bounds.left) / bounds.width - 0.5) * 2; pointerY = ((event.clientY - bounds.top) / bounds.height - 0.5) * 2; };
    host.addEventListener("pointermove", onMove);
    let last = performance.now(); let clock = 0; 
    const render = (now: number) => {
      const delta = Math.min((now - last) / 1000, 0.05); last = now; clock += delta;
      const update = spatialLyricsUpdate(Boolean(getMacVisualPolicy()), currentLyrics, currentIndex, lyricsRef.current, indexRef.current);
      if (update === "replace") {
        currentLyrics = lyricsRef.current; currentIndex = indexRef.current;
        tweens.length = 0;
        applyLayout(presetIndex, false);
      } else if (update === "advance") { currentIndex = indexRef.current; presetIndex = (presetIndex + 1) % presets.length; applyLayout(presetIndex, true); }
      const energy = analysisRef.current?.energy ?? 0;
      smoothX += (pointerX - smoothX) * 0.04; smoothY += (pointerY - smoothY) * 0.04;
      camera.position.x = smoothX * 2.4; camera.position.y = -smoothY * 1.5; camera.position.z = cameraDistance - energy * 2.2; camera.lookAt(0, 0, 0);
      world.rotation.y = Math.sin(clock * 0.1) * 0.05 + smoothX * 0.08; world.rotation.x = Math.sin(clock * 0.13) * 0.03 - smoothY * 0.05; world.scale.setScalar(1 + energy * 0.05);
      bars.forEach((bar, index) => { bar.mesh.position.y = Math.sin(clock * 0.7 + index * 1.31) * 0.22; bar.mesh.position.z = Math.cos(clock * 0.5 + index * 1.97) * 0.15; bar.mesh.rotation.x = Math.sin(clock * 0.4 + index) * 0.03; });
      stepTweens(delta); renderer.render(scene, camera); 
    };
    const stopAnimation = startVisualAnimation(render);
    return () => { stopAnimation(); observer.disconnect(); stopRatio(); host.removeEventListener("pointermove", onMove); bars.forEach((bar) => { (bar.mesh.material as THREE.MeshBasicMaterial[]).forEach((material) => { material.map?.dispose(); material.dispose(); }); }); geometry.dispose(); renderer.dispose(); renderer.domElement.remove(); };
  }, [analysisRef]);
  return <div ref={hostRef} className="visual-stage" aria-label="空间歌词特效" />;
}
