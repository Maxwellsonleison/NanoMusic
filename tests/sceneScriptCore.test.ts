import assert from "node:assert/strict";
import test from "node:test";

import { evaluateProperty } from "../src/lib/scene/sceneIr.ts";
import type { RuntimeProperty } from "../src/lib/scene/sceneIr.ts";
import { buildSceneScriptCoverageReport, compileSceneScriptCore, SceneScriptCoreRuntime } from "../src/lib/scene/sceneScriptCore.ts";
import { scanSceneScriptInventory } from "../src/lib/scene/sceneScriptInventory.ts";
import type { SceneAudioFrame } from "../src/lib/scene/sceneAudioBridge.ts";

const AUDIO_RESPONSE_SOURCE = `
  const audioBuffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
  let smoothValue = 0;
  let initialValue;
  export function update() {
    const valueDelta = scriptProperties.maxvalue - scriptProperties.minvalue;
    const audioDelta = audioBuffer.average[scriptProperties.frequency] - smoothValue;
    smoothValue += audioDelta * Math.min(1.0, engine.frametime * scriptProperties.smoothing);
    smoothValue = Math.min(1.0, smoothValue);
    return initialValue * (smoothValue * valueDelta + scriptProperties.minvalue);
  }
  export function init(value) {
    initialValue = (typeof value === 'number') ? value : value.x;
  }
`;

function audioFrame(value: number): SceneAudioFrame {
  return {
    left: new Float32Array(64).fill(value),
    right: new Float32Array(64).fill(value),
    bass: value,
    lowMid: value,
    mid: value,
    highMid: value,
    treble: value,
    energy: value,
    beat: 0,
  };
}

function runtimeFor<T>(nodeId: string, path: string, property: RuntimeProperty<T>, userPropertyValues: Readonly<Record<string, unknown>> = {}) {
  const scene = { objects: [{ id: nodeId, [path]: property.kind === "script" ? {
    value: property.defaultValue,
    script: property.scriptRef,
    scriptproperties: property.scriptProperties,
  } : {} }] };
  const runtime = new SceneScriptCoreRuntime();
  runtime.reset(scanSceneScriptInventory(scene), userPropertyValues);
  return runtime;
}

test("canvas-relative text groups retain linked offsets without spending a VM slot per font", () => {
  const script = `export function update(value) {
    value.x = scriptProperties.x * engine.canvasSize.x;
    value.y = scriptProperties.y * engine.canvasSize.y;
    return value;
  }`;
  const runtime = new SceneScriptCoreRuntime();
  const property: RuntimeProperty<number[]> = {
    kind: "script", defaultValue: [10, 20, 3], scriptRef: script,
    scriptProperties: { x: 0.5, y: 0.5 }, scriptPropertyLinks: { x: "offsetX", y: "offsetY" },
  };
  runtime.reset(scanSceneScriptInventory({ objects: [{ id: "clock", origin: { script, value: "10 20 3" } }] }), {}, [3840, 2160]);
  assert.equal(runtime.register("clock", ["origin"], property)?.status, "translated");
  assert.deepEqual(evaluateProperty(property, 0), [1920, 1080, 3]);
  assert.deepEqual(evaluateProperty(property, 1, { offsetX: -0.25, offsetY: 0.75 }), [-960, 1620, 3]);
});

test("shared hover presets fall back to the resting slider position of the clock group", () => {
  const script = `export function update(value) {
    const canvasWidth = engine.canvasSize.x;
    const canvasHeight = engine.canvasSize.y;
    shared.animationParams.baseX = scriptProperties.baseX * canvasWidth;
    shared.animationParams.baseY = scriptProperties.baseY * canvasHeight;
    const { baseX, baseY, moveDistance } = shared.animationParams;
    value.x = baseX;
    const targetY = baseY + (shared.mouse ? moveDistance : 0);
    value.y = targetY;
    return value;
  }`;
  const runtime = new SceneScriptCoreRuntime();
  const property: RuntimeProperty<number[]> = {
    kind: "script", defaultValue: [10, 20, 0], scriptRef: script,
    scriptProperties: { baseX: 0.5, baseY: 0.8 }, scriptPropertyLinks: { baseX: "left", baseY: "bottom" },
  };
  runtime.reset(scanSceneScriptInventory({ objects: [{ id: "group", origin: { script, value: "10 20 0" } }] }), {}, [3840, 2160]);
  assert.equal(runtime.register("group", ["origin"], property)?.status, "translated");
  assert.deepEqual(evaluateProperty(property, 0, { left: 0.25, bottom: 0.75 }), [960, 1620, 0]);
});

test("the bounded VM also exposes the design canvas to calculated origins", () => {
  const script = `export function update(value) {
    value.x = engine.canvasSize.x * 0.5 + 24;
    value.y = engine.canvasSize.y * 0.25;
    return value;
  }`;
  const runtime = new SceneScriptCoreRuntime();
  const property: RuntimeProperty<number[]> = { kind: "script", defaultValue: [0, 0, 7], scriptRef: script };
  runtime.reset(scanSceneScriptInventory({ objects: [{ id: "label", origin: { script, value: "0 0 7" } }] }), {}, [1920, 1080]);
  assert.equal(runtime.register("label", ["origin"], property)?.status, "mapped");
  runtime.advance(1, new Date());
  assert.deepEqual(property.defaultValue, [984, 270, 7]);
});

test("executes a real runtime-driven rotation through the bounded Core interpreter", () => {
  const source = `
    export function update(value) {
      value.z = (engine.runtime * scriptProperties.speed) % 1.0 * 360;
      return value;
    }
  `;
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [0, 0, 0],
    scriptRef: source,
    scriptProperties: { speed: 0.1 },
  };
  const runtime = runtimeFor("rotation", "angles", property);
  assert.equal(runtime.register("rotation", ["angles"], property)?.status, "mapped");
  runtime.advance(2.5, new Date(2026, 6, 23));
  assert.deepEqual(property.defaultValue, [0, 0, 90]);
});

test("rewinds script module, property and host state to a captured deterministic baseline", () => {
  const property: RuntimeProperty<number> = {
    kind: "script",
    defaultValue: 0,
    scriptRef: `let phase = 0; export function update(value) { phase += 1; return value + phase; }`,
  };
  const runtime = runtimeFor("rewind", "opacity", property);
  assert.equal(runtime.register("rewind", ["opacity"], property)?.status, "mapped");
  runtime.advance(0);
  assert.equal(property.defaultValue, 1);
  runtime.captureDeterministicBaseline();
  runtime.advance(1);
  assert.equal(property.defaultValue, 3);
  assert.equal(runtime.restoreDeterministicBaseline(), true);
  assert.equal(property.defaultValue, 1);
  runtime.advance(1);
  assert.equal(property.defaultValue, 3, "the restored VM resumes from the same t=0 module state");
});

test("evaluates Timeline before SceneScript and resets only composed bindings each frame", () => {
  const source = "export function update(value) { return value + 10; }";
  const property: RuntimeProperty<number> = {
    kind: "script",
    defaultValue: 0,
    scriptRef: source,
    timeline: {
      defaultValue: 0,
      tracks: [{
        keyframes: [
          { time: 0, value: 0, easing: "linear" },
          { time: 1, value: 100, easing: "linear" },
        ],
        duration: 1,
        loop: false,
        pingPong: false,
      }],
    },
  };
  const runtime = runtimeFor("composed", "opacity", property);
  assert.equal(evaluateProperty(property, 0.5), 50);
  assert.equal(runtime.register("composed", ["opacity"], property)?.status, "mapped");
  runtime.advance(0.5);
  assert.equal(property.defaultValue, 60);
  assert.equal(evaluateProperty(property, 0.5), 60);
  runtime.advance(1);
  assert.equal(property.defaultValue, 110);

  const scriptOnly: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const scriptOnlyRuntime = runtimeFor("script-only", "opacity", scriptOnly);
  assert.equal(scriptOnlyRuntime.register("script-only", ["opacity"], scriptOnly)?.status, "mapped");
  scriptOnlyRuntime.advance(0);
  scriptOnlyRuntime.advance(1 / 60);
  assert.equal(scriptOnly.defaultValue, 20);

  runtime.reset(scanSceneScriptInventory({ objects: [] }));
  assert.equal(property.scriptMapped, false);
  assert.equal(evaluateProperty(property, 0.5), 50);
});

test("falls back to the current Timeline frame when a composed script faults", () => {
  const source = "export function update(value) { return value.unsupportedMethod(); }";
  const property: RuntimeProperty<number> = {
    kind: "script",
    defaultValue: 0,
    scriptRef: source,
    timeline: {
      defaultValue: 0,
      tracks: [{
        keyframes: [
          { time: 0, value: 0, easing: "linear" },
          { time: 1, value: 1, easing: "linear" },
        ],
        duration: 1,
        loop: false,
        pingPong: false,
      }],
    },
  };
  const runtime = runtimeFor("composed-fault", "opacity", property);
  assert.equal(runtime.register("composed-fault", ["opacity"], property)?.status, "mapped");
  runtime.advance(0);
  assert.equal(property.defaultValue, 0);
  runtime.advance(0.5);
  assert.equal(property.defaultValue, 0.5);
  runtime.advance(1);
  assert.equal(property.defaultValue, 1);
  assert.equal(runtime.runtimeHealth.disabledBindings, 1);
  runtime.advance(2);
  assert.equal(property.defaultValue, 1);
});

