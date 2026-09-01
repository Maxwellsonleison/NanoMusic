import assert from "node:assert/strict";
import test from "node:test";
import { parseUserPropertyAssignments, parseWallClockEpoch, pcm16WavSpectrum } from "../scripts/sceneGraphCaptureInputs.ts";

test("Graph capture parses typed user-property assignments without changing WPE color strings", () => {
  assert.deepEqual(parseUserPropertyAssignments([
    "schemecolor=0.505882 0 0.407843",
    "showclock=false",
    "barcount=64",
    "label=Now playing",
  ]), {
    schemecolor: "0.505882 0 0.407843",
    showclock: false,
    barcount: 64,
    label: "Now playing",
  });
});

test("Graph capture rejects malformed and duplicate user-property assignments", () => {
  assert.throws(() => parseUserPropertyAssignments(["schemecolor"]), /name=value/);
  assert.throws(() => parseUserPropertyAssignments(["=red"]), /non-empty name/);
  assert.throws(() => parseUserPropertyAssignments(["x=1", "x=2"]), /duplicate/);
});

test("Graph capture accepts an ISO Native wall clock and rejects invalid input", () => {
  assert.equal(parseWallClockEpoch("2026-08-30T06:41:00.000Z"), "2026-08-30T06:41:00.000Z");
  assert.throws(() => parseWallClockEpoch("not-a-clock"), /wall clock/);
});

test("Graph capture extracts a bounded deterministic spectrum from PCM16 WAV", () => {
  const sampleRate = 4096;
  const frames = 4096;
  const bytes = new Uint8Array(44 + frames * 2);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, value: string) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  writeAscii(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); writeAscii(8, "WAVE");
  writeAscii(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  writeAscii(36, "data"); view.setUint32(40, frames * 2, true);
  for (let index = 0; index < frames; index += 1) view.setInt16(44 + index * 2, Math.round(Math.sin(2 * Math.PI * 128 * index / sampleRate) * 24_000), true);
  const first = pcm16WavSpectrum(bytes, 0.8);
  const second = pcm16WavSpectrum(bytes, 0.8);
  assert.equal(first.length, 64);
  assert.deepEqual(first, second);
  assert.ok(Math.max(...first) > 0.1);
  assert.ok(first.every((value) => value >= 0 && value <= 1));
});
