import { startVisualAnimation, visualPixelRatio, observeVisualPixelRatio } from "../lib/macVisualPolicy";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { AnalysisFrame, LyricLine } from "../types";
import earthLandPointsUrl from "../assets/earth-land-points.bin?url";
import { EarthBallisticSystem } from "./matrixEarth/EarthBallisticSystem";

type Props = { analysisRef: React.RefObject<AnalysisFrame>; lyrics: LyricLine[]; lyricIndex: number; playing?: boolean };

const EARTH_RADIUS = 2.32;
const PALETTE = ["#ff4fa8", "#4f8cff", "#985cff", "#39e4d4"];
const MATRIX_RENDER_PIXEL_BUDGET = 7_500_000;

function matrixRenderPixelRatio(width: number, height: number) {
  const nativeRatio = Math.max(1, window.devicePixelRatio || 1);
  const targetRatio = width >= 800 ? Math.max(2, nativeRatio) : Math.max(1.5, nativeRatio);
  const budgetRatio = Math.sqrt(MATRIX_RENDER_PIXEL_BUDGET / Math.max(1, width * height));
  return THREE.MathUtils.clamp(Math.min(targetRatio, budgetRatio), 1, 2.5);
}

type LandSample = { direction: THREE.Vector3; coast: boolean; seed: number };
type CellRepresentative = { sample: LandSample; score: number };

function retainNearestCellRepresentative(
  cells: Map<string, CellRepresentative>,
  sample: LandSample,
  longitude: number,
  latitude: number,
  latitudeStep: number,
  equatorialLongitudeStep: number,
  maximumLongitudeStep: number,
  snapToCellCentre: boolean,
) {
  const row = Math.round((latitude + 90) / latitudeStep);
  const targetLatitude = -90 + row * latitudeStep;
  const latitudeCosine = Math.max(0.24, Math.cos(targetLatitude * Math.PI / 180));
  const longitudeStep = Math.min(maximumLongitudeStep, equatorialLongitudeStep / latitudeCosine);
  const stagger = row % 2 ? longitudeStep * 0.5 : 0;
  const column = Math.round((longitude + 180 - stagger) / longitudeStep);
  const targetLongitude = -180 + stagger + column * longitudeStep;
  const rawLongitudeError = Math.abs(longitude - targetLongitude) % 360;
  const longitudeError = Math.min(rawLongitudeError, 360 - rawLongitudeError) * latitudeCosine;
  const latitudeError = latitude - targetLatitude;
  const score = latitudeError * latitudeError + longitudeError * longitudeError;
  const key = `${row}:${column}`;
  const current = cells.get(key);
  if (!current || score < current.score) {
    let representative = sample;
    if (snapToCellCentre) {
      const targetPhi = (90 - targetLatitude) * Math.PI / 180;
      const targetTheta = (targetLongitude + 180) * Math.PI / 180;
      representative = {
        ...sample,
        direction: new THREE.Vector3(
          -Math.sin(targetPhi) * Math.cos(targetTheta),
          Math.cos(targetPhi),
          Math.sin(targetPhi) * Math.sin(targetTheta),
        ),
      };
    }
    cells.set(key, { sample: representative, score });
  }
}

