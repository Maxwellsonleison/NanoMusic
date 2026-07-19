import * as THREE from "three";
import type { LyricLine } from "../../types";

const EARTH_RADIUS = 2.32;
const ORBIT_RADIUS = 3.02;
const ORBIT_TILT = 0.105;
const LAUNCH_LEAD = 3.45;
const FORM_DURATION = 0.72;
const FLIGHT_DURATION = 2.08;
const CAPTURE_DURATION = 0.65;
const ORBIT_SPEED = 0.17;
const MAX_HISTORY = 6;
const MAX_FLYING = 2;

type LyricStage = "SurfaceForming" | "Launching" | "Turning" | "OrbitApproaching" | "OrbitCapturing" | "Orbiting" | "Highlighted" | "Fading";

type LyricMaterial = THREE.ShaderMaterial & {
  uniforms: {
    uMap: { value: THREE.CanvasTexture };
    uColour: { value: THREE.Color };
    uOpacity: { value: number };
    uHighlight: { value: number };
    uProgress: { value: number };
  };
};

type LyricObject = {
  index: number;
  line: LyricLine;
  stage: LyricStage;
  localNormal: THREE.Vector3;
  localLaunchPoint: THREE.Vector3;
  mesh: THREE.Mesh<THREE.PlaneGeometry, LyricMaterial>;
  material: LyricMaterial;
  texture: THREE.CanvasTexture;
  width: number;
  height: number;
  curve?: THREE.CubicBezierCurve3;
  trailPoints: THREE.Vector3[];
  trail: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  captureArc: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  pulse: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  node: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  gather: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  gatherOffsets: THREE.Vector3[];
  orbitAngle: number;
  desiredAngle: number;
  disposed: boolean;
};

export type LyricOrbitFrame = {
  time: number;
  lyrics: LyricLine[];
  lyricIndex: number;
  delta: number;
  colour: THREE.Color;
  energy: number;
  beat: number;
};

const lyricVertexShader = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const lyricFragmentShader = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec3 uColour;
  uniform float uOpacity;
  uniform float uHighlight;
  uniform float uProgress;
  varying vec2 vUv;
  void main() {
    vec4 sampleColour = texture2D(uMap, vUv);
    if (sampleColour.a < 0.012) discard;
    float sweep = 1.0 - smoothstep(uProgress - 0.035, uProgress + 0.035, vUv.x);
    vec3 resting = mix(vec3(0.66, 0.69, 0.82), uColour, 0.24);
    vec3 active = mix(uColour, vec3(1.0), 0.74);
    vec3 colour = mix(resting, active, sweep * uHighlight);
    gl_FragColor = vec4(colour * sampleColour.rgb, sampleColour.a * uOpacity);
  }
`;

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value));
}

function easeInOut(value: number) {
  const t = clamp01(value);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function damp(current: number, target: number, smoothing: number, delta: number) {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-smoothing * delta));
}

function splitLines(text: string, maxWeight = 25) {
  const weightOf = (character: string) => /[\u0000-\u00ff]/.test(character) ? (/\s/.test(character) ? 0.34 : 0.58) : 1;
  const lines: string[] = [];
  let line = "";
  let weight = 0;
  for (const character of [...text.trim()]) {
    const nextWeight = weightOf(character);
    if (line && weight + nextWeight > maxWeight && lines.length < 2) {
      lines.push(line.trim());
      line = character;
      weight = nextWeight;
    } else {
      line += character;
      weight += nextWeight;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

function createTextTexture(text: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 360;
  const context = canvas.getContext("2d");
  const lines = splitLines(text);
  if (context) {
    const fontSize = lines.length > 2 ? 70 : lines.length > 1 ? 78 : 86;
    const lineHeight = fontSize * 1.12;
    context.font = `800 ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineJoin = "round";
    context.lineWidth = 12;
    context.strokeStyle = "rgba(2,2,9,.92)";
    context.shadowColor = "rgba(137,105,255,.9)";
    context.shadowBlur = 26;
    const top = 180 - (lines.length - 1) * lineHeight * 0.5;
    lines.forEach((line, index) => context.strokeText(line, 640, top + index * lineHeight));
    context.fillStyle = "#ffffff";
    context.shadowBlur = 17;
    lines.forEach((line, index) => context.fillText(line, 640, top + index * lineHeight));
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  const textWeight = [...text].reduce((total, character) => total + (/[\u0000-\u00ff]/.test(character) ? 0.58 : 1), 0);
  const width = THREE.MathUtils.clamp(1.25 + Math.min(textWeight, 28) * 0.065, 1.65, 2.85);
  const height = width * (lines.length > 2 ? 0.34 : lines.length > 1 ? 0.3 : 0.24);
  return { texture, width, height };
}