test("uses a controlled Date and a fixed 60 Hz scheduler for vector shadow state", () => {
  const source = `
    export function update(value) {
      let second = new Date().getSeconds();
      value.x = second / 60;
      return value;
    }
  `;
  const property: RuntimeProperty<[number, number, number]> = { kind: "script", defaultValue: [1, 1, 1], scriptRef: source };
  const runtime = runtimeFor("clock-hand", "scale", property);
  assert.equal(runtime.register("clock-hand", ["scale"], property)?.status, "mapped");
  runtime.advance(0, new Date(2026, 6, 23, 12, 0, 10));
  assert.deepEqual(property.defaultValue, [1 / 6, 1, 1]);
  runtime.advance(0.005, new Date(2026, 6, 23, 12, 0, 20));
  assert.deepEqual(property.defaultValue, [1 / 6, 1, 1]);
  runtime.advance(0.02, new Date(2026, 6, 23, 12, 0, 20));
  assert.deepEqual(property.defaultValue, [1 / 3, 1, 1]);
});

test("exposes Wallpaper Engine timeOfDay as the controlled wall-clock day fraction", () => {
  const source = `
    export function update(value) {
      let datetime = new Date;
      if (datetime.getHours() < 12) value = 1 - engine.timeOfDay * 2;
      else value = engine.timeOfDay * 2 - 1;
      return value;
    }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 1, scriptRef: source };
  const runtime = runtimeFor("day-night", "alpha", property);
  assert.equal(runtime.register("day-night", ["alpha"], property)?.status, "mapped");
  runtime.advance(0, new Date(2026, 7, 30, 6, 0, 0));
  assert.equal(property.defaultValue, 0.5);
  runtime.advance(1 / 60, new Date(2026, 7, 30, 18, 0, 0));
  assert.equal(property.defaultValue, 0.5);
  assert.equal(runtime.runtimeHealth.status, "healthy");
});

test("evaluates generic date text with bounded arrays and string methods", () => {
  const source = `
    export function update(value) {
      let time = new Date();
      let year = time.getFullYear();
      let month = ("00" + (time.getMonth() + 1)).slice(-2);
      let day = ("00" + time.getDate()).slice(-2);
      let weekday = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
      value = year + " | " + month + " | " + day + " | " + weekday[time.getDay()];
      return value;
    }
  `;
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "fallback", scriptRef: source };
  const runtime = runtimeFor("date", "text", property);
  assert.equal(runtime.register("date", ["text"], property)?.status, "mapped");
  runtime.advance(0, new Date(2026, 6, 23, 12, 0, 0));
  assert.equal(property.defaultValue, "2026 | 07 | 23 | 星期四");
});

test("accepts bounded if/else while rejecting arbitrary calls", () => {
  const branch = compileSceneScriptCore("export function update(value) { if (value) return 1; return 0; }");
  assert.ok(branch.program, branch.reason);
  const call = compileSceneScriptCore("export function update(value) { return fetch('/data'); }");
  assert.match(call.reason ?? "", /call fetch is not allowed/);
});

test("keeps the previous shadow value when a mutation becomes non-finite", () => {
  const source = "export function update(value) { value.x = 1 / 0; return value; }";
  const property: RuntimeProperty<[number, number, number]> = { kind: "script", defaultValue: [4, 5, 6], scriptRef: source };
  const runtime = runtimeFor("fault", "scale", property);
  assert.equal(runtime.register("fault", ["scale"], property)?.status, "mapped");
  runtime.advance(0);
  runtime.advance(1 / 60);
  runtime.advance(2 / 60);
  runtime.advance(3 / 60);
  assert.deepEqual(property.defaultValue, [4, 5, 6]);
});

test("reports bounded runtime health and disables a binding after three consecutive update faults", () => {
  const source = "export function update(value) { return value.unsupportedMethod(); }";
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0.5, scriptRef: source };
  const runtime = runtimeFor("fault-health", "opacity", property);
  assert.equal(runtime.register("fault-health", ["opacity"], property)?.executionRuntime, "opcode-vm");
  runtime.advance(0);
  runtime.advance(1 / 60);
  runtime.advance(2 / 60);
  const health = runtime.runtimeHealth;
  assert.equal(health.schemaVersion, 1);
  assert.equal(health.status, "isolated");
  assert.equal(health.activeBindings, 1);
  assert.equal(health.disabledBindings, 1);
  assert.equal(health.faultedBindings, 1);
  assert.equal(health.totalFaultEvents, 3);
  assert.equal(health.recentFaults.length, 3);
  assert.equal(health.recentFaults.at(-1)?.occurrence, 3);
  assert.equal(health.recentFaults.at(-1)?.domain, "update");
  assert.match(health.recentFaults.at(-1)?.message ?? "", /unsupportedMethod|not callable/);
  assert.ok(health.budgets.opcodeCount.used > 0);
  assert.equal(health.budgets.activeBindings.limit, 128);
  assert.equal(health.budgets.sharedStateKeys.limit, 64);

  runtime.reset(scanSceneScriptInventory({ objects: [] }));
  assert.deepEqual({
    status: runtime.runtimeHealth.status,
    bindings: runtime.runtimeHealth.activeBindings,
    faults: runtime.runtimeHealth.totalFaultEvents,
    recent: runtime.runtimeHealth.recentFaults.length,
  }, { status: "healthy", bindings: 0, faults: 0, recent: 0 });
});

test("caps runtime fault detail history while preserving aggregate RC telemetry", () => {
  const source = "export function update(value) { return value.unsupportedMethod(); }";
  const properties = Array.from({ length: 40 }, () => ({ kind: "script", defaultValue: 0.5, scriptRef: source } as RuntimeProperty<number>));
  const scene = { objects: properties.map((property, index) => ({
    id: `fault-${index}`,
    opacity: { value: property.defaultValue, script: property.scriptRef },
  })) };
  const runtime = new SceneScriptCoreRuntime();
  runtime.reset(scanSceneScriptInventory(scene));
  properties.forEach((property, index) => runtime.register(`fault-${index}`, ["opacity"], property));
  runtime.advance(0);
  const health = runtime.runtimeHealth;
  assert.equal(health.totalFaultEvents, 40);
  assert.equal(health.faultedBindings, 40);
  assert.equal(health.recentFaults.length, 32);
  assert.equal(health.budgets.activeBindings.used, 40);
  assert.ok(health.recentFaults.every((fault) => fault.message.length <= 512 && fault.occurrence === 1));
});

test("maps the official 16-band audio response profile to uniform scale", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [0.83, 0.83, 0.83],
    scriptRef: AUDIO_RESPONSE_SOURCE,
    scriptProperties: { frequency: 0, smoothing: 60, minvalue: 0.95, maxvalue: 1 },
  };
  const runtime = runtimeFor("audio-scale", "scale", property);
  const registration = runtime.register("audio-scale", ["scale"], property);
  assert.deepEqual(registration, {
    status: "mapped",
    profile: "audio-host-vm",
    bindingId: registration?.bindingId,
    compatibilityDomain: "wallpaper-standard",
    compileSource: "profile-fast-compiler",
    executionRuntime: "opcode-vm",
    reason: "profile-fast-compiler lowered 16-band audio to Opcode VM",
  });
  runtime.advance(0, new Date(2026, 6, 23), audioFrame(0), 1);
  assert.deepEqual(property.defaultValue, [0.7885, 0.7885, 0.7885]);
  runtime.advance(1 / 60, new Date(2026, 6, 23), audioFrame(1), 1);
  assert.deepEqual(property.defaultValue, [0.83, 0.83, 0.83]);
});

test("writes audio response output to a supported numeric effect constant", () => {
  const property: RuntimeProperty<number> = {
    kind: "script",
    defaultValue: Math.PI / 2,
    scriptRef: AUDIO_RESPONSE_SOURCE,
    scriptProperties: { frequency: 4, smoothing: 60, minvalue: 0.8, maxvalue: 1.2 },
  };
  const runtime = runtimeFor("audio-wave", "effects[0].passes[0].constantshadervalues.direction", property);
  assert.equal(runtime.register("audio-wave", ["effects[0].passes[0].constantshadervalues.direction"], property)?.profile, "audio-host-vm");
  runtime.advance(0, new Date(2026, 6, 23), audioFrame(1), 1);
  assert.ok(Math.abs(property.defaultValue - Math.PI * 0.6) < 1e-12);
});

test("drives an authored particle instance rate from the Audio Host VM", () => {
  const property: RuntimeProperty<number> = {
    kind: "script",
    defaultValue: 1,
    scriptRef: AUDIO_RESPONSE_SOURCE,
    scriptProperties: { frequency: 0, smoothing: 15, minvalue: 0.5, maxvalue: 3 },
  };
  const runtime = runtimeFor("stars", "instanceoverride.rate", property);
  assert.equal(runtime.register("stars", ["instanceoverride.rate", "rate"], property)?.profile, "audio-host-vm");

  runtime.advance(0, new Date(2026, 6, 23), audioFrame(0), 1);
  assert.equal(property.defaultValue, 0.5);
  runtime.advance(1 / 60, new Date(2026, 6, 23), audioFrame(1), 1);
  assert.equal(property.defaultValue, 1.125);
  assert.equal(runtime.runtimeHealth.status, "healthy");
  assert.equal(runtime.runtimeHealth.totalFaultEvents, 0);
  assert.deepEqual(runtime.runtimeHealth.recentFaults, []);
});

test("media dial uniforms receive live progress and spectrum from the host", () => {
  const driver = "const s={p:0}; function publish(){shared.mw6=s;} export function mediaTimelineChanged(e){} export function update(){s.energy=0;s.spin=0;publish();return 0;}";
  const read = (key: string) => `export function update(){const s=shared.mw6;return s?(s.${key}):0.0;} export function init(){return update();}`;
  const objects = [driver, read("p"), read("energy"), read("spin")].map((script, i) => ({
    id: String(i), alpha: { script, value: 0 },
  }));
  const runtime = new SceneScriptCoreRuntime();
  runtime.reset(scanSceneScriptInventory({ objects }), {});
  const properties = objects.map(({ id, alpha }) => {
    const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: alpha.script };
    runtime.register(id, ["alpha"], property);
    return property;
  });
  runtime.setMediaSnapshot({ playing: true, title: "Track", positionSeconds: 45, durationSeconds: 180 });
  runtime.advance(2, new Date(), audioFrame(0.2), 1);
  assert.equal(properties[1].defaultValue, 0.25);
  assert.ok(Math.abs(properties[2].defaultValue - 0.6) < 1e-6);
  assert.equal(properties[3].defaultValue, 0.84);
  runtime.setMediaSnapshot({ playing: false, durationSeconds: 0 });
  runtime.advance(3, new Date(), audioFrame(0.2), 1);
  assert.equal(properties[1].defaultValue, -1);
  assert.equal(properties[2].defaultValue, 0);
});

test("a fixed band glow follows the input spectrum and honours disabled audio", () => {
  const source = `
    let env = 0, audioOn = true, audioSens = 1.0;
    const audio = engine.registerAudioBuffers(16);
    export function applyUserProperties(p) {
      if (p && p.hasOwnProperty('audio_enabled')) audioOn = !!p.audio_enabled;
      if (p && p.hasOwnProperty('audio_sens')) { const v = Number(p.audio_sens); if (Number.isFinite(v) && v >= 0) audioSens = v; }
    }
    export function init() { applyUserProperties(engine.userProperties); return 0.2; }
    export function update() {
      let peak = 0;
      if (audioOn && audio && audio.average) {
        let sum = 0, cnt = 0;
        for (let i = 0; i <= 4 && i < audio.average.length; ++i) { sum += audio.average[i] || 0; cnt++; }
        peak = cnt > 0 ? (sum / cnt) * audioSens : 0;
      }
      const attack = peak > env ? 0.35 : 0.12;
      env += (peak - env) * attack;
      const breathe = 0.05 * Math.sin(engine.runtime);
      return 0.2 + breathe + env;
    }
  `;
  for (const enabled of [false, true]) {
    const property: RuntimeProperty<number> = { kind: "script", scriptRef: source, defaultValue: 0.2 };
    const runtime = runtimeFor("glow", "alpha", property, { audio_enabled: enabled, audio_sens: 0.5 });
    assert.equal(runtime.register("glow", ["alpha"], property)?.profile, "audio-host-vm");
    runtime.advance(0, new Date(), audioFrame(0.8), 1);
    assert.ok(Math.abs(property.defaultValue - (enabled ? 0.34 : 0.2)) < 1e-5);
    assert.deepEqual(runtime.runtimeHealth.recentFaults, []);
  }
});

test("audio fades use the full channel sum, WEMath and replay time across silence", () => {
  const source = `
    import * as WEMath from 'WEMath';
    const buffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    let changed, previous = false;
    export function init() { changed = Date.now(); return 0; }
    export function update(value) {
      let active = !!buffer.average.reduce((a, b) => a + b);
      if (active != previous) changed = Date.now();
      previous = active;
      if (active) return WEMath.mix(value, scriptProperties.maximum, 0.5);
      if (Date.now() - changed > 1000) return WEMath.mix(value, 0, 0.5);
      return value;
    }`;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 1, scriptRef: source, scriptProperties: { maximum: .8 } };
  const runtime = runtimeFor("fade", "alpha", property);
  assert.equal(runtime.register("fade", ["alpha"], property)?.profile, "audio-host-vm");
  const silent = audioFrame(0), signal = audioFrame(0);
  signal.right[63] = 1;
  const date = new Date(2027, 0, 1);
  for (const [t, frame, expected] of [[0, silent, 0], [1, signal, .4], [2, silent, .4], [3, silent, .4],
    [3.1, silent, .2], [2000, silent, .1], [2001, signal, .45]] as const) {
    runtime.advance(t, date, frame);
    assert.ok(Math.abs(property.defaultValue - expected) < 1e-6, `t=${t}: ${property.defaultValue}`);
  }
  assert.deepEqual(runtime.runtimeHealth.recentFaults, []);
});

test("audio sums reject callbacks with other operations and external modules", () => {
  for (const [module, body] of [["WEMath", "a * b"], ["WEMath", "a + value"], ["custom", "a + b"]]) {
    const scriptRef = `import * as WEMath from '${module}';
      const buffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
      export function update(value) { return buffer.average.reduce((a,b) => ${body}); }`;
    const property: RuntimeProperty<number> = { kind: "script", defaultValue: .25, scriptRef };
    const runtime = runtimeFor("fade", "alpha", property);
    assert.notEqual(runtime.register("fade", ["alpha"], property)?.status, "mapped");
    runtime.advance(0, new Date(), audioFrame(1));
    assert.equal(property.defaultValue, .25);
  }
});

test("runs bounded custom audio scripts through the generic Audio Host VM", () => {
  const source = `
    const audioBuffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    export function update() { return audioBuffer.average[0]; }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 1, scriptRef: source };
  const runtime = runtimeFor("custom-audio", "opacity", property);
  const registration = runtime.register("custom-audio", ["opacity"], property);
  assert.equal(registration?.profile, "audio-host-vm");
  assert.equal(registration?.executionRuntime, "opcode-vm");
  runtime.advance(0, new Date(2026, 6, 23), audioFrame(0.4), 1);
  assert.ok(Math.abs(property.defaultValue - 0.4) < 1e-6);
});

