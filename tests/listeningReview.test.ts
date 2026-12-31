import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewRange, rankedItems } from "../src/lib/listeningReview.ts";
import { summarizeYear, yearRange, type YearTrack } from "../src/lib/listeningYear.ts";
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
  const tracker = new ListeningTracker((path, start, end) => segments.push([path, start, end]), path => plays.push(path), () => clock);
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

function song(path: string, data: Partial<YearTrack> = {}): YearTrack {
  return { path, title: path, artist: "Artist", plays: [], segments: [], ...data };
}

test("year range is a local calendar year, with a partial current year", () => {
  const start = +new Date(2024, 0, 1);
  const end = +new Date(2025, 0, 1);
  assert.deepEqual(yearRange(2024, end + 1000), { startMs: start, endMs: end });
  assert.deepEqual(yearRange(2024, start + 6500), { startMs: start, endMs: start + 6500 });
  assert.equal(summarizeYear([]).days, 0);
});

test("annual report splits real duration across DST, months and seasons, with no extra starts", () => {
  const previous = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const midnight = +new Date(2024, 2, 1);
    const spring = +new Date(2024, 2, 10);
    const monday = +new Date(2024, 2, 11);
    const report = summarizeYear([song("a", {
      plays: [[midnight - 100, 5000]],
      segments: [[midnight - 100, midnight + 500], [spring, monday + 1]],
    })]);
    assert.equal(report.ms, 5000 + 600 + 23 * 3600000 + 1);
    assert.equal(report.estimated, 5000);
    assert.equal(report.days, 4);
    assert.equal(report.streak, 2);
    assert.equal(report.plays, 1);
    assert.equal(report.months[1].ms, 5100);
    assert.equal(report.months[2].plays, 0);
    assert.equal(report.seasons[0]?.ms, report.months[2].ms);
    assert.equal(report.seasons[3]?.ms, 5100);
    assert.equal(report.peak.stamp, spring);
    assert.equal(report.loop, undefined);
    assert.equal(report.night, undefined);
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test("annual song and loop use starts, artists and albums use time, night uses local clock before 05:00", () => {
  const morning = +new Date(2026, 0, 1, 4, 59);
  const later = +new Date(2026, 0, 2, 1, 30);
  const report = summarizeYear([
    song("a", { album: "Live", plays: [[later, 0], [morning, 500], [morning + 60000, 0]] }),
    song("b", { album: "Live", artist: "B", plays: [[later, 3000]] }),
    song("c", { album: "Live", artist: "B", segments: [[later, later + 2000]] }),
    song("d", { artist: "未知艺术家", plays: [[later, 9000]] }),
  ]);
  assert.equal(report.songs[0].path, "a");
  assert.equal(report.songs[0].first, morning);
  assert.equal(report.loop?.plays, 2);
  assert.equal(report.artists[0].name, "B");
  assert.equal(report.months[0].winner.name, "B");
  assert.equal(report.albums.length, 2);
  assert.equal(report.albums[0].ms, 5000);
  assert.equal(report.night?.stamp, morning);
  assert.equal(report.plays, 5);
  assert.equal(report.ms, 14500);
});

test("report can display explicit compilation credits without editing library metadata", () => {
  const source = song("a", { title: "Singer - Title", artist: "精选50首 《歌曲》", plays: [[Date.now(), 0]] });
  const report = summarizeYear([source]);
  assert.equal(report.artists[0].name, "Singer");
  assert.equal(report.songs[0].title, "Title");
  assert.equal(source.title, "Singer - Title");
  assert.equal(report.albums.length, 0);
});

import { latestReportYear, loadYear, missingYears, packYear, unpackYear, scheduleAnnualArchives } from "../src/lib/annualArchive.ts";

test("annual reports open at local midnight on December 15 and remain available after New Year", () => {
  for (const year of [2027, 2028]) {
    const opening = new Date(year, 11, 15);
    assert.equal(latestReportYear(new Date(+opening - 1)), year - 1);
    assert.equal(latestReportYear(opening), year);
    assert.equal(latestReportYear(new Date(year, 11, 31, 23, 59)), year);
    assert.equal(latestReportYear(new Date(year + 1, 0, 1)), year);
    assert.equal(latestReportYear(new Date(year + 1, 5, 15)), year);
    assert.deepEqual(missingYears(+new Date(year, 0, 1), [], +opening), []);
  }
});

test("unreleased reports skip history reads, past reports use archives and December reports stay live", async () => {
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  const reads: number[] = [];
  const invoke = async (cmd: string, args: { endMs: number; request: { year: number } }) => {
    if (cmd === "annual_archive") {
      reads.push(args.request.year);
      return packYear(summarizeYear([]));
    }
    assert.equal(cmd, "get_listening_year");
    reads.push(args.endMs);
    return [];
  };
  Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: { invoke } }, configurable: true });
  try {
    const before = new Date(2027, 11, 14, 23, 59);
    const opening = new Date(2027, 11, 15);
    const later = new Date(2027, 11, 29);
    await assert.rejects(loadYear(2027, before), RangeError);
    await assert.rejects(loadYear(2028, opening), RangeError);
    assert.deepEqual(reads, []);
    await loadYear(2026, before);
    await loadYear(2027, opening);
    await loadYear(2027, later);
    await loadYear(2027, new Date(2028, 0, 1));
    assert.deepEqual(reads, [2026, +opening, +later, 2027]);
  } finally {
    if (old) Object.defineProperty(globalThis, "window", old);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("repeat days rank one peak per song, allowing multiple songs on a single date", () => {
  const a = +new Date(2026, 0, 1), b = +new Date(2026, 0, 2);
  const report = summarizeYear([
    song("A", { plays: [[a, 0], [a+1, 0], [a+2, 0], [b, 0], [b+1, 0], [b+2, 0], [b+3, 0]] }),
    song("B", { plays: [[b, 0], [b+1, 0]], segments: [[b, b+500]] }),
    song("C", { plays: [[a, 0], [a+1, 0], [b, 0], [b+1, 0]], segments: [[b, b+600]] }),
    song("D", { plays: [[a, 1], [a+1, 1]] }),
    song("E", { plays: [[b, 8000]] }),
  ]);
  assert.equal(report.loop, report.loops[0]);
  assert.deepEqual(report.loops.map(d => [d.song.path, d.stamp, d.plays]), [
    ["A", b, 4], ["C", b, 2], ["B", b, 2],
  ]);
  const restored = unpackYear(packYear(report));
  assert.deepEqual(restored, report);
  assert.equal(restored.loop, restored.loops[0]);
  for (const day of restored.loops) assert.ok(restored.songs.includes(day.song));
  assert.deepEqual(summarizeYear([song("solo", { plays: [[a, 0], [b, 0]] })]).loops, []);
});

test("legacy archives can show matching repeat days without rewriting saved songs", async () => {
  const year = new Date().getFullYear() - 1;
  const day = +new Date(year, 1, 1);
  const rows = [1, 2, 3].map(id => song(String(id), {
    historyId: id, plays: [[day, 100], [day+1, 100-id]],
  }));
  const snapshot = packYear(summarizeYear(rows));
  delete snapshot.loops;
  assert.equal(unpackYear(snapshot).loops.length, 1);
  const old = Object.getOwnPropertyDescriptor(globalThis, "window");
  const invoke = async (cmd: string) => cmd === "annual_archive" ? snapshot : rows;
  Object.defineProperty(globalThis, "window", { value: { __TAURI_INTERNALS__: { invoke } }, configurable: true });
  try {
    rows[1].title = "updated";
    const report = await loadYear(year);
    assert.equal(report.loops.length, 3);
    assert.equal(report.loops[1].song, report.songs[1]);
    assert.equal(report.loops[1].song.title, "2");
    assert.equal(snapshot.loops, undefined);
    rows[0].plays.push([day+3, 120]);
    const changed = await loadYear(year);
    assert.deepEqual(changed.loops, [changed.loop]);
    assert.equal(changed.loop?.plays, 2);
  } finally {
    if (old) Object.defineProperty(globalThis, "window", old);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

test("session spans pauses and report previews, and only a real switch is skipped", () => {
  let now = 100;
  const sessions: import("../src/lib/listeningTracker.ts").ListeningSession[] = [];
  const intervals: [string | undefined, number][] = [];
  const ends: [string,string][] = [];
  const tracker = new ListeningTracker((_, a, b, id) => intervals.push([id,b-a]),
    (_, session) => sessions.push(session), () => now, (id, _, reason) => ends.push([id,reason]));
  tracker.select("a", false, "favorites"); tracker.resume("single", 5);
  now += 1200; tracker.stop(); now += 2000; tracker.resume();
  now += 1000; tracker.setPreview(true); tracker.resume();
  now += 4000; tracker.setPreview(false); tracker.resume();
  now += 200; tracker.select("b"); tracker.resume(); now += 3000; tracker.end("ended");
  tracker.select("c"); tracker.end("closed");
  assert.equal(sessions.length,2);
  const [a,b] = sessions;
  assert.equal(a.source, "favorites"); assert.equal(a.durationMs,5000); assert.equal(a.repeatMode,"single");
  assert.equal(a.startedMs,100); assert.notEqual(a.id,b.id);
  assert.deepEqual(intervals, [[a.id,1200],[a.id,1000],[a.id,200],[b.id,3000]]);
  assert.deepEqual(ends,[[a.id,"skip"],[b.id,"ended"]]);
});

test("archive freezes ranking, local dates and shared song objects across timezone changes", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "Asia/Shanghai";
    const a = +new Date(2028, 1, 29, 0, 5);
    const b = +new Date(2028, 6, 10, 12);
    const report = summarizeYear([song("a",{historyId:1,album:"Album",plays:[[a,0],[a+6000,0]],segments:[[a,a+5000]]}),
      song("b",{historyId:2,plays:[[b,1000]]})]);
    const saved = packYear(report);
    assert.deepEqual(unpackYear(saved),report);
    process.env.TZ = "America/Los_Angeles";
    saved.songs[0].path = "nanomusic-history:1";
    const restored = unpackYear(saved);
    assert.equal(new Date(restored.night!.stamp).getDate(),29);
    assert.equal(new Date(restored.night!.stamp).getHours(),0);
    assert.equal(restored.loop!.song,restored.songs[0]);
    assert.equal(restored.artists[0].song,restored.songs[0]);
    assert.equal(restored.months[1].winner!.song,restored.songs[0]);
    assert.equal(restored.seasons[3]!.song,restored.songs[0]);
    assert.equal(restored.night!.song.path,"nanomusic-history:1");
    assert.equal(restored.seasons.filter(Boolean).length,2);
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});

test("archive scheduler backfills only completed years with records and waits for Android import", async () => {
  const now = Date.now(), year = new Date(now).getFullYear();
  const first = +new Date(year-3,0,1);
  assert.deepEqual(missingYears(first,[year-2],now),[year-1,year-3]);
  assert.deepEqual(missingYears(null,[],now),[]);
  const saved: number[] = [];
  const old = ["window","document"].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)] as const);
  const invoke = async (cmd:string, args:any) => {
    if (cmd === "get_listening_year") return args.startMs === first ? [song("a",{historyId:1,plays:[[first,0]]})] : [];
    if (args.request.action === "pending") return { first, saved:[year-2] };
    saved.push(args.request.year);
  };
  const doc = Object.assign(new EventTarget(), {hidden:false});
  Object.defineProperty(globalThis,"document",{value:doc,configurable:true});
  Object.defineProperty(globalThis,"window",{value:{__TAURI_INTERNALS__:{invoke},clearInterval},configurable:true});
  const stop = scheduleAnnualArchives(true,async()=>{});
  try {
    assert.deepEqual(saved,[]);
    doc.dispatchEvent(new Event("nanomusic:listening-synced"));
    await new Promise(resolve=>setImmediate(resolve));
    doc.dispatchEvent(new Event("nanomusic:listening-synced"));
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(saved,[year-3]);
  } finally {
    stop();
    for (const [k,v] of old) { if(v) Object.defineProperty(globalThis,k,v); else Reflect.deleteProperty(globalThis,k); }
  }
});
