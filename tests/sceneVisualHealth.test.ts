import assert from "node:assert/strict";
import test from "node:test";

import { analyzeSceneVisualHealth, classifySceneCompatibility, unresolvedCompatibilityDiagnostics } from "../src/lib/scene/acceptanceCapture.ts";

function frame(width: number, height: number, pixel: (index: number) => [number, number, number, number]) {
  const pixels = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) pixels.set(pixel(index), index * 4);
  return { width, height, pixels };
}

test("visual health rejects a completely black presented frame", () => {
  const health = analyzeSceneVisualHealth(frame(100, 100, () => [0, 0, 0, 255]));
  assert.equal(health.pass, false);
  assert.equal(health.classification, "empty-black");
  assert.equal(health.nearBlackCoverage, 1);
});

test("visual health rejects a tiny isolated decoration as near-empty", () => {
  const health = analyzeSceneVisualHealth(frame(100, 100, (index) => index < 20 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  assert.equal(health.pass, false);
  assert.equal(health.classification, "near-empty");
  assert.equal(health.activeColorCoverage, 0.002);
});

test("visual health accepts a deliberately dark but materially populated frame", () => {
  const health = analyzeSceneVisualHealth(frame(100, 100, (index) => index < 1000 ? [20, 12, 8, 255] : [0, 0, 0, 255]));
  assert.equal(health.pass, true);
  assert.equal(health.classification, "healthy");
  assert.ok(health.meanLuminance > 1);
});

test("visual health rejects a nearly uniform non-black framebuffer", () => {
  const health = analyzeSceneVisualHealth(frame(100, 100, (index) => index < 5 ? [255, 255, 255, 255] : [0, 180, 185, 255]));
  assert.equal(health.pass, false);
  assert.equal(health.classification, "flat-color");
});

test("visual health rejects a missing framebuffer sample", () => {
  const health = analyzeSceneVisualHealth(undefined);
  assert.equal(health.pass, false);
  assert.equal(health.classification, "empty-transparent");
});

test("compatibility summary distinguishes clean, degraded, and unsupported captures", () => {
  const healthy: { pass: boolean; classifications: Array<"healthy"> } = { pass: true, classifications: ["healthy"] };
  assert.deepEqual(classifySceneCompatibility({ backendAccepted: true, visual: healthy }), {
    status: "pass",
    reasons: [],
  });
  assert.deepEqual(classifySceneCompatibility({
    backendAccepted: true,
    visual: healthy,
    effectFailureCount: 2,
    unresolvedDiagnosticCount: 3,
    criticalCoverage: 0.97,
  }), {
    status: "bounded-degradation",
    reasons: ["effect-failures:2", "unresolved-diagnostics:3", "critical-coverage:0.97"],
  });
  assert.deepEqual(classifySceneCompatibility({
    backendAccepted: true,
    visual: { pass: false, classifications: ["flat-color"] },
    unsupportedPassCount: 3,
  }), {
    status: "unsupported",
    reasons: ["visual-health:flat-color", "unsupported-passes:3"],
  });
});

test("known fallback and isolation diagnostics require Native verification", () => {
  assert.deepEqual(unresolvedCompatibilityDiagnostics([
    { code: "BuiltinEffectMapped", severity: "warning" },
    { code: "LayerAnimationPipelineFailed", severity: "warning", nodeId: "22" },
    { code: "RenderGraphOptionalEffectIsolated", severity: "warning", nodeId: "16" },
    { code: "ParticleTextureChannelFallback", severity: "warning" },
    { code: "SceneScriptRuntimeDegraded", severity: "warning" },
  ]).map((diagnostic) => diagnostic.code), [
    "LayerAnimationPipelineFailed",
    "RenderGraphOptionalEffectIsolated",
    "SceneScriptRuntimeDegraded",
  ]);
});

test("a visible particle overlay cannot pass when the required primary layer is unavailable", () => {
  assert.deepEqual(classifySceneCompatibility({
    backendAccepted: true,
    primaryLayerUnavailable: true,
    visual: { pass: true, classifications: ["healthy"] },
  }), { status: "unsupported", reasons: ["primary-layer-unavailable"] });
});

test("missing resources and approximated operators remain compatibility debt", () => {
  assert.deepEqual(unresolvedCompatibilityDiagnostics([
    { code: "ParticleTextureArtifactMissing", severity: "warning" },
    { code: "ParticleOperatorApproximated", severity: "warning" },
    { code: "SceneScriptDeferred", severity: "warning" },
    { code: "MaterialRejected", severity: "warning" },
    { code: "OptionalAssetMissing", severity: "info" },
    { code: "ParticleTextureChannelFallback", severity: "warning" },
  ]).map(({ code }) => code), [
    "ParticleTextureArtifactMissing", "ParticleOperatorApproximated", "SceneScriptDeferred", "MaterialRejected",
  ]);
});
