import test from "node:test";
import assert from "node:assert/strict";
import { selectMacTracks, selectedMacTracks } from "../src/lib/macTrackSelection.ts";
const ids = ["c", "a", "b", "d"];
test("range selection follows visible order in both directions", () => {
  assert.deepEqual([...selectMacTracks(ids, new Set(["a"]), "a", "d", true)], ["a", "b", "d"]);
  assert.deepEqual([...selectMacTracks(ids, new Set(["b"]), "b", "c", true)], ["c", "a", "b"]);
});
test("command selection toggles without losing other selected rows", () => {
  assert.deepEqual([...selectMacTracks(ids, new Set(["c", "b"]), "c", "a", false, true)], ["c", "b", "a"]);
  assert.deepEqual([...selectMacTracks(ids, new Set(["c", "b"]), "c", "b", false, true)], ["c"]);
});
test("command-shift extends an existing disjoint selection", () => {
  assert.deepEqual([...selectMacTracks(ids, new Set(["c"]), "b", "d", true, true)], ["c", "b", "d"]);
});
test("filtered selections cannot leak hidden rows into queue or batch actions", () => {
  const tracks = [{ id:"b" }, { id:"a" }];
  assert.deepEqual(selectedMacTracks(tracks, new Set(["a", "missing", "b"])), tracks);
});
test("unknown targets do not change selection; stale anchors start at first row", () => {
  assert.deepEqual([...selectMacTracks(ids, new Set(["a"]), "a", "hidden")], ["a"]);
  assert.deepEqual([...selectMacTracks(ids, new Set(), "filtered-out", "a", true)], ["c", "a"]);
});
