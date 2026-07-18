import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { RefObject } from "react";
import type { AnalysisFrame, LyricLine } from "../types";

type Props = {
  analysisRef: RefObject<AnalysisFrame>;
  lyrics: LyricLine[];
  lyricIndex: number;
};

type Bar = { group: THREE.Group; cube: THREE.Mesh; text: THREE.Mesh; base: THREE.Vector3 };

const layouts = [
  [[0.5, 0.8, 0, -0.17, 11], [-2.5, 0.4, -3, 1.05, 7], [5.5, 6.5, -7, 0.32, 6], [-8.5, -4.5, -5, 0.55, 5], [7.5, -4.2, -4, -0.55, 6], [-1.5, 4.4, -9, -1.1, 5]],
  [[-1, 1.2, 0, -0.42, 12], [3, 5.6, -6, -0.35, 8], [-6, -3.6, -4, -0.45, 7], [9, -1.5, -5, 0.9, 5], [-10, 4, -8, 1, 4], [8, -6, -9, -0.3, 5]],
  [[0, -0.5, 0, 0.05, 11], [-7, 3.6, -5, 0.7, 6], [7, 3.9, -6, -0.65, 6], [-9, -4.6, -7, -0.25, 5], [9.5, -4, -5, 0.35, 5], [0, 6.6, -10, 0.15, 5]],
] as const;

function createTextTexture(text: string, main: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 160;
  const context = canvas.getContext("2d")!;
  context.fillStyle = main ? "#181821" : "#fafafd";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = main ? "#ffffff" : "#454550";
  context.font = `${main ? 800 : 700} 62px system-ui, 'Microsoft YaHei', sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text || " ", canvas.width / 2, canvas.height / 2 + 4, canvas.width * 0.86);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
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
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0x090914, 25, 65);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
    camera.position.set(0, 0, 29);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    const world = new THREE.Group();
    scene.add(world);
    const bars: Bar[] = [];

    for (let index = 0; index < 6; index += 1) {
      const group = new THREE.Group();
      const main = index === 0;
      const cube = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1.7, 0.85),
        new THREE.MeshStandardMaterial({ color: main ? 0x24242e : 0xe8e8f1, roughness: 0.72, metalness: 0.08 }),
      );
      const text = new THREE.Mesh(
        new THREE.PlaneGeometry(0.96, 1.48),
        new THREE.MeshBasicMaterial({ map: createTextTexture("", main) }),
      );
      text.position.z = 0.431;
      group.add(cube, text);
      world.add(group);
      bars.push({ group, cube, text, base: new THREE.Vector3() });
    }

    const ambient = new THREE.AmbientLight(0xc6baff, 1.8);
    const key = new THREE.DirectionalLight(0xc7b6ff, 2.3);
    key.position.set(5, 9, 14);
    scene.add(ambient, key);

    const backdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(100, 70),
      new THREE.MeshBasicMaterial({ color: 0x0a0913, transparent: true, opacity: 0.62 }),
    );
    backdrop.position.z = -20;
    scene.add(backdrop);

    let activeIndex = -999;
    let last = performance.now();
    let animation = 0;
    const refresh = () => {
      const active = indexRef.current;
      const layout = layouts[((active % layouts.length) + layouts.length) % layouts.length];
      bars.forEach((bar, index) => {
        const data = layout[index];
        const distance = index === 0 ? 0 : index % 2 ? 1 : -1;
        bar.group.position.set(data[0], data[1], data[2]);
        bar.group.rotation.set(0, 0, data[3]);
        bar.cube.scale.set(data[4], 1, 1);
        bar.text.scale.set(data[4], 1, 1);
        bar.base.copy(bar.group.position);
        const lineIndex = active + [0, 1, -1, 2, 3, -2][index];
        const line = lyricsRef.current[lineIndex]?.text ?? "";
        const material = bar.text.material as THREE.MeshBasicMaterial;
        material.map?.dispose();
        material.map = createTextTexture(line, index === 0);
        material.needsUpdate = true;
        bar.group.userData.direction = distance;
      });
    };
    const resize = () => {
      const bounds = host.getBoundingClientRect();
      camera.aspect = Math.max(bounds.width / Math.max(bounds.height, 1), 0.1);
      camera.updateProjectionMatrix();
      renderer.setSize(bounds.width, bounds.height, false);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const render = (now: number) => {
      const delta = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (activeIndex !== indexRef.current) {
        activeIndex = indexRef.current;
        refresh();
      }
      const energy = analysisRef.current?.energy ?? 0;
      bars.forEach((bar, index) => {
        const direction = bar.group.userData.direction as number;
        const pulse = Math.sin(now * 0.0015 + index * 1.7) * (0.04 + energy * 0.11);
        bar.group.position.y = bar.base.y + pulse;
        bar.group.position.x = bar.base.x + direction * Math.sin(now * 0.001 + index) * energy * 0.35;
      });
      world.rotation.y = Math.sin(now * 0.00016) * 0.08;
      world.rotation.x = Math.sin(now * 0.0002) * 0.025;
      world.scale.setScalar(1 + energy * 0.045);
      camera.position.z = 29 - energy * 1.4;
      camera.position.x = Math.sin(now * 0.00022) * 0.8;
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      animation = requestAnimationFrame(render);
      void delta;
    };
    refresh();
    animation = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(animation);
      observer.disconnect();
      bars.forEach((bar) => {
        bar.cube.geometry.dispose();
        (bar.cube.material as THREE.Material).dispose();
        bar.text.geometry.dispose();
        const material = bar.text.material as THREE.MeshBasicMaterial;
        material.map?.dispose();
        material.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [analysisRef]);

  return <div ref={hostRef} className="visual-stage" aria-label="空间歌词特效" />;
}
