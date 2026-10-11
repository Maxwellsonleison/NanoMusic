import { test } from "node:test";
import assert from "node:assert/strict";
import { macAudioDuration } from "../src/lib/macAudioDuration.ts";
test("local Ogg uses sample-based metadata rather than WKWebView's VBR estimate", () => {
  assert.equal(macAudioDuration(335,{nativePath:"/音乐库/I hate me.ogg",duration:261.264}),261.264);
  assert.equal(macAudioDuration(335,{nativePath:"/音乐库/Test.OGG",duration:261.264}),261.264);
});
test("other formats and unindexed media retain browser duration", () => {
  for(const nativePath of ["test.mp3","test.m4a","test.flac",undefined]) assert.equal(macAudioDuration(335,{nativePath,duration:261.264}),335);
  assert.equal(macAudioDuration(335),335);
});
test("missing or invalid Ogg metadata falls back without invalid progress ranges", () => {
  for(const duration of [undefined,NaN,0,-1]) assert.equal(macAudioDuration(335,{nativePath:"test.ogg",duration}),335);
  assert.equal(macAudioDuration(Infinity),0);
  assert.equal(macAudioDuration(NaN,{nativePath:"test.ogg",duration:261}),261);
});
