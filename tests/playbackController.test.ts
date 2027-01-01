import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaybackController, recoveryCandidate } from "../src/lib/playback/controller.ts";
import { WebMediaBackend } from "../src/lib/playback/webBackend.ts";
import { Media3Backend, serviceSnapshot } from "../src/lib/playback/media3Backend.ts";
import { mergeNativeSnapshot, platformPlaybackAdapter, type NativePlaybackState } from "../src/lib/platformPlayback.ts";
import type { LoadRequest } from "../src/lib/playback/backend.ts";

const tracks = ["a", "b", "c"].map(id => ({ id, nativePath: id, title: id, artist: "artist", favorite: false, url: id }));
const request = (index: number, options: Partial<LoadRequest> = {}): LoadRequest => ({
  track: tracks[index], tracks, source: "search", context: "ordinary", positionMs: 0, autoplay: true, ...options,
});

class Media extends EventTarget {
  src = "";
  duration = 90;
  currentTime = 0;
  paused = true;
  ended = false;
  readyState = 4;
  muted = false;
  volume = 1;
  blocked = false;
  played = 0;
  load() { this.currentTime = 0; this.ended = false; }
  removeAttribute() { this.src = ""; }
  pause() { this.paused = true; }
  async play() {
    if (this.blocked) throw new Error("not allowed");
    this.paused = false;
    this.played++;
  }
}

function desktop(accessible: (id: string) => Promise<boolean> | undefined = () => undefined) {
  const audio = new Media(), video = new Media();
  const web = new WebMediaBackend({
    video: () => video as unknown as HTMLVideoElement, mac: () => false, accessible: t => accessible(t.id),
    prepareOgg: async () => { throw new Error("unexpected conversion"); }, graphReady() {},
  });
  const player = new PlaybackController(web);
  web.attach(audio as unknown as HTMLAudioElement, () => player.observe());
  // Video uses the same transport without needing a browser AudioContext.
  const load = (index: number, options: Partial<LoadRequest> = {}) => player.load(request(index, {
    track: { ...tracks[index], mediaKind: "video" }, ...options,
  }));
  return { player, load, audio, video };
}

test("A3 internal caller shares host revisions, transport, queue and preview boundaries", async () => {
  const { player, load, video } = desktop();
  const read = player.getSnapshot;
  const change = async (expected: ReturnType<typeof read>, action: () => unknown) => {
    const status = player.checkIntent("change", expected);
    return status === "ready" ? action() : status;
  };
  const observed: string[] = [];
  const unsubscribe = player.subscribe(() => observed.push(read().phase));
  const playlist = [tracks[2], tracks[0]];
  await change(read(), () => load(2, { tracks: playlist, autoplay: false }));
  assert.deepEqual(read().queue, ["c", "a"]);
  await change(read(), () => player.transport("play"));
  await change(read(), () => player.transport("seek", 1400));
  assert.equal(read().positionMs, 1400);
  await change(read(), () => player.setMode("single"));
  await change(read(), () => player.setLevel(.4, true));
  await player.applyGain(1);
  assert.deepEqual([read().loopMode, video.volume, video.muted], ["single", .4, true]);
  const old = read();
  await change(old, () => player.editQueue(ids => [...ids, "b"], old.queueRevision));
  const queued = read();
  await load(0); // manual selection
  assert.equal(await change(queued, () => player.transport("seek", 100)), "conflict");
  assert.equal(player.checkIntent("pause", { ...read(), sessionEpoch: old.sessionEpoch + 1 }), "conflict");
  assert.equal(player.editQueue(() => [], old.queueRevision), false);
  await load(1, { context: "preview" });
  assert.equal(await change(read(), () => player.editQueue(() => [])), "busy");
  assert.equal(player.checkIntent("pause", read()), "ready");
  assert.equal((await player.transport("pause")).snapshot.phase, "paused");
  await load(2);
  assert.ok(observed.includes("playing"));
  unsubscribe();
  const count = observed.length;
  await player.transport("seek", 500);
  assert.equal(observed.length, count);
  assert.equal(video.paused, false);
});