test("keeps Audio Host VM output equivalent to the removed legacy profile over time", () => {
  const properties = { frequency: 5, smoothing: 18, minvalue: 0.75, maxvalue: 1.35 };
  const property: RuntimeProperty<number> = {
    kind: "script",
    defaultValue: 1.2,
    scriptRef: AUDIO_RESPONSE_SOURCE,
    scriptProperties: properties,
  };
  const runtime = runtimeFor("audio-shadow-equivalence", "opacity", property);
  assert.equal(runtime.register("audio-shadow-equivalence", ["opacity"], property)?.executionRuntime, "opcode-vm");
  let legacySmooth = 0;
  for (let frame = 0; frame < 180; frame += 1) {
    const sample = Math.max(0, Math.min(1, 0.45 + Math.sin(frame * 0.17) * 0.4));
    legacySmooth += (sample - legacySmooth) * Math.min(1, properties.smoothing / 60);
    legacySmooth = Math.min(1, legacySmooth);
    const legacyOutput = 1.2 * (legacySmooth * (properties.maxvalue - properties.minvalue) + properties.minvalue);
    runtime.advance(frame / 60, new Date(2026, 6, 23), audioFrame(sample), 1);
    assert.ok(Math.abs(property.defaultValue - legacyOutput) < 1e-6, `frame ${frame}`);
  }
});

test("executes the authored circular-text audio response including its editor property declaration", () => {
  // This is deliberately shaped like an actual Workshop material override:
  // Wallpaper Engine prepends an editor-side `createScriptProperties()`
  // declaration before the otherwise ordinary Audio Host VM functions.
  const source = `
    'use strict';
    export var scriptProperties = createScriptProperties()
      .addSlider({ name: 'frequency', value: 0 })
      .addSlider({ name: 'smoothing', value: 15 })
      .addSlider({ name: 'minvalue', value: 1 })
      .addSlider({ name: 'maxvalue', value: 0.97000003 })
      .finish();
    const audioBuffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    let smoothValue = 0;
    let initialValue;
    export function update() {
      const valueDelta = scriptProperties.maxvalue - scriptProperties.minvalue;
      const audioDelta = audioBuffer.average[scriptProperties.frequency] - smoothValue;
      smoothValue += audioDelta * Math.min(1.0, engine.frametime * scriptProperties.smoothing);
      smoothValue = Math.min(1.0, smoothValue);
      return initialValue * (smoothValue * valueDelta + scriptProperties.minvalue);
    }
    export function init(value) {
      initialValue = (typeof value === 'number') ? value : value.x;
    }
  `;
  const property: RuntimeProperty<number> = {
    kind: "script",
    defaultValue: -12,
    scriptRef: source,
    scriptProperties: { frequency: 0, smoothing: 15, minvalue: 1, maxvalue: 0.97000003 },
  };
  const runtime = runtimeFor("circular-text", "effects[0].passes[0].constantshadervalues.distance", property);
  assert.equal(runtime.register("circular-text", ["effects[0].passes[0].constantshadervalues.distance"], property)?.profile, "audio-host-vm");
  runtime.advance(0, new Date(2026, 6, 23), audioFrame(1), 1);
  assert.ok(Math.abs(property.defaultValue - -11.91000009) < 1e-6, `actual=${property.defaultValue}; health=${JSON.stringify(runtime.runtimeHealth)}`);
});