function setPointGeometry(geometry: THREE.BufferGeometry, samples: LandSample[], radius: number, forceCoast?: boolean) {
  const positions = new Float32Array(samples.length * 3);
  const sizes = new Float32Array(samples.length);
  const seeds = new Float32Array(samples.length);
  const coasts = new Float32Array(samples.length);
  samples.forEach((sample, index) => {
    positions[index * 3] = sample.direction.x * radius;
    positions[index * 3 + 1] = sample.direction.y * radius;
    positions[index * 3 + 2] = sample.direction.z * radius;
    const coast = forceCoast ?? sample.coast;
    sizes[index] = coast ? 0.86 : 0.76;
    seeds[index] = sample.seed;
    coasts[index] = coast ? 1 : 0;
  });
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("pointSize", new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute("seed", new THREE.Float32BufferAttribute(seeds, 1));
  geometry.setAttribute("coast", new THREE.Float32BufferAttribute(coasts, 1));
  geometry.computeBoundingSphere();
}

function decodeStaggeredLandSamples(packed: Int16Array) {
  const interiorCells = new Map<string, CellRepresentative>();
  const coastCells = new Map<string, CellRepresentative>();
  for (let index = 0; index + 2 < packed.length; index += 3) {
    const longitude = packed[index] / 100;
    const latitude = packed[index + 1] / 100;
    const isCoast = packed[index + 2] > 0;
    const phi = (90 - latitude) * Math.PI / 180;
    const theta = (longitude + 180) * Math.PI / 180;
    const hash = Math.sin(longitude * 12.9898 + latitude * 78.233) * 43758.5453;
    const sample = {
      direction: new THREE.Vector3(-Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta)),
      coast: isCoast,
      seed: hash - Math.floor(hash),
    };
    if (isCoast) {
      // Coastlines keep their own finer lattice so their silhouette remains
      // continuous while still shedding the excess grazing-angle frequency.
      retainNearestCellRepresentative(coastCells, sample, longitude, latitude, 0.65, 0.65, 2.75, false);
      continue;
    }

    // A stable triangular spherical cell lattice replaces periodic column
    // deletion. Its cell area is about 18% larger than the previous 2x1x2
    // layout, reducing geometric sampling frequency without random holes.
    retainNearestCellRepresentative(interiorCells, sample, longitude, latitude, 0.59, 1.18, 4.7, true);
  }
  return {
    interior: Array.from(interiorCells.values(), ({ sample }) => sample),
    coast: Array.from(coastCells.values(), ({ sample }) => sample),
  };
}

function populateLandLayers(detailGeometry: THREE.BufferGeometry, coastGeometry: THREE.BufferGeometry, packed: Int16Array) {
  const samples = decodeStaggeredLandSamples(packed);
  setPointGeometry(detailGeometry, samples.interior, EARTH_RADIUS + 0.025, false);
  setPointGeometry(coastGeometry, samples.coast, EARTH_RADIUS + 0.032, true);
}

function createSphereNodeGeometry() {
  const positions: number[] = [];
  const sizes: number[] = [];
  const seeds: number[] = [];
  const coasts: number[] = [];
  // Fibonacci sampling has no latitude rows or longitude columns, so this
  // subtle matrix shell cannot interfere with the land lattice as it rotates.
  const count = 3600;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let index = 0; index < count; index += 1) {
    const y = 1 - 2 * (index + 0.5) / count;
    const horizontalRadius = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * index;
    const radius = EARTH_RADIUS + 0.008;
    positions.push(Math.cos(theta) * horizontalRadius * radius, y * radius, Math.sin(theta) * horizontalRadius * radius);
    sizes.push(0.43);
    const hash = Math.sin(index * 12.9898 + y * 78.233) * 43758.5453;
    seeds.push(hash - Math.floor(hash));
    coasts.push(0);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("pointSize", new THREE.Float32BufferAttribute(sizes, 1));
  geometry.setAttribute("seed", new THREE.Float32BufferAttribute(seeds, 1));
  geometry.setAttribute("coast", new THREE.Float32BufferAttribute(coasts, 1));
  return geometry;
}

function createStarTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 64;
  canvas.height = 64;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.18, "rgba(255,255,255,.7)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
  }
  return new THREE.CanvasTexture(canvas);
}

