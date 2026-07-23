import assert from "node:assert/strict";
import test from "node:test";

import type { SceneScriptCoverageReport, SceneScriptRuntimeHealthReport } from "../src/lib/scene/sceneScriptCore.ts";
import { assessSceneScriptRcBaseline, createSceneScriptInspectorSnapshot } from "../src/lib/scene/sceneScriptInspectorModel.ts";

function coverage(overrides: Partial<SceneScriptCoverageReport> = {}): SceneScriptCoverageReport {
  return {
    schemaVersion: 1,
    inventoryBindings: 3,
    registeredBindings: 3,
    mappedBindings: 3,
    opcodeVmBindings: 3,
    profileFastPathBindings: 0,
    genericAstBindings: 2,
    profileFastCompilerBindings: 1,
    legacyRuntimeBindings: 0,
    translatedStaticFallback: 0,
    deferredBindings: 0,
    rejectedBindings: 0,
    unreachedBindings: 0,
    affectedNodes: 2,
    wallpaperStandardMapped: 2,
    nanoMusicExtensionMapped: 1,
    deferredReasons: {},
    ...overrides,
  };
}

function health(overrides: Partial<SceneScriptRuntimeHealthReport> = {}): SceneScriptRuntimeHealthReport {
  return {
    schemaVersion: 1,
    status: "healthy",
    activeBindings: 3,
    disabledBindings: 0,
    isolatedHandlers: 0,
    faultedBindings: 0,
    totalFaultEvents: 0,
    budgets: {
      activeBindings: { used: 3, limit: 128 },
      opcodeCount: { used: 90, limit: 12_288 },
      moduleStateKeys: { used: 4, limit: 192 },
      sharedStateKeys: { used: 1, limit: 64 },
      sceneQueryLayers: { used: 2, limit: 64 },
    },
    capabilities: { audioHostBindings: 1, sceneAudioActionBindings: 0, writableLayerBindings: 1 },
    recentFaults: [],
    ...overrides,
  };
}

test("passes the reusable SceneScript v1 RC baseline for an all-Opcode healthy sample", () => {
  assert.deepEqual(assessSceneScriptRcBaseline(coverage(), health()), {
    schemaVersion: 1,
    status: "pass",
    issues: [],
  });
});

test("marks deferred compatibility as attention without pretending support", () => {
  const result = assessSceneScriptRcBaseline(
    coverage({ deferredBindings: 2, unreachedBindings: 1, deferredReasons: { "module resolver required": 1, "not reached by the bounded runtime": 1 } }),
    health(),
  );
  assert.equal(result.status, "attention");
  assert.deepEqual(result.issues.map((issue) => issue.code), ["DeferredBindings"]);
});

test("blocks an RC baseline with Legacy execution or isolated handlers", () => {
  const result = assessSceneScriptRcBaseline(
    coverage({ opcodeVmBindings: 2, legacyRuntimeBindings: 1 }),
    health({ status: "isolated", disabledBindings: 1, isolatedHandlers: 1, totalFaultEvents: 3 }),
  );
  assert.equal(result.status, "blocked");
  assert.deepEqual(result.issues.map((issue) => issue.code), ["LegacyRuntimePresent", "RuntimeIsolation"]);
});

test("creates a deterministic, source-addressable snapshot for fixture comparisons", () => {
  const snapshot = createSceneScriptInspectorSnapshot("doc/3761159935", coverage(), health(), new Date("2026-07-23T12:00:00.000Z"));
  assert.equal(snapshot.source, "doc/3761159935");
  assert.equal(snapshot.capturedAt, "2026-07-23T12:00:00.000Z");
  assert.equal(snapshot.rcBaseline.status, "pass");
  assert.equal(JSON.parse(JSON.stringify(snapshot)).coverage.opcodeVmBindings, 3);
});
