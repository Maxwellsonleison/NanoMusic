import assert from "node:assert/strict";
import test from "node:test";

import { parseSceneIr } from "../src/lib/scene/sceneIr.ts";
import { imageAnchorOffset } from "../src/lib/scene/sceneRuntime.ts";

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
