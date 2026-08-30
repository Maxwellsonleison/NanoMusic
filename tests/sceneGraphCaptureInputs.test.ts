import assert from "node:assert/strict";
import test from "node:test";
import { parseUserPropertyAssignments, parseWallClockEpoch } from "../scripts/sceneGraphCaptureInputs.ts";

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
