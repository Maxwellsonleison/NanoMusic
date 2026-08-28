import assert from "node:assert/strict";
import test from "node:test";

import { canReadProducedResourceAtPassOrder } from "../src/lib/scene/sceneGraphBackend.ts";

test("identity fallback never resolves a resource from the current or a future producer", () => {
  assert.equal(canReadProducedResourceAtPassOrder(3, 4), true);
  assert.equal(canReadProducedResourceAtPassOrder(4, 4), false);
  assert.equal(canReadProducedResourceAtPassOrder(5, 4), false);
  assert.equal(canReadProducedResourceAtPassOrder(undefined, 4), true);
});
