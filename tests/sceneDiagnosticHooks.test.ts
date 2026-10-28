import test from "node:test";
import assert from "node:assert/strict";
import {
  captureSceneDiagnosticHooks,
  SCENE_RUNTIME_DIAGNOSTIC_HOOKS,
} from "../src/lib/scene/sceneDiagnosticHooks.ts";
test("Scene teardown removes its own diagnostic closures, leaving unrelated hooks intact", () => {
  const target: Record<string, unknown> = { unrelated: () => 42 };
  for (const name of SCENE_RUNTIME_DIAGNOSTIC_HOOKS)
    target[name] = () => ({ disposedRuntime: true });
  const release = captureSceneDiagnosticHooks(target);
  assert.equal(Object.keys(target).length, SCENE_RUNTIME_DIAGNOSTIC_HOOKS.length + 1);
  release();
  release();
  assert.deepEqual(Object.keys(target), ["unrelated"]);
});
test("late old Scene cleanup cannot erase new Scene callbacks", () => {
  const first = () => 1,
    second = () => 2,
    target: Record<string, unknown> = { __nanomusicSceneTrace: first };
  const releaseFirst = captureSceneDiagnosticHooks(target);
  target.__nanomusicSceneTrace = second;
  const releaseSecond = captureSceneDiagnosticHooks(target);
  releaseFirst();
  assert.equal(target.__nanomusicSceneTrace, second);
  releaseSecond();
  assert.equal("__nanomusicSceneTrace" in target, false);
});
