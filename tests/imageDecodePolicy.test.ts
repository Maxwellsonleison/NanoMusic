import assert from "node:assert/strict";
import test from "node:test";
import { imageDecodingMode } from "../src/lib/imageDecodePolicy.ts";

test("Mac cached posters avoid persistent async decoder queues", () => {
  assert.equal(imageDecodingMode("MacIntel"), "sync");
  assert.equal(imageDecodingMode("MacPPC"), "sync");
  assert.equal(imageDecodingMode("Win32"), "async");
  assert.equal(imageDecodingMode("Linux x86_64"), "async");
});
