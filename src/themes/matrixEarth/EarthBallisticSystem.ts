import * as THREE from "three";

const EARTH_RADIUS = 2.32;

const CONFIG = {
  minArcDistance: 0.48,
  maxArcDistance: 1.82,
  minArcHeight: 0.34,
  maxArcHeight: 1.08,
  minFlightDuration: 0.72,
  maxFlightDuration: 1.42,
  beatCooldown: 0.28,
  strongBeatCooldown: 0.18,
  maxActiveTrajectories: 6,
  weakBeatSpawnProbability: 0.24,
  trailLength: 0.27,
  impactDuration: 0.42,
} as const;

export type BallisticFrame = {
  delta: number;
  colour: THREE.Color;
  energy: number;
  bass: number;
  mid: number;
  treble: number;
  beat: number;
  playing: boolean;
};

type TrajectoryStage = "Preparing" | "Flying" | "Impacting" | "Fading";
type TrajectoryKind = "FrontToFront" | "FrontToBack" | "BackToFront" | "SideCrossing" | "BackToBack";
type VisibilityClass = "FrontVisible" | "FrontEdge" | "Silhouette" | "BackEdge" | "BackHidden";

type VisibilityCandidate = {
  worldNormal: THREE.Vector3;
  visibility: number;
  screenSide: number;
  region: VisibilityClass;
};

type Trajectory = {
  stage: TrajectoryStage;
  age: number;
  stageAge: number;
  strength: number;
  start: THREE.Vector3;
  end: THREE.Vector3;
  angle: number;
  height: number;
  duration: number;
  head: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  trail: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  launchPulse: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  impactPulse: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  startNode: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  endNode: THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  splash: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  splashDirections: THREE.Vector3[];
  kind: TrajectoryKind;
  visibleRatio: number;
};

const CANDIDATE_DIRECTIONS = Array.from({ length: 420 }, (_, index) => {
  const y = 1 - (index / 419) * 2;
  const radius = Math.sqrt(Math.max(0, 1 - y * y));
  const theta = Math.PI * (3 - Math.sqrt(5)) * index;
  return new THREE.Vector3(Math.cos(theta) * radius, y, Math.sin(theta) * radius);
});

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value));
}

function smoothFlight(value: number) {
  const t = clamp01(value);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function randomDirection(preferredSide: number) {
  const longitude = preferredSide * (0.28 + Math.random() * 0.86) + (Math.random() - 0.5) * 0.28;
  const latitude = (Math.random() - 0.5) * 1.18;
  return new THREE.Vector3(
    Math.sin(longitude) * Math.cos(latitude),
    Math.sin(latitude),
    Math.cos(longitude) * Math.cos(latitude),
  ).normalize();
}

function sphericalPoint(start: THREE.Vector3, end: THREE.Vector3, t: number, height: number, target = new THREE.Vector3()) {
  const dot = THREE.MathUtils.clamp(start.dot(end), -0.9999, 0.9999);
  const angle = Math.acos(dot);
  const denominator = Math.sin(angle);
  if (denominator < 0.0001) target.copy(start).lerp(end, t).normalize();
  else {
    target.copy(start).multiplyScalar(Math.sin((1 - t) * angle) / denominator)
      .addScaledVector(end, Math.sin(t * angle) / denominator)
      .normalize();
  }
  return target.multiplyScalar(EARTH_RADIUS + Math.sin(Math.PI * t) * height);
}

function tangentQuaternion(direction: THREE.Vector3) {
  return new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction);
}

export class EarthBallisticSystem {
  private readonly trajectories: Trajectory[] = [];
  private cooldown = 0;
  private previousBeat = 0;
  private bassAverage = 0;
  private midAverage = 0;
  private sequence = 0;
  private timeSinceVisibleTrajectory = 99;
  private consecutiveHiddenTrajectories = 0;

  constructor(
    private readonly earth: THREE.Group,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly particleTexture: THREE.Texture,
  ) {}