const landVertexShader = /* glsl */ `
  attribute float pointSize;
  attribute float seed;
  attribute float coast;
  uniform vec3 uColour;
  uniform float uBeat;
  uniform float uEnergy;
  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uLayerOpacity;
  uniform float uBackVisibility;
  uniform float uPointScale;
  uniform float uDensityOpacity;
  uniform float uMaxCenterSize;
  uniform float uMinEdgeSize;
  varying vec3 vColour;
  varying float vAlpha;
  varying float vCoverage;
  varying float vFacing;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vec3 worldNormal = normalize(mat3(modelMatrix) * normalize(position));
    vec3 viewDirection = normalize(cameraPosition - worldPosition.xyz);
    float facing = dot(worldNormal, viewDirection);
    vFacing = clamp(facing, 0.0, 1.0);
    float daylight = 1.0 - smoothstep(-0.72, 0.72, worldNormal.x);
    float matrixPulse = 0.98 + 0.045 * sin(uTime * 2.4 + seed * 14.0) + uEnergy * 0.13;
    vec3 nightColour = mix(uColour, vec3(1.0), 0.24) * 0.58;
    vec3 dayColour = mix(uColour, vec3(1.0), 0.76);
    vColour = mix(nightColour, dayColour, daylight) * matrixPulse * (1.0 + coast * 0.18);
    float frontVisibility = smoothstep(-0.01, 0.12, facing);
    float backVisibility = (1.0 - smoothstep(-0.36, 0.05, facing)) * uBackVisibility;
    vAlpha = max(frontVisibility, backVisibility) * (0.38 + daylight * 0.62) * uLayerOpacity * uDensityOpacity;
    vec4 viewPosition = viewMatrix * worldPosition;
    gl_Position = projectionMatrix * viewPosition;
    float distanceCompensation = clamp(8.2 / max(-viewPosition.z, 1.0), 0.82, 1.18);
    // Preserve the dense, bright centre while collapsing point diameter before
    // grazing-angle projection can compress several rows into the same pixels.
    float orientationFactor = pow(smoothstep(0.12, 0.88, vFacing), 1.32);
    float targetCssSize = mix(uMinEdgeSize, uMaxCenterSize, orientationFactor);
    float semanticScale = (0.96 + pointSize * 0.055 + coast * 0.045 + uBeat * 0.025) * uPointScale;
    float requestedSize = targetCssSize * distanceCompensation * semanticScale * uPixelRatio;
    vCoverage = min(1.0, requestedSize * requestedSize);
    // The ordinary global upper clamp allowed distance compensation to enlarge
    // silhouette points again. This view-dependent cap keeps that narrow band
    // close to its minimum without touching front-facing land.
    float grazingCapFactor = pow(smoothstep(0.06, 0.56, vFacing), 1.28);
    float maxAllowedCssSize = mix(uMinEdgeSize * 1.08, uMaxCenterSize * 1.18, grazingCapFactor);
    gl_PointSize = clamp(requestedSize, uMinEdgeSize * uPixelRatio, maxAllowedCssSize * uPixelRatio);
  }
`;

const landFragmentShader = /* glsl */ `
  varying vec3 vColour;
  varying float vAlpha;
  varying float vCoverage;
  varying float vFacing;
  void main() {
    float distanceToCentre = length(gl_PointCoord - 0.5);
    // Analytic edge coverage replaces the previous hard discard. fwidth keeps
    // the circular edge stable when the projected point is close to one pixel.
    float edgeWidth = clamp(max(fwidth(distanceToCentre) * 0.55, 0.15), 0.15, 0.24);
    float circle = 1.0 - smoothstep(0.48 - edgeWidth, 0.5 + edgeWidth, distanceToCentre);
    float core = 1.0 - smoothstep(0.02, 0.42, distanceToCentre);
    float halo = 1.0 - smoothstep(0.3, 0.5, distanceToCentre);
    // Non-linear Fresnel filtering only affects the narrow silhouette zone;
    // forward-facing land retains full opacity and colour intensity.
    float silhouetteFade = pow(smoothstep(0.025, 0.28, vFacing), 0.42);
    float alpha = (core * 0.94 + halo * 0.075) * circle * vAlpha * vCoverage * silhouetteFade;
    gl_FragColor = vec4(vColour, alpha);
  }
`;

