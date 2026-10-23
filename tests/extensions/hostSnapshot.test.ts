import test from "node:test";
import assert from "node:assert/strict";
import { PluginSnapshotPublisher } from "../../src/extensions/runtime/hostSnapshot.ts";
import type { VisualAdapterFrame } from "../../src/extensions/contracts/visuals.ts";

const frame = (): VisualAdapterFrame => ({
  analysisRef: { current: { source: "none", sourceActive: false, frequency: new Uint8Array(64), timeDomain: new Uint8Array(64), energy: 0, bass: 0, mid: 0, treble: 0, beat: 0 } },
  lyrics: [{ time: 0, text: "one" }, { time: 3, text: "two" }], lyricIndex: 0, text: "one",
  track: { title: "same title", artist: "artist" }, trackIdentity: "/private/a.mp3", playing: true, position: 0, duration: 10, sceneAudioIntensity: "off", macVideoPlayback: false,
});
const grants = { media: true, lyrics: true, audio: false };
test("lyrics and lines retain identity across 300 ticks; changing the active line retains the document", () => {
  const publisher = new PluginSnapshotPublisher(), source = frame(), first = publisher.read(source, 0, grants);
  for (let i = 1; i <= 300; i++) assert.equal(publisher.read({ ...source, position: i / 30 }, i, grants).lyrics, first.lyrics);
  const next = publisher.read({ ...source, lyricIndex: 1 }, 301, grants);
  assert.notEqual(next.lyrics, first.lyrics);
  assert.equal(next.lyrics?.lines, first.lyrics?.lines);
  assert.equal(next.lyrics?.revision, first.lyrics?.revision);
  source.lyrics[0].text = "mutated player input";
  assert.equal(first.lyrics?.lines[0].text, "one");
});
test("same-title tracks get distinct opaque tokens; new lyrics and denied capabilities invalidate cached input", () => {
  const publisher = new PluginSnapshotPublisher(), source = frame(), first = publisher.read(source, 0, grants);
  const next = publisher.read({ ...source, trackIdentity: "/private/b.mp3" }, 1, grants);
  assert.notEqual(first.media?.trackToken, next.media?.trackToken);
  assert.ok(!JSON.stringify(next).includes("/private/"));
  const revised = publisher.read({ ...source, lyrics: [{ time: 0, text: "replacement" }] }, 2, grants);
  assert.equal(revised.lyrics?.lines[0].text, "replacement");
  const denied = publisher.read(source, 3, { media: false, lyrics: false, audio: false });
  assert.equal(denied.media, null); assert.equal(denied.lyrics, null); assert.equal(denied.audio.active, false);
});
