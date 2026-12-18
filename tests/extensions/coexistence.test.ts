import { testSnapshot } from "./managerSnapshot.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { validateThemePackage } from "../../scripts/extensions/format2/validate.ts";
import {
  ThemeManager,
} from "../../src/extensions/manager/themeManager.ts";
import {
  emptyPluginSelection,
  isPluginSelection,
  migrateLegacyThemeSelection,
} from "../../src/extensions/manager/selection.ts";
import { lyricWindow } from "../../src/lib/playerLyrics.ts";
import { lyricAppearance } from "../../src/dev/playback/playbackPackages.ts";
import { resolveSkin, selectedEffect, selectedLyrics, selectedSkin } from "../../src/extensions/manager/playbackSelection.ts";
import { controlAppearance, playerControls } from "../../src/lib/playerControls.ts";

function inventory() {
  return {
    digest: "a".repeat(64),
    files: readdirSync("examples/themes/coexistence-minimal").map((path) => {
      const text = readFileSync(
        `examples/themes/coexistence-minimal/${path}`,
        "utf8",
      );
      return {
        path,
        text,
        mime: path.endsWith(".json") ? "application/json" : "text/plain",
        size: Buffer.byteLength(text),
        hash: "b".repeat(64),
      };
    }),
  };
}
function changed(file: string, change: (value: any) => void) {
  const data = inventory();
  const f = data.files.find((f) => f.path === file)!;
  const v = JSON.parse(f.text);
  change(v);
  f.text = JSON.stringify(v);
  f.size = Buffer.byteLength(f.text);
  return data;
}
test("format2 carries explicit separate roles and preserves the original resource inventory", () => {
  const input = inventory(),
    pkg = validateThemePackage(input);
  assert.equal(pkg.manifest.schemaVersion, 2);
  assert.equal("coexistence" in pkg, false);
  assert.ok(!("visuals" in pkg));
  assert.equal(Object.isFrozen(pkg.manifest), true);
  assert.equal(
    pkg.effects.get("glow")?.particles[0].count,
    24,
  );
  assert.equal(
    pkg.files.get("manifest.json")!.text,
    input.files.find((f) => f.path === "manifest.json")!.text,
  );
  assert.equal(pkg.estimatedRenderBytes, 1920 * 1080 * 4);
  assert.equal((pkg.effects as any).set, undefined);
  assert.equal(
    Object.isFrozen(pkg.skins.get("controls")!.controls),
    true,
  );
});
test("validated effects preserve display defaults without forwarding the package document", () => {
  const pkg = validateThemePackage(changed("effect.json", (doc) => {
    for (const layer of doc.layers) {
      delete layer.rect;
      delete layer.opacity;
      delete layer.speed;
    }
  }));
  const effect = pkg.effects.get("glow")!;
  assert.deepEqual(Object.keys(effect).sort(), ["glows", "particles"]);
  assert.deepEqual(effect.glows, [
    { id: "halo", color: "#A78BFA", rect: [0.25, 0.2, 0.5, 0.5], opacity: 1 },
  ]);
  assert.deepEqual(effect.particles, [
    { id: "dust", color: "#FFFFFF", rect: [0, 0, 1, 1], opacity: 1, count: 24, speed: 0.4 },
  ]);
  for (const group of [effect.glows, effect.particles]) {
    assert.ok(Object.isFrozen(group) && Object.isFrozen(group[0]) && Object.isFrozen(group[0].rect));
  }
  assert.ok(Object.isFrozen(effect));
});
test("format2 rejects background fields, old visuals and background-changing presets", () => {
  for (const [file, change] of [
    ["manifest.json", (x: any) => (x.contributions.visuals = [])],
    [
      "manifest.json",
      (x: any) => (x.contributions.presets[0].visual = "background"),
    ],
    ["manifest.json", (x: any) => (x.background = "external:movie")],
    ["effect.json", (x: any) => (x.zIndex = 9999)],
    ["lyrics.json", (x: any) => (x.style.backgroundOpacity = 1)],
  ] as const)
    assert.throws(() => validateThemePackage(changed(file, change)));
  for (const type of ["image", "video", "solid", "lyrics-template"])
    assert.throws(() =>
      validateThemePackage(
        changed("effect.json", (x) => (x.layers[0].type = type)),
      ),
    );
});
test("effects cannot escape rects or bypass bounded layers, opacity and particle counts", () => {
  for (const change of [
    (x: any) => (x.layers[0].rect = [0.8, 0, 0.5, 1]),
    (x: any) => (x.layers[0].opacity = 1.01),
    (x: any) => (x.layers[1].count = 65),
    (x: any) => (x.layers[1].speed = 3),
    (x: any) =>
      (x.layers = Array.from({ length: 33 }, (_, i) => ({
        ...x.layers[0],
        id: `l${i}`,
      }))),
  ])
    assert.throws(() => validateThemePackage(changed("effect.json", change)));
});
test("control appearance cannot hide controls or set geometry, CSS text or events", () => {
  for (const change of [
    (x: any) => (x.controls.play.opacity = 0),
    (x: any) => (x.controls.play.transform = "scale(0)"),
    (x: any) => (x.controls.play.radius = 0),
    (x: any) => (x.controls.play.css = "display:none"),
    (x: any) => (x.controls.play.onClick = "alert(1)"),
    (x: any) => (x.controls.play.foreground = "#FFFFFF00"),
    (x: any) => {
      x.controls.play.foreground = "#000000";
      x.controls.play.background = "#000000";
    },
  ])
    assert.throws(() => validateThemePackage(changed("skin.json", change)));
  const pkg = validateThemePackage(inventory());
  const appearance = controlAppearance(
    pkg.skins.get("controls"),
    "play",
    false,
  );
  assert.deepEqual(
    Object.keys(appearance.style!).sort(),
    [
      "--plugin-control-focus",
      "backgroundColor",
      "borderColor",
      "color",
    ].sort(),
  );
  assert.equal(
    controlAppearance(pkg.skins.get("controls"), "play", true)[
      "data-theme-motion"
    ],
    "none",
  );
  assert.deepEqual(controlAppearance(undefined, "play", false), {});
});
function playbackFixture(transport?: ConstructorParameters<typeof ThemeManager>[0]) {
  const report = inventory();
  const manager = new ThemeManager(transport ?? (async () => { throw Error("selection must not open a session"); }));
  const snapshot = testSnapshot();
  const id = "dev.nanomusic.examples.coexistence-minimal";
  const ref = { kind: "skin", id: "controls", packageId: id } as const;
  snapshot.state.desired = { ...emptyPluginSelection(), skin: ref };
  snapshot.reports[report.digest] = report;
  snapshot.state.packages.push({
    id, enabled: true, quarantined: false, current: report.digest, previous: null,
    candidate: null, lastError: null, failures: 0,
    versions: [{ digest: report.digest, version: "2.0.0", settings: {}, settingsVersion: 1, grants: [], prepared: true }],
  });
  manager.accept(snapshot);
  return { manager, snapshot, ref, version: snapshot.state.packages[0].versions[0] };
}

