/**
 * Wallpaper Engine LightingV1 ABI helpers.
 *
 * `genericimage2` does not consume scene lights directly.  The builtin vertex
 * shader receives four positions, while its fragment shader consumes three
 * `vec4` values: RGB carries lights 0..2 and the W lanes together carry the
 * RGB value of light 3.  Keeping that unusual layout out of the Three.js
 * material makes it inspectable and prevents an accidental fifth-light or
 * directional-light approximation from silently changing a Puppet.
 *
 * The range-normalised radiance policy is derived from genericimage2's exact
 * `lightColor / distance^2` calculation: an authored point light with range
 * R and intensity I has its radiance encoded as color * I * R^2.  The policy
 * remains explicitly marked as a native-oracle candidate until the desktop
 * LightingV1 fixture records a matching Wallpaper Engine frame.
 */

export const LIGHTING_V1_MAX_POINT_LIGHTS = 4;

export type LightingV1Light = {
  id: string;
  kind: "point" | "directional";
  visible: boolean;
  color: readonly [number, number, number];
  intensity: number;
  worldPosition: readonly [number, number, number];
  radius?: number;
};

export type LightingV1PackedUniforms = {
  /** The point lights admitted in authored order; directional lights are not part of this ABI. */
  lightIds: string[];
  positions: [number, number, number][];
  /** g_LightsColorPremultiplied[3], including the fourth light in W lanes. */
  colorsPremultiplied: [number, number, number, number][];
  ambientColor: [number, number, number];
  /** Deliberately visible in reports until a native golden fixture approves it. */
  radiancePolicy: "range-squared-candidate";
  droppedDirectionalLightIds: string[];
  /** Optional per-surface estimate for acceptance reports. This does not feed
   * the shader and therefore cannot disguise an ABI mistake as a colour fix. */
  contributionsAtSurface?: LightingV1Contribution[];
};

export type LightingV1Contribution = {
  id: string;
  distance: number;
  radius: number;
  intensity: number;
  sourceRadiance: [number, number, number];
  /** Candidate RGB radiance reaching the mesh origin before BRDF/normal terms. */
  radianceAtSurface: [number, number, number];
};

export type LightingV1ComposerOptions = {
  /** World-space mesh origin used solely for an audit estimate. */
  surfaceWorldPosition?: readonly [number, number, number];
};

/**
 * A package declaring `genericimage2 + LIGHTING` is only a candidate for the
 * native PBR path. It is not proof that the renderer selected that permutation
 * for this Puppet draw: the material can be flattened, replaced, or compiled
 * to an unlit variant. The adapter needs both an explicit diagnostic request
 * and a shader-reflection witness from a native frame.
 */
export function mayExecuteLightingV1Candidate(requested: boolean, hasNativeShaderWitness: boolean) {
  return requested && hasNativeShaderWitness;
}

const finite = (value: number, fallback = 0) => Number.isFinite(value) ? value : fallback;

function sanitizedColor(color: readonly [number, number, number]): [number, number, number] {
  return [Math.max(0, finite(color[0])), Math.max(0, finite(color[1])), Math.max(0, finite(color[2]))];
}

/**
 * Select only direct point lights. `genericimage2.vert` has no directional
 * light uniform: treating a direction as a far-away point is not equivalent
 * and is therefore intentionally rejected here.
 */
export function lightingV1PointLights(lights: readonly LightingV1Light[]): LightingV1Light[] {
  return lights.filter((light) => light.kind === "point" && light.visible
    && Number.isFinite(light.intensity) && light.intensity > 0)
    .slice(0, LIGHTING_V1_MAX_POINT_LIGHTS);
}

function pointRadiance(light: LightingV1Light): [number, number, number] {
  const [red, green, blue] = sanitizedColor(light.color);
  const radius = Math.max(1, finite(light.radius ?? 1, 1));
  const scale = finite(light.intensity) * radius * radius;
  return [red * scale, green * scale, blue * scale];
}

/**
 * Reports the direct-light magnitude at one mesh origin using the *same*
 * candidate equation uploaded to genericimage2. It intentionally stops before
 * normal, roughness and metallic terms: the report must expose the uniform
 * composer itself rather than accidentally attribute a BRDF response to it.
 */
export function lightingV1ContributionsAtSurface(
  lights: readonly LightingV1Light[],
  surface: readonly [number, number, number],
): LightingV1Contribution[] {
  return lightingV1PointLights(lights).map((light) => {
    const sourceRadiance = pointRadiance(light);
    const dx = finite(light.worldPosition[0]) - finite(surface[0]);
    const dy = finite(light.worldPosition[1]) - finite(surface[1]);
    const dz = finite(light.worldPosition[2]) - finite(surface[2]);
    const distance = Math.max(Math.hypot(dx, dy, dz), 0.001);
    const inverseSquare = 1 / (distance * distance);
    return {
      id: light.id,
      distance,
      radius: Math.max(1, finite(light.radius ?? 1, 1)),
      intensity: finite(light.intensity),
      sourceRadiance,
      radianceAtSurface: sourceRadiance.map((channel) => channel * inverseSquare) as [number, number, number],
    };
  });
}

/** Pack the exact three-vec4 lane layout consumed by genericimage2.frag. */
export function packLightingV1Uniforms(
  lights: readonly LightingV1Light[],
  ambientColor: readonly [number, number, number],
  options: LightingV1ComposerOptions = {},
): LightingV1PackedUniforms {
  const pointLights = lightingV1PointLights(lights);
  const radiance = pointLights.map(pointRadiance);
  const component = (lightIndex: number, channel: number) => radiance[lightIndex]?.[channel] ?? 0;
  const positions: [number, number, number][] = Array.from({ length: LIGHTING_V1_MAX_POINT_LIGHTS }, (_, index) => {
    const position = pointLights[index]?.worldPosition;
    return position ? [finite(position[0]), finite(position[1]), finite(position[2])] : [0, 0, 1];
  });
  return {
    lightIds: pointLights.map((light) => light.id),
    positions,
    colorsPremultiplied: [
      [component(0, 0), component(0, 1), component(0, 2), component(3, 0)],
      [component(1, 0), component(1, 1), component(1, 2), component(3, 1)],
      [component(2, 0), component(2, 1), component(2, 2), component(3, 2)],
    ],
    ambientColor: sanitizedColor(ambientColor),
    radiancePolicy: "range-squared-candidate",
    droppedDirectionalLightIds: lights.filter((light) => light.kind === "directional" && light.visible && light.intensity > 0).map((light) => light.id),
    ...(options.surfaceWorldPosition ? { contributionsAtSurface: lightingV1ContributionsAtSurface(lights, options.surfaceWorldPosition) } : {}),
  };
}

/**
 * CPU witness for NanoMusic's WPE matrix upload contract. Matrices are
 * supplied in GLSL column-major lanes, the same layout used by
 * `mat3(c0, c1, c2)`. The upload adapter supplies WPE matrices so
 * `mul(vector, matrix)` lowers to `matrix * vector`; a non-symmetric witness
 * catches a silent transpose immediately.
 */
export function wpeMulVectorMat3(
  vector: readonly [number, number, number],
  columns: readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]],
): [number, number, number] {
  return [
    columns[0][0] * vector[0] + columns[1][0] * vector[1] + columns[2][0] * vector[2],
    columns[0][1] * vector[0] + columns[1][1] * vector[1] + columns[2][1] * vector[2],
    columns[0][2] * vector[0] + columns[1][2] * vector[1] + columns[2][2] * vector[2],
  ];
}
