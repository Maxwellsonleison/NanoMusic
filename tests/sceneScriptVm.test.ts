import assert from "node:assert/strict";
import test from "node:test";

import { compileBoundedScriptModule, createBoundedModuleState, invokeBoundedScript } from "../src/lib/scene/sceneScriptVm.ts";

const context = (value: unknown, runtimeSeconds = 0, argumentsValue?: Record<string, unknown>) => ({
  value,
  runtimeSeconds,
  frameTimeSeconds: 1 / 60,
  date: new Date(2026, 6, 23, 12, 0, 0),
  scriptProperties: { step: 2 },
  arguments: argumentsValue,
});

test("lowers if/else and persistent module state to bounded opcodes", () => {
  const compiled = compileBoundedScriptModule(`
    let state = "idle";
    export function update(value) {
      if (engine.runtime > 1 && state === "idle") state = "active";
      if (state === "active") value.x += scriptProperties.step;
      else value.x -= 1;
      return value;
    }
  `);
  assert.ok(compiled.module, compiled.reason);
  const module = compiled.module!;
  const state = createBoundedModuleState(module);
  const first = invokeBoundedScript(module, "update", context([10, 0, 0], 0), state);
  assert.deepEqual(first.value, [9, 0, 0]);
  assert.equal(state.state, "idle");
  const second = invokeBoundedScript(module, "update", context(first.value, 2), state);
  assert.deepEqual(second.value, [11, 0, 0]);
  assert.equal(state.state, "active");
  assert.ok(second.trace.operations > 0);
  assert.ok(second.trace.transitions > 0);
  assert.equal(second.trace.stateWrites, 1);
});

test("shares module state between a media event and update", () => {
  const compiled = compileBoundedScriptModule(`
    let mediaTitle = "";
    export function mediaPropertiesChanged(event) {
      if (event.title) mediaTitle = event.title;
    }
    export function update(value) {
      if (mediaTitle) return mediaTitle;
      return value;
    }
  `);
  assert.ok(compiled.module, compiled.reason);
  const module = compiled.module!;
  const state = createBoundedModuleState(module);
  const eventResult = invokeBoundedScript(module, "mediaPropertiesChanged", context(undefined, 0, { event: { title: "NanoMusic Track" } }), state);
  assert.equal(eventResult.trace.stateWrites, 1);
  assert.equal(invokeBoundedScript(module, "update", context("fallback"), state).value, "NanoMusic Track");
});

test("rejects loops, host writes, and prototype access during lowering", () => {
  assert.match(compileBoundedScriptModule("export function update(value) { while (true) value.x += 1; }").reason ?? "", /WhileStatement/);
  assert.match(compileBoundedScriptModule("export function update(value) { engine.runtime = 3; }").reason ?? "", /assignment target|read-only/);
  assert.match(compileBoundedScriptModule("export function update(value) { return value.constructor; }").reason ?? "", /forbidden/);
});

test("reads vector components and pure vector methods from bounded host handles", () => {
  const compiled = compileBoundedScriptModule(`
    export function update(value) {
      if (input.cursorWorldPosition.x > 0) return thisLayer.scale.multiply(2);
      return value;
    }
  `);
  assert.ok(compiled.module, compiled.reason);
  const state = createBoundedModuleState(compiled.module!);
  const result = invokeBoundedScript(compiled.module!, "update", {
    ...context([1, 1, 1]),
    thisLayer: { scale: [2, 3, 4] },
    input: { cursorWorldPosition: [10, 20, 0] },
  }, state);
  assert.deepEqual(result.value, [4, 6, 8]);
});