test("queued slot edits compose with each other and stale switches cannot target another choice", async () => {
  const calls: unknown[] = [];
  const manager = new ThemeManager(async request => {
    const next = structuredClone(manager.snapshot);
    calls.push(request);
    assert.equal(request.op, "select");
    assert.equal(request.revision, next.state.revision);
    assert.ok(isPluginSelection(request.desired));
    next.state.desired = request.desired;
    next.state.revision++;
    next.runtime.sequence++;
    return next;
  });
  const snapshot = testSnapshot();
  const effect = { packageId: "dev.example", kind: "effect", id: "glow" } as const;
  const lyrics = { ...effect, kind: "lyrics", id: "fade" } as const;
  const skin = { ...effect, kind: "skin", id: "controls" } as const;
  snapshot.state.desired = {
    ...emptyPluginSelection(), effect, preset: "dev.example/demo",
    enabled: { effect: true, lyrics: false, skin: false },
  };
  manager.accept(snapshot);
  await Promise.all([
    manager.chooseInterfaceTheme(skin),
    manager.playback.chooseSlot("lyrics", lyrics),
    manager.playback.setSlotEnabled("effect", false),
  ]);
  assert.deepEqual(manager.selection, {
    ...emptyPluginSelection(), effect, lyrics, skin,
    enabled: { effect: false, lyrics: false, skin: true },
  });
  await Promise.all([
    manager.playback.chooseSlot("effect", null),
    assert.rejects(manager.playback.setSlotEnabled("effect", true), /selection changed/),
  ]);
  await assert.rejects(manager.chooseInterfaceTheme(lyrics), /Invalid plugin selection/);
  assert.equal(calls.length, 4);
  assert.equal(manager.selection.effect, null);
  assert.deepEqual(manager.selection.lyrics, lyrics);
  assert.deepEqual(manager.selection.skin, skin);
});

