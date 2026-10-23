import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { validateThemePackage } from "../../src/extensions/package/validate.ts";
import {
  ThemeManager,
  emptySnapshot,
} from "../../src/extensions/manager/themeManager.ts";
import {
  emptyPluginSelection,
  isPluginSelection,
  migrateLegacyThemeSelection,
} from "../../src/extensions/manager/selection.ts";
import { controlAppearance } from "../../src/extensions/adapters/controlAppearance.ts";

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
  assert.equal(pkg.formatVersion, 2);
  assert.equal(pkg.manifest.schemaVersion, 2);
  assert.equal(pkg.coexistence?.manifest, pkg.manifest);
  assert.equal(pkg.visuals.size, 0);
  assert.equal(pkg.skins.size, 0);
  assert.equal(pkg.lyrics.size, 0);
  assert.equal(
    pkg.coexistence?.effects.get("glow")?.layers[1].type,
    "particles",
  );
  assert.equal(
    pkg.files.get("manifest.json")!.text,
    input.files.find((f) => f.path === "manifest.json")!.text,
  );
  assert.equal(pkg.estimatedRenderBytes, 1920 * 1080 * 4);
  assert.equal((pkg.coexistence!.effects as any).set, undefined);
  assert.equal(
    Object.isFrozen(pkg.coexistence!.skins.get("controls")!.controls),
    true,
  );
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
    pkg.coexistence!.skins.get("controls"),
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
    controlAppearance(pkg.coexistence!.skins.get("controls"), "play", true)[
      "data-theme-motion"
    ],
    "none",
  );
  assert.deepEqual(controlAppearance(undefined, "play", false), {});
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
    return emptySnapshot();
  });
  const state = emptySnapshot();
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
    manager.activate(state.state.packages[0].id, legacy.digest),
    /INCOMPATIBLE/,
  );
  await assert.rejects(
    manager.open(state.state.packages[0].id, legacy.digest),
    /INCOMPATIBLE/,
  );
  assert.deepEqual(requests, []);
  assert.deepEqual(manager.snapshot, before);
});

test("unknown saved selection is retained and cannot be overwritten", async () => {
  const calls: unknown[] = [];
  const m = new ThemeManager(async (r) => {
    calls.push(r);
    return emptySnapshot();
  });
  const future = { schemaVersion: 99, background: "keep" };
  m.snapshot.state.desired = future as any;
  await assert.rejects(
    m.select(emptyPluginSelection()),
    /unknown saved selection retained/,
  );
  assert.deepEqual(m.snapshot.state.desired, future);
  assert.deepEqual(calls, []);
});
test("legacy repository choice is backed up before replacement; backup failure blocks mutation", async () => {
  const previous = (globalThis as any).indexedDB;
  const saved = new Map<string, unknown>();
  let fail = false;
  // Only the preferences wrapper is simulated here. Real IndexedDB is separately
  // exercised by the full-App browser runner.
  (globalThis as any).indexedDB = {
    open() {
      const request: any = {};
      queueMicrotask(() => {
        request.result = {
          close() {},
          transaction() {
            const tx: any = {
              error: Error("backup storage failure"),
              objectStore() {
                return {
                  get(key: string) {
                    const read: any = {};
                    queueMicrotask(() => {
                      read.result = saved.get(key);
                      read.onsuccess();
                    });
                    return read;
                  },
                  put(value: unknown, key: string) {
                    queueMicrotask(() => {
                      if (fail) tx.onabort();
                      else {
                        saved.set(key, structuredClone(value));
                        tx.oncomplete();
                      }
                    });
                  },
                };
              },
            };
            return tx;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  };
  try {
    const legacy = migrateLegacyThemeSelection("earth", "external:original");
    const calls: any[] = [];
    const m = new ThemeManager(async (r) => {
      assert.deepEqual(
        saved.get("themeSelection.legacy-repository.v1"),
        legacy,
      );
      calls.push(r);
      const next = emptySnapshot();
      next.state.desired = r.desired as any;
      return next;
    });
    m.snapshot.state.desired = legacy;
    fail = true;
    await assert.rejects(
      m.select(emptyPluginSelection()),
      /backup storage failure/,
    );
    assert.deepEqual(calls, []);
    assert.deepEqual(m.snapshot.state.desired, legacy);
    fail = false;
    await m.select(emptyPluginSelection());
    assert.equal(calls.length, 1);
    assert.deepEqual(saved.get("themeSelection.legacy-repository.v1"), legacy);
    assert.deepEqual(saved.get("themeSelection.v2"), emptyPluginSelection());
  } finally {
    (globalThis as any).indexedDB = previous;
  }
});
