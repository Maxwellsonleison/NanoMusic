import { Matrix4, PerspectiveCamera } from "three";

export type ParticlePerspectiveSettings = { fov: number; near: number; far: number; distance: number };

/** 2D scene particles have their own camera; image layers keep their
 * orthographic projection. The camera looks down -Z at the design plane.
 * Keep the scene depth range behind that plane even at narrow FOVs. */
export function particlePerspectiveViewProjection(
  design: readonly [number, number], settings: ParticlePerspectiveSettings,
  bounds: readonly [number, number, number, number] = [0, design[0], 0, design[1]],
) {
  const camera = new PerspectiveCamera(settings.fov, design[0] / design[1], settings.near, settings.distance + settings.far);
  camera.position.set(design[0] / 2, design[1] / 2, settings.distance);
  camera.updateMatrixWorld();
  const matrix = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  // Match the ordinary scene's cover crop and camera shake for legacy draws.
  // Graph draws use the full design; their final present pass owns that crop.
  const [left, right, bottom, top] = bounds;
  const crop = new Matrix4().set(
    design[0] / (right - left), 0, 0, (design[0] - left - right) / (right - left),
    0, design[1] / (top - bottom), 0, (design[1] - bottom - top) / (top - bottom),
    0, 0, 1, 0, 0, 0, 0, 1,
  );
  return crop.multiply(matrix);
}