  private visibilityPools() {
    this.earth.updateWorldMatrix(true, false);
    this.camera.updateWorldMatrix(true, false);
    const earthCenter = this.earth.getWorldPosition(new THREE.Vector3());
    const cameraPosition = this.camera.getWorldPosition(new THREE.Vector3());
    const viewDirection = cameraPosition.sub(earthCenter).normalize();
    const cameraRight = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    const pools: Record<VisibilityClass, VisibilityCandidate[]> = {
      FrontVisible: [], FrontEdge: [], Silhouette: [], BackEdge: [], BackHidden: [],
    };
    for (const localDirection of CANDIDATE_DIRECTIONS) {
      const nodeWorldPosition = localDirection.clone().multiplyScalar(EARTH_RADIUS).applyMatrix4(this.earth.matrixWorld);
      const worldNormal = nodeWorldPosition.sub(earthCenter).normalize();
      const visibility = worldNormal.dot(viewDirection);
      const screenSide = worldNormal.dot(cameraRight);
      const region: VisibilityClass = visibility > 0.42 ? "FrontVisible"
        : visibility > 0.12 ? "FrontEdge"
          : visibility > -0.12 ? "Silhouette"
            : visibility > -0.42 ? "BackEdge" : "BackHidden";
      pools[region].push({ worldNormal, visibility, screenSide, region });
    }
    return pools;
  }

  private worldNormalToLocal(worldNormal: THREE.Vector3) {
    const inverseWorldRotation = this.earth.getWorldQuaternion(new THREE.Quaternion()).invert();
    return worldNormal.clone().applyQuaternion(inverseWorldRotation).normalize();
  }

  private estimateVisibleRatio(start: THREE.Vector3, end: THREE.Vector3, height: number) {
    this.earth.updateWorldMatrix(true, false);
    this.camera.updateWorldMatrix(true, false);
    const center = this.earth.getWorldPosition(new THREE.Vector3());
    const cameraPosition = this.camera.getWorldPosition(new THREE.Vector3());
    const worldScale = this.earth.getWorldScale(new THREE.Vector3());
    const occluder = new THREE.Sphere(center, EARTH_RADIUS * Math.max(worldScale.x, worldScale.y, worldScale.z) * 0.998);
    const viewProjection = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(viewProjection);
    let visible = 0;
    const samples = 15;
    for (let index = 0; index < samples; index += 1) {
      const localPoint = sphericalPoint(start, end, index / (samples - 1), height);
      const worldPoint = localPoint.clone().applyMatrix4(this.earth.matrixWorld);
      if (!frustum.containsPoint(worldPoint)) continue;
      const rayVector = worldPoint.clone().sub(cameraPosition);
      const pointDistance = rayVector.length();
      const intersection = new THREE.Ray(cameraPosition, rayVector.normalize()).intersectSphere(occluder, new THREE.Vector3());
      const occluded = Boolean(intersection && intersection.distanceTo(cameraPosition) < pointDistance - 0.075);
      if (!occluded) visible += 1;
    }
    return visible / samples;
  }

  private weightedKind(forceVisible: boolean): TrajectoryKind {
    if (forceVisible) return "FrontToFront";
    const roll = Math.random();
    if (roll < 0.45) return "FrontToFront";
    if (roll < 0.65) return "FrontToBack";
    if (roll < 0.85) return "BackToFront";
    if (roll < 0.95) return "SideCrossing";
    return "BackToBack";
  }

  private chooseFrom(candidates: VisibilityCandidate[]) {
    return candidates[Math.floor(Math.random() * candidates.length)];
  }