const ORIGIN_DRAG_SOURCE = `
  let isDragging = false;
  let dragOffset;
  export function cursorDown(event) {
    if (scriptProperties.gifMove) isDragging = true;
    dragOffset = thisLayer.origin.subtract(event.worldPosition);
  }
  export function cursorUp(event) { isDragging = false; }
  export function cursorMove(event) {
    if (isDragging) thisLayer.origin = event.worldPosition.add(dragOffset);
  }
`;

test("maps gated origin dragging with bounded pointer coordinates", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [100, 200, 3],
    scriptRef: ORIGIN_DRAG_SOURCE,
    scriptProperties: { gifMove: false },
    scriptPropertyLinks: { gifMove: "dragEnabled" },
  };
  const disabled = runtimeFor("drag", "origin", property, { dragEnabled: false });
  assert.equal(disabled.register("drag", ["origin"], property)?.profile, "origin-drag");
  assert.equal(disabled.pointerDown("drag", [90, 190, 0]), false);

  const enabledProperty = { ...property, defaultValue: [100, 200, 3] as [number, number, number] };
  const enabled = runtimeFor("drag", "origin", enabledProperty, { dragEnabled: true });
  const registration = enabled.register("drag", ["origin"], enabledProperty);
  assert.equal(registration?.profile, "origin-drag");
  assert.equal(registration?.compileSource, "profile-fast-compiler");
  assert.equal(registration?.executionRuntime, "opcode-vm");
  assert.equal(enabled.animatedBindings, 0);
  assert.equal(enabled.pointerDown("drag", [90, 190, 0]), true);
  assert.equal(enabled.pointerMove([150, 160, 0], [1920, 1080]), true);
  assert.deepEqual(enabledProperty.defaultValue, [160, 170, 3]);
  assert.equal(enabled.pointerMove([100_000, -100_000, 50_000], [1920, 1080]), true);
  assert.deepEqual(enabledProperty.defaultValue, [3840, -1080, 20_000]);
  enabled.pointerUp();
  assert.equal(enabled.pointerMove([0, 0, 0], [1920, 1080]), false);
});

test("keeps Origin Drag VM equivalent to the removed drag runtime over repeated bounded events", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [100, 200, 3],
    scriptRef: ORIGIN_DRAG_SOURCE,
    scriptProperties: { gifMove: true },
  };
  const runtime = runtimeFor("drag-equivalence", "origin", property);
  assert.equal(runtime.register("drag-equivalence", ["origin"], property)?.executionRuntime, "opcode-vm");
  const down: [number, number, number] = [90, 190, 0];
  const offset = [10, 10, 3];
  assert.equal(runtime.pointerDown("drag-equivalence", down), true);
  for (let step = 0; step < 120; step += 1) {
    const pointer = [Math.sin(step * 0.2) * 5_000, Math.cos(step * 0.13) * 3_000, step * 500 - 25_000] as const;
    runtime.pointerMove(pointer, [1920, 1080]);
    const expected = [
      Math.min(3840, Math.max(-1920, pointer[0] + offset[0])),
      Math.min(2160, Math.max(-1080, pointer[1] + offset[1])),
      Math.min(20_000, Math.max(-20_000, pointer[2] + offset[2])),
    ];
    property.defaultValue.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-9, `step ${step}, component ${index}`));
  }
  runtime.pointerUp();
});

test("ends an active Origin Drag transaction when its user-property gate closes", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [100, 200, 3],
    scriptRef: ORIGIN_DRAG_SOURCE,
    scriptProperties: { gifMove: true },
    scriptPropertyLinks: { gifMove: "dragEnabled" },
  };
  const runtime = runtimeFor("gated-drag", "origin", property, { dragEnabled: true });
  runtime.register("gated-drag", ["origin"], property);
  assert.equal(runtime.pointerDown("gated-drag", [90, 190, 0]), true);
  runtime.setUserPropertyValues({ dragEnabled: false });
  assert.equal(runtime.pointerMove([200, 300, 0], [1920, 1080]), false);
  assert.deepEqual(property.defaultValue, [100, 200, 3]);
  runtime.setUserPropertyValues({ dragEnabled: true });
  assert.equal(runtime.pointerMove([300, 400, 0], [1920, 1080]), false);
  assert.deepEqual(property.defaultValue, [100, 200, 3]);
});

test("initializes the movable-origin profile from bounded position properties", () => {
  const source = `${ORIGIN_DRAG_SOURCE}
    export function update(value) {
      value.x = scriptProperties.weizhix;
      value.y = scriptProperties.weizhiy;
      value.z = scriptProperties.weizhiz;
      return value;
    }
  `;
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [0, 0, 0],
    scriptRef: source,
    scriptProperties: { gifMove: true, weizhix: 960, weizhiy: 540, weizhiz: -2 },
  };
  const runtime = runtimeFor("positioned", "origin", property);
  assert.equal(runtime.register("positioned", ["origin"], property)?.profile, "origin-drag");
  assert.deepEqual(property.defaultValue, [960, 540, -2]);
});

test("deferred drag scripts retain linked slider offsets relative to the authored origin", () => {
  const scriptRef = `${ORIGIN_DRAG_SOURCE}
    var weizhi = { x: 0, y: 0, z: 0 };
    var weizhix = 0, weizhiy = 0, weizhiz = 0;
    export function init(value) {
      weizhi = value;
      weizhix = value.x;
      weizhiy = value.y;
      weizhiz = value.z;
      return value;
    }
    export function update(value) {
      value = weizhi;
      value.x = scriptProperties.weizhix + weizhix;
      value.y = scriptProperties.weizhiy + weizhiy;
      value.z = scriptProperties.weizhiz + weizhiz;
      return value;
    }`;
  const property: RuntimeProperty<number[]> = {
    kind: "script", defaultValue: [10, -5, 2], scriptRef,
    scriptProperties: { weizhix: 20, weizhiy: 0, weizhiz: -1 },
    scriptPropertyLinks: { weizhix: "left", weizhiy: "bottom" },
  };
  const runtime = runtimeFor("ring", "origin", property);
  assert.equal(runtime.register("ring", ["origin"], property)?.status, "deferred");
  assert.deepEqual(evaluateProperty(property, 0, { left: 2870, bottom: 1149 }), [2880, 1144, 1]);
  assert.deepEqual(evaluateProperty(property, 1, { left: -10 }), [0, -5, 1]);
  assert.deepEqual(property.defaultValue, [10, -5, 2]);
  const other = { ...property, originOffsetKeys: undefined, scriptRef: scriptRef.replace(" + weizhix;", " - weizhix;") };
  runtimeFor("other", "origin", other).register("other", ["origin"], other);
  assert.deepEqual(evaluateProperty(other, 0, { left: 200 }), [10, -5, 2]);
});

test("maps the real movable-origin writeback pattern on top of a Timeline base", () => {
  const source = `${ORIGIN_DRAG_SOURCE.replace(
    "if (isDragging) thisLayer.origin = event.worldPosition.add(dragOffset);",
    `if (isDragging) {
      thisLayer.origin = event.worldPosition.add(dragOffset);
      scriptProperties.weizhix = thisLayer.origin.x;
      scriptProperties.weizhiy = thisLayer.origin.y;
      scriptProperties.weizhiz = thisLayer.origin.z;
    }`,
  )}
    export function update(value) {
      value.x = scriptProperties.weizhix;
      value.y = scriptProperties.weizhiy;
      value.z = scriptProperties.weizhiz;
      return value;
    }
  `;
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [1450, 540, 0],
    scriptRef: source,
    scriptProperties: { gifMove: true, weizhix: 960, weizhiy: 540, weizhiz: 0 },
    timeline: {
      defaultValue: [1450, 540, 0],
      tracks: [{
        keyframes: [
          { time: 0, value: [1450, 540, 0], easing: "linear" },
          { time: 1, value: [1500, 540, 0], easing: "linear" },
        ],
        duration: 1,
        loop: false,
        pingPong: false,
      }],
    },
  };
  const runtime = runtimeFor("real-positioned", "origin", property);
  const registration = runtime.register("real-positioned", ["origin"], property);
  assert.equal(registration?.status, "mapped");
  assert.equal(registration?.profile, "origin-drag");
  runtime.advance(0);
  assert.deepEqual(property.defaultValue, [960, 540, 0]);
  assert.equal(runtime.pointerDown("real-positioned", [950, 530, 0]), true);
  assert.equal(runtime.pointerMove([1000, 600, 0], [1920, 1080]), true);
  assert.deepEqual(property.defaultValue, [1010, 610, 0]);
  assert.deepEqual(property.scriptProperties, { gifMove: true, weizhix: 1010, weizhiy: 610, weizhiz: 0 });
});

