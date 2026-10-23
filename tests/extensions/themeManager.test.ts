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
  emptySnapshot,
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
      ...emptySnapshot(),
      state: { ...emptySnapshot().state, revision },
    };
  });
  await Promise.all([
    manager.mutate("safe", { enabled: true }),
    manager.mutate("safe", { enabled: false }),
    manager.mutate("toggle", { id: "dev.test", enabled: false }),
  ]);
  assert.deepEqual(
    requests.map((r) => r.revision),
    [0, 1, 2],
  );
  assert.equal(manager.snapshot.state.revision, 3);
});
test("read and revocation requests do not smuggle revision into native closed variants", async () => {
  const requests: any[] = [];
  const manager = new ThemeManager(async (request) => {
    requests.push(request);
    return emptySnapshot();
  });
  await manager.mutate("snapshot");
  await manager.mutate("close", { instance: "owned" });
  assert.deepEqual(requests, [
    { op: "snapshot" },
    { op: "close", instance: "owned" },
  ]);
});
test("a failed transaction does not advance the local pointer or block later management", async () => {
  let count = 0;
  const manager = new ThemeManager(async () => {
    if (++count === 1) throw new Error("disk full");
    return {
      ...emptySnapshot(),
      state: { ...emptySnapshot().state, revision: 1 },
    };
  });
  await assert.rejects(manager.mutate("safe", { enabled: true }), /disk full/);
  assert.equal(manager.snapshot.state.revision, 0);
  await manager.mutate("safe", { enabled: false });
  assert.equal(manager.snapshot.state.revision, 1);
});
test("safe mode and disabled packages never resolve third-party slots", () => {
  const manager = new ThemeManager(async () => emptySnapshot());
  manager.snapshot.state.safeMode = true;
  assert.equal(
    manager.available({ packageId: "dev.test", id: "visual", kind: "visual" }),
    undefined,
  );
  assert.equal(manager.available(null), undefined);
});

// Skin-only inventories exercise configuration transactions without a media/DOM mock.
function skinInventory(digest: string, settingsVersion = 1) {
  const files = ["manifest.json", "skin.json", "LICENSE.txt"].map((path) => {
    let text = readFileSync(`examples/themes/skin-minimal/${path}`, "utf8");
    if (path === "manifest.json") {
      const m = JSON.parse(text);
      m.schemaVersion = 2;
      m.themeFormatVersion = 2;
      m.settings.version = settingsVersion;
      m.version = settingsVersion === 1 ? "1.0.0" : "1.1.0";
      text = JSON.stringify(m);
    }
    if (path === "skin.json")
      text = JSON.stringify({
        formatVersion: 2,
        controls: { play: { foreground: "#FFFFFF", background: "#5B36A8" } },
      });
    return {
      path,
      text,
      size: Buffer.byteLength(text),
      hash: "c".repeat(64),
      mime: path.endsWith("json") ? "application/json" : "text/plain",
    };
  });
  return { digest, files };
}
function migratingManager(prepared = false) {
  const old = "a".repeat(64),
    next = "b".repeat(64),
    id = "dev.nanomusic.examples.skin-minimal";
  const initial = emptySnapshot();
  initial.reports = {
    [old]: skinInventory(old),
    [next]: skinInventory(next, 2),
  };
  initial.state.packages = [
    {
      id,
      enabled: true,
      current: old,
      previous: null,
      candidate: next,
      failures: 0,
      quarantined: false,
      lastError: null,
      versions: [
        {
          digest: old,
          version: "1.0.0",
          settings: { accent: "#aabbcc" },
          settingsVersion: 1,
          prepared: true,
          grants: ["settings.own"],
        },
        {
          digest: next,
          version: "1.1.0",
          settings: { accent: "#ffddee" },
          settingsVersion: 2,
          prepared,
          grants: ["settings.own"],
        },
      ],
    },
  ];
  const requests: any[] = [];
  const manager = new ThemeManager(async (request) => {
    requests.push(request);
    if (request.op === "begin")
      return {
        instance: "native-owned",
        revision: manager.snapshot.state.revision + 1,
      };
    const s = structuredClone(manager.snapshot);
    if (request.op === "configure") {
      s.state.packages[0].versions[1].settings = request.settings as any;
    }
    if (request.op === "finish") {
      s.state.packages[0].current = next;
      s.state.packages[0].previous = old;
    }
    if (request.op !== "close") s.state.revision++;
    return s;
  });
  manager.accept(initial);
  return { manager, id, old, next, requests };
}
test("a missing migration chain leaves old version and config untouched before any write", async () => {
  const { manager, id, next, old, requests } = migratingManager();
  await assert.rejects(manager.activate(id, next), /migration chain/);
  assert.deepEqual(requests, []);
  assert.equal(manager.snapshot.state.packages[0].current, old);
  assert.equal(
    manager.snapshot.state.packages[0].versions[0].settings.accent,
    "#aabbcc",
  );
});
test("explicit reset permits a new defaults copy and keeps the previous configuration snapshot", async () => {
  const { manager, id, next, old, requests } = migratingManager();
  await manager.activate(id, next, true);
  await manager.run(async () => undefined);
  assert.equal(manager.snapshot.state.packages[0].current, next);
  assert.equal(
    requests.find((r) => r.op === "configure").settings.accent,
    "#B9A0FF",
  );
  assert.equal(
    manager.snapshot.state.packages[0].versions.find((v) => v.digest === old)!
      .settings.accent,
    "#aabbcc",
  );
});
test("a user-prepared candidate is not overwritten by another migration when approving", async () => {
  const { manager, id, next, requests } = migratingManager(true);
  await manager.activate(id, next);
  await manager.run(async () => undefined);
  assert.equal(
    requests.find((r) => r.op === "configure").settings.accent,
    "#ffddee",
  );
  assert.equal(manager.snapshot.state.packages[0].current, next);
});

test("legacy auto requests cannot modify original background or plugin selection", async () => {
  const m = new ThemeManager(async () => {
    throw Error("must not mutate");
  });
  const saved = migrateLegacyThemeSelection("ocean", "external:keep-current");
  m.snapshot.state.desired = saved;
  await m.legacy("auto", "ocean");
  assert.deepEqual(m.snapshot.state.desired, saved);
});

test("startup blocks third-party resolution until recovery and preference migration finish", () => {
  const { manager: m, id } = migratingManager();
  const ref = { packageId: id, kind: "skin" as const, id: "night" };
  assert.equal(m.available(ref), undefined);
  m.ready = true;
  assert.ok(m.available(ref));
});

test("a slot identity ignores unrelated package epochs but invalidates its own revocation", async () => {
  const { pluginInstanceKey } = await import("../../src/extensions/manager/selection.ts");
  const ref = { packageId: "dev.own", kind: "lyrics", id: "fade" } as const;
  const available = { version: { digest: "a", settings: { color: "blue" }, grants: ["lyrics.current"] } };
  const initial = pluginInstanceKey(ref, available, { "dev.own": 2 });
  assert.equal(pluginInstanceKey(ref, available, { "dev.own": 2, "dev.other": 99 }), initial);
  assert.notEqual(pluginInstanceKey(ref, available, { "dev.own": 3 }), initial);
  assert.notEqual(pluginInstanceKey({ ...ref, id: "slide" }, available, { "dev.own": 2 }), initial);
  assert.equal(pluginInstanceKey(ref, undefined), null);
});
