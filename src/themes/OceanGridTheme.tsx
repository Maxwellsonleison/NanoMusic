import { startVisualAnimation, visualPixelRatio, observeVisualPixelRatio, applyMacVisualPixelRatio } from "../lib/macVisualPolicy";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { CanvasThemeProps } from "./canvas";

const COLS = 96;
const ROWS = 56;
const HALF_WIDTH = 300;
const Z_NEAR = 29;
const Z_FAR = -720;
const LAYER_GAP = 26;
const CORRIDOR_CROP = 9;

const waveShader = /* glsl */ `
  uniform float uTime, uBass, uMid, uHigh, uBeat;

  float rippleF(vec2 p, vec2 centre, float t, float speed) {
    float distanceFromCentre = length(p - centre);
    return sin(distanceFromCentre * 0.55 - t * speed) * exp(-distanceFromCentre * 0.045);
  }

  float waveH(vec2 p, float t) {
    float height = 0.0;
    height += sin(p.x * 0.052 + t * 1.05) * cos(p.y * 0.043 - t * 0.75) * 2.1;
    height += sin(p.y * 0.085 + t * 0.85) * 1.2;
    height += sin((p.x + p.y) * 0.032 + t * 0.60) * 1.4;
    height *= 1.15 + uBass * 2.3;

    float beatDistance = length(p - vec2(0.0, 30.0));
    height += uBeat * 3.2 * exp(-beatDistance * 0.010) * sin(beatDistance * 0.30 - t * 7.0);
    height += (
      rippleF(p, vec2(sin(t * 0.31) * 60.0, -60.0 + cos(t * 0.23) * 50.0), t, 9.0) +
      rippleF(p, vec2(cos(t * 0.17) * 80.0, -140.0 + sin(t * 0.29) * 60.0), t, 12.0)
    ) * (0.12 + uHigh * 1.7);
    return height;
  }

  vec3 waveNormal(vec2 p, float t, float amplitude, float flip) {
    float epsilon = 2.2;
    float dx = (waveH(p + vec2(epsilon, 0.0), t) - waveH(p - vec2(epsilon, 0.0), t)) * amplitude;
    float dz = (waveH(p + vec2(0.0, epsilon), t) - waveH(p - vec2(0.0, epsilon), t)) * amplitude;
    return normalize(vec3(-dx / (2.0 * epsilon), flip, -dz / (2.0 * epsilon)));
  }

  vec3 depthColor(float depth) {
    vec3 nearColour = vec3(0.98, 0.97, 1.00);
    vec3 middleColour = vec3(0.53, 0.48, 1.00);
    vec3 farColour = vec3(0.25, 0.15, 0.72);
    vec3 colour = mix(nearColour, middleColour, smoothstep(0.0, 0.48, depth));
    return mix(colour, farColour, smoothstep(0.48, 1.0, depth));
  }
`;

const dotVertexShader = waveShader + /* glsl */ `
  attribute float gridDepth;
  uniform float uFlip;
  varying vec3 vColour;
  varying float vAlpha;

  void main() {
    vec3 transformed = position;
    float amplitude = 1.0 - gridDepth * 0.35;
    vec2 wavePosition = position.xz + vec2(0.0, uFlip * 57.0);
    transformed.y += waveH(wavePosition, uTime) * amplitude;
    transformed.y = uFlip > 0.0
      ? min(transformed.y, -${CORRIDOR_CROP.toFixed(1)})
      : max(transformed.y, ${CORRIDOR_CROP.toFixed(1)});

    vec3 normal = waveNormal(wavePosition, uTime, amplitude, uFlip);
    vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
    vec3 viewDirection = normalize(cameraPosition - worldPosition.xyz);
    float facing = clamp(dot(normal, viewDirection), 0.0, 1.0);
    float brightness = (0.55 + pow(facing, 1.5) * 1.1) * (0.82 + uMid * 0.45 + uBass * 0.30);

    vColour = depthColor(gridDepth) * brightness;
    vAlpha = 1.0 - gridDepth * 0.72;
    vec4 viewPosition = viewMatrix * worldPosition;
    gl_Position = projectionMatrix * viewPosition;
    float perspectiveSize = (5.0 - gridDepth * 2.1 + uBeat * 1.35) * (190.0 / max(-viewPosition.z, 1.0));
    gl_PointSize = clamp(perspectiveSize, 1.0, 9.5);
  }
`;