test("keeps click handlers outside the origin-drag profile deferred", () => {
  const source = "export function cursorClick(event) { return thisScene.getLayer('sound').play(); }";
  const property: RuntimeProperty<boolean> = { kind: "script", defaultValue: true, scriptRef: source };
  const runtime = runtimeFor("click", "visible", property);
  const registration = runtime.register("click", ["visible"], property);
  assert.equal(registration?.status, "deferred");
});

const HOVER_SCALE_SOURCE = `
  import * as WEMath from 'WEMath';
  let initScale, newScale, hover = false, speed;
  export function update(value) {
    if (hover) value = new Vec3(WEMath.mix(value.x, newScale.x, speed), WEMath.mix(value.y, newScale.y, speed), WEMath.mix(value.z, newScale.z, speed));
    else value = new Vec3(WEMath.mix(value.x, initScale.x, speed), WEMath.mix(value.y, initScale.y, speed), WEMath.mix(value.z, initScale.z, speed));
    return value;
  }
  export function init(value) { initScale = value; return value; }
  export function cursorEnter(event) { hover = true; }
  export function cursorLeave(event) { hover = false; }
  export function applyUserProperties(changedUserProperties) {
    newScale = new Vec3(initScale.multiply(scriptProperties.hoScale));
    speed = scriptProperties.speed / 100;
  }
`;

test("lowers the real WEMath hover scale compiler profile to the Opcode VM", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [1, 2, 3],
    scriptRef: HOVER_SCALE_SOURCE,
    scriptProperties: { hoScale: 1.5, speed: 10 },
  };
  const runtime = runtimeFor("hover", "scale", property);
  const registration = runtime.register("hover", ["scale"], property);
  assert.equal(registration?.profile, "hover-scale");
  assert.equal(registration?.compileSource, "profile-fast-compiler");
  assert.equal(registration?.executionRuntime, "opcode-vm");
  assert.equal(runtime.hasHoverBinding("hover"), true);
  assert.equal(runtime.pointerHover("hover"), true);
  runtime.advance(1 / 60);
  assert.deepEqual(property.defaultValue, [1.05, 2.1, 3.15]);
  assert.equal(runtime.pointerHover(undefined), true);
  runtime.advance(2 / 60);
  assert.deepEqual(property.defaultValue, [1.045, 2.09, 3.135]);
});

test("hover scale respects an optional property guard through enter and leave", () => {
  const scriptRef = HOVER_SCALE_SOURCE
    .replace("let initScale", "let first = true; let initScale")
    .replace("newScale = new Vec3", "if (scriptProperties.hoScale != undefined && first) newScale = new Vec3")
    .replace("speed / 100;", "speed / 100; first = false;");
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script", defaultValue: [1, 2, 1], scriptRef, scriptProperties: { hoScale: .9, speed: 100 },
  };
  const runtime = runtimeFor("hover", "scale", property);
  assert.equal(runtime.register("hover", ["scale"], property)?.profile, "hover-scale");
  runtime.pointerHover("hover");
  runtime.advance(1 / 60);
  assert.deepEqual(property.defaultValue, [.9, 1.8, .9]);
  runtime.pointerHover(undefined);
  runtime.advance(2 / 60);
  assert.deepEqual(property.defaultValue, [1, 2, 1]);
  assert.deepEqual(runtime.runtimeHealth.recentFaults, []);
});

test("keeps Hover Scale VM equivalent to the removed legacy interpolation over repeated events", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [0.8, 1.2, 1.6],
    scriptRef: HOVER_SCALE_SOURCE,
    scriptProperties: { hoScale: 1.75, speed: 13 },
  };
  const runtime = runtimeFor("hover-equivalence", "scale", property);
  assert.equal(runtime.register("hover-equivalence", ["scale"], property)?.executionRuntime, "opcode-vm");
  let legacy = [0.8, 1.2, 1.6];
  for (let frame = 1; frame <= 180; frame += 1) {
    const hovered = Math.floor((frame - 1) / 30) % 2 === 0;
    if (frame === 1 || frame % 30 === 1) runtime.pointerHover(hovered ? "hover-equivalence" : undefined);
    const target = [0.8, 1.2, 1.6].map((value) => value * (hovered ? 1.75 : 1));
    legacy = legacy.map((value, index) => value + (target[index] - value) * 0.13);
    runtime.advance(frame / 60);
    property.defaultValue.forEach((value, index) => assert.ok(Math.abs(value - legacy[index]) < 1e-9, `frame ${frame}, component ${index}`));
  }
});

test("maps generic cursor events to persistent VM state and bounded vector updates", () => {
  const source = `
    let initial = [1, 1, 1];
    let hovered = false;
    export function init(value) { initial = value; return value; }
    export function cursorEnter(event) { hovered = event.worldPosition.x > 0; }
    export function cursorLeave(event) { hovered = false; }
    export function update(value) {
      if (hovered) return initial.multiply(2);
      return initial;
    }
  `;
  const property: RuntimeProperty<[number, number, number]> = { kind: "script", defaultValue: [1, 2, 3], scriptRef: source };
  const runtime = runtimeFor("generic-hover", "scale", property);
  assert.equal(runtime.register("generic-hover", ["scale"], property)?.profile, "input-event-vm");
  assert.equal(runtime.hasHoverBinding("generic-hover"), true);
  runtime.pointerHover("generic-hover", [10, 20, 0], [100, 200]);
  assert.deepEqual(property.defaultValue, [2, 4, 6]);
  runtime.pointerHover(undefined, [10, 20, 0], [100, 200]);
  assert.deepEqual(property.defaultValue, [1, 2, 3]);
});

test("exposes bounded cursor coordinates while keeping thisLayer writes rejected", () => {
  const source = `
    let cursorX = 0;
    export function cursorMove(event) { cursorX = event.worldPosition.x; }
    export function update(value) { return cursorX / 100; }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const runtime = runtimeFor("cursor-position", "opacity", property);
  assert.equal(runtime.register("cursor-position", ["opacity"], property)?.profile, "input-event-vm");
  runtime.pointerHover("cursor-position", [25, 0, 0], [250, 100]);
  runtime.pointerMove([25, 0, 0], [1920, 1080], [250, 100]);
  assert.equal(property.defaultValue, 0.25);

  const rejectedSource = `
    export function cursorClick(event) { thisLayer.visible = false; }
    export function update(value) { return value; }
  `;
  const rejected: RuntimeProperty<boolean> = { kind: "script", defaultValue: true, scriptRef: rejectedSource };
  const rejectedRuntime = runtimeFor("host-write", "visible", rejected);
  const registration = rejectedRuntime.register("host-write", ["visible"], rejected);
  assert.equal(registration?.status, "deferred");
  assert.match(registration?.reason ?? "", /assignment target|read-only|owned binding whitelist/);
});

test("provides a synchronized read-only snapshot of sibling node properties", () => {
  const source = "export function update(value) { return thisLayer.scale.x / 10; }";
  const opacity: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const runtime = runtimeFor("layer-snapshot", "opacity", opacity);
  const scale: RuntimeProperty<[number, number, number]> = { kind: "constant", value: [2, 3, 4] };
  runtime.register("layer-snapshot", ["scale"], scale);
  assert.equal(runtime.register("layer-snapshot", ["opacity"], opacity)?.profile, "core");
  runtime.advance(0);
  assert.equal(opacity.defaultValue, 0.2);
});

test("isolates a failed cursor handler from sibling input handlers", () => {
  const source = `
    let active = false;
    let cursorX = 0;
    export function cursorEnter(event) {
      cursorX = event.worldPosition.x;
      cursorX = cursorX.unsupportedMethod();
    }
    export function cursorClick(event) { active = true; }
    export function update(value) {
      if (active) return 1;
      return cursorX;
    }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const runtime = runtimeFor("isolated-input", "opacity", property);
  assert.equal(runtime.register("isolated-input", ["opacity"], property)?.profile, "input-event-vm");
  for (let attempt = 0; attempt < 3; attempt += 1) {
    runtime.pointerHover("isolated-input", [50, 0, 0], [500, 0]);
    runtime.pointerHover(undefined, [50, 0, 0], [500, 0]);
  }
  assert.equal(property.defaultValue, 0);
  assert.deepEqual(runtime.pointerClick("isolated-input", 1), { kind: "input-updated" });
  assert.equal(property.defaultValue, 1);
  assert.equal(runtime.runtimeHealth.status, "isolated");
  assert.equal(runtime.runtimeHealth.disabledBindings, 0);
  assert.equal(runtime.runtimeHealth.isolatedHandlers, 1);
  assert.equal(runtime.runtimeHealth.totalFaultEvents, 3);
  assert.equal(runtime.runtimeHealth.recentFaults.at(-1)?.handler, "cursorEnter");
});

