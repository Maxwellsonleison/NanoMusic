import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewRange, rankedItems } from "../src/lib/listeningReview.ts";
import { ListeningTracker } from "../src/lib/listeningTracker.ts";

test("weeks start on local Monday and have exactly seven calendar days", () => {
  const range = reviewRange("week", 0, new Date(2026, 9, 14, 23, 30));
  assert.equal(new Date(range.startMs).getDate(), 12);
  assert.equal(new Date(range.startMs).getHours(), 0);
  assert.equal(new Date(range.endMs).getDate(), 19);
  assert.equal(range.dayBoundaries.length, 8);
  const sunday = reviewRange("week", 0, new Date(2026, 9, 18));
  assert.equal(sunday.startMs, range.startMs);
});
test("previous months handle leap years and year boundaries", () => {
  const range = reviewRange("month", -1, new Date(2024, 2, 31));
  assert.equal(new Date(range.startMs).getMonth(), 1);
  assert.equal(range.dayBoundaries.length, 30);
  assert.equal(new Date(range.endMs).getDate(), 1);
  const year = reviewRange("month", -1, new Date(2026, 0, 31));
  assert.equal(new Date(year.startMs).getFullYear(), 2025);
  assert.equal(new Date(year.startMs).getMonth(), 11);
});
test("local midnights remain midnight across daylight saving transitions", () => {
  const previous = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const range = reviewRange("week", 0, new Date(2026, 2, 8));
    assert.equal(range.dayBoundaries.length, 8);
    assert.ok(range.dayBoundaries.every(ms => new Date(ms).getHours() === 0));
    assert.equal(range.endMs - range.startMs, (7 * 24 - 1) * 3600000);
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
test("ranking switches metric without altering the source records", () => {
  const tracks = [{ plays: 10, listeningTimeMs: 100 }, { plays: 2, listeningTimeMs: 800 }];
  assert.equal(rankedItems(tracks, "time")[0], tracks[1]);
  assert.equal(rankedItems(tracks, "plays")[0], tracks[0]);
  assert.equal(tracks[0].plays, 10);
});
function trackerFixture() {
  let clock = 100;
  const segments: Array<[string, number, number]> = [];
  const plays: string[] = [];
  const tracker = new ListeningTracker((...segment) => segments.push(segment), path => plays.push(path), () => clock);
  return { tracker, segments, plays, advance: (ms: number) => { clock += ms; } };
}
test("selection and failed playback record nothing; a resume counts one play", () => {
  const f = trackerFixture(); f.tracker.select("a"); f.advance(3000); f.tracker.stop();
  assert.deepEqual(f.plays, []); assert.deepEqual(f.segments, []);
  f.tracker.resume(); f.advance(500); f.tracker.stop(); f.advance(10000); f.tracker.resume(); f.advance(300); f.tracker.stop();
  assert.deepEqual(f.plays, ["a"]);
  assert.deepEqual(f.segments, [["a",3100,3600],["a",13600,13900]]);
});
test("buffering and seeking exclude time, switching flushes the old song only once", () => {
  const f = trackerFixture(); f.tracker.select("a"); f.tracker.resume(); f.advance(3000); f.tracker.stop();
  f.advance(6000); f.tracker.resume(); f.advance(2000); f.tracker.select("b"); f.tracker.resume(); f.advance(500); f.tracker.flush(); f.tracker.stop();
  assert.deepEqual(f.plays, ["a","b"]);
  assert.deepEqual(f.segments, [["a",100,3100],["a",9100,11100],["b",11100,11600]]);
});
test("sleep gaps and backwards clocks are discarded; normal timing resumes", () => {
  const f = trackerFixture(); f.tracker.select("a"); f.tracker.resume(); f.advance(600000); f.tracker.flush();
  f.advance(-1000); f.tracker.flush(); assert.equal(f.segments.length, 0);
  f.advance(5000); f.tracker.stop(); assert.deepEqual(f.segments, [["a",599100,604100]]);
});

test("relinking an active file flushes its pending listening time under the new path", () => {
  const f = trackerFixture(); f.tracker.select("old"); f.tracker.resume(); f.advance(1200);
  f.tracker.relocate("other", "ignored"); f.tracker.relocate("old", "new"); f.tracker.stop();
  assert.deepEqual(f.segments, [["new",100,1300]]); assert.deepEqual(f.plays, ["old"]);
});
