import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseAnimatedPreviews, EFFECT_PREVIEW_MAX_ACTIVE } from "../src/lib/effectPreviewPolicy.ts";
import type { ThemeId } from "../src/types.ts";

const visible: ThemeId[] = ["spatial", "ocean", "wave", "particles", "spectrum", "tunnel", "earth", "rain", "prism"];

test("no decoder slots are assigned while the panel, document or motion is inactive", () => {
  assert.deepEqual(chooseAnimatedPreviews(visible, ["wave"], 0, false), []);
});

test("visible focused and selected effects get priority within the decoder budget", () => {
  assert.deepEqual(chooseAnimatedPreviews(visible, ["wave", "ocean", "earth"], 0, true), ["wave", "ocean"]);
  assert.deepEqual(chooseAnimatedPreviews(["ocean", "wave"], ["earth", "external:1"], 0, true), ["ocean", "wave"]);
});

test("rotation gives every visible effect a preview without exceeding two players", () => {
  for (const priorities of [[], ["spatial"], ["rain"]]) {
    const seen = new Set<string>();
    for (let phase = 0; phase < visible.length; phase++) {
      const active = chooseAnimatedPreviews(visible, priorities, phase, true);
      assert.ok(active.length <= EFFECT_PREVIEW_MAX_ACTIVE);
      assert.equal(active.length, new Set(active).size);
      active.forEach(id => seen.add(id));
    }
    assert.deepEqual([...seen].sort(), [...visible].sort());
  }
});

test("removed and duplicate tiles do not consume stale decoder slots", () => {
  assert.deepEqual(chooseAnimatedPreviews([], ["wave"], 4, true), []);
  assert.deepEqual(chooseAnimatedPreviews(["ocean", "ocean"], ["ocean", "ocean"], 0, true), ["ocean"]);
});

test("canonical contribution IDs share the existing preview budget without builtin-name casts", () => {
  const ids = ["pkg/org.nanomusic.builtin/visual/wave", "pkg/org.nanomusic.builtin/visual/ocean", "pkg/org.nanomusic.external/visual/we-video"];
  assert.deepEqual(chooseAnimatedPreviews(ids, [ids[2]], 0, true), [ids[2], ids[0]]);
  assert.deepEqual(chooseAnimatedPreviews(ids.slice(0, 2), [ids[2]], 0, true), ids.slice(0, 2));
});