test("late preparation cannot select or start an obsolete source, including the same song", async () => {
  let finish!: (value: boolean) => void;
  let wait = true;
  const { player, load, video } = desktop(() => wait ? new Promise(resolve => { finish = resolve; }) : undefined);
  const first = load(0, { selected: () => assert.fail("late selection") });
  wait = false;
  await load(1);
  await load(0);
  finish(true);
  assert.equal((await first).outcome, "superseded");
  assert.equal(video.played, 2);
  assert.equal(player.getSnapshot().loadId, 2);
});

test("pause while preparing suppresses autoplay and blocked play is not success", async () => {
  let finish!: (value: boolean) => void;
  const { player, load, video } = desktop(id => id === "a" ? new Promise(resolve => { finish = resolve; }) : undefined);
  const starting = load(0);
  assert.equal(player.checkIntent("change", player.getSnapshot()), "busy");
  assert.equal(player.checkIntent("pause", player.getSnapshot()), "ready");
  await player.transport("pause");
  finish(true);
  await starting;
  assert.equal(video.played, 0);
  assert.equal(player.getSnapshot().phase, "paused");
  video.blocked = true;
  assert.equal((await load(1)).outcome, "blocked");
  assert.equal(player.getSnapshot().activeTrackId, "b");
  assert.equal(player.getSnapshot().playWhenReady, false);
});

test("desktop policy preserves strict previous threshold, repeat and bounded shuffle", async () => {
  const { player, load, video } = desktop();
  await load(1);
  for (const ms of [2999, 3000, 3001]) {
    video.currentTime = ms / 1000;
    assert.equal(player.step(-1, false, false).kind, ms > 3000 ? "restart" : "select");
  }
  await player.setMode("single");
  assert.deepEqual(player.step(1, false, false), { kind: "select", index: 2, source: "queue" });
  assert.deepEqual(player.step(1, true, false), { kind: "select", index: 1, source: "repeat" });
  assert.equal(player.step(1, true, false).kind, "none");
  await load(2);
  await player.setMode("order");
  assert.equal(player.step(1, false, false).kind, "boundary");
  assert.deepEqual(player.step(1, false, true), { kind: "select", index: 0, source: "preview" });
  await player.setMode("all");
  assert.deepEqual(player.step(1, false, false), { kind: "select", index: 0, source: "queue" });
  await player.setMode("shuffle");
  await load(1);
  for (const random of [0, .5, .999]) {
    const next = player.step(1, false, false, () => random);
    assert.ok(next.kind === "select" && next.index !== 1);
  }
});

test("queue snapshots retain source order and reject stale edits and seeks", async () => {
  const { player, load, video } = desktop();
  await load(1, { tracks: [tracks[1], tracks[0]] });
  const first = player.getSnapshot();
  player.reconcileLibrary(["a", "b", "c"]);
  video.currentTime = 20;
  player.observe();
  assert.equal(player.getSnapshot().playbackRevision, first.playbackRevision);
  assert.equal(player.getSnapshot().queue, first.queue);
  player.enqueue(["c", "c", "b"], true);
  assert.deepEqual(player.getSnapshot().queue, ["b", "c", "a"]);
  assert.equal(player.editQueue(() => [], first.queueRevision), false);
  assert.equal((await player.transport("seek", 1500, first.playbackRevision)).outcome, "conflict");
  assert.equal(video.currentTime, 20);
  player.relocate(id => id === "b" ? "moved" : id);
  assert.equal(player.getSnapshot().activeTrackId, "moved");
  assert.equal(player.getSnapshot().index, 0);
});

test("unavailable items are skipped once, forwards before backwards", () => {
  const excluded = new Set(["b"]);
  assert.equal(recoveryCandidate(tracks, "b", excluded)?.id, "c");
  excluded.add("c");
  assert.equal(recoveryCandidate(tracks, "b", excluded)?.id, "a");
  excluded.add("a");
  assert.equal(recoveryCandidate(tracks, "b", excluded), undefined);
});