export default function MatrixEarthTheme({ analysisRef, lyrics, lyricIndex, playing = false }: Props) {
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
    const initialBounds = host.getBoundingClientRect();
    const initialPixelRatio = matrixRenderPixelRatio(Math.max(1, initialBounds.width), Math.max(1, initialBounds.height));
    renderer.setPixelRatio(visualPixelRatio(initialPixelRatio));
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(52.37, 1, 0.1, 80);
    camera.position.set(0, 0, 8.2);

    const earth = new THREE.Group();
    earth.rotation.x = -0.08;
    scene.add(earth);
    const blackSphereGeometry = new THREE.SphereGeometry(EARTH_RADIUS, 48, 32);
    const blackSphereMaterial = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true });
    const depthSphere = new THREE.Mesh(blackSphereGeometry, blackSphereMaterial);
    depthSphere.renderOrder = -10;
    earth.add(depthSphere);

    const landGeometry = new THREE.BufferGeometry();
    const coastGeometry = new THREE.BufferGeometry();
    const landRequest = new AbortController();
    let landDisposed = false;
    void fetch(earthLandPointsUrl, { signal: landRequest.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Natural Earth points: ${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => {
        if (!landDisposed) populateLandLayers(landGeometry, coastGeometry, new Int16Array(buffer));
      })
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) console.error(error);
      });
    const landMaterial = new THREE.ShaderMaterial({
      vertexShader: landVertexShader,
      fragmentShader: landFragmentShader,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uColour: { value: new THREE.Color(PALETTE[0]) },
        uBeat: { value: 0 },
        uEnergy: { value: 0 },
        uTime: { value: 0 },
        uPixelRatio: { value: initialPixelRatio },
        uLayerOpacity: { value: 1 },
        uBackVisibility: { value: 0 },
        uPointScale: { value: 1 },
        uDensityOpacity: { value: 1 },
        uMaxCenterSize: { value: 4.5 },
        uMinEdgeSize: { value: 1.14 },
      },
    });
    landMaterial.alphaToCoverage = true;
    landMaterial.uniforms.uLayerOpacity.value = 1;
    landMaterial.uniforms.uPointScale.value = 1.08;
    const detailLandPoints = new THREE.Points(landGeometry, landMaterial);
    earth.add(detailLandPoints);

    const coastMaterial = landMaterial.clone();
    coastMaterial.alphaToCoverage = true;
    coastMaterial.uniforms.uLayerOpacity.value = 0.96;
    coastMaterial.uniforms.uPointScale.value = 1;
    coastMaterial.uniforms.uDensityOpacity.value = 1;
    coastMaterial.uniforms.uMaxCenterSize.value = 4.68;
    coastMaterial.uniforms.uMinEdgeSize.value = 1.2;
    const coastPoints = new THREE.Points(coastGeometry, coastMaterial);
    coastPoints.renderOrder = 2;
    earth.add(coastPoints);

    const coastGlowMaterial = coastMaterial.clone();
    coastGlowMaterial.blending = THREE.AdditiveBlending;
    coastGlowMaterial.uniforms.uLayerOpacity.value = 0.12;
    coastGlowMaterial.uniforms.uPointScale.value = 1;
    coastGlowMaterial.uniforms.uDensityOpacity.value = 0.34;
    coastGlowMaterial.uniforms.uMaxCenterSize.value = 5.72;
    coastGlowMaterial.uniforms.uMinEdgeSize.value = 1.32;
    const coastGlowPoints = new THREE.Points(coastGeometry, coastGlowMaterial);
    coastGlowPoints.renderOrder = 3;
    earth.add(coastGlowPoints);
    const landLayerMaterials = [landMaterial, coastMaterial, coastGlowMaterial];

    const surfaceGeometry = createSphereNodeGeometry();
    const surfaceMaterial = landMaterial.clone();
    surfaceMaterial.depthTest = true;
    surfaceMaterial.alphaToCoverage = true;
    surfaceMaterial.uniforms.uLayerOpacity.value = 0.09;
    surfaceMaterial.uniforms.uBackVisibility.value = 0;
    surfaceMaterial.uniforms.uPointScale.value = 1;
    surfaceMaterial.uniforms.uDensityOpacity.value = 0.72;
    surfaceMaterial.uniforms.uMaxCenterSize.value = 1.65;
    surfaceMaterial.uniforms.uMinEdgeSize.value = 0.96;
    const surfaceNodes = new THREE.Points(surfaceGeometry, surfaceMaterial);
    surfaceNodes.renderOrder = -8;
    earth.add(surfaceNodes);

    const gridGeometry = new THREE.WireframeGeometry(new THREE.SphereGeometry(EARTH_RADIUS * 1.002, 24, 14));
    const gridMaterial = new THREE.LineBasicMaterial({ color: PALETTE[0], transparent: true, opacity: 0.045, blending: THREE.AdditiveBlending, depthWrite: false });
    earth.add(new THREE.LineSegments(gridGeometry, gridMaterial));

    const starPositions = new Float32Array(720 * 3);
    for (let index = 0; index < 720; index += 1) {
      starPositions[index * 3] = (Math.random() - 0.5) * 26;
      starPositions[index * 3 + 1] = (Math.random() - 0.5) * 16;
      starPositions[index * 3 + 2] = -4 - Math.random() * 18;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const starTexture = createStarTexture();
    const starMaterial = new THREE.PointsMaterial({ color: 0x9185cf, size: 0.085, map: starTexture, transparent: true, opacity: 0.43, alphaTest: 0.01, depthWrite: false, blending: THREE.AdditiveBlending });
    const stars = new THREE.Points(starGeometry, starMaterial);
    scene.add(stars);
    const ballisticSystem = new EarthBallisticSystem(earth, camera, starTexture);

    const currentColour = new THREE.Color(PALETTE[0]);
    const targetColour = new THREE.Color(PALETTE[0]);
    let paletteIndex = 0;
    let colourTimer = 4.8;
    
    let previous = performance.now();
    let elapsed = 0;
    let smoothedEnergy = 0;
    let smoothedBeat = 0;
    let smoothedBass = 0;
    let smoothedMid = 0;
    let smoothedTreble = 0;
    let pointerX = 0;
    let pointerY = 0;
    let cameraX = 0;
    let cameraY = 0;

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
      const pixelRatio = visualPixelRatio(matrixRenderPixelRatio(width, height));
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.fov = width < 700 ? 62.31 : 52.37;
      camera.updateProjectionMatrix();
      const effectiveShortSide = Math.min(width, height) * Math.sqrt(pixelRatio);
      const detailProgress = THREE.MathUtils.smoothstep(effectiveShortSide, 620, 1180);
      landMaterial.uniforms.uPixelRatio.value = pixelRatio;
      landMaterial.uniforms.uLayerOpacity.value = 1;
      landMaterial.uniforms.uPointScale.value = THREE.MathUtils.lerp(0.96, 1, detailProgress);
      landMaterial.uniforms.uDensityOpacity.value = 1;
      detailLandPoints.visible = true;
      coastMaterial.uniforms.uPixelRatio.value = pixelRatio;
      coastMaterial.uniforms.uPointScale.value = THREE.MathUtils.lerp(0.98, 1, detailProgress);
      coastGlowMaterial.uniforms.uPixelRatio.value = pixelRatio;
      coastGlowMaterial.uniforms.uPointScale.value = THREE.MathUtils.lerp(0.96, 1, detailProgress);
      surfaceMaterial.uniforms.uPixelRatio.value = pixelRatio;
      surfaceMaterial.uniforms.uPointScale.value = THREE.MathUtils.lerp(0.9, 1, detailProgress);
      surfaceMaterial.uniforms.uDensityOpacity.value = THREE.MathUtils.lerp(0.48, 0.64, detailProgress);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(host);
    const stopRatio = observeVisualPixelRatio(resize);
    resize();

    const draw = (now: number) => {
      const delta = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      elapsed += delta;
      const analysis = analysisRef.current;
      const idleEnergy = 0.09 + Math.sin(elapsed * 0.7) * 0.025;
      const rawEnergy = playingRef.current ? analysis?.energy ?? 0 : idleEnergy;
      const rawBeat = playingRef.current ? analysis?.beat ?? 0 : 0;
      smoothedEnergy += (rawEnergy - smoothedEnergy) * (rawEnergy > smoothedEnergy ? 0.42 : 0.08);
      smoothedBeat = Math.max(rawBeat, smoothedBeat * Math.exp(-delta * 6.8));
      smoothedBass += ((playingRef.current ? analysis?.bass ?? 0 : 0) - smoothedBass) * 0.2;
      smoothedMid += ((playingRef.current ? analysis?.mid ?? 0 : 0) - smoothedMid) * 0.16;
      smoothedTreble += ((playingRef.current ? analysis?.treble ?? 0 : 0) - smoothedTreble) * 0.2;

      colourTimer -= delta;
      if (colourTimer <= 0) {
        paletteIndex = (paletteIndex + 1) % PALETTE.length;
        targetColour.set(PALETTE[paletteIndex]);
        colourTimer = 4.8 + Math.random() * 1.6;
      }
      currentColour.lerp(targetColour, Math.min(delta * 0.72, 1));
      for (const material of landLayerMaterials) {
        material.uniforms.uColour.value.copy(currentColour);
        material.uniforms.uBeat.value = smoothedBeat;
        material.uniforms.uEnergy.value = smoothedEnergy;
        material.uniforms.uTime.value = elapsed;
      }
      surfaceMaterial.uniforms.uColour.value.copy(currentColour);
      surfaceMaterial.uniforms.uBeat.value = smoothedBeat * 0.52;
      surfaceMaterial.uniforms.uEnergy.value = smoothedEnergy * 0.42;
      surfaceMaterial.uniforms.uTime.value = elapsed;
      gridMaterial.color.copy(currentColour);
      gridMaterial.opacity = 0.018 + smoothedEnergy * 0.025;
      earth.rotation.y = elapsed * 0.082 + Math.sin(elapsed * 0.31) * 0.04;
      const earthScale = 0.9937 * (1 + smoothedEnergy * 0.012 + smoothedBeat * 0.008);
      earth.scale.setScalar(earthScale);
      stars.rotation.z = elapsed * 0.003;
      starMaterial.opacity = 0.34 + smoothedEnergy * 0.24;

      cameraX += (pointerX * 0.22 - cameraX) * 0.035;
      cameraY += (-pointerY * 0.16 - cameraY) * 0.035;
      camera.position.x = cameraX;
      camera.position.y = cameraY;
      camera.lookAt(0, 0, 0);
      ballisticSystem.update({
        delta, colour: currentColour, energy: smoothedEnergy, bass: smoothedBass,
        mid: smoothedMid, treble: smoothedTreble, beat: smoothedBeat, playing: playingRef.current,
      });
      renderer.render(scene, camera);
      
    };
    const stopAnimation = startVisualAnimation(draw);

    return () => {
      stopAnimation();
      landDisposed = true;
      landRequest.abort();
      resizeObserver.disconnect();
      stopRatio();
      host.removeEventListener("pointermove", onPointerMove);
      ballisticSystem.dispose();
      landGeometry.dispose();
      coastGeometry.dispose();
      landMaterial.dispose();
      coastMaterial.dispose();
      coastGlowMaterial.dispose();
      surfaceGeometry.dispose();
      surfaceMaterial.dispose();
      blackSphereGeometry.dispose();
      blackSphereMaterial.dispose();
      gridGeometry.dispose();
      gridMaterial.dispose();
      starGeometry.dispose();
      starMaterial.dispose();
      starTexture.dispose();
      renderer.dispose();
    };
  }, [analysisRef]);

  const currentLyric = lyrics[lyricIndex]?.text?.trim() ?? "";
  const previousLyric = lyricIndex > 0 ? lyrics[lyricIndex - 1]?.text?.trim() ?? "" : "";

  return <div ref={hostRef} className="matrix-earth-theme">
    <canvas ref={canvasRef} className="matrix-earth-canvas" />
    <span className="matrix-earth-vignette" />
    {currentLyric && <div className="matrix-earth-lyric-stage" aria-live="polite" aria-atomic="true">
      {previousLyric && <span key={`earth-lyric-out-${lyricIndex}-${previousLyric}`} className="matrix-earth-lyric matrix-earth-lyric-outgoing">{previousLyric}</span>}
      <span key={`earth-lyric-in-${lyricIndex}-${currentLyric}`} className="matrix-earth-lyric matrix-earth-lyric-current">{currentLyric}</span>
    </div>}
  </div>;
}