function createLyricMaterial(texture: THREE.CanvasTexture) {
  return new THREE.ShaderMaterial({
    vertexShader: lyricVertexShader,
    fragmentShader: lyricFragmentShader,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    // The text turns continuously while it leaves the curved earth surface.
    // Rendering both sides prevents the plane from disappearing for a frame
    // when the launch tangent crosses the camera-facing normal.
    side: THREE.DoubleSide,
    uniforms: {
      uMap: { value: texture },
      uColour: { value: new THREE.Color("#8b5cf6") },
      uOpacity: { value: 0 },
      uHighlight: { value: 0 },
      uProgress: { value: 0 },
    },
  }) as LyricMaterial;
}

function orbitPosition(angle: number, radius = ORBIT_RADIUS, target = new THREE.Vector3()) {
  target.set(Math.sin(angle) * radius, 0, Math.cos(angle) * radius);
  const cosine = Math.cos(ORBIT_TILT);
  const sine = Math.sin(ORBIT_TILT);
  const x = target.x;
  const y = target.y;
  target.x = x * cosine - y * sine;
  target.y = x * sine + y * cosine;
  return target;
}

function orbitTangent(angle: number, target = new THREE.Vector3()) {
  target.set(Math.cos(angle), 0, -Math.sin(angle));
  const cosine = Math.cos(ORBIT_TILT);
  const sine = Math.sin(ORBIT_TILT);
  const x = target.x;
  const y = target.y;
  target.x = x * cosine - y * sine;
  target.y = x * sine + y * cosine;
  return target.normalize();
}

function orientationFor(position: THREE.Vector3, tangent: THREE.Vector3, camera: THREE.Camera, readability: number, target = new THREE.Quaternion()) {
  const radial = position.clone().normalize();
  const cameraDirection = camera.position.clone().sub(position).normalize();
  const normal = radial.lerp(cameraDirection, readability).normalize();
  const xAxis = tangent.clone().sub(normal.clone().multiplyScalar(tangent.dot(normal))).normalize();
  if (xAxis.lengthSq() < 0.001) xAxis.set(1, 0, 0);
  const yAxis = normal.clone().cross(xAxis).normalize();
  return target.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, normal));
}

function makeOrbitGeometry(startAngle: number, endAngle: number, radius: number, segments: number) {
  return new THREE.BufferGeometry().setFromPoints(Array.from({ length: segments + 1 }, (_, index) => orbitPosition(THREE.MathUtils.lerp(startAngle, endAngle, index / segments), radius)));
}

