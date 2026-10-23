import test from "node:test";
import assert from "node:assert/strict";
import { playbackSeekPosition } from "../src/lib/playbackSeek.ts";

test("media seek keys clamp to duration and preserve unrelated keyboard actions", () => {
  for (const key of ["ArrowRight", "ArrowUp"]) assert.equal(playbackSeekPosition(key, 98, 100), 100);
  for (const key of ["ArrowLeft", "ArrowDown"]) assert.equal(playbackSeekPosition(key, 2, 100), 0);
  assert.equal(playbackSeekPosition("Home", 50, 100), 0);
  assert.equal(playbackSeekPosition("End", 50, 100), 100);
  assert.equal(playbackSeekPosition("PageUp", 50, 200), 70);
  assert.equal(playbackSeekPosition("PageDown", 50, 200), 30);
  for (const duration of [0, -1, NaN, Infinity]) assert.equal(playbackSeekPosition("End", 50, duration), undefined);
  for (const key of ["Tab", " ", "Enter", "m"]) assert.equal(playbackSeekPosition(key, 50, 100), undefined);
  assert.equal(playbackSeekPosition("ArrowRight", NaN, 100), 5);
});
