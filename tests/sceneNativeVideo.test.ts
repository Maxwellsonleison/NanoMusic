import assert from "node:assert/strict";
import test from "node:test";

import { nativeVideoTimingManifestFromProbe } from "../scripts/scene-native-video.ts";

test("builds a zero-based Native frame manifest from decoded presentation timestamps", () => {
  assert.deepEqual(nativeVideoTimingManifestFromProbe({ frames: [
    { best_effort_timestamp_time: "0.083333" },
    { best_effort_timestamp_time: "0.100000" },
  ] }), {
    formatVersion: 1,
    frames: [
      { file: "frame_000000.png", presentationTimestampSeconds: 0.083333 },
      { file: "frame_000001.png", presentationTimestampSeconds: 0.1 },
    ],
  });
});

test("rejects missing timestamps and orders decoder output by presentation time", () => {
  assert.throws(() => nativeVideoTimingManifestFromProbe({ frames: [{}] }), /timestamp/);
  assert.deepEqual(nativeVideoTimingManifestFromProbe({ frames: [
    { best_effort_timestamp_time: "1" },
    { best_effort_timestamp_time: "0.5" },
  ] }), {
    formatVersion: 1,
    frames: [
      { file: "frame_000000.png", presentationTimestampSeconds: 0.5 },
      { file: "frame_000001.png", presentationTimestampSeconds: 1 },
    ],
  });
});
