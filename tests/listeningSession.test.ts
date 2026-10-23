import assert from "node:assert/strict";
import test from "node:test";
import { bindListeningSession } from "../src/lib/listeningSession.ts";
import { ListeningTracker } from "../src/lib/listeningTracker.ts";

class Media extends EventTarget {
  paused = false;
  seeking = false;
  readyState = 4;
  send(name: string) { this.dispatchEvent(new Event(name)); }
}

function fixture() {
  let clock = 100, active: Media | undefined;
  const plays: string[] = [], segments: Array<[string, number, number]> = [];
  const tracker = new ListeningTracker((...segment) => segments.push(segment), path => plays.push(path), () => clock);
  const audio = new Media(), video = new Media();
  active = audio;
  const page = new EventTarget(), visibility = new EventTarget();
  const callbacks = new Map<number, () => void>();
  const timers = {
    setInterval(callback: () => void, delay: number) { assert.equal(delay, 5000); callbacks.set(1, callback); return 1; },
    clearInterval(timer: number) { callbacks.delete(timer); },
  };
  const unbind = bindListeningSession(tracker, [audio, video], () => active, { page, visibility, timers });
  return { tracker, audio, video, page, visibility, unbind, plays, segments, callbacks,
    advance(ms: number) { clock += ms; }, setActive(media: Media) { active = media; } };
}

test("only ready active media can resume listening; inactive media cannot stop it", () => {
  const f = fixture(); f.tracker.select("audio");
  f.video.send("playing");
  f.audio.paused = true; f.audio.send("playing");
  f.audio.paused = false; f.audio.seeking = true; f.audio.send("seeked");
  f.audio.seeking = false; f.audio.readyState = 2; f.audio.send("playing");
  assert.deepEqual(f.plays, []);
  f.audio.readyState = 4; f.audio.send("playing"); f.advance(1000);
  f.video.send("waiting"); f.advance(1000); f.audio.send("pause");
  assert.deepEqual(f.plays, ["audio"]);
  assert.deepEqual(f.segments, [["audio", 100, 2100]]);
  f.unbind();
});

test("buffering, seeking and video switches keep checkpoint time on the selected media", () => {
  const f = fixture(); f.tracker.select("audio"); f.audio.send("playing");
  f.advance(1000); f.audio.send("waiting"); f.advance(5000); f.audio.send("playing");
  f.advance(1000); f.audio.send("seeking"); f.advance(2000); f.audio.send("seeked");
  f.advance(1000); f.tracker.select("video"); f.setActive(f.video); f.video.send("playing");
  f.advance(1000); f.audio.send("emptied"); f.advance(1000); f.video.send("ended");
  assert.deepEqual(f.plays, ["audio", "video"]);
  assert.deepEqual(f.segments, [["audio",100,1100],["audio",6100,7100],["audio",9100,10100],["video",10100,12100]]);
  f.unbind();
});

test("page checkpoints and disposal flush once; detached listeners and queued callbacks stay inert", () => {
  const f = fixture(); f.tracker.select("a"); f.audio.send("playing");
  f.advance(1000); f.visibility.dispatchEvent(new Event("visibilitychange"));
  f.advance(1000); f.page.dispatchEvent(new Event("pagehide"));
  f.advance(1000); const queued = f.callbacks.get(1)!; queued();
  f.advance(1000); f.unbind(); f.unbind();
  assert.deepEqual(f.segments, [["a",100,1100],["a",1100,2100],["a",2100,3100],["a",3100,4100]]);
  assert.equal(f.callbacks.size, 0);
  f.advance(1000); f.audio.send("playing"); queued();
  f.page.dispatchEvent(new Event("pagehide"));
  f.visibility.dispatchEvent(new Event("visibilitychange"));
  assert.equal(f.segments.length, 4);
  assert.deepEqual(f.plays, ["a"]);
});
