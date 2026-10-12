import assert from "node:assert/strict";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import * as THREE from "three";
import { imageAnchorOffset, imageAnchorPlacement } from "../src/lib/scene/sceneRuntime.ts";

test("preserves image-bound alignment and maps its anchor into centered mesh space", () => {
  const ir = parseSceneIr({
    objects: [{ id: 1, image: "models/layer.json", origin: "0 1080 0", size: "200 100", alignment: "topleft" }],
  }, {
    dependencies: {
      nodes: [{ id: "1", materials: ["materials/layer.json"], compatibility: "fully-supported" }],
      materials: [{
        path: "materials/layer.json",
        blendMode: "normal",
        textures: [{ path: "materials/layer.tex", slot: "pass0[0]" }],
        shaders: [],
        referencedByNodes: ["1"],
      }],
    },
  } as never);
  const node = ir.nodes[0];
  assert.equal(node?.kind, "image");
  if (!node || node.kind !== "image") return;
  assert.equal(node.alignment, "topleft");
  assert.deepEqual(imageAnchorOffset(node, node.size), [100, -50]);
  assert.deepEqual(imageAnchorOffset({ alignment: "bottomleft" }, [200, 100]), [100, 50]);
  assert.deepEqual(imageAnchorOffset({ alignment: "right" }, [200, 100]), [-100, 0]);
  assert.deepEqual(imageAnchorOffset({
    rasterText: { horizontalAlign: "left", verticalAlign: "center", anchor: "none" },
  } as never, [293, 165]), [146.5, 0]);
  assert.deepEqual(imageAnchorOffset({
    rasterText: { horizontalAlign: "right", verticalAlign: "top", anchor: "none" },
  } as never, [200, 100]), [-100, -50]);
});


test("Mac text anchors stay fixed under scaling and rotation and preserve the authored parent pivot", () => {
  const node = { rasterText: { horizontalAlign:"left", verticalAlign:"top", anchor:"none" } } as never;
  const placement = imageAnchorPlacement(node,[200,100],true);
  const root = new THREE.Object3D(); root.position.set(1360,1360,0); root.scale.setScalar(.435); root.rotation.z=Math.PI/2;
  const mesh = new THREE.Object3D(); mesh.position.set(...placement.meshOffset,0); root.add(mesh); root.updateMatrixWorld(true);
  const topLeft = new THREE.Vector3(-100,50,0).applyMatrix4(mesh.matrixWorld);
  assert.ok(topLeft.distanceTo(new THREE.Vector3(1360,1360,0)) < 1e-9);
  assert.deepEqual(placement.rootOffset,[0,0]);
  assert.deepEqual(imageAnchorPlacement(node,[200,100]), {rootOffset:[100,-50],meshOffset:[0,0]},"Windows retains the existing root placement");
});
