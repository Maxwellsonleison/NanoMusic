import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AnnualPlayback, chapterQueue, type AnnualPlayer, type PlaybackSnapshot } from "../src/lib/annualPlayback.ts";
import { summarizeYear } from "../src/lib/listeningYear.ts";
import { ListeningTracker } from "../src/lib/listeningTracker.ts";

const track = (id: string) => ({ id, nativePath: id, url: id, title: id, artist: id, favorite: false });
const [a, b, c, d] = ["original", "champion", "repeat", "night"].map(track);
const saved = { track: a, queue: [b, a], position: 42.25, playing: true, counted: true };

function fixture(t: TestContext, initial: PlaybackSnapshot = saved) {
  let now = 0;
  t.mock.method(performance, "now", () => now += 50);
  let state = { ...initial };
  const gains: number[] = [], loads: string[] = [], starts: number[] = [];
  const host: AnnualPlayer = {
    snapshot: () => ({ ...state }),
    gain: async value => { gains.push(value); },
    pause: async () => { state.playing = false; },
    resume: async () => { starts.push(gains.at(-1)!); state.playing = true; },
    load: async (next, preview, valid) => {
      assert.equal(valid(), true);
      loads.push(next.track!.id);
      starts.push(gains.at(-1)!);
      if (preview && next.track!.id === "missing") return false;
      state = { ...next };
      return true;
    },
    clear: async queue => { state = { queue, position: 0, playing: false }; },
    failed: error => assert.fail(String(error)),
  };
  return { host, session: new AnnualPlayback(() => host, 0), gains, loads, starts };
}

test("annual music follows featured tracks, filters missing audio and leaves rankings unchanged", () => {
  const at = (day: number, hour: number) => new Date(2026, 3, day, hour).getTime();
  const report = summarizeYear([b, c, d].map((item, i) => ({
    path: item.id, title: item.title, artist: item.artist, album: item.title, segments: [],
    plays: [[at(1, 12), at(2, 15), at(3, 19)], [at(3, 16), at(3, 17)], [at(4, 4)]][i].map(n => [n, 1000]),
  })));
  const local = new Map([b,c,d].map(item => [item.id, item]));
  const pick = (id: string) => chapterQueue(report, id, local).map(t => t.id);
  assert.deepEqual(pick("song"), [b.id,c.id,d.id]);
  assert.deepEqual(pick("loop"), [c.id,d.id,b.id]);
  assert.equal(pick("night")[0], d.id);
  assert.equal(pick("artist")[0], b.id);
  assert.equal(pick("album")[0], b.id);
  assert.equal(chapterQueue(report, "playlist", local, report.songs[2])[0].id, d.id);
  local.delete(b.id);
  assert.deepEqual(pick("song"), [c.id,d.id]);
  assert.deepEqual(report.songs.map(s => s.path), [b.id,c.id,d.id]);
});

test("the artist reveal and chart keep the same artist cue even when the top song differs", () => {
  const day = +new Date(2026, 1, 1, 10);
  const report = summarizeYear([
    { path: b.id, artist: b.artist, title: b.title, plays: [[day, 10], [day+10, 10]], segments: [] },
    { path: c.id, artist: c.artist, title: c.title, plays: [[day+30, 100]], segments: [] },
  ]);
  const local = new Map([b,c].map(item => [item.id, item]));
  assert.equal(chapterQueue(report, "artist", local)[0], c);
  assert.deepEqual(chapterQueue(report, "artists", local), chapterQueue(report, "artist", local));
  assert.equal(chapterQueue(report, "song", local)[0], b);
});

test("switches at zero gain, continues identical tracks and restores the interrupted queue", async t => {
  const { session, gains, loads, starts, host } = fixture(t);
  await session.cue([b,c]);
  const cut = gains.indexOf(0);
  assert.ok(cut > 1 && gains.length > cut + 2);
  assert.ok(gains.every((v, i) => v >= 0 && v <= 1 && (i === 0 || (i <= cut ? v < gains[i-1] : v > gains[i-1]))));
  const size = gains.length;
  await session.cue([b,c]);
  assert.equal(gains.length, size);
  await session.cue([]);
  assert.equal(host.snapshot().playing, false);
  await session.cue([b,c]);
  await session.close();
  assert.deepEqual(loads, [b.id,a.id]);
  assert.deepEqual(starts, [0,0,0]);
  assert.deepEqual(host.snapshot(), saved);
  assert.equal(session.gain, 1);
  assert.equal(session.active, false);
});

test("skips inaccessible tracks, coalesces navigation and never starts a paused original", async t => {
  const initial = { ...saved, playing: false };
  const { session, host, loads } = fixture(t, initial);
  void session.cue([b]);
  void session.cue([c]);
  await session.cue([track("missing"),d]);
  await session.close();
  assert.deepEqual(loads, ["missing", d.id, a.id]);
  assert.deepEqual(host.snapshot(), initial);
});

test("an exit during an in-flight load leaves an initially idle player empty", async t => {
  const idle = { queue: [b,c], playing: false, position: 0 };
  const { session, host } = fixture(t, idle);
  const load = host.load;
  let exit: Promise<void> | undefined;
  host.load = async (...args) => {
    const started = await load(...args);
    exit = session.close();
    return started;
  };
  await session.cue([c]);
  await exit;
  assert.deepEqual(host.snapshot(), idle);
  assert.equal(session.gain, 1);
});

test("normal player selection cancels a pending restoration", async t => {
  const { session, loads } = fixture(t);
  await session.cue([c]);
  const closing = session.close();
  session.discard();
  await closing;
  assert.deepEqual(loads, [c.id]);
  assert.equal(session.gain, 1);
});

test("report previews and restoring playback never add starts or preview time", () => {
  let now = 0;
  const plays: string[] = [], spans: number[] = [];
  const tracker = new ListeningTracker((_, start, end) => spans.push(end-start), path => plays.push(path), () => now);
  tracker.select(a.id); tracker.resume();
  now = 1000;
  const counted = tracker.counted;
  tracker.select(undefined); tracker.resume();
  now = 8000;
  tracker.select(a.id, counted); tracker.resume();
  now = 10000;
  tracker.stop();
  assert.deepEqual(plays, [a.id]);
  assert.deepEqual(spans, [1000,2000]);
});