const dotFragmentShader = /* glsl */ `
  varying vec3 vColour;
  varying float vAlpha;

  void main() {
    float distanceFromCentre = length(gl_PointCoord - 0.5);
    float halo = smoothstep(0.5, 0.08, distanceFromCentre);
    float core = smoothstep(0.34, 0.06, distanceFromCentre) * 0.55;
    gl_FragColor = vec4(vColour, (halo + core) * vAlpha);
  }
`;

const lineVertexShader = waveShader + /* glsl */ `
  attribute float gridDepth;
  uniform float uFlip;
  varying vec3 vColour;
  varying float vAlpha;

  void main() {
    vec3 transformed = position;
    float amplitude = 1.0 - gridDepth * 0.35;
    vec2 wavePosition = position.xz + vec2(0.0, uFlip * 57.0);
    transformed.y += waveH(wavePosition, uTime) * amplitude;
    transformed.y = uFlip > 0.0
      ? min(transformed.y, -${CORRIDOR_CROP.toFixed(1)})
      : max(transformed.y, ${CORRIDOR_CROP.toFixed(1)});

    vec3 normal = waveNormal(wavePosition, uTime, amplitude, uFlip);
    vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
    vec3 viewDirection = normalize(cameraPosition - worldPosition.xyz);
    float facing = clamp(dot(normal, viewDirection), 0.0, 1.0);

    vAlpha = (0.31 - gridDepth * 0.22)
      * (0.18 + pow(facing, 1.7) * 1.65)
      * (0.65 + uMid * 0.9 + uBass * 0.25);
    vColour = depthColor(gridDepth);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const lineFragmentShader = /* glsl */ `
  varying vec3 vColour;
  varying float vAlpha;
  void main() { gl_FragColor = vec4(vColour, vAlpha); }