test("dispatches initial and incremental applyUserProperties events", () => {
  const source = `
    let level = 0;
    export function applyUserProperties(changed) {
      if (changed.hasOwnProperty("level")) {
        if (changed.level === null) level = -1;
        else level = changed.level;
      }
      if (changed.hasOwnProperty("untouched")) level = 99;
    }
    export function update(value) { return level; }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const runtime = runtimeFor("user-lifecycle", "opacity", property, { level: 0.25 });
  assert.equal(runtime.register("user-lifecycle", ["opacity"], property)?.profile, "core");
  runtime.advance(0);
  assert.equal(property.defaultValue, 0.25);
  assert.equal(runtime.setUserPropertyValues({ level: 0.75 }), true);
  assert.equal(property.defaultValue, 0.75);
  assert.equal(runtime.setUserPropertyValues({ level: null }), true);
  assert.equal(property.defaultValue, -1);
});

test("shares a bounded in-memory namespace across script bindings", () => {
  const writerSource = `
    export function applyUserProperties(changed) {
      if (changed.hasOwnProperty("level")) shared.level = changed.level;
    }
    export function update(value) { return shared.level; }
  `;
  const readerSource = "export function update(value) { return shared.level * 2; }";
  const writer: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: writerSource };
  const reader: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: readerSource };
  const scene = { objects: [
    { id: "shared-writer", opacity: { value: 0, script: writerSource } },
    { id: "shared-reader", brightness: { value: 0, script: readerSource } },
  ] };
  const runtime = new SceneScriptCoreRuntime();
  runtime.reset(scanSceneScriptInventory(scene), { level: 0.2 });
  assert.equal(runtime.register("shared-writer", ["opacity"], writer)?.profile, "core");
  assert.equal(runtime.register("shared-reader", ["brightness"], reader)?.profile, "core");
  runtime.advance(0);
  assert.equal(writer.defaultValue, 0.2);
  assert.equal(reader.defaultValue, 0.4);
  runtime.setUserPropertyValues({ level: 0.4 });
  runtime.advance(1 / 60);
  assert.equal(reader.defaultValue, 0.8);
});

test("keeps the current property when an update reads an uninitialized shared value", () => {
  const source = "export function update(value) { return shared.uiopacity; }";
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0.65, scriptRef: source };
  const runtime = runtimeFor("shared-before-writer", "opacity", property);
  assert.equal(runtime.register("shared-before-writer", ["opacity"], property)?.profile, "core");
  runtime.advance(0);
  assert.equal(property.defaultValue, 0.65);
  assert.equal(runtime.runtimeHealth.status, "healthy");
});

test("resolves thisScene layers by custom name and stable index through read-only handles", () => {
  const source = "export function update(value) { return thisScene.getLayer(0).name + ':' + thisScene.getLayerCount(); }";
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "", scriptRef: source };
  const scene = { objects: [{ id: "reader", text: { value: "", script: source } }] };
  const runtime = new SceneScriptCoreRuntime();
  runtime.reset(scanSceneScriptInventory(scene));
  runtime.registerNodeIdentity("background", "Background", {}, "image");
  runtime.register("background", ["opacity"], { kind: "constant", value: 0.65 });
  runtime.registerNodeIdentity("reader", "Reader", {}, "text");
  assert.equal(runtime.register("reader", ["text"], property)?.profile, "core");
  runtime.advance(0);
  assert.equal(property.defaultValue, "Background:2");

  const internalIdSource = "export function update(value) { return thisScene.getLayer('background') === null ? 'hidden' : 'leaked'; }";
  const internalIdProperty: RuntimeProperty<string> = { kind: "script", defaultValue: "", scriptRef: internalIdSource };
  const internalIdScene = { objects: [{ id: "internal-id-reader", text: { value: "", script: internalIdSource } }] };
  const internalIdRuntime = new SceneScriptCoreRuntime();
  internalIdRuntime.reset(scanSceneScriptInventory(internalIdScene));
  internalIdRuntime.registerNodeIdentity("background", "Background");
  internalIdRuntime.registerNodeIdentity("internal-id-reader", "Reader");
  assert.equal(internalIdRuntime.register("internal-id-reader", ["text"], internalIdProperty)?.profile, "core");
  internalIdRuntime.advance(0);
  assert.equal(internalIdProperty.defaultValue, "hidden");

  const rejected = compileSceneScriptCore("export function update(value) { thisScene.getLayer('Background').visible = false; return value; }");
  assert.match(rejected.reason ?? "", /assignment target/);
});

test("applies bounded Wallpaper cross-layer visibility writes to the addressed layers", () => {
  const source = `export function update(value) {
    if (thisScene.getLayer("sky").angles.z >= 110 || thisScene.getLayer("sky").angles.z <= -110) {
      thisScene.getLayer("day").visible = false;
      thisScene.getLayer("night").visible = true;
    } else {
      thisScene.getLayer("day").visible = true;
      thisScene.getLayer("night").visible = false;
    }
    return value;
  }`;
  const property: RuntimeProperty<boolean> = { kind: "script", defaultValue: true, scriptRef: source };
  const scene = { objects: [{ id: "sky", name: "sky", visible: { value: true, script: source } }] };
  const runtime = new SceneScriptCoreRuntime();
  runtime.reset(scanSceneScriptInventory(scene));
  runtime.registerNodeIdentity("sky", "sky", { angles: [0, 0, -170], visible: true }, "image");
  runtime.registerNodeIdentity("day-id", "day", { visible: true }, "image");
  runtime.registerNodeIdentity("night-id", "night", { visible: false }, "image");
  assert.equal(runtime.register("sky", ["visible"], property)?.profile, "core");
  runtime.advance(0, new Date(2026, 8, 1, 0, 0, 0));
  assert.equal(runtime.sceneLayerPropertyValue("day-id", "visible", true), false);
  assert.equal(runtime.sceneLayerPropertyValue("night-id", "visible", false), true);
  runtime.captureDeterministicBaseline();
  runtime.registerNodeIdentity("sky", "sky", { angles: [0, 0, 0] }, "image");
  runtime.advance(1 / 60, new Date(2026, 8, 1, 12, 0, 0));
  assert.equal(runtime.sceneLayerPropertyValue("day-id", "visible", false), true);
  assert.equal(runtime.sceneLayerPropertyValue("night-id", "visible", true), false);
  assert.equal(runtime.restoreDeterministicBaseline(), true);
  assert.equal(runtime.sceneLayerPropertyValue("day-id", "visible", true), false);
  assert.equal(runtime.sceneLayerPropertyValue("night-id", "visible", false), true);
});

test("orders lifecycle handlers as init, initial user properties, media events, then update", () => {
  const source = `
    let order = "";
    export function init(value) { order += "I"; return value; }
    export function applyUserProperties(changed) {
      if (changed.hasOwnProperty("theme")) order += "U";
    }
    export function mediaPropertiesChanged(event) { order += "M"; }
    export function update(value) { return order; }
  `;
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "", scriptRef: source };
  const runtime = runtimeFor("lifecycle-order", "text", property, { theme: "dark" });
  assert.equal(runtime.register("lifecycle-order", ["text"], property)?.profile, "media-event-vm");
  assert.equal(property.defaultValue, "IUM");
});

test("reports VM, profile, extension, deferred, and unreached SceneScript coverage separately", () => {
  const inventory = scanSceneScriptInventory({ objects: [
    { id: "vm", opacity: { value: 0, script: "export function update(value) { return value; }" } },
    { id: "extension", text: { value: "", script: "export function update(value) { return engine.nanoMusic.title; }" } },
    { id: "deferred", opacity: { value: 0, script: "import x from 'module'; export function update(value) { return value; }" } },
    { id: "unreached", opacity: { value: 0, script: "export function update(value) { return value + 1; }" } },
  ] });
  const report = buildSceneScriptCoverageReport(inventory, [
    { status: "mapped", profile: "core", bindingId: inventory.bindings[0].id, compatibilityDomain: "wallpaper-standard" },
    { status: "mapped", profile: "media-text", bindingId: inventory.bindings[1].id, compatibilityDomain: "nanomusic-extension" },
    { status: "deferred", bindingId: inventory.bindings[2].id, reason: "module resolver required" },
  ]);
  assert.deepEqual({
    inventory: report.inventoryBindings,
    registered: report.registeredBindings,
    mapped: report.mappedBindings,
    vm: report.opcodeVmBindings,
    profile: report.profileFastPathBindings,
    deferred: report.deferredBindings,
    unreached: report.unreachedBindings,
    nodes: report.affectedNodes,
    standard: report.wallpaperStandardMapped,
    extension: report.nanoMusicExtensionMapped,
    legacy: report.legacyRuntimeBindings,
    genericCompiler: report.genericAstBindings,
    profileCompiler: report.profileFastCompilerBindings,
  }, { inventory: 4, registered: 3, mapped: 2, vm: 2, profile: 0, deferred: 2, unreached: 1, nodes: 2, standard: 1, extension: 1, legacy: 0, genericCompiler: 1, profileCompiler: 1 });
});

test("maps media text to the bounded NanoMusic in-app snapshot", () => {
  const source = "export function update(value) { return engine.nanoMusic.currentLyric; }";
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "fallback", scriptRef: source };
  const runtime = runtimeFor("lyric", "text", property);
  const registration = runtime.register("lyric", ["text"], property);
  assert.equal(registration?.profile, "media-text");
  assert.equal(registration?.compileSource, "generic-ast");
  assert.equal(registration?.executionRuntime, "opcode-vm");
  runtime.setMediaSnapshot({
    title: "Nano Track",
    artist: "Nano Artist",
    currentLyric: "应用内歌词",
    playing: true,
    positionSeconds: 12,
    durationSeconds: 180,
  });
  assert.equal(property.defaultValue, "应用内歌词");
  runtime.setMediaSnapshot({ currentLyric: "下一句" });
  assert.equal(property.defaultValue, "下一句");
});

test("dispatches bounded media events with shared state and preserves partial snapshots", () => {
  const source = `
    let title = "fallback";
    let playing = false;
    export function mediaPropertiesChanged(event) { title = event.title; }
    export function mediaPlaybackChanged(event) { playing = event.playing; }
    export function update(value) {
      if (playing) return title;
      return value;
    }
  `;
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "idle", scriptRef: source };
  const runtime = runtimeFor("event-title", "text", property);
  assert.equal(runtime.register("event-title", ["text"], property)?.profile, "media-event-vm");
  runtime.setMediaSnapshot({ title: "NanoMusic 当前曲目", artist: "应用内歌手" });
  assert.equal(property.defaultValue, "idle");
  runtime.setMediaSnapshot({ playing: true });
  assert.equal(property.defaultValue, "NanoMusic 当前曲目");
});

test("uses deterministic clocks in tests and render-synchronized frame time in production mode", () => {
  const source = "export function update(value) { return engine.frametime; }";
  const fixedProperty: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const fixed = runtimeFor("fixed-clock", "opacity", fixedProperty);
  fixed.register("fixed-clock", ["opacity"], fixedProperty);
  fixed.advance(1, new Date(), undefined, 1, 0.05);
  assert.equal(fixedProperty.defaultValue, 1 / 60);

  const renderProperty: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const scene = { objects: [{ id: "render-clock", opacity: { value: 0, script: source } }] };
  const render = new SceneScriptCoreRuntime({ clockMode: "render-synchronized" });
  render.reset(scanSceneScriptInventory(scene));
  render.register("render-clock", ["opacity"], renderProperty);
  render.advance(1, new Date(), undefined, 1, 0.05);
  assert.equal(renderProperty.defaultValue, 0.05);
});

test("rolls back a failed media handler without blocking sibling handlers", () => {
  const source = `
    let title = "safe";
    let playing = false;
    export function mediaPropertiesChanged(event) {
      title = event.title;
      title = title.unsupportedMethod();
    }
    export function mediaPlaybackChanged(event) { playing = event.playing; }
    export function update(value) {
      if (playing) return 1;
      return 0;
    }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: source };
  const runtime = runtimeFor("isolated-events", "opacity", property);
  assert.equal(runtime.register("isolated-events", ["opacity"], property)?.profile, "media-event-vm");
  runtime.setMediaSnapshot({ title: "must roll back", playing: true });
  assert.equal(property.defaultValue, 1);
});