test("queued configuration and replacement tolerate session writes but reject concurrent edits", async () => {
  const requests: Record<string, unknown>[] = [];
  const { manager, snapshot, ref, version } = playbackFixture(async request => {
    requests.push(request);
    return snapshot;
  });
  const queued = manager.run(async () => { snapshot.state.revision++; });
  const grants = ["lyrics.current"] as const;
  const config = manager.playback.configure(ref.packageId, version.digest, [...grants], {});
  const select = manager.playback.select(emptyPluginSelection());
  await Promise.all([queued, config, select]);
  assert.deepEqual(requests, [
    { op: "configure", revision: 1, id: ref.packageId, digest: version.digest, grants, settings: {} },
    { op: "select", revision: 1, desired: emptyPluginSelection() },
  ]);

  await Promise.all([
    manager.run(async () => {
      snapshot.state.revision++;
      snapshot.state.desired = emptyPluginSelection();
      version.grants = ["media.current"];
    }),
    assert.rejects(manager.playback.select(emptyPluginSelection()), /REVISION_CONFLICT/),
    assert.rejects(manager.playback.configure(ref.packageId, version.digest, [], {}), /REVISION_CONFLICT/),
  ]);
  assert.equal(requests.length, 2);
});

test("render lookups expose only host data and recheck live grants on cached versions", () => {
  const { manager, ref, version } = playbackFixture();
  manager.ready = true;
  const lyrics = { ...ref, kind: "lyrics", id: "fade" } as const;
  version.grants = ["lyrics.current"];
  const skin = manager.available(ref);
  assert.deepEqual(Object.keys(skin!).sort(), ["controls", "kind"]);
  const resolved = manager.available(lyrics);
  assert.ok(resolved?.kind === "lyrics");
  assert.deepEqual(Object.keys(resolved).sort(), ["kind", "target"]);
  assert.deepEqual(Object.keys(resolved.target).sort(), ["definition", "digest", "key", "packageId"]);
  assert.ok(!resolved.target.key.includes("lyrics.current"));
  version.grants = [];
  assert.equal(manager.available(lyrics), undefined);
  assert.deepEqual(manager.available(ref), skin);
});

test("host lyrics require a live grant and never expose settings or a package to the layer", () => {
  const { manager, snapshot, ref, version } = playbackFixture();
  const lyrics = { ...ref, kind: "lyrics", id: "fade" } as const;
  const desired = { ...emptyPluginSelection(), lyrics };
  snapshot.state.desired = desired;
  manager.ready = true;
  assert.equal(selectedLyrics(manager), undefined);
  version.grants = ["lyrics.current"];
  const active = selectedLyrics(manager)!;
  assert.deepEqual(active.definition, {
    bottom: true, font: "system", size: 36, weight: 600, lineHeight: 1.4,
    color: "#FFFFFF", contextColor: "#D5C8ED", contextLines: 1, transition: "fade",
  });
  assert.ok(Object.isFrozen(active.definition));
  snapshot.runtime.playbackEpochs.effect = 5;
  assert.equal(selectedLyrics(manager)?.key, active.key);
  snapshot.runtime.playbackEpochs.lyrics = 6;
  assert.notEqual(selectedLyrics(manager)?.key, active.key);
  snapshot.state.safeMode = true;
  assert.equal(selectedLyrics(manager), undefined);
  snapshot.state.safeMode = false;
  snapshot.state.desired = { ...desired, enabled: { ...desired.enabled, lyrics: false } };
  assert.equal(selectedLyrics(manager), undefined);
  snapshot.state.desired = desired;
  version.grants = [];
  assert.equal(selectedLyrics(manager), undefined);
});

test("host lyric appearance resolves only declared display values and preserves zero context", () => {
  const display = lyricAppearance({
    formatVersion: 2, template: "centered-v1",
    style: {
      color: { setting: "main" }, fontSize: { setting: "size" }, lineHeight: { setting: "spacing" },
      contextLines: 0, fontFamily: "mono", transition: "slide",
    },
  }, { main: "#FFFFFF", size: 32, spacing: 1.6, unrelated: "hidden" });
  assert.deepEqual(display, {
    bottom: false, font: "mono", size: 32, weight: 600, lineHeight: 1.6,
    color: "#FFFFFF", contextColor: "#b9b9c9", contextLines: 0, transition: "slide",
  });
});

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

