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

test("Mac audio bars resolve literal buffer sizes and static numeric deltas", () => {
  const source = `let frequencyResolution=64; let sourceFrequency=38;
    let minimumValue=0; let maximumValue=1;
    let audioBuffer=engine.registerAudioBuffers(frequencyResolution);
    let smoothValue=0; const valueDelta=maximumValue-minimumValue;
    export function update(value) {
      smoothValue += (audioBuffer.average[sourceFrequency]-smoothValue)*engine.frametime*3;
      value.y=smoothValue*valueDelta-minimumValue; return value;
    }`;
  const compiled = compileBoundedScriptModule(source, { allowVectorInitializers: true });
  assert.ok(compiled.module, compiled.reason);
  const state = createBoundedModuleState(compiled.module!);
  const values = new Array(64).fill(0.5);
  const frame = { ...context([1, 1, 1]), audioBuffers: { "64": { average: values, left: values, right: values } } };
  const first = invokeBoundedScript(compiled.module!, "update", frame, state).value as number[];
  assert.deepEqual(first, [1, 0.025, 1]);
  const second = invokeBoundedScript(compiled.module!, "update", frame, state).value as number[];
  assert.ok(second[1] > first[1] && second[1] < 0.5);
  assert.equal(compileBoundedScriptModule(source).module, undefined);
  assert.equal(compileBoundedScriptModule(`let x=1/0;export function update(v){return v;}`, { allowVectorInitializers: true }).module, undefined);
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

test("commits shared state atomically and rolls it back on a VM fault", () => {
  const valid = compileBoundedScriptModule(`
    export function update(value) {
      shared.level = value;
      return shared.level;
    }
  `);
  assert.ok(valid.module, valid.reason);
  const shared: Record<string, unknown> = {};
  const state = createBoundedModuleState(valid.module!);
  assert.equal(invokeBoundedScript(valid.module!, "update", { ...context(3), shared }, state).value, 3);
  assert.equal(shared.level, 3);

  const failing = compileBoundedScriptModule(`
    export function update(value) {
      shared.level = 9;
      shared.level = shared.level.unsupportedMethod();
      return value;
    }
  `);
  assert.ok(failing.module, failing.reason);
  assert.throws(() => invokeBoundedScript(failing.module!, "update", { ...context(1), shared }, createBoundedModuleState(failing.module!)));
  assert.equal(shared.level, 3);
});

test("implements hasOwnProperty without exposing the object prototype", () => {
  const compiled = compileBoundedScriptModule(`
    export function applyUserProperties(changed) {
      if (changed.hasOwnProperty("present") && !changed.hasOwnProperty("missing")) return changed.present;
      return "invalid";
    }
  `);
  assert.ok(compiled.module, compiled.reason);
  const state = createBoundedModuleState(compiled.module!);
  const result = invokeBoundedScript(compiled.module!, "applyUserProperties", context(undefined, 0, { changed: { present: null } }), state);
  assert.equal(result.value, null);
  const prototypeProbe = compileBoundedScriptModule("export function update(value) { return value.hasOwnProperty('__proto__'); }");
  assert.ok(prototypeProbe.module, prototypeProbe.reason);
  assert.equal(invokeBoundedScript(prototypeProbe.module!, "update", context({ present: true }), createBoundedModuleState(prototypeProbe.module!)).value, false);
});

test("lowers 16/32/64-band audio registrations to stable read-only Host handles", () => {
  const compiled = compileBoundedScriptModule(`
    const audio = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_32);
    export function update(value) {
      if (audio === audio && audio.average === audio.average && audio.average.length === 32) return audio.average[7];
      return -1;
    }
  `);
  assert.ok(compiled.module, compiled.reason);
  assert.deepEqual(compiled.module!.hostCapabilities.audioBufferResolutions, [32]);
  const values = new Array(32).fill(0);
  values[7] = 0.625;
  const result = invokeBoundedScript(compiled.module!, "update", {
    ...context(0),
    audioBuffers: { "32": { average: values, left: values, right: values } },
  }, createBoundedModuleState(compiled.module!));
  assert.equal(result.value, 0.625);

  const invalid = compileBoundedScriptModule("const audio = engine.registerAudioBuffers(8); export function update() { return audio.average[0]; }");
  assert.match(invalid.reason ?? "", /module initializer/);
  assert.match(compileBoundedScriptModule(`
    const audio = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    export function update(value) { audio.average[0] = 1; return value; }
  `).reason ?? "", /assignment target/);
});

test("allows only bounded WEMath imports and executes numeric and vector mix intrinsics", () => {
  const compiled = compileBoundedScriptModule(`
    import * as MathAdapter from "WEMath";
    export function update(value) {
      return new Vec3(MathAdapter.mix(value, [4, 8, 12], 0.25));
    }
  `);
  assert.ok(compiled.module, compiled.reason);
  assert.deepEqual(compiled.module!.hostCapabilities.weMathBindings, ["MathAdapter"]);
  assert.deepEqual(invokeBoundedScript(compiled.module!, "update", context([0, 0, 0]), createBoundedModuleState(compiled.module!)).value, [1, 2, 3]);

  const unsupported = compileBoundedScriptModule(`import * as Other from "UnknownModule"; export function update(value) { return value; }`);
  assert.match(unsupported.reason ?? "", /module import UnknownModule is not available/);
});

test("queues only explicitly owned thisLayer mutations without changing the host snapshot", () => {
  const source = `
    export function cursorMove(event) {
      thisLayer.origin = event.worldPosition.add([10, -20, 3]);
    }
  `;
  assert.match(compileBoundedScriptModule(source).reason ?? "", /owned binding whitelist/);
  const compiled = compileBoundedScriptModule(source, { writableThisLayerMembers: ["origin"] });
  assert.ok(compiled.module, compiled.reason);
  assert.deepEqual(compiled.module!.hostCapabilities.writableThisLayerMembers, ["origin"]);
  const thisLayer = { origin: [100, 200, 0] };
  const result = invokeBoundedScript(compiled.module!, "cursorMove", {
    ...context(undefined, 0, { event: { worldPosition: [150, 160, 0] } }),
    thisLayer,
  }, createBoundedModuleState(compiled.module!));
  assert.equal(result.hostMutations.length, 1);
  assert.deepEqual({ ...result.hostMutations[0] }, { target: "thisLayer", property: "origin", value: [160, 140, 3] });
  assert.equal(result.trace.hostWrites, 1);
  assert.deepEqual(thisLayer.origin, [100, 200, 0]);

  const unrelated = compileBoundedScriptModule(
    "export function cursorMove(event) { thisLayer.visible = false; }",
    { writableThisLayerMembers: ["origin"] },
  );
  assert.match(unrelated.reason ?? "", /owned binding whitelist/);
});

test("allows only explicitly owned invocation-local scriptProperties writes", () => {
  const source = `
    export function update(value) {
      scriptProperties.weizhix = 42;
      return scriptProperties.weizhix;
    }
  `;
  assert.match(compileBoundedScriptModule(source).reason ?? "", /owned binding whitelist/);
  const compiled = compileBoundedScriptModule(source, { writableScriptProperties: ["weizhix"] });
  assert.ok(compiled.module, compiled.reason);
  const scriptProperties = { weizhix: 10 };
  const result = invokeBoundedScript(compiled.module!, "update", {
    ...context(0),
    scriptProperties,
  }, createBoundedModuleState(compiled.module!));
  assert.equal(result.value, 42);
  assert.equal(result.trace.hostWrites, 1);
  assert.deepEqual(scriptProperties, { weizhix: 10 });

  const unrelated = compileBoundedScriptModule(
    "export function update(value) { scriptProperties.other = 42; return value; }",
    { writableScriptProperties: ["weizhix"] },
  );
  assert.match(unrelated.reason ?? "", /owned binding whitelist/);
});

test("exposes bounded NanoMusic media aliases as read-only VM Host snapshots", () => {
  const compiled = compileBoundedScriptModule(`
    export function update(value) {
      if (engine.nanoMusic.title === engine.mediaPlaybackState.track) return engine.nanoMusic.progress;
      return -1;
    }
  `);
  assert.ok(compiled.module, compiled.reason);
  const media = { title: "Nano Track", track: "Nano Track", progress: 0.375 };
  const result = invokeBoundedScript(compiled.module!, "update", {
    ...context(0),
    media,
  }, createBoundedModuleState(compiled.module!));
  assert.equal(result.value, 0.375);
  assert.deepEqual(media, { title: "Nano Track", track: "Nano Track", progress: 0.375 });
  assert.match(
    compileBoundedScriptModule("export function update(value) { engine.nanoMusic.title = 'spoofed'; return value; }").reason ?? "",
    /assignment target/,
  );
});

test("queues Scene audio actions only for current named audio layer handles", () => {
  const source = `export function cursorClick(event) { return thisScene.getLayer("voice.mp3").toggleAudio(); }`;
  const restricted = compileBoundedScriptModule(source);
  assert.ok(restricted.module, restricted.reason);
  const thisScene = {
    __vmKind: "scene",
    sceneGeneration: 7,
    layerCount: 1,
    layersByName: {
      "voice.mp3": { __vmKind: "layer-handle", sceneGeneration: 7, nodeId: "audio-1", name: "voice.mp3", type: "audio", index: 0, visible: true, exists: true },
    },
    layersByIndex: [],
  };
  assert.throws(() => invokeBoundedScript(restricted.module!, "cursorClick", {
    ...context(undefined, 0, { event: { timeSeconds: 1 } }),
    thisScene,
  }, createBoundedModuleState(restricted.module!)), /capability whitelist/);

  const allowed = compileBoundedScriptModule(source, { allowSceneAudioActions: true });
  assert.ok(allowed.module, allowed.reason);
  assert.equal(allowed.module!.hostCapabilities.sceneAudioActions, true);
  const result = invokeBoundedScript(allowed.module!, "cursorClick", {
    ...context(undefined, 0, { event: { timeSeconds: 1 } }),
    thisScene,
  }, createBoundedModuleState(allowed.module!));
  assert.equal(result.trace.hostActions, 1);
  assert.equal(result.hostActions.length, 1);
  assert.deepEqual({ ...result.hostActions[0] }, { kind: "toggle-scene-audio", nodeId: "audio-1", layerName: "voice.mp3" });

  const nonAudioScene = {
    ...thisScene,
    layersByName: { "voice.mp3": { ...thisScene.layersByName["voice.mp3"], type: "image" } },
  };
  assert.throws(() => invokeBoundedScript(allowed.module!, "cursorClick", {
    ...context(undefined),
    thisScene: nonAudioScene,
  }, createBoundedModuleState(allowed.module!)), /requires a named audio layer/);
});

test("queues bounded cross-layer visibility writes only for static current layer handles", () => {
  const source = `export function update(value) {
    thisScene.getLayer("day").visible = false;
    thisScene.getLayer(2).visible = true;
    return value;
  }`;
  assert.match(compileBoundedScriptModule(source).reason ?? "", /assignment target/);
  const compiled = compileBoundedScriptModule(source, { allowSceneLayerVisibilityWrites: true });
  assert.ok(compiled.module, compiled.reason);
  const day = { __vmKind: "layer-handle", sceneGeneration: 9, nodeId: "day-id", name: "day", type: "image", index: 1, visible: true, exists: true };
  const night = { __vmKind: "layer-handle", sceneGeneration: 9, nodeId: "night-id", name: "night", type: "image", index: 2, visible: false, exists: true };
  const result = invokeBoundedScript(compiled.module!, "update", {
    ...context(true),
    thisScene: {
      __vmKind: "scene",
      sceneGeneration: 9,
      layerCount: 3,
      layersByName: { day, night },
      layersByIndex: [null, day, night],
    },
  }, createBoundedModuleState(compiled.module!));
  assert.deepEqual(result.hostMutations.map((mutation) => ({ ...mutation })), [
    { target: "sceneLayer", nodeId: "day-id", layerName: "day", property: "visible", value: false },
    { target: "sceneLayer", nodeId: "night-id", layerName: "night", property: "visible", value: true },
  ]);
  assert.match(
    compileBoundedScriptModule("export function update(value) { thisScene.getLayer(value).visible = true; return value; }", { allowSceneLayerVisibilityWrites: true }).reason ?? "",
    /assignment target/,
  );
});

test("Mac bounded vector module state can alias an earlier literal without invoking a host initializer", () => {
  const source = `const DURATION=1;let timer=DURATION;let colour=new Vec3(1,1,1);export function update(value){timer+=engine.frametime;return colour.multiply(timer);}`;
  const compiled = compileBoundedScriptModule(source, { allowVectorInitializers: true });
  assert.ok(compiled.module, compiled.reason);
  const result = invokeBoundedScript(compiled.module!, "update", context([1,1,1]), createBoundedModuleState(compiled.module!));
  assert.deepEqual(result.value, [1+1/60,1+1/60,1+1/60]);
  assert.equal(compileBoundedScriptModule(source).module, undefined);
  for (const initializer of ["later", "engine.runtime", "new Function('return 1')", "foo()", "new Vec3(NaN)"]) {
    assert.equal(compileBoundedScriptModule(`let timer=${initializer};let later=1;export function update(value){return timer;}`, { allowVectorInitializers: true }).module, undefined);
  }
});

test("local expressions snapshot parameters and handle visibility ranges across midnight", () => {
  const source = `
    function within(t, a, b) {
      if (a < b) { return t >= a && t < b; }
      else { return t >= a || t < b; }
    }
    export function update(value) {
      const start = 18;
      return within(engine.timeOfDay * 24, start, 6);
    }`;
  const result = compileBoundedScriptModule(source);
  assert.ok(result.module, result.reason);
  const module = result.module;
  for (const hour of [0, 5, 6, 12, 17, 18, 23]) {
    const input = { ...context(false), date: new Date(2026, 1, 1, hour) };
    assert.equal(invokeBoundedScript(module, "update", input, createBoundedModuleState(module)).value, hour < 6 || hour >= 18);
  }
  for (const invalid of ["within(t,a,b)", "start", "engine.timeOfDay", "t++"]) {
    assert.ok(!compileBoundedScriptModule(source.replace("t >= a && t < b", invalid)).module);
  }
});

test("WEMath smoothStep clamps the normalized interval before interpolating", () => {
  const compiled = compileBoundedScriptModule(`import * as Curve from "WEMath";
    export function update(value) { return Curve.smoothStep(0.25, 0.75, value); }`);
  assert.ok(compiled.module, compiled.reason);
  const module = compiled.module;
  for (const [x, y] of [[0, 0], [0.25, 0], [0.375, 0.15625], [0.5, 0.5], [0.625, 0.84375], [0.75, 1], [1, 1]]) {
    assert.equal(invokeBoundedScript(module, "update", context(x), createBoundedModuleState(module)).value, y);
  }
});