test("maps the Wallpaper Engine media-properties title listener to NanoMusic title", () => {
  const source = `
    let mediaProperties;
    engine.registerMediaPropertiesListener((properties) => { mediaProperties = properties; });
    export function update(value) { return mediaProperties.title; }
  `;
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "fallback", scriptRef: source };
  const runtime = runtimeFor("title", "text", property);
  const registration = runtime.register("title", ["text"], property);
  assert.equal(registration?.profile, "media-text");
  assert.equal(registration?.compileSource, "profile-fast-compiler");
  assert.equal(registration?.executionRuntime, "opcode-vm");
  runtime.setMediaSnapshot({ title: "程序当前曲目" });
  assert.equal(property.defaultValue, "程序当前曲目");
});

test("preserves bounded direct media expressions in the Opcode VM", () => {
  const source = "export function update(value) { return engine.nanoMusic.title.trim().toUpperCase(); }";
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "fallback", scriptRef: source };
  const runtime = runtimeFor("formatted-title", "text", property);
  const registration = runtime.register("formatted-title", ["text"], property);
  assert.equal(registration?.profile, "media-text");
  assert.equal(registration?.compileSource, "generic-ast");
  assert.equal(registration?.executionRuntime, "opcode-vm");
  runtime.setMediaSnapshot({ title: "  Nano Track  " });
  assert.equal(property.defaultValue, "NANO TRACK");
});

test("maps the real double-click handler to one isolated Scene audio action", () => {
  const source = `
    let count = 0, firstClickTime;
    let doubleClickFrameTime = 500;
    export function cursorClick(event) {
      count++;
      if (count % 2 !== 0) firstClickTime = Date.now();
      if (count % 2 === 0) {
        if (Date.now() - firstClickTime > doubleClickFrameTime) count--;
        else {
          if (thisScene.getLayer("voice.mp3").stop) thisScene.getLayer("voice.mp3").play();
          else thisScene.getLayer("voice.mp3").stop();
          count = 0;
        }
      }
    }
  `;
  const property: RuntimeProperty<boolean> = { kind: "script", defaultValue: true, scriptRef: source };
  const runtime = runtimeFor("speaker", "visible", property);
  runtime.registerNodeIdentity("voice-audio", "voice.mp3", {}, "audio");
  const registration = runtime.register("speaker", ["visible"], property);
  assert.equal(registration?.profile, "double-click-audio");
  assert.equal(registration?.compileSource, "profile-fast-compiler");
  assert.equal(registration?.executionRuntime, "opcode-vm");
  assert.equal(runtime.animatedBindings, 0);
  assert.equal(runtime.runtimeHealth.capabilities.sceneAudioActionBindings, 1);
  assert.equal(runtime.hasClickBinding("speaker"), true);
  assert.equal(runtime.pointerClick("speaker", 10), undefined);
  assert.deepEqual(runtime.pointerClick("speaker", 10.4), { kind: "toggle-scene-audio", layerName: "voice.mp3" });
  assert.equal(runtime.pointerClick("speaker", 12), undefined);
  assert.equal(runtime.pointerClick("speaker", 12.6), undefined);
});

test("defers a double-click audio action when its named Scene audio layer is unavailable", () => {
  const source = `
    export function cursorClick(event) {
      if (Date.now() - 500 < Date.now()) {
        thisScene.getLayer("missing.mp3").play();
        thisScene.getLayer("missing.mp3").stop();
      }
    }
  `;
  const property: RuntimeProperty<boolean> = { kind: "script", defaultValue: true, scriptRef: source };
  const runtime = runtimeFor("missing-speaker", "visible", property);
  const registration = runtime.register("missing-speaker", ["visible"], property);
  assert.equal(registration?.status, "deferred");
  assert.match(registration?.reason ?? "", /not a named Scene audio layer/);
  assert.equal(runtime.hasClickBinding("missing-speaker"), false);
});

test("maps bounded NanoMusic playback state and timeline fields", () => {
  const visibleSource = "export function update(value) { return engine.nanoMusic.playing; }";
  const visible: RuntimeProperty<boolean> = { kind: "script", defaultValue: false, scriptRef: visibleSource };
  const visibleRuntime = runtimeFor("playing", "visible", visible);
  const visibleRegistration = visibleRuntime.register("playing", ["visible"], visible);
  assert.equal(visibleRegistration?.profile, "media-playback");
  assert.equal(visibleRegistration?.executionRuntime, "opcode-vm");
  visibleRuntime.setMediaSnapshot({ playing: true });
  assert.equal(visible.defaultValue, true);

  const progressSource = "export function update(value) { return engine.nanoMusic.progress; }";
  const opacity: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: progressSource };
  const progressRuntime = runtimeFor("progress", "opacity", opacity);
  const progressRegistration = progressRuntime.register("progress", ["opacity"], opacity);
  assert.equal(progressRegistration?.profile, "media-timeline");
  assert.equal(progressRegistration?.executionRuntime, "opcode-vm");
  progressRuntime.setMediaSnapshot({ positionSeconds: 45, durationSeconds: 180 });
  assert.equal(opacity.defaultValue, 0.25);

  const timeSource = "export function update(value) { return engine.nanoMusic.positionText; }";
  const text: RuntimeProperty<string> = { kind: "script", defaultValue: "0:00", scriptRef: timeSource };
  const textRuntime = runtimeFor("time", "text", text);
  assert.equal(textRuntime.register("time", ["text"], text)?.profile, "media-text");
  textRuntime.setMediaSnapshot({ positionSeconds: 65 });
  assert.equal(text.defaultValue, "1:05");
});


