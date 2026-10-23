import test from "node:test";
import assert from "node:assert/strict";
import { canStartSceneRuntime, resolveScenePresentation } from "../src/lib/scene/scenePresentation.ts";

test("an inventory preview label does not block a decoded scene, while preparation failure does", () => {
  for (const level of ["full", "partial", "preview-only"] as const)
    assert.equal(canStartSceneRuntime({ scene: {}, compatibility: { level, supportedFeatures: [], unsupportedFeatures: [], warnings: [] } }), true);
  assert.equal(canStartSceneRuntime(undefined), false);
  assert.equal(canStartSceneRuntime({ scene: {}, compatibility: { level: "failed", supportedFeatures: [], unsupportedFeatures: [], warnings: [] } }), false);
});
test("playback and acceptance share primary coverage and explicit fallback reasons", () => {
  const result = { renderedNodes: 3, renderedParticleNodes: 2, hasPrimaryLayer: true, overlayOnly: false, diagnostics: [] };
  assert.deepEqual(resolveScenePresentation(result), { kind: "scene", nodes: 3 });
  assert.equal(resolveScenePresentation({ ...result, renderedNodes: 0 }).kind, "preview");
  assert.deepEqual(resolveScenePresentation({ ...result, hasPrimaryLayer: false, overlayOnly: true }), { kind: "overlay", nodes: 2 });
  assert.deepEqual(resolveScenePresentation({ ...result, hasPrimaryLayer: false, diagnostics: [{ code: "PrimaryTextureLoadFailed", severity: "warning", message: "Missing base" }] }), { kind: "preview", reason: "Missing base" });
  assert.equal(resolveScenePresentation({ ...result, hasPrimaryLayer: false }).kind, "preview");
});