  private candidatesForKind(kind: TrajectoryKind, pools: Record<VisibilityClass, VisibilityCandidate[]>) {
    const front = [...pools.FrontVisible, ...pools.FrontEdge];
    const frontWide = [...front, ...pools.Silhouette];
    const back = [...pools.BackHidden, ...pools.BackEdge];
    if (kind === "FrontToFront") return { start: front, end: frontWide };
    if (kind === "FrontToBack") return { start: front, end: back };
    if (kind === "BackToFront") return { start: back, end: front };
    if (kind === "BackToBack") return { start: pools.BackHidden, end: back };
    const edge = [...pools.FrontEdge, ...pools.Silhouette, ...pools.BackEdge];
    const left = edge.filter((candidate) => candidate.screenSide < -0.28);
    const right = edge.filter((candidate) => candidate.screenSide > 0.28);
    return this.sequence % 2 === 0 ? { start: left, end: right } : { start: right, end: left };
  }

  private chooseEndpoints(strength: number) {
    const pools = this.visibilityPools();
    const activeVisible = this.trajectories.filter((trajectory) => trajectory.stage !== "Fading"
      && this.estimateVisibleRatio(trajectory.start, trajectory.end, trajectory.height) >= 0.3).length;
    const forceVisible = activeVisible === 0 || this.timeSinceVisibleTrajectory > 1.65 || this.consecutiveHiddenTrajectories >= 2;
    let kind = this.weightedKind(forceVisible);
    let best: { start: THREE.Vector3; end: THREE.Vector3; angle: number; height: number; duration: number; visibleRatio: number; kind: TrajectoryKind } | undefined;

    for (let attempt = 0; attempt < 28; attempt += 1) {
      if (attempt === 18 && (!best || best.visibleRatio < 0.3)) kind = "FrontToFront";
      const candidates = this.candidatesForKind(kind, pools);
      const startCandidate = this.chooseFrom(candidates.start);
      const endCandidate = this.chooseFrom(candidates.end);
      if (!startCandidate || !endCandidate) continue;
      const start = this.worldNormalToLocal(startCandidate.worldNormal);
      const end = this.worldNormalToLocal(endCandidate.worldNormal);
      const angle = start.angleTo(end);
      if (angle < CONFIG.minArcDistance || angle > CONFIG.maxArcDistance) continue;
      const distanceFactor = (angle - CONFIG.minArcDistance) / (CONFIG.maxArcDistance - CONFIG.minArcDistance);
      const height = THREE.MathUtils.lerp(CONFIG.minArcHeight, CONFIG.maxArcHeight, distanceFactor)
        * (0.9 + Math.random() * 0.2) * (1 + Math.min(strength, 1) * 0.15);
      const duration = THREE.MathUtils.lerp(CONFIG.minFlightDuration, CONFIG.maxFlightDuration, distanceFactor)
        * (1.04 - Math.min(strength, 1) * 0.12);
      const visibleRatio = this.estimateVisibleRatio(start, end, height);
      const selection = { start, end, angle, height, duration, visibleRatio, kind };
      if (!best || visibleRatio > best.visibleRatio) best = selection;
      const requiresVisibility = kind !== "BackToBack";
      if (!requiresVisibility || visibleRatio >= (kind === "FrontToFront" ? 0.46 : 0.24)) { best = selection; break; }
    }

    if (!best) {
      // Fibonacci candidates make this exceptionally rare. This fallback is
      // still transformed by the current world rotation before becoming local.
      const candidate = this.chooseFrom(pools.FrontVisible) ?? this.chooseFrom(pools.FrontEdge);
      const second = this.chooseFrom(pools.FrontEdge) ?? this.chooseFrom(pools.FrontVisible);
      const start = candidate ? this.worldNormalToLocal(candidate.worldNormal) : randomDirection(-1);
      const end = second ? this.worldNormalToLocal(second.worldNormal) : randomDirection(1);
      const angle = start.angleTo(end);
      const height = 0.58;
      best = { start, end, angle, height, duration: 0.98, visibleRatio: this.estimateVisibleRatio(start, end, height), kind: "FrontToFront" };
    }

    this.sequence += 1;
    if (best.visibleRatio >= 0.3) {
      this.timeSinceVisibleTrajectory = 0;
      this.consecutiveHiddenTrajectories = 0;
    } else this.consecutiveHiddenTrajectories += 1;
    return best;
  }