function macBinding(path: string, source: string, value: unknown, enabled = true) {
  const property = {kind:"script",defaultValue:value,scriptRef:source} as RuntimeProperty<unknown>;
  const runtime = new SceneScriptCoreRuntime({macSceneCompatibility:enabled});
  const [first, second] = path.split(".");
  const raw = second ? { [first]: { [second]: {value,script:source} } } : { [path]: {value,script:source} };
  runtime.reset(scanSceneScriptInventory({objects:[{id:"node",...raw}]}));
  return {runtime,property,registration:runtime.register("node",[path],property)};
}

test("Mac disc callbacks receive degrees and commit radians without accumulating conversions", () => {
  const source = `var state=0; export function mediaPlaybackChanged(e){state=e.state;} export function update(value){if(state==0)value.z=-326;else if(state==1)value.z-=0.1;return value;}`;
  const {runtime,property}=macBinding("angles",source,[0,0,0]);
  runtime.advance(0); assert.ok(Math.abs((property.defaultValue as number[])[2]+326*Math.PI/180)<1e-9);
  runtime.setMediaSnapshot({playing:true,title:"track"}); runtime.advance(1/60);
  assert.ok(Math.abs((property.defaultValue as number[])[2]+326.2*Math.PI/180)<1e-9);
  runtime.setMediaSnapshot({playing:false}); const paused=(property.defaultValue as number[])[2];runtime.advance(2/60);
  assert.equal((property.defaultValue as number[])[2],paused);
  const old=macBinding("angles",source,[0,0,0],false);old.runtime.advance(0);assert.equal((old.property.defaultValue as number[])[2],0,"Windows keeps the previous empty-media paused contract");
});

test("Mac media metadata provides albumArtist and bounded thumbnail colour events once per generation", () => {
  const artist=macBinding("text",`var text="";export function mediaPropertiesChanged(e){if(e.albumArtist=="")text=e.artist;else text=e.albumArtist;}export function update(value){return text;}`,"");
  artist.runtime.setMediaSnapshot({artist:"赵方婧"});artist.runtime.advance(0);assert.equal(artist.property.defaultValue,"赵方婧");
  const colour=macBinding("instanceoverride.colorn",`let colour=new Vec3(1,1,1);let count=0;export function mediaThumbnailChanged(e){colour=e.primaryColor;count+=1;}export function update(value){return colour.multiply(count);}`,[1,1,1]);
  assert.equal(colour.registration?.status,"mapped");
  colour.runtime.setMediaThumbnailSnapshot({generation:1,hasThumbnail:true,primaryColor:[.2,.4,.8]});colour.runtime.advance(0);
  assert.deepEqual(colour.property.defaultValue,[.2,.4,.8]);
  colour.runtime.setMediaThumbnailSnapshot({generation:1,hasThumbnail:true,primaryColor:[1,1,1]});colour.runtime.advance(1/60);assert.deepEqual(colour.property.defaultValue,[.2,.4,.8]);
  colour.runtime.setMediaThumbnailSnapshot({generation:2,hasThumbnail:true,primaryColor:[.1,.2,.3]});colour.runtime.advance(2/60);assert.deepEqual(colour.property.defaultValue,[.2,.4,.6]);
  const old=macBinding("instanceoverride.colorn",`let colour=new Vec3(1,1,1);export function update(value){return colour;}`,[1,1,1],false);assert.equal(old.registration?.status,"deferred");
});


test("absolute Mac captures evaluate a frame-counted callback once and live rendering still advances", () => {
  const source=`let frames=0;export function update(value){frames+=1;return frames;}`;
  const property={kind:"script",defaultValue:0,scriptRef:source} as RuntimeProperty<number>;
  const runtime=new SceneScriptCoreRuntime({macSceneCompatibility:true,clockMode:"render-synchronized"});
  runtime.reset(scanSceneScriptInventory({objects:[{id:"counter",alpha:{value:0,script:source}}]}));
  runtime.register("counter",["alpha"],property);
  runtime.advance(5,new Date(0),undefined,1,1/60,true);const first=property.defaultValue;
  runtime.advance(5,new Date(0),undefined,1,1/60,true);assert.equal(property.defaultValue,first);
  runtime.advance(5,new Date(0),undefined,1,1/60);assert.equal(property.defaultValue,first+1);
});

test("Mac Matrix thumbnail colour uses the authored finite fade state including DURATION alias", () => {
  const source=`const DURATION=1;var state=0;let newColor=new Vec3(1,1,1);let oldColor=new Vec3(1,1,1);let timer=DURATION;export function mediaThumbnailChanged(e){timer=0;oldColor=newColor;newColor=e.primaryColor;}export function mediaPlaybackChanged(e){state=e.state;}export function update(value){var color=newColor;if(timer<DURATION){color=newColor.subtract(oldColor).multiply(timer/DURATION).add(oldColor);timer+=engine.frametime;}return color;}`;
  const {runtime,property,registration}=macBinding("instanceoverride.colorn",source,[1,1,1]);
  assert.equal(registration?.status,"mapped");
  runtime.setMediaThumbnailSnapshot({generation:1,hasThumbnail:true,primaryColor:[.2,.4,.8]});
  runtime.advance(0);assert.deepEqual(property.defaultValue,[1,1,1]);
  for(let i=1;i<=61;i++)runtime.advance(i/60);
  assert.deepEqual(property.defaultValue,[.2,.4,.8]);
});

test("Mac read-only layer angles expose degrees to another binding", () => {
  const source="export function update(value){return thisLayer.angles.z;}";
  const {runtime,property,registration}=macBinding("alpha",source,0);
  runtime.registerNodeIdentity("node","node",{angles:[0,0,Math.PI/2]});
  assert.equal(registration?.status,"mapped");runtime.advance(0);assert.ok(Math.abs(Number(property.defaultValue)-90)<1e-9);
  const old=macBinding("alpha",source,0,false);old.runtime.registerNodeIdentity("node","node",{angles:[0,0,Math.PI/2]});old.runtime.advance(0);assert.equal(old.property.defaultValue,Math.PI/2);
});

test('Android omits unused scene-layer snapshots without changing audio callback state or frequency',()=>{
 const run=(enabled:boolean)=>{
  const property:RuntimeProperty<number>={kind:'script',defaultValue:1,scriptRef:AUDIO_RESPONSE_SOURCE,scriptProperties:{maxvalue:1,minvalue:.2,frequency:2,smoothing:5}};
  const runtime=runtimeFor('audio-host','opacity',property);runtime.mobileHostDataEnabled=enabled;
  for(let i=0;i<100;i++)runtime.registerNodeIdentity(String(i),'layer'+i,{visible:true,origin:[i,i,0],color:[1,1,1]});
  assert.equal(runtime.register('audio-host',['opacity'],property)?.status,'mapped');
  const values:number[]=[];for(let i=0;i<40;i++){runtime.advance(i/60,new Date(2026,9,28),audioFrame(i%3/3),1,1/60);values.push(property.defaultValue)}
  return values;
 };
 assert.deepEqual(run(true),run(false));
});
test('Android keeps live scene queries and implicit cross-layer visibility writes',()=>{
 const run=(enabled:boolean)=>{
  const p:RuntimeProperty<string>={kind:'script',defaultValue:'',scriptRef:'export function update(value) { return thisScene.getLayer("Background").visible ? "on" : "off"; }'};
  const runtime=runtimeFor('query-host','text',p);runtime.mobileHostDataEnabled=enabled;runtime.registerNodeIdentity('bg','Background',{visible:true});assert.equal(runtime.register('query-host',['text'],p)?.status,'mapped');
  runtime.advance(0);const a=p.defaultValue;runtime.registerNodeIdentity('bg','Background',{visible:false});runtime.advance(1/60);return[a,p.defaultValue];
 };
 assert.deepEqual(run(true),['on','off']);assert.deepEqual(run(true),run(false));
});

test("desktop media delivers thumbnail colour to particles without Mac angle conversion", () => {
  const runtime = new SceneScriptCoreRuntime({ desktopMedia: true });
  const script = `let color=new Vec3(1,1,1);
    export function mediaThumbnailChanged(e){color=e.primaryColor;}
    export function update(value){return color;}`;
  const angleScript = "export function update(value){return thisLayer.angles.z;}";
  const colorn = { kind: "script", defaultValue: [1, 1, 1], scriptRef: script } as RuntimeProperty<unknown>;
  const alpha = { kind: "script", defaultValue: 0, scriptRef: angleScript } as RuntimeProperty<unknown>;
  runtime.reset(scanSceneScriptInventory({ objects: [{ id: "node",
    instanceoverride: { colorn: { value: [1, 1, 1], script } }, alpha: { value: 0, script: angleScript },
  }] }));
  assert.equal(runtime.register("node", ["instanceoverride.colorn"], colorn)?.status, "mapped");
  runtime.register("node", ["alpha"], alpha);
  runtime.registerNodeIdentity("node", "node", { angles: [0, 0, Math.PI / 2] });
  runtime.setMediaThumbnailSnapshot({ generation: 1, hasThumbnail: true, primaryColor: [0.2, 0.4, 0.8] });
  runtime.advance(0);
  assert.deepEqual(colorn.defaultValue, [0.2, 0.4, 0.8]);
  assert.equal(alpha.defaultValue, Math.PI / 2);
});
