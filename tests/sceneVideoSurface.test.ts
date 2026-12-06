import assert from "node:assert/strict";
import test from "node:test";
import { SceneVideoSurface, sceneVideoSyncRate, sceneVideoTime } from "../src/lib/scene/sceneVideoSurface.ts";

class FakeVideo extends EventTarget {
  readyState = 0;
  duration = 9;
  videoWidth = 3840;
  videoHeight = 2160;
  width = 0;
  height = 0;
  muted = false;
  paused = true;
  seeking = false;
  src = "";
  private time = 0;
  seekAssignments = 0;
  advance(seconds: number) { if (!this.paused) this.time = sceneVideoTime(this.time + seconds, this.duration); }
  get currentTime() { return this.time; }
  set currentTime(value: number) {
    this.seekAssignments++;
    this.time = value;
    this.seeking = true;
    queueMicrotask(() => { this.seeking = false; this.dispatchEvent(new Event("seeked")); });
  }
  load() { if (this.src) queueMicrotask(() => { this.readyState = 2; this.dispatchEvent(new Event("loadeddata")); }); }
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
  removeAttribute(name: string) { if (name === "src") this.src = ""; }
}

test("video loops the evaluated scene time and rejects invalid clocks", () => {
  assert.equal(sceneVideoTime(10, 9), 1);
  assert.equal(sceneVideoTime(18, 9), 0);
  assert.equal(sceneVideoTime(-1, 9), 0);
  assert.equal(sceneVideoTime(Infinity, 9), 0);
  assert.equal(sceneVideoTime(1, NaN), 0);
});

test("equal-duration video layers correct phase along the shortest path around the loop", () => {
  assert.equal(sceneVideoSyncRate(8.7, 0.1, 9), 1.1);
  assert.equal(sceneVideoSyncRate(0.1, 8.7, 9), 0.9);
  assert.equal(sceneVideoSyncRate(8.99, 0.01, 9), 1);
  assert.equal(sceneVideoSyncRate(0, 1, Infinity), 1);
});

test("continuous decoding survives slow render ticks and loop boundaries while exact capture still seeks", async () => {
  const video = new FakeVideo();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => video } });
  try {
    const surface = new SceneVideoSurface("asset://embedded.mp4", { continuousPlayback: true });
    await surface.ready;
    surface.setPlaying(true, 0);
    // Render time loses 80ms on each overloaded frame; the decoder continues.
    for (let frame = 1; frame <= 120; frame++) {
      video.advance(0.18);
      surface.setPlaying(true, frame * 0.1);
      await Promise.resolve();
    }
    assert.equal(video.seekAssignments, 0);
    assert.equal(surface.evidence().liveSeekCount, 0);
    const time = video.currentTime;
    surface.setPlaying(false, 12);
    video.advance(30);
    assert.equal(video.currentTime, time);
    surface.setPlaying(true, 12);
    assert.equal(video.seekAssignments, 0);
    await surface.seek(20);
    assert.equal(video.currentTime, 2);
    assert.equal(video.paused, true);
    assert.equal(surface.evidence().exactSeekCount, 1);
    surface.dispose();
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("scene-corrected mode resynchronizes video to render time", async () => {
  const video = new FakeVideo();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => video } });
  try {
    const surface = new SceneVideoSurface("asset://embedded.mp4");
    await surface.ready;
    surface.setPlaying(true, 0);
    for (let frame = 1; frame <= 120; frame++) {
      video.advance(0.18);
      surface.setPlaying(true, frame * 0.1);
      await Promise.resolve();
    }
    assert.ok(video.seekAssignments > 20);
    assert.equal(surface.evidence().clockMode, "scene-corrected");
    surface.dispose();
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("video waits for decode/seek, freezes on pause and releases its media source", async () => {
  const video = new FakeVideo();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => video } });
  try {
    const surface = new SceneVideoSurface("asset://embedded.mp4");
    await surface.ready;
    assert.equal(video.muted, true);
    assert.equal(video.width, 3840);
    assert.equal(surface.texture.isVideoTexture, true);
    await Promise.all([surface.seek(5), surface.seek(10)]);
    assert.equal(video.currentTime, 1);
    assert.equal(video.seeking, false);
    assert.equal(video.paused, true);
    surface.setPlaying(true, 1);
    assert.equal(video.paused, false);
    surface.setPlaying(false, 1);
    assert.equal(video.paused, true);
    surface.dispose();
    assert.equal(video.src, "");
    assert.equal(video.paused, true);
    await assert.rejects(surface.seek(2), /disposed/);
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