test("presets submit only the pinned identity and reject stale or unauthorized choices", async () => {
  const calls: unknown[] = [];
  const { manager, snapshot, ref, version } = playbackFixture(async request => {
    calls.push(request);
    return testSnapshot();
  });
  manager.ready = true;
  const apply = () => manager.playback.applyPreset(ref.packageId, version.digest, "default");
  await assert.rejects(apply(), /INVALID_REFERENCE/);
  version.grants = ["lyrics.current"];
  await assert.rejects(manager.playback.applyPreset(ref.packageId, "stale", "default"), /INVALID_REFERENCE/);
  await assert.rejects(manager.playback.applyPreset(ref.packageId, version.digest, "missing"), /INVALID_REFERENCE/);
  snapshot.state.safeMode = true;
  await assert.rejects(apply(), /INVALID_REFERENCE/);
  snapshot.state.safeMode = false;
  assert.deepEqual(calls, []);
  await apply();
  assert.deepEqual(calls, [{
    op: "preset", revision: 0, id: ref.packageId, digest: version.digest, preset: "default",
  }]);
});

test("effect selection respects availability and only rotates with its own slot", () => {
  const { manager, snapshot, ref } = playbackFixture();
  const effect = { packageId: ref.packageId, kind: "effect", id: "glow" } as const;
  const desired = { ...emptyPluginSelection(), effect };
  snapshot.state.desired = desired;
  assert.equal(selectedEffect(manager), undefined);
  manager.ready = true;
  const active = selectedEffect(manager)!;
  assert.deepEqual(Object.keys(active).sort(), ["definition", "digest", "key", "packageId"]);
  assert.equal(active.definition.particles[0].count, 24);
  snapshot.runtime.playbackEpochs.lyrics = 1;
  assert.equal(selectedEffect(manager)?.key, active.key);
  snapshot.runtime.playbackEpochs.effect = 1;
  const rotated = selectedEffect(manager)!;
  assert.notEqual(rotated.key, active.key);
  assert.equal(rotated.definition, active.definition);
  snapshot.state.desired = { ...desired, enabled: { ...desired.enabled, effect: false } };
  assert.equal(selectedEffect(manager), undefined);
  snapshot.state.desired = { ...desired, effect: { ...effect, id: "missing" } };
  assert.equal(selectedEffect(manager), undefined);
  snapshot.state.desired = desired;
  snapshot.state.safeMode = true;
  assert.equal(selectedEffect(manager), undefined);
  snapshot.state.safeMode = false;
  snapshot.state.packages[0].quarantined = true;
  assert.equal(selectedEffect(manager), undefined);
});

