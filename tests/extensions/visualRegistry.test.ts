import { test } from "node:test";
import assert from "node:assert/strict";
import { createVisualRegistry, findVisual, contributionKey, visualChoices } from "../../src/extensions/registry/visualRegistry.ts";
import { resolveVisualSelection, restoreLegacyVisualPreferences, chooseAutomaticVisual } from "../../src/extensions/registry/visualSelection.ts";
import { readFileSync } from "node:fs";
import type { ExternalVisualResource } from "../../src/lib/visualLibrary.ts";

const external: ExternalVisualResource[] = ["video", "web", "scene"].map(kind => ({
  id: `we-${kind}`, kind: kind as ExternalVisualResource["kind"], title: `Existing ${kind}`,
  libraryRoot: "/visuals", projectDirectory: `/visuals/${kind}`, entryPath: `/visuals/${kind}/entry`,
  supportsAudio: kind !== "video", previewPath: `/visuals/${kind}/preview.jpg`,
}));
const registry = createVisualRegistry(external, { fileUrl: path => `asset:${path}` });
const defaults = { theme: "spatial" as const, reduceMotion: false, macReducedMotion: false, viewportVersion: 0 };

test("Prism follows the original builtins and owns its lyrics", () => {
  assert.deepEqual(registry.map(item => item.legacyId), ["spatial", "ocean", "wave", "particles", "spectrum", "tunnel", "earth", "rain", "prism", "external:we-video", "external:we-web", "external:we-scene"]);
  assert.deepEqual(registry.filter(item => item.lyricMode === "host").map(item => item.legacyId), ["ocean", "wave", "particles", "tunnel"]);
  assert.deepEqual(visualChoices(registry, key => key).slice(-3).map(item => [item.label, item.detail, item.preview?.poster]), [
    ["Existing video", "Wallpaper Video", "asset:/visuals/video/preview.jpg"],
    ["Existing web", "Wallpaper Web", "asset:/visuals/web/preview.jpg"],
    ["Existing scene", "Wallpaper Scene · Preview", "asset:/visuals/scene/preview.jpg"],
  ]);
});

test("all legacy and canonical references resolve to the same original resource", () => {
  for (const item of registry) {
    assert.equal(findVisual(registry, item.id), item);
    assert.equal(findVisual(registry, item.legacyId), item);
    assert.equal(contributionKey(item.ref), item.id);
  }
  for (const resource of external) {
    const item = findVisual(registry, `external:${resource.id}`);
    assert.equal(item?.source === "external" && item.resource, resource);
  }
  assert.equal(findVisual(registry, "org.evil.renderer"), undefined);
});

test("opaque external IDs cannot collide with package separators or builtin aliases", () => {
  const values = ["spatial", "a/b", "a%2Fb", "a|b", "中文"];
  const items = createVisualRegistry(values.map(id => ({ ...external[0], id })));
  assert.equal(new Set(items.map(item => item.id)).size, items.length);
  for (const id of values) assert.equal(findVisual(items, `external:${id}`)?.ref.id, id);
});

test("empty folders and duplicate indexes retain builtins and one external record", () => {
  assert.equal(createVisualRegistry([]).length, 9);
  assert.equal(createVisualRegistry([external[0], external[0]]).length, 10);
  assert.equal(resolveVisualSelection(registry, { ...defaults, externalId: "missing" }).visual.legacyId, "spatial");
});

test("fixed, reduced-motion and external lyric rules match the frozen P0 condition matrix", () => {
  for (const item of registry.filter(item => item.source === "builtin")) {
    if (item.source !== "builtin") continue;
    for (const reduceMotion of [false, true]) for (const macReducedMotion of [false, true]) for (const resource of [undefined, ...external]) {
      const result = resolveVisualSelection(registry, { ...defaults, theme: item.builtinId, externalId: resource?.id, reduceMotion, macReducedMotion });
      const effective = reduceMotion ? "wave" : item.builtinId;
      const expectedLyrics = !macReducedMotion && !resource && !["spatial", "spectrum", "earth", "rain", "prism"].includes(effective);
      assert.equal(result.standaloneLyrics, expectedLyrics);
      assert.equal(result.staticLyrics, macReducedMotion);
      assert.equal(result.visual.legacyId, !reduceMotion && resource ? `external:${resource.id}` : effective);
    }
  }
});

test("external instance lifetime changes on source identity, not cache or viewport updates", () => {
  const selection = resolveVisualSelection(registry, { ...defaults, externalId: "we-video" });
  const compatible = createVisualRegistry([{ ...external[0], macCompatibleVideoPath: "/cache/video.mp4" }]);
  const cached = resolveVisualSelection(compatible, { ...defaults, externalId: "we-video", viewportVersion: 4 });
  assert.equal(selection.instanceKey, cached.instanceKey);
  assert.equal(selection.layerKey, cached.layerKey);
  for (const update of [{ entryPath: "/different.mp4" }, { projectDirectory: "/different" }, { kind: "web" as const }]) {
    const changed = createVisualRegistry([{ ...external[0], ...update }]);
    assert.notEqual(selection.instanceKey, resolveVisualSelection(changed, { ...defaults, externalId: "we-video" }).instanceKey);
  }
  assert.notEqual(selection.instanceKey, resolveVisualSelection(registry, { ...defaults, externalId: "we-scene" }).instanceKey);
});

test("automatic mode excludes current visual for canonical and old IDs and preserves resource candidates", () => {
  for (const id of [registry[0].id, registry[0].legacyId]) {
    assert.equal(chooseAutomaticVisual(registry, id, () => 0)?.legacyId, "ocean");
    assert.equal(chooseAutomaticVisual(registry, id, () => .99999)?.legacyId, "external:we-scene");
  }
  assert.equal(chooseAutomaticVisual([], "missing"), undefined);
  assert.equal(chooseAutomaticVisual([registry[0]], registry[0].id, () => 1), registry[0]);
});

const preferences = JSON.parse(readFileSync(new URL("./fixtures/legacy-preferences.json", import.meta.url), "utf8"));
for (const fixture of preferences) test(`legacy preferences: ${fixture.name}`, () => {
  assert.deepEqual(restoreLegacyVisualPreferences(fixture.theme, fixture.mode), { theme: fixture.expectedTheme, mode: fixture.expectedMode });
});