`;

type LayerGeometry = {
  points: Float32Array;
  depths: Float32Array;
  linePoints: Float32Array;
  lineDepths: Float32Array;
};

type AudioMotion = { bass: number; mid: number; high: number; beat: number };

// Power-distributed rows: foreground remains open while the distant rows compress
// into a dense horizon, producing an effectively infinite corridor with 56 rows.
function rowZ(row: number) {
  const progress = row / (ROWS - 1);
  const distributed = Math.pow(progress, 1.72);
  return Z_NEAR + (Z_FAR - Z_NEAR) * distributed;
}

function buildLayerGeometry(baseY: number): LayerGeometry {
  const points: number[] = [];
  const depths: number[] = [];
  const linePoints: number[] = [];
  const lineDepths: number[] = [];
  const vertexIndex = (column: number, row: number) => row * COLS + column;

  for (let row = 0; row < ROWS; row += 1) {
    const z = rowZ(row);
    const depth = row / (ROWS - 1);
    for (let column = 0; column < COLS; column += 1) {
      const x = -HALF_WIDTH + (HALF_WIDTH * 2 * column) / (COLS - 1);
      points.push(x, baseY, z);
      depths.push(depth);
    }
  }

  const appendSegment = (first: number, second: number) => {
    linePoints.push(
      points[first * 3], points[first * 3 + 1], points[first * 3 + 2],
      points[second * 3], points[second * 3 + 1], points[second * 3 + 2],
    );
    lineDepths.push(depths[first], depths[second]);
  };

  for (let row = 0; row < ROWS; row += 1) {
    for (let column = 0; column < COLS; column += 1) {
      const current = vertexIndex(column, row);
      if (column < COLS - 1) appendSegment(current, vertexIndex(column + 1, row));
      if (row < ROWS - 1) appendSegment(current, vertexIndex(column, row + 1));
    }
  }

  return {
    points: new Float32Array(points),
    depths: new Float32Array(depths),
    linePoints: new Float32Array(linePoints),
    lineDepths: new Float32Array(lineDepths),
  };
}

export default function OceanGridTheme({ analysisRef }: CanvasThemeProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        depth: true,
        stencil: false,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }

    renderer.setPixelRatio(visualPixelRatio(Math.min(window.devicePixelRatio || 1, 1.35)));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x010108, 1);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x010108);
    scene.fog = new THREE.FogExp2(0x08051c, 0.00155);
    const camera = new THREE.PerspectiveCamera(68, 1, 0.1, 1500);
    camera.position.set(0, 0, 34);
    const world = new THREE.Group();
    scene.add(world);

    const audioUniforms = {
      uTime: { value: 0 },
      uBass: { value: 0 },
      uMid: { value: 0 },
      uHigh: { value: 0 },
      uBeat: { value: 0 },
    };
    const geometries: THREE.BufferGeometry[] = [];
    const materials: THREE.Material[] = [];

    const makeLayer = (baseY: number, flip: 1 | -1) => {
      const source = buildLayerGeometry(baseY);
      const layerUniforms = { ...audioUniforms, uFlip: { value: flip } };

      const pointGeometry = new THREE.BufferGeometry();
      pointGeometry.setAttribute("position", new THREE.BufferAttribute(source.points, 3));
      pointGeometry.setAttribute("gridDepth", new THREE.BufferAttribute(source.depths, 1));
      pointGeometry.computeBoundingSphere();
      const pointMaterial = new THREE.ShaderMaterial({
        uniforms: layerUniforms,
        vertexShader: dotVertexShader,
        fragmentShader: dotFragmentShader,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });

      const lineGeometry = new THREE.BufferGeometry();
      lineGeometry.setAttribute("position", new THREE.BufferAttribute(source.linePoints, 3));
      lineGeometry.setAttribute("gridDepth", new THREE.BufferAttribute(source.lineDepths, 1));
      lineGeometry.computeBoundingSphere();
      const lineMaterial = new THREE.ShaderMaterial({
        uniforms: layerUniforms,
        vertexShader: lineVertexShader,
        fragmentShader: lineFragmentShader,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });

      const group = new THREE.Group();
      group.add(new THREE.Points(pointGeometry, pointMaterial));
      group.add(new THREE.LineSegments(lineGeometry, lineMaterial));
      geometries.push(pointGeometry, lineGeometry);
      materials.push(pointMaterial, lineMaterial);
      return group;
    };

    // Negative Y is the floor in screen space; the opposite phase offsets keep
    // floor and ceiling from mirroring one another mechanically.
    world.add(makeLayer(-LAYER_GAP, 1));
    world.add(makeLayer(LAYER_GAP, -1));

    const particleCount = 180;
    const particlePositions = new Float32Array(particleCount * 3);
    const particleSeeds = new Float32Array(particleCount);
    for (let index = 0; index < particleCount; index += 1) {
      particlePositions[index * 3] = (Math.random() - 0.5) * 340;
      particlePositions[index * 3 + 1] = (Math.random() - 0.5) * 20;
      particlePositions[index * 3 + 2] = 25 - Math.random() * 520;
      particleSeeds[index] = Math.random();
    }
    const particleGeometry = new THREE.BufferGeometry();
    particleGeometry.setAttribute("position", new THREE.BufferAttribute(particlePositions, 3));
    particleGeometry.setAttribute("seed", new THREE.BufferAttribute(particleSeeds, 1));
    const particleMaterial = new THREE.ShaderMaterial({
      uniforms: audioUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float seed;
        uniform float uTime, uBass, uHigh;
        varying float vAlpha;
        void main() {
          vec3 transformed = position;
          transformed.y += sin(uTime * 0.4 + seed * 17.0) * 2.0;
          transformed.x += sin(uTime * 0.25 + seed * 29.0) * 2.5;
          vec4 viewPosition = modelViewMatrix * vec4(transformed, 1.0);
          gl_Position = projectionMatrix * viewPosition;
          float twinkle = 0.5 + 0.5 * sin(uTime * (1.6 + seed * 4.0) + seed * 40.0);
          vAlpha = twinkle * (0.10 + uHigh * 0.62 + uBass * 0.14) * exp(-(-viewPosition.z) * 0.004);
          gl_PointSize = clamp((1.4 + seed * 1.8 + uHigh * 1.8) * (145.0 / max(-viewPosition.z, 1.0)), 1.0, 4.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          float distanceFromCentre = length(gl_PointCoord - 0.5);
          gl_FragColor = vec4(vec3(0.67, 0.60, 1.0), smoothstep(0.5, 0.0, distanceFromCentre) * vAlpha);
        }
      `,
    });
    world.add(new THREE.Points(particleGeometry, particleMaterial));
    geometries.push(particleGeometry);
    materials.push(particleMaterial);

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.floor(bounds.width));
      const height = Math.max(1, Math.floor(bounds.height));
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      applyMacVisualPixelRatio(renderer, Math.min(window.devicePixelRatio || 1, 1.35));
      renderer.setSize(width, height, false);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(canvas);
    const stopRatio = observeVisualPixelRatio(resize);
    resize();

    let pointerX = 0;
    let pointerY = 0;
    let smoothPointerX = 0;
    let smoothPointerY = 0;
    const onPointerMove = (event: PointerEvent) => {
      pointerX = (event.clientX / Math.max(window.innerWidth, 1) - 0.5) * 2;
      pointerY = (event.clientY / Math.max(window.innerHeight, 1) - 0.5) * 2;
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });

    const motion: AudioMotion = { bass: 0, mid: 0, high: 0, beat: 0 };
    let previousTime = performance.now();
    let elapsed = 0;
    
    const animate = (now: number) => {
      const delta = Math.min((now - previousTime) / 1000, 0.05);
      previousTime = now;
      elapsed += delta;
      const frame = analysisRef.current;
      motion.bass += ((frame?.bass ?? 0) - motion.bass) * 0.13;
      motion.mid += ((frame?.mid ?? 0) - motion.mid) * 0.16;
      motion.high += ((frame?.treble ?? 0) - motion.high) * 0.2;
      motion.beat = Math.max(motion.beat * Math.exp(-delta * 5.5), frame?.beat ?? 0);
      audioUniforms.uTime.value = elapsed;
      audioUniforms.uBass.value = motion.bass;
      audioUniforms.uMid.value = motion.mid;
      audioUniforms.uHigh.value = motion.high;
      audioUniforms.uBeat.value = motion.beat;

      smoothPointerX += (pointerX - smoothPointerX) * 0.04;
      smoothPointerY += (pointerY - smoothPointerY) * 0.04;
      camera.position.x = smoothPointerX * 7;
      camera.position.y = -smoothPointerY * 3;
      camera.position.z = 34 - motion.bass * 5 - motion.beat * 2.5;
      camera.lookAt(smoothPointerX * 9, -smoothPointerY * 4, -80);
      const scale = 1 + motion.beat * 0.03 + motion.bass * 0.02;
      world.scale.set(scale, 1 + motion.beat * 0.08 + motion.bass * 0.05, scale);

      renderer.render(scene, camera);
      
    };
    const stopAnimation = startVisualAnimation(animate);

    return () => {
      stopAnimation();
      window.removeEventListener("pointermove", onPointerMove);
      resizeObserver.disconnect();
      stopRatio();
      geometries.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
      renderer.dispose();
    };
  }, [analysisRef]);

  return <canvas ref={canvasRef} className="visual-canvas ocean-grid-canvas" aria-label="双层无限纵深海浪网格特效" />;
}