test("preview gain does not overwrite user settings; paused restore seeks without starting", async () => {
  const { player, load, video } = desktop();
  player.setLevel(.6, true);
  await player.applyGain(.5);
  assert.equal(video.volume, .3);
  assert.equal(video.muted, true);
  assert.equal(player.getSnapshot().volume, .6);
  await load(1, { context: "preview" });
  const old = player.getSnapshot();
  await load(0, { context: "restore", positionMs: 23150, autoplay: false });
  assert.equal(video.currentTime, 23.15);
  assert.equal(video.paused, true);
  assert.equal(player.getSnapshot().preview, false);
  assert.ok(player.getSnapshot().playbackRevision > old.playbackRevision);
  await player.clearSelection();
  assert.equal(player.getSnapshot().activeTrackId, undefined);
  assert.deepEqual(player.getSnapshot().queue, ["a", "b", "c"]);
});

test("old element and delayed metadata cannot overwrite new selection; release detaches listeners", async () => {
  const { player, load, audio, video } = desktop();
  video.readyState = 0;
  await load(0, { autoplay: false, positionMs: 18000 });
  await load(1, { track: tracks[1], autoplay: false });
  video.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(video.currentTime, 0);
  const snapshot = player.getSnapshot();
  video.dispatchEvent(new Event("ended"));
  assert.equal(player.getSnapshot(), snapshot);
  player.release();
  player.release();
  audio.dispatchEvent(new Event("play"));
  assert.equal(player.getSnapshot(), snapshot);
});

test("sleep timer pauses just the active output and cleanup prevents a second firing", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { player, load, video } = desktop();
  await load(1);
  await player.setSleep(1);
  let fired = 0;
  player.scheduleSleep(() => fired++);
  player.scheduleSleep(() => fired++);
  t.mock.timers.tick(60000);
  assert.equal(video.paused, true);
  assert.equal(fired, 1);
  assert.equal(player.getSnapshot().sleepTimerMinutes, 0);
});

function native(patch: Partial<NativePlaybackState> = {}): NativePlaybackState {
  return { backend: "media3", mediaId: "b", queue: ["a", "b"], queueRevision: 4, index: 1, playing: true,
    playWhenReady: true, positionMs: 150, durationMs: 54000, bufferedMs: 400, playbackState: 3,
    repeatMode: 2, shuffle: false, volume: .55, error: null, sampledAtMs: 100, sleepRemainingMs: 0,
    serviceEpoch: "12345", snapshotSequence: 3, ...patch };
}

test("native sparse snapshots never borrow a queue from another service or revision", () => {
  const original = native();
  const sparse = native({ queue: undefined, snapshotSequence: 4 });
  assert.equal(mergeNativeSnapshot(original, sparse)?.queue, original.queue);
  assert.equal(mergeNativeSnapshot(original, { ...sparse, queueRevision: 5 }), undefined);
  assert.equal(mergeNativeSnapshot(original, { ...sparse, serviceEpoch: "23456" }), undefined);
  assert.deepEqual(mergeNativeSnapshot(original, { ...sparse, queue: [] })?.queue, []);
  assert.equal(mergeNativeSnapshot(original, native({ snapshotSequence: 2 })), original);
  assert.equal(mergeNativeSnapshot(original, native({ sampledAtMs: 99 })), original);
  assert.equal(mergeNativeSnapshot(original, native({ serviceEpoch: "12344", sampledAtMs: 120 })), original);
});

test("Media3 remains queue owner across reconnection and next is delegated only once", async () => {
  const calls: string[] = [];
  const state = native();
  const player = new PlaybackController(new Media3Backend({
    state, command: async action => { calls.push(action); return state; },
  }));
  player.acceptService(serviceSnapshot(state));
  const first = player.getSnapshot();
  player.reconcileLibrary(["c"]);
  assert.equal(player.getSnapshot(), first);
  assert.equal(player.step(1, true, false).kind, "none");
  assert.equal(player.step(1, false, false).kind, "delegated");
  const unexpected = () => assert.fail("delegated playback must not also advance locally");
  await player.advance(1, false, { preview: false, select: unexpected, cuePreview: unexpected, ended: unexpected, boundary: unexpected });
  player.acceptService(serviceSnapshot(native({ mediaId: "a", index: 0, sampledAtMs: 101 })));
  assert.equal(player.getSnapshot().queueRevision, first.queueRevision + 1);
  player.acceptService(serviceSnapshot(native({ serviceEpoch: "22345", sampledAtMs: 102 })));
  assert.equal(player.getSnapshot().backendEpoch, first.backendEpoch + 1);
  assert.deepEqual(calls, ["next"]);
});

