import assert from "node:assert/strict";
import test from "node:test";

import { ALL_EXTERNAL_VISUAL_KINDS, normalizeExternalVisualKinds } from "../src/lib/visualLibrary.ts";

test("visual resource filters default to every supported kind", () => {
  assert.deepEqual(normalizeExternalVisualKinds(undefined), [...ALL_EXTERNAL_VISUAL_KINDS]);
});

test("visual resource filters reject unknown values and preserve canonical order", () => {
  assert.deepEqual(normalizeExternalVisualKinds(["web", "invalid", "video", "web"]), ["video", "web"]);
  assert.deepEqual(normalizeExternalVisualKinds([]), []);
});
