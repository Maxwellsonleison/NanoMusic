import { testSnapshot } from "./managerSnapshot.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  migrateLegacyThemeSelection,
  isThemeSelection,
  coreVisual,
  refKey,
} from "../../src/extensions/manager/selection.ts";
import {
  ThemeManager,
} from "../../src/extensions/manager/themeManager.ts";
const fixtures = JSON.parse(
  readFileSync("tests/extensions/fixtures/legacy-preferences.json", "utf8"),
);
for (const f of fixtures) {
  test(`P3 preference migration retains legacy source: ${f.name}`, () => {
    const value = migrateLegacyThemeSelection(f.theme, f.mode);
    assert.ok(isThemeSelection(value));
    assert.equal(value.automatic, f.mode === "auto");
    assert.equal(value.skin, null);
    assert.equal(value.lyrics, null);
    assert.ok(value.visual.id);
    if (typeof f.mode === "string" && f.mode.startsWith("external:")) {
      assert.equal(value.visual.packageId, "org.nanomusic.external");
      assert.equal(value.visual.id, f.mode.slice(9));
    } else if (f.mode === "auto") {
      assert.equal(value.visual.id, f.expectedTheme);
    } else if (["wave", "rain", "ocean"].includes(f.mode)) {
      assert.equal(value.visual.id, f.mode);
    }
  });
}
test("new selection validation rejects unknown versions and malformed slots", () => {
  assert.equal(
    isThemeSelection({
      ...migrateLegacyThemeSelection(null, null),
      schemaVersion: 2,
    }),
    false,
  );
  assert.equal(
    isThemeSelection({
      ...migrateLegacyThemeSelection(null, null),
      skin: { packageId: "dev.test", id: "x", kind: "visual" },
    }),
    false,
  );
  assert.equal(
    refKey(coreVisual("ocean")),
    "pkg/org.nanomusic.builtin/visual/ocean",
  );
});
test("main management mutations serialize and use the latest committed revision", async () => {
  let revision = 0;
  const requests: any[] = [];
  const manager = new ThemeManager(async (request) => {
    requests.push(request);
    await Promise.resolve();
    assert.equal(request.revision, revision);
    revision++;
    return {
      ...testSnapshot(),
      state: { ...testSnapshot().state, revision },
    };
  });
  await Promise.all([
    manager.mutate("safe", { enabled: true }),
    manager.mutate("safe", { enabled: false }),
    manager.mutate("toggle", { id: "dev.test", enabled: true }),
  ]);
  assert.deepEqual(
    requests.map((r) => r.revision),
    [0, 1, 2],
  );
  assert.equal(manager.snapshot.state.revision, 3);
});
test("a failed transaction does not advance the local pointer or block later management", async () => {
  let count = 0;
  const manager = new ThemeManager(async () => {
    if (++count === 1) throw new Error("disk full");
    return {
      ...testSnapshot(),
      state: { ...testSnapshot().state, revision: 1 },
    };
  });
  await assert.rejects(manager.mutate("safe", { enabled: true }), /disk full/);
  assert.equal(manager.snapshot.state.revision, 0);
  await manager.mutate("safe", { enabled: false });
  assert.equal(manager.snapshot.state.revision, 1);
});
test("only ordered host snapshots can change the active selection", () => {
  const manager = new ThemeManager();
  const current = testSnapshot();
  current.state.desired = migrateLegacyThemeSelection("ocean", "external:keep-current");
  manager.accept(current);
  const invalid = structuredClone(current);
  invalid.state.desired = null;
  invalid.state.revision++;
  Reflect.deleteProperty(invalid.runtime, "sequence");
  assert.throws(() => manager.accept(invalid), /Invalid repository response/);
  assert.deepEqual(manager.snapshot.state.desired, current.state.desired);
});