export class LyricOrbitSystem {
  readonly orbit: THREE.LineLoop<THREE.BufferGeometry, THREE.LineDashedMaterial>;
  private readonly objects = new Map<number, LyricObject>();
  private readonly planeGeometry = new THREE.PlaneGeometry(1, 1);
  private readonly ringGeometry = new THREE.RingGeometry(0.055, 0.083, 48);
  private readonly nodeGeometry = new THREE.CircleGeometry(0.052, 32);
  private readonly zAxis = new THREE.Vector3(0, 0, 1);
  private lastTimeline = Number.NaN;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly earth: THREE.Group,
    private readonly camera: THREE.Camera,
    private readonly particleTexture: THREE.Texture,
  ) {
    const orbitGeometry = makeOrbitGeometry(0, Math.PI * 2, ORBIT_RADIUS, 220);
    const orbitMaterial = new THREE.LineDashedMaterial({ color: "#8b5cf6", transparent: true, opacity: 0.13, dashSize: 0.075, gapSize: 0.115, blending: THREE.AdditiveBlending, depthWrite: false });
    this.orbit = new THREE.LineLoop(orbitGeometry, orbitMaterial);
    this.orbit.computeLineDistances();
    this.scene.add(this.orbit);
  }

  private launchDirection(index: number) {
    const latitudePattern = [0.34, -0.26, 0.55, 0.08, -0.48, 0.24, -0.08];
    const longitudePattern = [-0.62, 0.58, -0.24, 0.76, 0.18, -0.78, 0.4];
    const latitude = latitudePattern[index % latitudePattern.length];
    const longitude = longitudePattern[(index * 3) % longitudePattern.length];
    const worldDirection = new THREE.Vector3(
      Math.sin(longitude) * Math.cos(latitude),
      Math.sin(latitude),
      Math.cos(longitude) * Math.cos(latitude),
    );
    const earthQuaternion = this.earth.getWorldQuaternion(new THREE.Quaternion());
    return worldDirection.applyQuaternion(earthQuaternion.invert()).normalize();
  }

  private createObject(index: number, line: LyricLine) {
    const { texture, width, height } = createTextTexture(line.text);
    const material = createLyricMaterial(texture);
    const mesh = new THREE.Mesh(this.planeGeometry, material);
    mesh.renderOrder = 20;
    // The shared unit plane has a deliberately tiny local bounding volume.
    // Lyrics travel several earth radii, so avoid stale/fringe culling while
    // their world transform changes through the launch state machine.
    mesh.frustumCulled = false;
    this.scene.add(mesh);

    const localNormal = this.launchDirection(index);
    const localLaunchPoint = localNormal.clone().multiplyScalar(EARTH_RADIUS * 1.018);
    const localQuaternion = new THREE.Quaternion().setFromUnitVectors(this.zAxis, localNormal);
    const pulseMaterial = new THREE.MeshBasicMaterial({ color: "#9d7cff", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const pulse = new THREE.Mesh(this.ringGeometry, pulseMaterial);
    pulse.position.copy(localLaunchPoint);
    pulse.quaternion.copy(localQuaternion);
    this.earth.add(pulse);
    const nodeMaterial = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const node = new THREE.Mesh(this.nodeGeometry, nodeMaterial);
    node.position.copy(localLaunchPoint.clone().addScaledVector(localNormal, 0.012));
    node.quaternion.copy(localQuaternion);
    this.earth.add(node);

    const tangentA = new THREE.Vector3(0, 1, 0).cross(localNormal).normalize();
    if (tangentA.lengthSq() < 0.1) tangentA.set(1, 0, 0);
    const tangentB = localNormal.clone().cross(tangentA).normalize();
    const gatherOffsets = Array.from({ length: 22 }, (_, particleIndex) => {
      const angle = particleIndex / 22 * Math.PI * 2 + Math.sin(index * 3.1 + particleIndex) * 0.2;
      const radius = 0.16 + (particleIndex % 5) * 0.034;
      return tangentA.clone().multiplyScalar(Math.cos(angle) * radius).addScaledVector(tangentB, Math.sin(angle) * radius);
    });
    const gatherGeometry = new THREE.BufferGeometry();
    gatherGeometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(22 * 3), 3));
    const gatherMaterial = new THREE.PointsMaterial({ color: "#b7a3ff", size: 0.075, map: this.particleTexture, transparent: true, opacity: 0, alphaTest: 0.01, blending: THREE.AdditiveBlending, depthWrite: false });
    const gather = new THREE.Points(gatherGeometry, gatherMaterial);
    this.earth.add(gather);

    const trailGeometry = new THREE.BufferGeometry();
    const trailMaterial = new THREE.LineBasicMaterial({ color: "#9f7cff", transparent: true, opacity: 0, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const trail = new THREE.Line(trailGeometry, trailMaterial);
    this.scene.add(trail);
    const captureGeometry = makeOrbitGeometry(-0.5, 0.24, ORBIT_RADIUS, 48);
    const captureMaterial = new THREE.LineBasicMaterial({ color: "#c8b9ff", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    const captureArc = new THREE.Line(captureGeometry, captureMaterial);
    this.scene.add(captureArc);

    const object: LyricObject = {
      index, line, stage: "SurfaceForming", localNormal, localLaunchPoint, mesh, material, texture, width, height,
      trailPoints: [], trail, captureArc, pulse, node, gather, gatherOffsets, orbitAngle: 0, desiredAngle: 0, disposed: false,
    };
    this.objects.set(index, object);
    return object;
  }

  private launchWorld(object: LyricObject) {
    this.earth.updateWorldMatrix(true, false);
    const point = this.earth.localToWorld(object.localLaunchPoint.clone());
    const normal = object.localNormal.clone().transformDirection(this.earth.matrixWorld).normalize();
    return { point, normal };
  }

  private ensureCurve(object: LyricObject) {
    if (object.curve) return object.curve;
    const { point, normal } = this.launchWorld(object);
    const p0 = point.clone().addScaledVector(normal, 0.06);
    const p1 = p0.clone().addScaledVector(normal, 1.48);
    const p3 = orbitPosition(-0.18, ORBIT_RADIUS + 0.34);
    const tangent = orbitTangent(-0.18);
    const p2 = p3.clone().addScaledVector(tangent, -1.42).add(new THREE.Vector3(0, 0.56, 0)).addScaledVector(p3.clone().normalize(), 0.28);
    object.curve = new THREE.CubicBezierCurve3(p0, p1, p2, p3);
    object.trailPoints = [p0.clone()];
    return object.curve;
  }

  private updateGather(object: LyricObject, progress: number, colour: THREE.Color, beat: number) {
    const positions = object.gather.geometry.getAttribute("position") as THREE.BufferAttribute;
    for (let index = 0; index < object.gatherOffsets.length; index += 1) {
      const convergence = 1 - easeInOut(progress);
      const ripple = 1 + Math.sin(progress * Math.PI * 3 + index * 0.7) * 0.09;
      const point = object.localLaunchPoint.clone().addScaledVector(object.localNormal, 0.018).addScaledVector(object.gatherOffsets[index], convergence * ripple);
      positions.setXYZ(index, point.x, point.y, point.z);
    }
    positions.needsUpdate = true;
    object.gather.material.color.copy(colour).lerp(new THREE.Color(0xffffff), 0.45);
    object.gather.material.opacity = Math.sin(progress * Math.PI) * 0.72;
    object.gather.material.size = 0.055 + beat * 0.032;
  }

  private updateSurface(object: LyricObject, progress: number, colour: THREE.Color, beat: number) {
    object.stage = "SurfaceForming";
    // Surface text sits only millimetres above the depth-only globe. Keep it
    // visible while it is being assembled; depth occlusion resumes once the
    // lyric has been captured by the orbit.
    object.material.depthTest = false;
    const { point, normal } = this.launchWorld(object);
    object.mesh.position.copy(point).addScaledVector(normal, 0.11);
    orientationFor(object.mesh.position, new THREE.Vector3(1, 0, 0).applyQuaternion(this.earth.quaternion), this.camera, 0.16, object.mesh.quaternion);
    const forming = easeInOut(progress);
    object.mesh.scale.set(object.width * 0.52 * forming, object.height * 0.52 * Math.max(0.08, forming), 1);
    object.material.uniforms.uOpacity.value = THREE.MathUtils.smoothstep(progress, 0.06, 0.72) * 0.96;
    object.material.uniforms.uHighlight.value = 0.35;
    object.material.uniforms.uProgress.value = forming;
    object.material.uniforms.uColour.value.copy(colour);
    object.pulse.material.color.copy(colour);
    object.pulse.material.opacity = Math.sin(progress * Math.PI) * (0.54 + beat * 0.18);
    object.pulse.scale.setScalar(0.35 + progress * 5.2);
    object.node.material.color.copy(colour).lerp(new THREE.Color(0xffffff), 0.65);
    object.node.material.opacity = 0.32 + forming * 0.68;
    object.node.scale.setScalar(1 + beat * 1.5);
    this.updateGather(object, progress, colour, beat);
    object.trail.material.opacity = 0;
    object.captureArc.material.opacity = 0;
  }

  private setTrail(object: LyricObject, point: THREE.Vector3, opacity: number, colour: THREE.Color) {
    const last = object.trailPoints.at(-1);
    if (!last || last.distanceToSquared(point) > 0.0035) object.trailPoints.push(point.clone());
    if (object.trailPoints.length > 34) object.trailPoints.shift();
    const positions = new Float32Array(object.trailPoints.length * 3);
    const colours = new Float32Array(object.trailPoints.length * 3);
    object.trailPoints.forEach((trailPoint, index) => {
      const brightness = 0.12 + index / Math.max(1, object.trailPoints.length - 1) * 0.88;
      positions.set([trailPoint.x, trailPoint.y, trailPoint.z], index * 3);
      colours.set([colour.r * brightness, colour.g * brightness, colour.b * brightness], index * 3);
    });
    object.trail.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    object.trail.geometry.setAttribute("color", new THREE.BufferAttribute(colours, 3));
    object.trail.material.opacity = opacity;
  }

  private updateFlight(object: LyricObject, progress: number, colour: THREE.Color, energy: number) {
    object.material.depthTest = false;
    const curve = this.ensureCurve(object);
    const smoothProgress = easeInOut(progress);
    object.stage = progress < 0.34 ? "Launching" : progress < 0.72 ? "Turning" : "OrbitApproaching";
    const point = curve.getPointAt(smoothProgress);
    const tangent = curve.getTangentAt(Math.min(0.999, smoothProgress + 0.002)).normalize();
    object.mesh.position.copy(point);
    orientationFor(point, tangent, this.camera, THREE.MathUtils.smoothstep(progress, 0.62, 1) * 0.36, object.mesh.quaternion);
    const scale = THREE.MathUtils.lerp(0.55, 0.88, THREE.MathUtils.smoothstep(progress, 0.1, 0.8));
    object.mesh.scale.set(object.width * scale, object.height * scale, 1);
    object.material.uniforms.uOpacity.value = 0.82 + energy * 0.12;
    object.material.uniforms.uHighlight.value = 0.46;
    object.material.uniforms.uProgress.value = 1;
    object.material.uniforms.uColour.value.copy(colour);
    object.pulse.material.opacity *= 0.82;
    object.node.material.opacity *= 0.84;
    object.gather.material.opacity = 0;
    this.setTrail(object, point, (1 - THREE.MathUtils.smoothstep(progress, 0.72, 1)) * 0.58 + 0.12, colour);
    object.captureArc.material.color.copy(colour).lerp(new THREE.Color(0xffffff), 0.42);
    object.captureArc.material.opacity = THREE.MathUtils.smoothstep(progress, 0.62, 0.92) * 0.38;
  }

  private updateCapture(object: LyricObject, progress: number, colour: THREE.Color) {
    object.material.depthTest = false;
    object.stage = "OrbitCapturing";
    const convergence = 1 - Math.pow(1 - clamp01(progress), 3);
    const angle = THREE.MathUtils.lerp(-0.18, 0, convergence);
    const radius = THREE.MathUtils.lerp(ORBIT_RADIUS + 0.34, ORBIT_RADIUS, convergence);
    const point = orbitPosition(angle, radius);
    const tangent = orbitTangent(angle);
    object.mesh.position.copy(point);
    orientationFor(point, tangent, this.camera, THREE.MathUtils.smoothstep(Math.cos(angle), 0.1, 0.9) * 0.48, object.mesh.quaternion);
    const scale = THREE.MathUtils.lerp(0.88, 1, convergence);
    object.mesh.scale.set(object.width * scale, object.height * scale, 1);
    object.material.uniforms.uOpacity.value = 0.9;
    object.material.uniforms.uHighlight.value = 0.62;
    object.material.uniforms.uProgress.value = 1;
    object.material.uniforms.uColour.value.copy(colour);
    object.captureArc.material.color.copy(colour).lerp(new THREE.Color(0xffffff), 0.48);
    object.captureArc.material.opacity = Math.sin(progress * Math.PI) * 0.62;
    object.trail.material.opacity = (1 - progress) * 0.3;
    object.pulse.material.opacity = 0;
    object.node.material.opacity = 0;
  }

  private updateOrbit(object: LyricObject, frame: LyricOrbitFrame, fade: number) {
    object.material.depthTest = true;
    const isCurrent = object.index === frame.lyricIndex;
    object.stage = fade < 0.98 ? "Fading" : isCurrent ? "Highlighted" : "Orbiting";
    object.orbitAngle = damp(object.orbitAngle, object.desiredAngle, 5.8, frame.delta);
    const point = orbitPosition(object.orbitAngle);
    const tangent = orbitTangent(object.orbitAngle);
    const facing = Math.cos(object.orbitAngle);
    const readability = THREE.MathUtils.smoothstep(facing, 0.02, 0.92) * 0.58;
    object.mesh.position.copy(point);
    orientationFor(point, tangent, this.camera, readability, object.mesh.quaternion);
    const sideVisibility = THREE.MathUtils.smoothstep(facing, -0.16, 0.2);
    const hierarchy = isCurrent ? 1 : object.index > frame.lyricIndex ? 0.72 : Math.max(0.24, 0.75 - (frame.lyricIndex - object.index) * 0.1);
    object.material.uniforms.uOpacity.value = sideVisibility * hierarchy * fade;
    object.material.uniforms.uHighlight.value = isCurrent ? 1 : 0.22;
    const nextTime = frame.lyrics[object.index + 1]?.time ?? object.line.time + 4.5;
    object.material.uniforms.uProgress.value = isCurrent ? clamp01((frame.time - object.line.time) / Math.max(0.5, nextTime - object.line.time)) : object.index < frame.lyricIndex ? 1 : 0;
    object.material.uniforms.uColour.value.copy(frame.colour);
    const scale = (isCurrent ? 1.08 : 0.92) * (0.94 + Math.max(0, facing) * 0.06);
    object.mesh.scale.set(object.width * scale, object.height * scale, 1);
    object.captureArc.material.opacity = 0;
    object.trail.material.opacity *= Math.exp(-frame.delta * 5.5);
    object.pulse.material.opacity = 0;
    object.node.material.opacity = 0;
    object.gather.material.opacity = 0;
  }

  private layoutOrbit(frame: LyricOrbitFrame) {
    const orbiting = [...this.objects.values()]
      .filter((object) => frame.time >= object.line.time)
      .sort((left, right) => right.index - left.index);
    let previous: LyricObject | undefined;
    for (const object of orbiting) {
      const naturalAngle = Math.max(0, (frame.time - object.line.time) * ORBIT_SPEED);
      if (!previous) object.desiredAngle = naturalAngle;
      else {
        const minimumSpacing = (previous.width + object.width) / (2 * ORBIT_RADIUS) + 0.16;
        object.desiredAngle = Math.max(naturalAngle, previous.desiredAngle + minimumSpacing);
      }
      previous = object;
    }
  }

  private disposeObject(object: LyricObject) {
    if (object.disposed) return;
    object.disposed = true;
    this.scene.remove(object.mesh, object.trail, object.captureArc);
    this.earth.remove(object.pulse, object.node, object.gather);
    object.texture.dispose();
    object.material.dispose();
    object.trail.geometry.dispose();
    object.trail.material.dispose();
    object.captureArc.geometry.dispose();
    object.captureArc.material.dispose();
    object.pulse.material.dispose();
    object.node.material.dispose();
    object.gather.geometry.dispose();
    object.gather.material.dispose();
    this.objects.delete(object.index);
  }

  update(frame: LyricOrbitFrame) {
    const discontinuity = Number.isFinite(this.lastTimeline) && (frame.time < this.lastTimeline - 0.25 || frame.time - this.lastTimeline > 1.25);
    if (discontinuity) [...this.objects.values()].forEach((object) => this.disposeObject(object));
    this.lastTimeline = frame.time;
    this.orbit.material.color.copy(frame.colour);
    this.orbit.material.opacity = 0.085 + frame.energy * 0.1 + frame.beat * 0.06;
    this.orbit.rotation.y += frame.delta * (0.018 + frame.energy * 0.025);

    const firstIndex = Math.max(0, frame.lyricIndex - MAX_HISTORY);
    const lastIndex = Math.min(frame.lyrics.length - 1, frame.lyricIndex + 3);
    let flying = [...this.objects.values()].filter((object) => object.stage === "Launching" || object.stage === "Turning" || object.stage === "OrbitApproaching" || object.stage === "OrbitCapturing").length;
    for (let index = firstIndex; index <= lastIndex; index += 1) {
      const line = frame.lyrics[index];
      if (!line?.text?.trim() || this.objects.has(index)) continue;
      const age = frame.time - (line.time - LAUNCH_LEAD);
      if (age < 0) continue;
      const needsFlight = frame.time < line.time;
      if (needsFlight && flying >= MAX_FLYING) continue;
      const object = this.createObject(index, line);
      if (!needsFlight) {
        object.stage = index === frame.lyricIndex ? "Highlighted" : "Orbiting";
        object.orbitAngle = Math.max(0, (frame.time - line.time) * ORBIT_SPEED);
        object.desiredAngle = object.orbitAngle;
      } else flying += 1;
    }

    this.layoutOrbit(frame);
    for (const object of [...this.objects.values()]) {
      if (object.index < frame.lyricIndex - MAX_HISTORY) {
        this.disposeObject(object);
        continue;
      }
      const age = frame.time - (object.line.time - LAUNCH_LEAD);
      const historyDistance = Math.max(0, frame.lyricIndex - object.index);
      const fade = historyDistance <= 3 ? 1 : clamp01(1 - (historyDistance - 3) / 3);
      if (frame.time >= object.line.time) {
        this.updateOrbit(object, frame, fade);
      } else if (age < FORM_DURATION) {
        this.updateSurface(object, clamp01(age / FORM_DURATION), frame.colour, frame.beat);
      } else if (age < FORM_DURATION + FLIGHT_DURATION) {
        this.updateFlight(object, clamp01((age - FORM_DURATION) / FLIGHT_DURATION), frame.colour, frame.energy);
      } else {
        this.updateCapture(object, clamp01((age - FORM_DURATION - FLIGHT_DURATION) / CAPTURE_DURATION), frame.colour);
      }
    }
  }

  dispose() {
    [...this.objects.values()].forEach((object) => this.disposeObject(object));
    this.scene.remove(this.orbit);
    this.orbit.geometry.dispose();
    this.orbit.material.dispose();
    this.planeGeometry.dispose();
    this.ringGeometry.dispose();
    this.nodeGeometry.dispose();
  }
}
