import { startVisualAnimation, visualPixelRatio, observeVisualPixelRatio } from "../lib/macVisualPolicy";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { CanvasThemeProps } from "./canvas";

const RADIUS = 10;
const SLOT_COUNT = 14;
const SLOT_GAP = 9;
const DEPTH = SLOT_COUNT * SLOT_GAP;
const TUBE_RADIUS = 0.17;
const DOME = 3.6;
const STREAM_COUNT = 130;
const RAIL_COUNT = 8;
const WARM = ["#ff4fd8", "#ff9a3c"];
const COOL = ["#3b82f6", "#a855f7"];

type Frame = {
  mesh: THREE.Mesh<THREE.TubeGeometry, THREE.MeshBasicMaterial>;
  halo: THREE.Mesh<THREE.TubeGeometry, THREE.MeshBasicMaterial>;
  slot: number;
  rotation: number;
  targetRotation: number;
  nextRotation: number;
};
type Stream = { rail: number; z: number; speed: number };
type Pulse = { z: number; speed: number };
type RingWave = { mesh: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>; progress: number; duration: number; strength: number };

function squircle(angle: number, radius: number): [number, number] {
  const exponent = 0.55;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return [
    Math.sign(cosine) * Math.pow(Math.abs(cosine), exponent) * radius,
    Math.sign(sine) * Math.pow(Math.abs(sine), exponent) * radius,
  ];
}

function makeFrameGeometry(radius: number, tubeRadius: number) {
  const points: THREE.Vector3[] = [];
  for (let index = 0; index < 44; index += 1) {
    const [x, y] = squircle(index / 44 * Math.PI * 2, radius);
    const z = -DOME * (x * x + y * y) / (RADIUS * RADIUS);
    points.push(new THREE.Vector3(x, y, z));
  }
  return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, true), 64, tubeRadius, 7, true);
}

function makeDotTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.35, "rgba(255,255,255,.85)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(canvas);
}

function approach(current: number, target: number, attack: number, release: number) {
  return current + (target - current) * (target > current ? attack : release);
}

