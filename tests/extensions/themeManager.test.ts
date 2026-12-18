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
test("playback callbacks use their own token independently of management revisions", async () => {
  const requests: any[] = [];
  const manager = new ThemeManager(async (request) => {
    requests.push(request);
    return testSnapshot();
  });
  await manager.mutate("snapshot");
  await manager.mutate("playbackResult", { instance: "owned", outcome: "failed" });
  assert.deepEqual(requests, [
    { op: "snapshot" },
    { op: "playbackResult", instance: "owned", outcome: "failed" },
  ]);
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
test("safe mode and disabled packages never resolve third-party slots", () => {
  const manager = new ThemeManager(async () => testSnapshot());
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
  const initial = testSnapshot();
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
    const s = structuredClone(manager.snapshot);
    if (request.op === "activate") {
      s.state.packages[0].versions[1].settings = request.settings as any;
      s.state.packages[0].current = next;
      s.state.packages[0].previous = old;
    }
    if (request.op !== "close") s.state.revision++;
    s.runtime.sequence++;
    return s;
  });
  manager.accept(initial);
  return { manager, id, old, next, requests };
}
test("a missing migration chain leaves old version and config untouched before any write", async () => {
  const { manager, id, next, old, requests } = migratingManager();
  await assert.rejects(manager.playback.activate(id, next), /migration chain/);
  assert.deepEqual(requests, []);
  assert.equal(manager.snapshot.state.packages[0].current, old);
  assert.equal(
    manager.snapshot.state.packages[0].versions[0].settings.accent,
    "#aabbcc",
  );
});
test("explicit reset permits a new defaults copy and keeps the previous configuration snapshot", async () => {
  const { manager, id, next, old, requests } = migratingManager();
  await manager.playback.activate(id, next, true);
  await manager.run(async () => undefined);
  assert.equal(manager.snapshot.state.packages[0].current, next);
  assert.equal(
    requests.find((r) => r.op === "activate").settings.accent,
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
  await manager.playback.activate(id, next);
  await manager.run(async () => undefined);
  assert.deepEqual(requests.map(r => r.op), ["activate"]);
  assert.equal(
    requests.find((r) => r.op === "activate").settings.accent,
    "#ffddee",
  );
  assert.equal(manager.snapshot.state.packages[0].current, next);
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

test("startup blocks third-party resolution until recovery and preference migration finish", () => {
  const { manager: m, id } = migratingManager();
  const ref = { packageId: id, kind: "skin" as const, id: "night" };
  assert.equal(m.available(ref), undefined);
  m.ready = true;
  assert.ok(m.available(ref));
});

function historicalSkin(digest: string) {
  const report = skinInventory(digest);
  for (const file of report.files) {
    file.text = readFileSync("examples/themes/skin-minimal/" + file.path, "utf8");
    file.size = Buffer.byteLength(file.text);
  }
  return report;
}

test("format 1 inspection discards the ticket without installation", async () => {
  const ops: string[] = [];
  const manager = new ThemeManager(async request => {
    ops.push(request.op);
    return { ticket: "once", report: historicalSkin("f".repeat(64)) };
  });
  await assert.rejects(manager.inspect("fixture"), { code: "INCOMPATIBLE" });
  assert.deepEqual(ops, ["inspect", "discard"]);
});

test("historical settings cannot be applied across formats even at the same version", async () => {
  const { manager, id, old, next, requests } = migratingManager();
  manager.snapshot.reports[old] = { digest: old, archivedFormat: 1, files: [] };
  manager.snapshot.reports[next] = skinInventory(next);
  manager.snapshot.state.packages[0].versions[1].settingsVersion = 1;
  const draft = manager.playback.draft(id, next);
  assert.match(draft.resetReason!, /cross package formats/);
  assert.equal(draft.settings.accent, "#B9A0FF");
  assert.throws(() => manager.playback.configure(id, old, [], {}), /format 2 required/);
  await assert.rejects(manager.playback.activate(id, next), /cross package formats/);
  await assert.rejects(manager.playback.activate(id, old, true), /format 2 required/);
  assert.deepEqual(requests, []);
  await manager.playback.activate(id, next, true);
  assert.deepEqual(requests.map(r => r.op), ["activate"]);
  assert.deepEqual(requests[0].settings, draft.settings);
});

test("draft and approval use a copy of the current format 2 settings and recheck before commit", async () => {
  const { manager, id, next, requests } = migratingManager();
  const report = skinInventory(next, 2);
  const manifest = report.files.find(f => f.path === "manifest.json")!;
  const doc = JSON.parse(manifest.text);
  doc.migrations = [{ fromVersion: 1, toVersion: 2, file: "migration.json" }];
  manifest.text = JSON.stringify(doc);
  manifest.size = Buffer.byteLength(manifest.text);
  const text = JSON.stringify({ formatVersion: 1, fromVersion: 1, toVersion: 2,
    operations: [{ op: "set-default", key: "accent", value: "#FFFFFF" }] });
  report.files.push({ ...manifest, path: "migration.json", text, size: Buffer.byteLength(text) });
  manager.snapshot.reports[next] = report;
  const draft = manager.playback.draft(id, next);
  assert.equal(draft.resetReason, undefined);
  assert.deepEqual(draft.settings, { accent: "#aabbcc" });
  assert.equal(manager.snapshot.state.packages[0].versions[1].settings.accent, "#ffddee");
  manager.snapshot.state.packages[0].versions[0].settings = { accent: "#111122" };
  await manager.playback.activate(id, next);
  assert.deepEqual(requests[0].settings, { accent: "#111122" });
  assert.deepEqual(draft.settings, { accent: "#aabbcc" });
});

test("explicit reset takes precedence over a compatible migration but never replaces a saved draft", async () => {
  for (const prepared of [false, true]) {
    const { manager, id, next, requests } = migratingManager(prepared);
    manager.snapshot.reports[next] = skinInventory(next);
    manager.snapshot.state.packages[0].versions[1].settingsVersion = 1;
    assert.equal(manager.playback.draft(id, next).settings.accent, prepared ? "#ffddee" : "#aabbcc");
    await manager.playback.activate(id, next, true);
    assert.equal(requests[0].settings.accent, prepared ? "#ffddee" : "#B9A0FF");
  }
});