test("Media3 prepares, restores and applies fades without claiming playback from an accepted command", async () => {
  const calls: [string, Record<string, unknown> | undefined][] = [];
  const player = new PlaybackController(new Media3Backend({
    command: async (action, args) => { calls.push([action, args]); return native({ playing: false, playbackState: 2 }); },
  }));
  assert.equal((await player.load(request(1))).outcome, "accepted");
  await player.load(request(1, { context: "restore", autoplay: false, positionMs: 4532 }));
  await player.load(request(1, { context: "preview" }));
  player.setLevel(.6, true);
  await player.applyGain(.5);
  await player.applyGain(1);
  await player.setMode("shuffle");
  await player.setSleep(2);
  assert.deepEqual(calls.map(call => call[0]), ["load", "restorePaused", "preview", "fadeVolume", "volume", "repeat", "sleep"]);
  assert.equal(calls[1][1]?.positionMs, 4532);
  assert.equal(calls[3][1]?.volume, 0);
  assert.equal(calls[6][1]?.milliseconds, 120000);
  assert.equal(player.getSnapshot().loopMode, "all");
});

test("Media3 coalesces overlapping reads and refreshes only state on service restart", async t => {
  const requests: { action: string; knownQueueRevision: number }[] = [];
  const replies = [
    native({ playing: false }),
    native({ queue: undefined, playing: false, serviceEpoch: "55555" }),
    native({ mediaId: "c", index: 0, queue: ["c"], playing: false, serviceEpoch: "55555", snapshotSequence: 4 }),
  ];
  const globals = {
    navigator: { userAgent: "Android" },
    document: { hidden: false },
    window: { __TAURI_INTERNALS__: { invoke: async (_cmd: string, {request}: {request: typeof requests[number]}) => {
      requests.push(request);
      return replies.shift();
    } } },
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const bridge = platformPlaybackAdapter()!;
  await Promise.all([bridge.command("state"), bridge.command("state")]);
  const updated = await bridge.command("next");
  assert.deepEqual(updated.queue, ["c"]);
  assert.deepEqual(requests.map(r => [r.action, r.knownQueueRevision]), [["state", -1], ["next", 4], ["state", -1]]);
});

test("late preparation errors are superseded; paused observations do not keep rendering", async () => {
  let reject!: (error: Error) => void;
  const { player, load } = desktop(id => id === "a" ? new Promise((_, fail) => { reject = fail; }) : undefined);
  const obsolete = load(0);
  await load(1, { autoplay: false });
  const current = player.getSnapshot();
  reject(new Error("device removed"));
  assert.equal((await obsolete).outcome, "superseded");
  player.observe();
  assert.equal(player.getSnapshot(), current);
});

test("queue commands route preview and normal ends separately and reject an obsolete revision", async () => {
  const { player, load } = desktop();
  await load(1);
  const calls: string[] = [];
  const actions = {
    preview: true,
    cuePreview: async (queue: readonly string[]) => { calls.push("preview:" + queue.join()); },
    ended: () => { calls.push("ended"); },
    boundary: async () => { calls.push("boundary"); },
    select: async (id: string) => { calls.push("select:" + id); return true; },
  };
  const revision = player.getSnapshot().playbackRevision;
  await player.advance(1, false, actions, revision);
  actions.preview = false;
  await player.advance(1, true, actions);
  await player.advance(1, true, actions);
  await player.setMode("order");
  assert.equal(await player.advance(1, false, actions, revision), "conflict");
  assert.deepEqual(calls, ["preview:c,a,b", "ended", "select:c"]);
});

test("a cancelled preview cannot replace the active source or trigger a service command", async () => {
  const { player, load, video } = desktop();
  await load(2);
  const before = player.getSnapshot();
  const stale = await load(1, { context: "preview", valid: () => false });
  assert.equal(stale.outcome, "superseded");
  assert.equal(player.getSnapshot(), before);
  assert.equal(video.src, "c");
  assert.equal(player.capabilities.clock, "performance");
  const delegated = new PlaybackController(new Media3Backend({ command: async () => assert.fail("stale preview") }));
  assert.equal((await delegated.load(request(1, { context: "preview", valid: () => false }))).outcome, "superseded");
});
