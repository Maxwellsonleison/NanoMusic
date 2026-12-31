import assert from "node:assert/strict";
import test from "node:test";
import { hexLuminance, interfaceThemeAppearance, interfaceThemeStyle } from "../src/extensions/adapters/interfaceThemeStyle.ts";
import { ThemeManager, emptySnapshot } from "../src/extensions/manager/themeManager.ts";
import type { InterfaceTheme, PluginManifest } from "../src/extensions/contracts/plugin.ts";

const daylightTheme: InterfaceTheme = {
  id: "daylight",
  type: "ui.theme",
  name: { en: "Daylight", "zh-CN": "晴昼浅色" },
  palette: {
    accent: "#5B52D6",
    base: "#F5F6F9",
    chrome: "#ECEEF3",
    panel: "#FFFFFF",
  },
  radius: "standard",
};

const harborTheme: InterfaceTheme = {
  id: "harbor",
  type: "ui.theme",
  name: { en: "Harbor", "zh-CN": "港湾" },
  palette: {
    accent: "#75D8CB",
    base: "#101925",
    chrome: "#172635",
    panel: "#1D2E3F",
  },
  radius: "soft",
};

const daylightManifest: PluginManifest = {
  schemaVersion: 3,
  id: "com.example.nanomusic.daylight",
  version: "1.0.0",
  name: { en: "Daylight", "zh-CN": "晴昼浅色" },
  description: { en: "Light theme", "zh-CN": "浅色主题" },
  author: { name: "NanoMusic" },
  icon: "icon.png",
  license: "CC0-1.0",
  licenseFile: "LICENSE.txt",
  hostApi: { major: 2, minMinor: 0 },
  platforms: ["macos", "windows"],
  permissions: { required: [], optional: [] },
  settings: { version: 1, fields: [] },
  contributions: [daylightTheme],
};

test("detects light vs dark appearance from theme palette luminance", () => {
  assert.ok((hexLuminance("#F5F6F9") ?? 0) > 0.85);
  assert.ok((hexLuminance("#101925") ?? 1) < 0.05);
  assert.equal(interfaceThemeAppearance(daylightTheme), "light");
  assert.equal(interfaceThemeAppearance(harborTheme), "dark");
  assert.equal(interfaceThemeAppearance(undefined), undefined);

  const lightStyle = interfaceThemeStyle(daylightTheme.palette.accent, daylightTheme) as Record<string, string | undefined>;
  assert.equal(lightStyle["--interface-base"], "#F5F6F9");
  assert.equal(lightStyle["--interface-chrome"], "#ECEEF3");
  assert.equal(lightStyle["--interface-panel"], "#FFFFFF");
  assert.equal(lightStyle["--interface-theme-accent"], "#5B52D6");
  assert.equal(interfaceThemeStyle(undefined, undefined), undefined);
});