test("validated controls become immutable host styles with no package or session access", () => {
  const { manager, snapshot, ref } = playbackFixture();
  assert.equal(selectedSkin(manager), undefined);
  manager.ready = true;
  const skin = selectedSkin(manager)!;
  assert.deepEqual(Object.keys(skin).sort(), ["accent", "controls"]);
  assert.equal(skin.accent, "#C5B0FF");
  assert.equal(Object.hasOwn(skin.controls!, "formatVersion"), false);
  const roles = ["play", "pause", "previous", "next", "volume", "progress"] as const;
  for (const role of roles) {
    const normal = controlAppearance(skin.controls, role, false);
    const reduced = controlAppearance(skin.controls, role, true);
    assert.equal(normal["data-theme-control"], role);
    assert.equal(reduced["data-theme-motion"], "none");
    assert.equal(normal.style, reduced.style);
    assert.ok(Object.isFrozen(normal.style));
  }
  assert.equal(controlAppearance(skin.controls, "pause", false)["data-theme-motion"], "fade");
  assert.equal(controlAppearance(skin.controls, "progress", false).style?.["--plugin-control-track"], "#544966");
  assert.equal(controlAppearance(skin.controls, "volume", false).style?.accentColor, skin.accent);
  assert.equal(selectedSkin(manager)?.controls, skin.controls);
  assert.equal(resolveSkin(manager, { ...ref, kind: "effect" }), undefined);
  assert.equal(resolveSkin(manager, { ...ref, id: "missing" }), undefined);
  snapshot.state.desired = { ...emptyPluginSelection(), skin: ref, enabled: { skin: false, effect: true, lyrics: true } };
  assert.equal(selectedSkin(manager), undefined);
  assert.equal(resolveSkin(manager, ref)?.controls, skin.controls);
  snapshot.state.desired = { ...emptyPluginSelection(), skin: ref };
  snapshot.state.safeMode = true;
  assert.equal(selectedSkin(manager), undefined);
  snapshot.state.safeMode = false;
  snapshot.state.packages[0].quarantined = true;
  assert.equal(selectedSkin(manager), undefined);
  snapshot.state.packages[0].quarantined = false;
  snapshot.readOnly = true;
  assert.equal(selectedSkin(manager), undefined);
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
  manager.ready = true;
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
  let legacyReads = 0;
  manager.package = () => { legacyReads++; throw Error("unexpected legacy read"); };
  assert.deepEqual(selectedSkin(manager), { theme, digest: "current", accent: theme.palette.accent });
  state.state.packages[0].current = "missing";
  assert.equal(selectedSkin(manager), undefined);
  assert.equal(legacyReads, 0);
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
test("retained format1 cannot resolve or activate, including rollback, and emits no mutation", async () => {
  const legacy = inventory();
  for (const f of legacy.files) {
    if (f.path === "manifest.json") {
      const m = JSON.parse(
        readFileSync("examples/themes/skin-minimal/manifest.json", "utf8"),
      );
      f.text = JSON.stringify(m);
    } else if (f.path === "skin.json")
      f.text = readFileSync("examples/themes/skin-minimal/skin.json", "utf8");
    f.size = Buffer.byteLength(f.text);
  }
  // Keep only the original skin package's declared content.
  legacy.files = legacy.files.filter((f) =>
    ["manifest.json", "skin.json", "LICENSE.txt"].includes(f.path),
  );
  const requests: any[] = [];
  const manager = new ThemeManager(async (r) => {
    requests.push(r);
    return testSnapshot();
  });
  const state = testSnapshot();
  state.reports[legacy.digest] = legacy;
  state.state.packages = [
    {
      id: "dev.nanomusic.examples.skin-minimal",
      enabled: true,
      current: legacy.digest,
      previous: null,
      candidate: null,
      failures: 0,
      quarantined: false,
      lastError: null,
      versions: [
        {
          digest: legacy.digest,
          version: "1.0.0",
          grants: ["settings.own"],
          settings: { accent: "#B9A0FF" },
          settingsVersion: 1,
          prepared: true,
        },
      ],
    },
  ];
  manager.accept(state);
  manager.ready = true;
  const before = structuredClone(manager.snapshot);
  assert.equal(
    manager.available({
      packageId: state.state.packages[0].id,
      kind: "skin",
      id: "night",
    }),
    undefined,
  );
  await assert.rejects(
    manager.playback.activate(state.state.packages[0].id, legacy.digest),
    { code: "INCOMPATIBLE" },
  );
  assert.equal("open" in manager, false);
  assert.equal("backend" in manager, false);
  assert.deepEqual(requests, []);
  assert.deepEqual(manager.snapshot, before);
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
    m.playback.select(emptyPluginSelection()),
    /unknown saved selection retained/,
  );
  await assert.rejects(m.playback.chooseSlot("skin", null), /unknown saved selection retained/);
  await assert.rejects(m.playback.applyPreset("dev.test", "digest", "demo"), /unknown saved selection retained/);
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
  await manager.playback.select(emptyPluginSelection());
  assert.deepEqual(calls, [{ op: "select", revision: 0, desired: emptyPluginSelection() }]);
  assert.deepEqual(manager.snapshot.state.desired, emptyPluginSelection());
});

for (const [name, file, mutate] of [
  ["mixed format", "manifest.json", (v: any) => v.themeFormatVersion = 1],
  ["older host", "manifest.json", (v: any) => v.hostApi.minMinor = 1],
  ["duplicate effect", "manifest.json", (v: any) => v.contributions.effects.push(v.contributions.effects[0])],
  ["unknown preset effect", "manifest.json", (v: any) => v.contributions.presets[0].effect = "absent"],
  ["undeclared lyrics", "manifest.json", (v: any) => v.capabilities.optional = []],
  ["unknown setting", "manifest.json", (v: any) => v.contributions.presets[0].settings.extra = true],
  ["unknown binding", "lyrics.json", (v: any) => v.style.color = { setting: "absent" }],
  ["mixed contribution", "effect.json", (v: any) => v.formatVersion = 1],
  ["duplicate layer", "effect.json", (v: any) => v.layers[1].id = v.layers[0].id],
] as const) {
  test(`direct format 2 validation rejects ${name}`, () => {
    assert.throws(() => validateThemePackage(changed(file, mutate)));
  });
}

test("an archived snapshot evicts cached playback without mutating saved choices", () => {
  const { manager, snapshot, ref, version } = playbackFixture();
  manager.ready = true;
  assert.ok(manager.available(ref));
  const next = structuredClone(snapshot);
  next.runtime.sequence++;
  next.reports[version.digest] = { digest: version.digest, archivedFormat: 1, files: [] };
  manager.accept(next);
  assert.equal(manager.playback.inventory(ref.packageId, version.digest), undefined);
  assert.equal(manager.available(ref), undefined);
  assert.equal(selectedSkin(manager), undefined);
  assert.deepEqual(manager.selection.skin, ref);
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
