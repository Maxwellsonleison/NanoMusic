import assert from "node:assert/strict";
import test from "node:test";

import type { RuntimeProperty } from "../src/lib/scene/sceneIr.ts";
import { compileSceneScriptCore, SceneScriptCoreRuntime } from "../src/lib/scene/sceneScriptCore.ts";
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

test("rejects control flow and arbitrary calls outside the Core whitelist", () => {
  const branch = compileSceneScriptCore("export function update(value) { if (value) return 1; return 0; }");
  assert.match(branch.reason ?? "", /IfStatement/);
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

test("maps the official 16-band audio response profile to uniform scale", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [0.83, 0.83, 0.83],
    scriptRef: AUDIO_RESPONSE_SOURCE,
    scriptProperties: { frequency: 0, smoothing: 60, minvalue: 0.95, maxvalue: 1 },
  };
  const runtime = runtimeFor("audio-scale", "scale", property);
  const registration = runtime.register("audio-scale", ["scale"], property);
  assert.deepEqual(registration, { status: "mapped", profile: "audio-response-16", bindingId: registration?.bindingId });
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
  assert.equal(runtime.register("audio-wave", ["effects[0].passes[0].constantshadervalues.direction"], property)?.profile, "audio-response-16");
  runtime.advance(0, new Date(2026, 6, 23), audioFrame(1), 1);
  assert.ok(Math.abs(property.defaultValue - Math.PI * 0.6) < 1e-12);
});

test("keeps non-standard audio scripts deferred", () => {
  const source = `
    const audioBuffer = engine.registerAudioBuffers(engine.AUDIO_RESOLUTION_16);
    export function update() { return audioBuffer.average[0]; }
  `;
  const property: RuntimeProperty<number> = { kind: "script", defaultValue: 1, scriptRef: source };
  const runtime = runtimeFor("custom-audio", "opacity", property);
  const registration = runtime.register("custom-audio", ["opacity"], property);
  assert.equal(registration?.status, "deferred");
  assert.match(registration?.reason ?? "", /outside the Audio Response 16/);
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
  assert.equal(enabled.register("drag", ["origin"], enabledProperty)?.profile, "origin-drag");
  assert.equal(enabled.animatedBindings, 0);
  assert.equal(enabled.pointerDown("drag", [90, 190, 0]), true);
  assert.equal(enabled.pointerMove([150, 160, 0], [1920, 1080]), true);
  assert.deepEqual(enabledProperty.defaultValue, [160, 170, 3]);
  assert.equal(enabled.pointerMove([100_000, -100_000, 50_000], [1920, 1080]), true);
  assert.deepEqual(enabledProperty.defaultValue, [3840, -1080, 20_000]);
  enabled.pointerUp();
  assert.equal(enabled.pointerMove([0, 0, 0], [1920, 1080]), false);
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

test("maps the real WEMath hover scale profile without resolving or executing the module", () => {
  const property: RuntimeProperty<[number, number, number]> = {
    kind: "script",
    defaultValue: [1, 2, 3],
    scriptRef: HOVER_SCALE_SOURCE,
    scriptProperties: { hoScale: 1.5, speed: 10 },
  };
  const runtime = runtimeFor("hover", "scale", property);
  assert.equal(runtime.register("hover", ["scale"], property)?.profile, "hover-scale");
  assert.equal(runtime.hasHoverBinding("hover"), true);
  assert.equal(runtime.pointerHover("hover"), true);
  runtime.advance(1 / 60);
  assert.deepEqual(property.defaultValue, [1.05, 2.1, 3.15]);
  assert.equal(runtime.pointerHover(undefined), true);
  runtime.advance(2 / 60);
  assert.deepEqual(property.defaultValue, [1.045, 2.09, 3.135]);
});

test("maps media text to the bounded NanoMusic in-app snapshot", () => {
  const source = "export function update(value) { return engine.nanoMusic.currentLyric; }";
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "fallback", scriptRef: source };
  const runtime = runtimeFor("lyric", "text", property);
  assert.equal(runtime.register("lyric", ["text"], property)?.profile, "media-text");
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

test("maps the Wallpaper Engine media-properties title listener to NanoMusic title", () => {
  const source = `
    let mediaProperties;
    engine.registerMediaPropertiesListener((properties) => { mediaProperties = properties; });
    export function update(value) { return mediaProperties.title; }
  `;
  const property: RuntimeProperty<string> = { kind: "script", defaultValue: "fallback", scriptRef: source };
  const runtime = runtimeFor("title", "text", property);
  assert.equal(runtime.register("title", ["text"], property)?.profile, "media-text");
  runtime.setMediaSnapshot({ title: "程序当前曲目" });
  assert.equal(property.defaultValue, "程序当前曲目");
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
  assert.equal(runtime.register("speaker", ["visible"], property)?.profile, "double-click-audio");
  assert.equal(runtime.hasClickBinding("speaker"), true);
  assert.equal(runtime.pointerClick("speaker", 10), undefined);
  assert.deepEqual(runtime.pointerClick("speaker", 10.4), { kind: "toggle-scene-audio", layerName: "voice.mp3" });
  assert.equal(runtime.pointerClick("speaker", 12), undefined);
  assert.equal(runtime.pointerClick("speaker", 12.6), undefined);
});

test("maps bounded NanoMusic playback state and timeline fields", () => {
  const visibleSource = "export function update(value) { return engine.nanoMusic.playing; }";
  const visible: RuntimeProperty<boolean> = { kind: "script", defaultValue: false, scriptRef: visibleSource };
  const visibleRuntime = runtimeFor("playing", "visible", visible);
  assert.equal(visibleRuntime.register("playing", ["visible"], visible)?.profile, "media-playback");
  visibleRuntime.setMediaSnapshot({ playing: true });
  assert.equal(visible.defaultValue, true);

  const progressSource = "export function update(value) { return engine.nanoMusic.progress; }";
  const opacity: RuntimeProperty<number> = { kind: "script", defaultValue: 0, scriptRef: progressSource };
  const progressRuntime = runtimeFor("progress", "opacity", opacity);
  assert.equal(progressRuntime.register("progress", ["opacity"], opacity)?.profile, "media-timeline");
  progressRuntime.setMediaSnapshot({ positionSeconds: 45, durationSeconds: 180 });
  assert.equal(opacity.defaultValue, 0.25);

  const timeSource = "export function update(value) { return engine.nanoMusic.positionText; }";
  const text: RuntimeProperty<string> = { kind: "script", defaultValue: "0:00", scriptRef: timeSource };
  const textRuntime = runtimeFor("time", "text", text);
  assert.equal(textRuntime.register("time", ["text"], text)?.profile, "media-text");
  textRuntime.setMediaSnapshot({ positionSeconds: 65 });
  assert.equal(text.defaultValue, "1:05");
});
