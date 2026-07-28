import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";

import { computeQuadToSquareHomography, wallpaperPerspectivePointsToThreeUv } from "../src/lib/scene/sceneRuntime.ts";

test("Perspective homography maps every authored quad corner back to the unit square", () => {
  const points: [[number, number], [number, number], [number, number], [number, number]] = [
    [-0.58616, -0.37559],
    [1.52724, -0.32231],
    [1.01444, 0.89343],
    [-0.00953, 1.04603],
  ];
  const inverse = computeQuadToSquareHomography(points);
  const expected = [[0, 0], [1, 0], [1, 1], [0, 1]];
  points.forEach(([x, y], index) => {
    const mapped = new THREE.Vector3(x, y, 1).applyMatrix3(inverse);
    assert.ok(Math.abs(mapped.x / mapped.z - expected[index][0]) < 1e-6);
    assert.ok(Math.abs(mapped.y / mapped.z - expected[index][1]) < 1e-6);
  });
});

test("Perspective homography rejects a degenerate authored quad", () => {
  assert.throws(() => computeQuadToSquareHomography([[0, 0], [1, 0], [2, 0], [3, 0]]), /degenerate|singular/i);
});

test("Perspective control points cross the WPE top-left to Three bottom-left UV boundary once", () => {
  assert.deepEqual(
    wallpaperPerspectivePointsToThreeUv([[0, 0], [1, 0], [1, 1], [0, 1]]),
    [[0, 1], [1, 1], [1, 0], [0, 0]],
  );
  const converted = wallpaperPerspectivePointsToThreeUv([[-0.58616, -0.37559], [1.52724, -0.32231], [1.01444, 0.89343], [-0.00953, 1.04603]]);
  const expected = [[-0.58616, 1.37559], [1.52724, 1.32231], [1.01444, 0.10657], [-0.00953, -0.04603]];
  converted.forEach((point, index) => point.forEach((value, axis) => assert.ok(Math.abs(value - expected[index][axis]) < 1e-12)));
});