test("interface theme becomes unavailable immediately when disabled, safe-moded, or uninstalled", () => {
  const manager = new ThemeManager(async () => emptySnapshot());
  const ref = { packageId: daylightManifest.id, kind: "skin" as const, id: "daylight" };
  const digest = "a".repeat(64);

  const baseSnapshot = emptySnapshot();
  baseSnapshot.runtime.sessionId = "test";
  baseSnapshot.runtime.sequence = 1;
  baseSnapshot.state.revision = 1;
  baseSnapshot.state.packages = [{
    id: daylightManifest.id,
    api2: true,
    enabled: true,
    current: digest,
    previous: null,
    candidate: null,
    versions: [{ digest, version: "1.0.0", grants: [], settings: {}, settingsVersion: 1, prepared: true }],
    failures: 0,
    quarantined: false,
    lastError: null,
  }];
  baseSnapshot.reports = {
    [digest]: {
      digest,
      files: [],
      plugin: daylightManifest,
    },
  };
  baseSnapshot.state.desired = {
    schemaVersion: 2,
    skin: ref,
    effect: null,
    lyrics: null,
    enabled: { skin: true, effect: true, lyrics: true },
    preset: null,
  };

  manager.ready = true;
  manager.accept(structuredClone(baseSnapshot));
  assert.equal(manager.availableInterfaceTheme(ref)?.theme.id, "daylight");

  // Disable plugin -> interface theme immediately drops to undefined.
  const disabled = structuredClone(baseSnapshot);
  disabled.runtime.sequence = 2;
  disabled.state.revision = 2;
  disabled.state.packages[0].enabled = false;
  disabled.state.desired = { ...disabled.state.desired!, skin: null };
  manager.accept(disabled);
  assert.equal(manager.availableInterfaceTheme(ref), undefined);
  assert.equal(manager.selection.skin, null);

  // Re-enable -> available again; Safe Mode -> unavailable.
  const safeMode = structuredClone(baseSnapshot);
  safeMode.runtime.sequence = 3;
  safeMode.state.revision = 3;
  safeMode.state.safeMode = true;
  manager.accept(safeMode);
  assert.equal(manager.availableInterfaceTheme(ref), undefined);

  // Uninstall -> package removed, theme unavailable and selection cleared.
  const uninstalled = structuredClone(baseSnapshot);
  uninstalled.runtime.sequence = 4;
  uninstalled.state.revision = 4;
  uninstalled.state.packages = [];
  uninstalled.reports = {};
  uninstalled.state.desired = { ...uninstalled.state.desired!, skin: null };
  manager.accept(uninstalled);
  assert.equal(manager.availableInterfaceTheme(ref), undefined);
  assert.equal(manager.selection.skin, null);
});

test("uninstalling an active theme plugin does not hit revision conflict when the host observes selection changes", async () => {
  const ref = { packageId: daylightManifest.id, kind: "skin" as const, id: "daylight" };
  const digest = "b".repeat(64);
  const state = emptySnapshot();
  state.runtime.sessionId = "test";
  state.runtime.sequence = 10;
  state.state.revision = 10;
  state.state.packages = [{
    id: daylightManifest.id,
    api2: true,
    enabled: true,
    current: digest,
    previous: null,
    candidate: null,
    versions: [{ digest, version: "1.0.0", grants: [], settings: {}, settingsVersion: 1, prepared: true }],
    failures: 0,
    quarantined: false,
    lastError: null,
  }];
  state.reports = { [digest]: { digest, files: [], plugin: daylightManifest } };
  state.state.desired = {
    schemaVersion: 2,
    skin: ref,
    effect: null,
    lyrics: null,
    enabled: { skin: true, effect: true, lyrics: true },
    preset: null,
  };

  const ops: string[] = [];
  const manager = new ThemeManager(async (req) => {
    ops.push(`${String(req.op)}@${String(req.revision)}`);
    if (req.revision !== state.state.revision) {
      throw { code: "REVISION_CONFLICT", message: `expected ${state.state.revision}, got ${req.revision}` };
    }
    state.runtime.sequence += 1;
    state.state.revision += 1;
    if (req.op === "toggle") {
      state.state.packages[0].enabled = Boolean(req.enabled);
      if (!req.enabled && state.state.desired && "skin" in state.state.desired) {
        state.state.desired.skin = null;
      }
    } else if (req.op === "remove") {
      state.state.packages = [];
      state.reports = {};
    }
    return structuredClone(state);
  });
  manager.ready = true;
  manager.accept(structuredClone(state));

  const activeThemes: (string | undefined)[] = [];
  const unsub = manager.subscribe(() => {
    activeThemes.push(manager.availableInterfaceTheme(ref)?.theme.id);
  });

  await manager.mutate("toggle", { id: daylightManifest.id, enabled: false });
  await manager.mutate("remove", { id: daylightManifest.id, keepSettings: false });
  unsub();

  assert.equal(manager.snapshot.state.packages.length, 0);
  assert.equal(manager.availableInterfaceTheme(ref), undefined);
  assert.equal(interfaceThemeAppearance(manager.availableInterfaceTheme(ref)?.theme), undefined);
  assert.equal(interfaceThemeStyle(undefined, undefined), undefined);
  assert.deepEqual(activeThemes, [undefined, undefined]);
  assert.deepEqual(ops, ["toggle@10", "remove@11"]);
});
