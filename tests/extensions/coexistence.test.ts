import { testSnapshot } from "./managerSnapshot.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  ThemeManager,
} from "../../src/extensions/manager/themeManager.ts";
import {
  emptyPluginSelection,
  isPluginSelection,
  migrateLegacyThemeSelection,
} from "../../src/extensions/manager/selection.ts";
import { lyricWindow } from "../../src/lib/playerLyrics.ts";
import { selectedSkin } from "../../src/extensions/manager/playbackSelection.ts";
import { controlAppearance, playerControls } from "../../src/lib/playerControls.ts";

test("lyric window follows the host index and reads only the bounded visible lines", () => {
  const lines = Array.from({ length: 4096 }, (_, time) => ({ time, text: String(time) }));
  Object.defineProperty(lines, 42, { get() { throw Error("unrelated line accessed"); } });
  assert.deepEqual(lyricWindow(lines, 100, 2)?.map(l => l.offset), [-2, -1, 0, 1, 2]);
  assert.deepEqual(lyricWindow(lines, 0, 0), [{ index: 0, text: "0", offset: 0 }]);
  assert.deepEqual(lyricWindow(lines, 4095, 1)?.map(l => l.text), ["4094", "4095"]);
  for (const index of [-1, 0.5, NaN, 4096]) assert.equal(lyricWindow(lines, index, 1), undefined);
  assert.equal(lyricWindow(lines, 0, 3), undefined);
  assert.equal(lyricWindow([{ time: 0, text: "x".repeat(2049) }], 0, 1), undefined);
  assert.equal(lyricWindow([{ time: NaN, text: "text" }], 0, 0), undefined);
  lines.push({ time: 4096, text: "overflow" });
  assert.equal(lyricWindow(lines, 1, 0), undefined);
});

test("host controls preserve accent priority and never forward arbitrary properties", () => {
  const extra = { accent: "#112233", transform: "scale(0)", onClick: "unexpected", opacity: 0 };
  const fallback = playerControls({ next: { foreground: "#FFFFFF" }, play: { background: "#123456" } });
  assert.equal(fallback.accent, "#FFFFFF");
  assert.deepEqual(controlAppearance(fallback, "pause", false), {});
  const skin = playerControls({ next: extra, progress: { accent: "#223344" }, play: { accent: "#334455" } });
  assert.equal(skin.accent, "#334455");
  assert.deepEqual(controlAppearance(skin, "next", false).style, {
    accentColor: "#112233", "--plugin-control-accent": "#112233",
  });
});

test("API 2 themes use the interface path even when the selected contribution disappears", () => {
  const manager = new ThemeManager();
  const state = testSnapshot();
  const ref = { packageId: "dev.test.mixed", id: "harbor", kind: "skin" } as const;
  const theme = { type: "ui.theme", id: ref.id, palette: { accent: "#224466" } };
  state.state.desired = { ...emptyPluginSelection(), skin: ref };
  state.state.packages.push({
    id: ref.packageId, api2: true, enabled: true, current: "current", sourceRetry: true,
    previous: null, candidate: null, quarantined: false, failures: 0, lastError: null, versions: [],
  });
  state.reports.current = { plugin: { contributions: [theme] } } as unknown as typeof state.reports.current;
  manager.accept(state);
  assert.equal(selectedSkin(manager), undefined);
  manager.ready = true;
  for (const field of ["safeMode", "quarantined", "enabled"] as const) {
    const target = field === "safeMode" ? state.state : state.state.packages[0];
    const before = Reflect.get(target, field);
    Reflect.set(target, field, !before);
    assert.equal(selectedSkin(manager), undefined);
    Reflect.set(target, field, before);
  }
  assert.deepEqual(selectedSkin(manager), { theme, digest: "current", accent: theme.palette.accent });
  state.state.packages[0].current = "missing";
  assert.equal(selectedSkin(manager), undefined);
});

test("plugin selection is closed, has independent flags, and cannot select a primary background", () => {
  const value = emptyPluginSelection();
  assert.ok(isPluginSelection(value));
  const effect = { packageId: "dev.example.test", kind: "effect", id: "glow" };
  assert.ok(
    isPluginSelection({
      ...value,
      effect,
      enabled: { ...value.enabled, effect: false },
    }),
  );
  for (const bad of [
    { ...value, visual: effect },
    { ...value, automatic: true },
    { ...value, skin: effect },
    {
      ...value,
      enabled: { skin: true, effect: true, lyrics: true, background: false },
    },
    { ...value, effect: { ...effect, kind: "visual" } },
    { ...value, effect: { ...effect, packageId: "org.nanomusic.builtin" } },
    { ...value, effect: { ...effect, id: "constructor" } },
    migrateLegacyThemeSelection("earth", "external:keep"),
  ])
    assert.equal(isPluginSelection(bad), false);
});
test("unknown saved selection is retained and cannot be overwritten", async () => {
  const calls: unknown[] = [];
  const m = new ThemeManager(async (r) => {
    calls.push(r);
    return testSnapshot();
  });
  const future = { schemaVersion: 99, background: "keep" };
  m.snapshot.state.desired = future as any;
  await assert.rejects(
    m.chooseInterfaceTheme(null),
    /unknown saved selection retained/,
  );
  assert.deepEqual(m.snapshot.state.desired, future);
  assert.deepEqual(calls, []);
});
test("selecting a plugin does not require or mirror background preferences", async () => {
  const legacy = migrateLegacyThemeSelection("earth", "external:original");
  const calls: unknown[] = [];
  const manager = new ThemeManager(async request => {
    calls.push(request);
    const result = testSnapshot();
    result.state.desired = emptyPluginSelection();
    return result;
  });
  manager.snapshot.state.desired = legacy;
  await manager.chooseInterfaceTheme(null);
  assert.deepEqual(calls, [{ op: "select", revision: 0, desired: emptyPluginSelection() }]);
  assert.deepEqual(manager.snapshot.state.desired, emptyPluginSelection());
});
test("host edits keep disabled slots and reject stale cleanup of another orphan", async () => {
  const manager = new ThemeManager(async request => {
    const next = structuredClone(manager.snapshot);
    assert.equal(request.op, "select");
    assert.ok(isPluginSelection(request.desired));
    next.state.desired = request.desired;
    next.state.revision++;
    next.runtime.sequence++;
    return next;
  });
  const snapshot = testSnapshot();
  const effect = { packageId: "dev.removed", kind: "effect", id: "fade" } as const;
  const lyrics = { packageId: "dev.removed", kind: "lyrics", id: "words" } as const;
  const skin = { packageId: "dev.new", kind: "skin", id: "harbor" } as const;
  const enabled = { skin: true, effect: false, lyrics: false };
  snapshot.state.desired = { ...emptyPluginSelection(), effect, lyrics, enabled, preset: "dev.removed/demo" };
  manager.accept(snapshot);
  await Promise.all([manager.chooseInterfaceTheme(skin), manager.clearRetiredChoice("lyrics", lyrics)]);
  assert.deepEqual(manager.selection, { ...emptyPluginSelection(), skin, effect, enabled });
  await assert.rejects(manager.clearRetiredChoice("effect", { ...effect, id: "other" }), /REVISION_CONFLICT/);
  assert.deepEqual(manager.selection.effect, effect);
  await manager.clearRetiredChoice("effect", effect);
  assert.deepEqual(manager.selection, { ...emptyPluginSelection(), skin, enabled });
});