  private createTrajectory(strength: number, colour: THREE.Color) {
    const { start, end, angle, height, duration, kind, visibleRatio } = this.chooseEndpoints(strength);
    const startPoint = start.clone().multiplyScalar(EARTH_RADIUS * 1.012);
    const endPoint = end.clone().multiplyScalar(EARTH_RADIUS * 1.012);

    const headGeometry = new THREE.BufferGeometry();
    headGeometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0], 3));
    const headMaterial = new THREE.PointsMaterial({
      color: colour.clone().lerp(new THREE.Color(0xffffff), 0.72), size: 0.24 + strength * 0.06,
      map: this.particleTexture, transparent: true, opacity: 0, alphaTest: 0.01,
      blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false,
    });
    const head = new THREE.Points(headGeometry, headMaterial);
    head.position.copy(startPoint);
    head.renderOrder = 4;

    const trailMaterial = new THREE.LineBasicMaterial({
      color: colour.clone(), transparent: true, opacity: 0, vertexColors: true,
      blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false,
    });
    const trail = new THREE.Line(new THREE.BufferGeometry(), trailMaterial);
    trail.renderOrder = 3;

    const ringGeometry = new THREE.RingGeometry(0.045, 0.075, 42);
    const launchPulse = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({
      color: colour.clone(), transparent: true, opacity: 0, blending: THREE.AdditiveBlending,
      depthTest: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    launchPulse.position.copy(startPoint);
    launchPulse.quaternion.copy(tangentQuaternion(start));

    const impactPulse = new THREE.Mesh(ringGeometry.clone(), new THREE.MeshBasicMaterial({
      color: colour.clone().lerp(new THREE.Color(0xffffff), 0.35), transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    impactPulse.position.copy(endPoint);
    impactPulse.quaternion.copy(tangentQuaternion(end));

    const nodeGeometry = new THREE.CircleGeometry(0.052, 28);
    const makeNode = (direction: THREE.Vector3, point: THREE.Vector3) => {
      const node = new THREE.Mesh(nodeGeometry, new THREE.MeshBasicMaterial({
        color: colour.clone().lerp(new THREE.Color(0xffffff), 0.64), transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false, side: THREE.DoubleSide,
      }));
      node.position.copy(point).addScaledVector(direction, 0.018);
      node.quaternion.copy(tangentQuaternion(direction));
      return node;
    };
    const startNode = makeNode(start, startPoint);
    const endNode = makeNode(end, endPoint);

    const tangentA = new THREE.Vector3(0, 1, 0).cross(end).normalize();
    if (tangentA.lengthSq() < 0.01) tangentA.set(1, 0, 0);
    const tangentB = end.clone().cross(tangentA).normalize();
    const splashDirections = Array.from({ length: 12 }, (_, index) => {
      const a = index / 12 * Math.PI * 2;
      return tangentA.clone().multiplyScalar(Math.cos(a)).addScaledVector(tangentB, Math.sin(a)).addScaledVector(end, 0.2).normalize();
    });
    const splashGeometry = new THREE.BufferGeometry();
    splashGeometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(12 * 3), 3));
    const splash = new THREE.Points(splashGeometry, new THREE.PointsMaterial({
      color: colour.clone(), size: 0.085, map: this.particleTexture, transparent: true, opacity: 0,
      alphaTest: 0.01, blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false,
    }));

    this.earth.add(head, trail, launchPulse, impactPulse, startNode, endNode, splash);
    this.trajectories.push({
      stage: "Preparing", age: 0, stageAge: 0, strength, start, end, angle, height, duration,
      head, trail, launchPulse, impactPulse, startNode, endNode, splash, splashDirections, kind, visibleRatio,
    });
  }

  private setTrail(trajectory: Trajectory, progress: number, colour: THREE.Color, opacity: number) {
    const startT = Math.max(0, progress - CONFIG.trailLength);
    const count = Math.max(2, Math.ceil((progress - startT) * 96));
    const positions = new Float32Array(count * 3);
    const colours = new Float32Array(count * 3);
    for (let index = 0; index < count; index += 1) {
      const ratio = index / Math.max(1, count - 1);
      const t = THREE.MathUtils.lerp(startT, progress, ratio);
      const point = sphericalPoint(trajectory.start, trajectory.end, t, trajectory.height);
      positions.set([point.x, point.y, point.z], index * 3);
      const brightness = 0.08 + Math.pow(ratio, 1.8) * 0.92;
      colours.set([colour.r * brightness, colour.g * brightness, colour.b * brightness], index * 3);
    }
    trajectory.trail.geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    trajectory.trail.geometry.setAttribute("color", new THREE.BufferAttribute(colours, 3));
    trajectory.trail.material.opacity = opacity;
  }

  private updateTrajectory(trajectory: Trajectory, frame: BallisticFrame) {
    trajectory.age += frame.delta;
    trajectory.stageAge += frame.delta;
    const colour = frame.colour.clone().lerp(new THREE.Color(0xdde7ff), 0.12 + trajectory.strength * 0.18);
    trajectory.head.material.color.copy(colour).lerp(new THREE.Color(0xffffff), 0.58);
    trajectory.trail.material.color.copy(colour);
    trajectory.launchPulse.material.color.copy(colour);
    trajectory.impactPulse.material.color.copy(colour).lerp(new THREE.Color(0xffffff), 0.3);

    if (trajectory.stage === "Preparing") {
      const progress = clamp01(trajectory.stageAge / 0.2);
      trajectory.startNode.material.opacity = 0.35 + progress * 0.65;
      trajectory.startNode.scale.setScalar(1 + progress * (1.2 + trajectory.strength * 0.5));
      trajectory.launchPulse.material.opacity = Math.sin(progress * Math.PI) * 0.72;
      trajectory.launchPulse.scale.setScalar(0.35 + progress * 4.4);
      trajectory.head.material.opacity = progress * 0.7;
      trajectory.head.position.copy(trajectory.start).multiplyScalar(EARTH_RADIUS + progress * 0.045);
      if (progress >= 1) { trajectory.stage = "Flying"; trajectory.stageAge = 0; }
      return;
    }

    if (trajectory.stage === "Flying") {
      const linearProgress = clamp01(trajectory.stageAge / trajectory.duration);
      const progress = smoothFlight(linearProgress);
      trajectory.head.position.copy(sphericalPoint(trajectory.start, trajectory.end, progress, trajectory.height));
      trajectory.head.material.opacity = 0.9 + trajectory.strength * 0.1;
      trajectory.head.material.size = 0.2 + trajectory.strength * 0.08 + Math.sin(linearProgress * Math.PI) * 0.06;
      trajectory.startNode.material.opacity *= Math.exp(-frame.delta * 5.5);
      trajectory.launchPulse.material.opacity *= Math.exp(-frame.delta * 6.5);
      this.setTrail(trajectory, progress, colour, 0.48 + trajectory.strength * 0.34);
      if (linearProgress >= 1) { trajectory.stage = "Impacting"; trajectory.stageAge = 0; }
      return;
    }

    if (trajectory.stage === "Impacting") {
      const progress = clamp01(trajectory.stageAge / CONFIG.impactDuration);
      const endPoint = trajectory.end.clone().multiplyScalar(EARTH_RADIUS * 1.018);
      trajectory.head.position.copy(endPoint);
      trajectory.head.material.opacity = 1 - progress;
      trajectory.head.material.size = (0.3 + trajectory.strength * 0.09) * (1 - progress * 0.7);
      trajectory.endNode.material.opacity = (1 - progress) * (0.85 + trajectory.strength * 0.15);
      trajectory.endNode.scale.setScalar(1 + Math.sin(progress * Math.PI) * 1.8);
      trajectory.impactPulse.material.opacity = Math.sin(progress * Math.PI) * (0.62 + trajectory.strength * 0.2);
      trajectory.impactPulse.scale.setScalar(0.5 + progress * (5.2 + trajectory.strength * 1.1));
      const splashPositions = trajectory.splash.geometry.getAttribute("position") as THREE.BufferAttribute;
      trajectory.splashDirections.forEach((direction, index) => {
        const point = endPoint.clone().addScaledVector(direction, Math.sin(progress * Math.PI) * (0.12 + (index % 4) * 0.035));
        splashPositions.setXYZ(index, point.x, point.y, point.z);
      });
      splashPositions.needsUpdate = true;
      trajectory.splash.material.opacity = Math.sin(progress * Math.PI) * 0.55;
      trajectory.trail.material.opacity *= Math.exp(-frame.delta * 4.8);
      if (progress >= 1) { trajectory.stage = "Fading"; trajectory.stageAge = 0; }
      return;
    }

    const fade = 1 - clamp01(trajectory.stageAge / 0.24);
    trajectory.trail.material.opacity *= fade;
    trajectory.endNode.material.opacity *= fade;
    trajectory.impactPulse.material.opacity *= fade;
    trajectory.splash.material.opacity *= fade;
  }

  private disposeTrajectory(trajectory: Trajectory) {
    this.earth.remove(trajectory.head, trajectory.trail, trajectory.launchPulse, trajectory.impactPulse, trajectory.startNode, trajectory.endNode, trajectory.splash);
    trajectory.head.geometry.dispose();
    trajectory.head.material.dispose();
    trajectory.trail.geometry.dispose();
    trajectory.trail.material.dispose();
    trajectory.launchPulse.geometry.dispose();
    trajectory.launchPulse.material.dispose();
    trajectory.impactPulse.geometry.dispose();
    trajectory.impactPulse.material.dispose();
    trajectory.startNode.geometry.dispose();
    trajectory.startNode.material.dispose();
    trajectory.endNode.geometry.dispose();
    trajectory.endNode.material.dispose();
    trajectory.splash.geometry.dispose();
    trajectory.splash.material.dispose();
  }

  update(frame: BallisticFrame) {
    this.cooldown = Math.max(0, this.cooldown - frame.delta);
    this.timeSinceVisibleTrajectory += frame.delta;
    this.bassAverage += (frame.bass - this.bassAverage) * Math.min(1, frame.delta * 2.4);
    this.midAverage += (frame.mid - this.midAverage) * Math.min(1, frame.delta * 2.1);
    const beatRise = frame.beat > 0.2 && frame.beat > this.previousBeat + 0.055;
    const bassPeak = frame.bass > this.bassAverage * 1.17 + 0.035;
    const midPeak = frame.mid > this.midAverage * 1.2 + 0.05;
    const strong = frame.beat > 0.62 || frame.bass > 0.72;
    const canSpawn = frame.playing && this.cooldown <= 0 && this.trajectories.length < CONFIG.maxActiveTrajectories;
    if (canSpawn && (beatRise || bassPeak || (midPeak && Math.random() < CONFIG.weakBeatSpawnProbability))) {
      const strength = clamp01(Math.max(frame.beat, frame.bass * 0.82, frame.energy * 0.72));
      this.createTrajectory(strength, frame.colour);
      if (strong && this.trajectories.length < CONFIG.maxActiveTrajectories && Math.random() < 0.34) this.createTrajectory(strength * 0.88, frame.colour);
      this.cooldown = strong ? CONFIG.strongBeatCooldown : CONFIG.beatCooldown;
    }
    this.previousBeat = frame.beat;

    for (const trajectory of [...this.trajectories]) {
      this.updateTrajectory(trajectory, frame);
      if (trajectory.stage === "Fading" && trajectory.stageAge >= 0.24) {
        this.disposeTrajectory(trajectory);
        this.trajectories.splice(this.trajectories.indexOf(trajectory), 1);
      }
    }
  }

  dispose() {
    this.trajectories.forEach((trajectory) => this.disposeTrajectory(trajectory));
    this.trajectories.length = 0;
  }
}
