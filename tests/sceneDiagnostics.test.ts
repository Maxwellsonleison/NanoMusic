import assert from "node:assert/strict";
import test from "node:test";

import { sceneDiagnosticsEnabled } from "../src/lib/scene/sceneDiagnostics.ts";

test("Scene diagnostic UI is disabled for ordinary production builds", () => {
  assert.equal(sceneDiagnosticsEnabled({ DEV: false }), false);
  assert.equal(sceneDiagnosticsEnabled({ DEV: false, VITE_NANOMUSIC_SCENE_DIAGNOSTICS: "true" }), false);
});

test("Scene diagnostic UI is available in development and explicit support builds", () => {
  assert.equal(sceneDiagnosticsEnabled({ DEV: true }), true);
  assert.equal(sceneDiagnosticsEnabled({ DEV: false, VITE_NANOMUSIC_SCENE_DIAGNOSTICS: "1" }), true);
});