export default function TunnelGridTheme({ analysisRef, playing = false }: CanvasThemeProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playingRef = useRef(playing);

  useEffect(() => { playingRef.current = playing; }, [playing]);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(visualPixelRatio(Math.min(window.devicePixelRatio || 1, 2)));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(74, 1, 0.1, 600);
    camera.position.z = 0.01;
    const tunnel = new THREE.Group();
    scene.add(tunnel);

    const radii = [RADIUS, RADIUS * 0.945, RADIUS * 0.89];
    const geometries = radii.map((radius) => makeFrameGeometry(radius, TUBE_RADIUS));
    const haloGeometries = radii.map((radius) => makeFrameGeometry(radius, TUBE_RADIUS * 2.1));
    const frames: Frame[] = [];
    for (let slot = 0; slot < SLOT_COUNT; slot += 1) {
      const count = slot < 5 ? 3 : slot % 2 ? 3 : 1;
      for (let index = 0; index < count; index += 1) {
        const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
        const mesh = new THREE.Mesh(geometries[index], material);
        const halo = new THREE.Mesh(haloGeometries[index], material.clone());
        tunnel.add(mesh, halo);
        frames.push({ mesh, halo, slot, rotation: 0, targetRotation: 0, nextRotation: 1 + Math.random() * 3 });
      }
    }

    const streamPositions = new Float32Array(STREAM_COUNT * 3);
    const streamColors = new Float32Array(STREAM_COUNT * 3);
    const streams: Stream[] = Array.from({ length: STREAM_COUNT }, () => ({ rail: Math.floor(Math.random() * RAIL_COUNT), z: -Math.random() * DEPTH, speed: 30 + Math.random() * 70 }));
    const streamGeometry = new THREE.BufferGeometry();
    streamGeometry.setAttribute("position", new THREE.BufferAttribute(streamPositions, 3));
    streamGeometry.setAttribute("color", new THREE.BufferAttribute(streamColors, 3));
    const streamTexture = makeDotTexture();
    const streamMaterial = new THREE.PointsMaterial({ size: 0.5, map: streamTexture, alphaTest: 0.01, vertexColors: true, transparent: true, sizeAttenuation: true, blending: THREE.AdditiveBlending, depthWrite: false });
    tunnel.add(new THREE.Points(streamGeometry, streamMaterial));
    const rails = Array.from({ length: RAIL_COUNT }, (_, index) => squircle(index / RAIL_COUNT * Math.PI * 2 + Math.PI / 8, RADIUS * 1.02));

    const ringCoordinates: number[] = [];
    for (let index = 0; index <= 48; index += 1) {
      const [x, y] = squircle(index / 48 * Math.PI * 2, 1);
      ringCoordinates.push(x, y, 0);
    }
    const rings: RingWave[] = Array.from({ length: 4 }, () => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(ringCoordinates, 3));
      const material = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      const mesh = new THREE.Line(geometry, material);
      mesh.visible = false;
      tunnel.add(mesh);
      return { mesh, progress: 1, duration: 1, strength: 0.5 };
    });

    const currentBase = new THREE.Color(WARM[0]);
    const targetBase = new THREE.Color(WARM[0]);
    const white = new THREE.Color(0xffffff);
    const color = new THREE.Color();
    const pulses: Pulse[] = [];
    const timeouts = new Set<number>();
    
    let previous = performance.now();
    let elapsed = 0;
    let travel = 0;
    let ringTimer = 0;
    let colorTimer = 3;
    let pointerX = 0;
    let pointerY = 0;
    let smoothPointerX = 0;
    let smoothPointerY = 0;
    let bass = 0;
    let mid = 0;
    let high = 0;
    let beat = 0;
    let previousRawBeat = 0;
    let midFlash = 0;
    let glitching = false;

    const pickNewColor = () => {
      const palette = Math.random() < 0.5 ? WARM : COOL;
      const currentHex = `#${targetBase.getHexString()}`;
      let next = palette[Math.floor(Math.random() * palette.length)];
      if (next === currentHex) next = palette[(palette.indexOf(next) + 1) % palette.length];
      targetBase.set(next);
    };
    const kickRotation = (frame: Frame) => {
      const direction = Math.random() < 0.5 ? -1 : 1;
      frame.targetRotation += direction * (Math.random() < 0.62 ? Math.PI / 2 : Math.PI);
    };
    const spawnPulse = () => { if (pulses.length < 4) pulses.push({ z: -DEPTH * 0.85, speed: 85 + Math.random() * 35 }); };
    const spawnRing = (strength: number) => {
      const ring = rings.find((candidate) => candidate.progress >= 1);
      if (!ring) return;
      ring.progress = 0;
      ring.duration = 0.9 + Math.random() * 0.5;
      ring.strength = strength;
      ring.mesh.visible = true;
      ring.mesh.position.z = -18 - Math.random() * 30;
      ring.mesh.rotation.z = Math.random() * Math.PI;
    };
    const glitch = (strength: number) => {
      if (glitching) return;
      glitching = true;
      const force = Math.min(strength, 2);
      canvas.style.transform = `translate(${(Math.random() - 0.5) * 10 * force}px, ${(Math.random() - 0.5) * 5 * force}px) skewX(${(Math.random() - 0.5) * 2.5 * force}deg)`;
      canvas.style.filter = `hue-rotate(${(Math.random() - 0.5) * 140 * force}deg) saturate(${1 + force * 0.8}) contrast(${1 + force * 0.2})`;
      const timeout = window.setTimeout(() => {
        canvas.style.transform = "";
        canvas.style.filter = "";
        glitching = false;
        timeouts.delete(timeout);
      }, 80 + Math.random() * 90);
      timeouts.add(timeout);
    };
    const onBeat = (strength: number) => {
      spawnPulse();
      if (strength > 1.6 && Math.random() < 0.5) glitch(strength - 1.2);
      if (Math.random() < 0.3) spawnRing(Math.min(strength * 0.5, 1));
      frames.forEach((frame) => { if (Math.random() < 0.22) kickRotation(frame); });
      if (Math.random() < 0.3) pickNewColor();
    };

    const onPointerMove = (event: PointerEvent) => {
      const bounds = host.getBoundingClientRect();
      pointerX = ((event.clientX - bounds.left) / Math.max(bounds.width, 1) - 0.5) * 2;
      pointerY = ((event.clientY - bounds.top) / Math.max(bounds.height, 1) - 0.5) * 2;
    };
    host.addEventListener("pointermove", onPointerMove);
    const resize = () => {
      const bounds = host.getBoundingClientRect();
      const width = Math.max(1, Math.floor(bounds.width));
      const height = Math.max(1, Math.floor(bounds.height));
      renderer.setPixelRatio(visualPixelRatio(Math.min(window.devicePixelRatio || 1, 2)));
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    const stopRatio = observeVisualPixelRatio(resize);
    resize();

    const draw = (now: number) => {
      const delta = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      elapsed += delta;
      const frame = analysisRef.current;
      bass = approach(bass, playingRef.current ? Math.min(frame?.bass ?? 0, 1.2) : 0.14 + 0.09 * Math.sin(elapsed * 0.8), 0.55, 0.1);
      mid = approach(mid, playingRef.current ? Math.min(frame?.mid ?? 0, 1.2) : 0.09 + 0.06 * Math.sin(elapsed * 1.3 + 1.2), 0.6, 0.12);
      high = approach(high, playingRef.current ? Math.min(frame?.treble ?? 0, 1.2) : 0.07 + 0.05 * Math.sin(elapsed * 2.2 + 2.6), 0.7, 0.15);
      const rawBeat = playingRef.current ? frame?.beat ?? 0 : 0;
      const beatRising = rawBeat > 0.56 && previousRawBeat <= 0.56;
      previousRawBeat = rawBeat;
      if (beatRising) { beat = 1; midFlash = 1; onBeat(1.35 + bass * 2.2 + rawBeat * 0.55); }
      beat = Math.max(rawBeat, beat * Math.exp(-delta * 5.5));
      midFlash *= Math.exp(-delta * 7);
      const energy = Math.min(bass * 0.5 + mid * 0.3 + high * 0.2, 1.2);

      colorTimer -= delta;
      if (colorTimer <= 0) { pickNewColor(); colorTimer = 4 + Math.random() * 4; }
      currentBase.lerp(targetBase, Math.min(delta * 1.6, 1));
      travel += delta * 7 * (1 + beat * 1.6 + bass * 0.5);
      smoothPointerX += (pointerX - smoothPointerX) * 0.04;
      smoothPointerY += (pointerY - smoothPointerY) * 0.04;
      camera.position.x = smoothPointerX * 1.6;
      camera.position.y = -smoothPointerY * 1.2;
      camera.rotation.z = smoothPointerX * 0.06 + Math.sin(elapsed * 0.5) * 0.02;
      camera.fov = 74 + bass * 9 + beat * 5;
      camera.updateProjectionMatrix();
      const tunnelPulse = 1 + bass * 0.12 + beat * 0.08;
      tunnel.scale.set(tunnelPulse, tunnelPulse, 1);

      for (let index = pulses.length - 1; index >= 0; index -= 1) {
        pulses[index].z += pulses[index].speed * delta * (1 + beat * 0.5);
        if (pulses[index].z > 10) pulses.splice(index, 1);
      }
      frames.forEach((item) => {
        const z = -((item.slot * SLOT_GAP + travel) % DEPTH);
        item.mesh.position.z = z;
        item.halo.position.z = z;
        const depth = -z / DEPTH;
        item.nextRotation -= delta;
        if (item.nextRotation <= 0) { kickRotation(item); item.nextRotation = 1.5 + Math.random() * 3.5; }
        item.rotation += (item.targetRotation - item.rotation) * Math.min(delta * 5, 1);
        item.mesh.rotation.z = item.rotation;
        item.halo.rotation.z = item.rotation;
        const wobble = 1 + Math.sin(elapsed * 3.2 - item.slot * 0.48) * (0.02 + bass * 0.06) + beat * 0.04;
        item.mesh.scale.set(wobble, wobble, 1);
        item.halo.scale.set(wobble, wobble, 1);
        let brightness = 0.42 + depth * 1.05;
        pulses.forEach((pulse) => { const distance = z - pulse.z; brightness += Math.exp(-distance * distance / 72) * 1.25; });
        brightness += midFlash * Math.max(0, 1 - depth * 1.4) * 0.8 + beat * 0.25;
        color.copy(currentBase).lerp(white, depth * 0.62).multiplyScalar(brightness);
        const fade = THREE.MathUtils.clamp((DEPTH + z) / (DEPTH * 0.12), 0, 1);
        item.mesh.material.color.copy(color);
        item.mesh.material.opacity = fade * 0.95;
        item.halo.material.color.copy(color);
        item.halo.material.opacity = fade * 0.3;
      });

      streams.forEach((stream, index) => {
        stream.z += stream.speed * (1 + beat * 2.2) * delta;
        if (stream.z > 2) { stream.z = -DEPTH; stream.rail = Math.floor(Math.random() * RAIL_COUNT); }
        const [x, y] = rails[stream.rail];
        streamPositions[index * 3] = x;
        streamPositions[index * 3 + 1] = y;
        streamPositions[index * 3 + 2] = stream.z;
        const depth = THREE.MathUtils.clamp(-stream.z / DEPTH, 0, 1);
        color.copy(currentBase).lerp(white, 0.35 + depth * 0.3);
        const alpha = (0.35 + depth * 0.6) * (0.5 + high * 1.5 + beat * 0.8);
        streamColors[index * 3] = color.r * alpha;
        streamColors[index * 3 + 1] = color.g * alpha;
        streamColors[index * 3 + 2] = color.b * alpha;
      });
      streamGeometry.attributes.position.needsUpdate = true;
      streamGeometry.attributes.color.needsUpdate = true;
      streamMaterial.size = 0.45 + high * 0.5 + beat * 0.25;
      rings.forEach((ring) => {
        if (ring.progress >= 1) { ring.mesh.visible = false; return; }
        ring.progress += delta / ring.duration;
        const progress = Math.min(ring.progress, 1);
        const eased = 1 - Math.pow(1 - progress, 3);
        const scale = 0.5 + eased * RADIUS * 2.4;
        ring.mesh.scale.set(scale, scale, 1);
        ring.mesh.material.color.copy(currentBase).lerp(white, 0.5);
        ring.mesh.material.opacity = (1 - progress) * 0.9 * ring.strength;
      });
      ringTimer -= delta;
      if (ringTimer <= 0) { spawnRing(0.4 + energy * 0.6); ringTimer = 2.2 + Math.random() * 2; }
      renderer.render(scene, camera);
      
    };
    const stopAnimation = startVisualAnimation(draw);

    return () => {
      stopAnimation();
      resizeObserver.disconnect();
      stopRatio();
      host.removeEventListener("pointermove", onPointerMove);
      timeouts.forEach((timeout) => window.clearTimeout(timeout));
      canvas.style.transform = "";
      canvas.style.filter = "";
      frames.forEach((item) => { item.mesh.material.dispose(); item.halo.material.dispose(); });
      geometries.forEach((geometry) => geometry.dispose());
      haloGeometries.forEach((geometry) => geometry.dispose());
      rings.forEach((ring) => { ring.mesh.geometry.dispose(); ring.mesh.material.dispose(); });
      streamGeometry.dispose();
      streamMaterial.dispose();
      streamTexture.dispose();
      renderer.dispose();
    };
  }, [analysisRef]);

  return <div ref={hostRef} className="tunnel-grid-theme">
    <canvas ref={canvasRef} className="tunnel-grid-canvas" />
    <span className="tunnel-grid-scanlines" />
    <span className="tunnel-grid-noise" />
    <span className="tunnel-grid-vignette" />
  </div>;
}
