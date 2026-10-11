import { test } from "node:test";
import assert from "node:assert/strict";
import { spatialLyricsUpdate, normalizeMacLyrics } from "../src/lib/macLyrics.ts";

const first = [{ time: 0, text: "I hate me" }];
test("LRC arriving at index zero refreshes a paused Mac spatial theme", () => {
  assert.equal(spatialLyricsUpdate(true, [], 0, first, 0), "replace");
  assert.equal(spatialLyricsUpdate(true, first, 0, first, 0), undefined);
});
test("track replacement and missing lyrics discard the old spatial textures", () => {
  assert.equal(spatialLyricsUpdate(true, first, 0, [{ time: 0, text: "舍离去" }], 0), "replace");
  assert.equal(spatialLyricsUpdate(true, first, 0, [], 0), "replace");
  assert.equal(spatialLyricsUpdate(true, first, 8, first, 9), "advance");
});
test("Windows retains index-driven spatial updates", () => {
  assert.equal(spatialLyricsUpdate(false, [], 0, first, 0), undefined);
  assert.equal(spatialLyricsUpdate(false, [], 0, first, 1), "advance");
});
test("real Ogg LRC punctuation entities become plain text without changing timing or source", () => {
  const source = [{ time: 0, text: "I hate me - Lily.μ (リリー&#65381;ミュー)" }, { time: 7.07, text: "A &amp; B &#x1F3B5;" }];
  const normalized = normalizeMacLyrics(source);
  assert.deepEqual(normalized, [{ time: 0, text: "I hate me - Lily.μ (リリー･ミュー)" }, { time: 7.07, text: "A & B 🎵" }]);
  assert.ok(source[0].text.includes("&#65381;"));
});
test("malformed entities and markup remain text without introducing invalid Unicode", () => {
  const text = "&#1114112; &#xD800; &#0; &unknown; <script> &lt;b&gt;";
  assert.equal(normalizeMacLyrics([{ time: 0, text }])[0].text, "&#1114112; &#xD800; &#0; &unknown; <script> <b>");
});
