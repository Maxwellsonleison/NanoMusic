import assert from "node:assert/strict";
import test from "node:test";
import { Vector4 } from "three";
import { particlePerspectiveViewProjection } from "../src/lib/scene/sceneParticleProjection.ts";
import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";

const settings = { fov: 90, distance: 1000, near: 0.01, far: 10000 };
test("perspective depth changes projected position/size and clips behind the eye", () => {
  const matrix = particlePerspectiveViewProjection([2000, 2000], settings);
  const at = (z: number) => new Vector4(1100, 1000, z, 1).applyMatrix4(matrix);
  const flat = at(0), near = at(500), far = at(-1000);
  assert.ok(Math.abs(flat.x / flat.w - 0.1) < 1e-9);
  assert.ok(Math.abs(near.x / near.w - 0.2) < 1e-9);
  assert.ok(Math.abs(far.x / far.w - 0.05) < 1e-9);
  assert.ok(at(1100).w < 0);
});
test("cover crop maps the same perspective centre into the legacy viewport", () => {
  const matrix = particlePerspectiveViewProjection([4000, 2000], settings, [1000, 3000, 0, 2000]);
  const point = new Vector4(2100, 1000, 0, 1).applyMatrix4(matrix);
  assert.ok(Math.abs(point.x / point.w - 0.1) < 1e-9);
});
test("scene perspective override and clipping settings survive IR parsing", () => {
  const ir = parseSceneIr({ general: { orthogonalprojection: { width: 4000, height: 2000 }, fov: 50,
    perspectiveoverridefov: 30, nearz: 0.1, farz: 5000 }, objects: [] });
  assert.deepEqual(ir.particlePerspective, { fov: 30, distance: 1000 / Math.tan(Math.PI / 12), near: 0.1, far: 5000 });
});

test("90-unit sprite widths follow the native 720p perspective probes", () => {
  for (const [fov, widths] of [[30, [45, 53, 40, 33]], [95, [45, 114, 28, 17]]] as const) {
    const ir = parseSceneIr({ general: { orthogonalprojection: { width: 1280, height: 720 }, fov }, objects: [] });
    const matrix = particlePerspectiveViewProjection(ir.designSize, ir.particlePerspective!);
    [0, 200, -200, -500].forEach((z, i) => {
      const edge = new Vector4(640 + 45, 360, z, 1).applyMatrix4(matrix);
      assert.ok(Math.abs(edge.x / edge.w * 640 - widths[i]) <= 1);
    });
  }
});
