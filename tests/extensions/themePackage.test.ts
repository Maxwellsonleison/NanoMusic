import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  inspectLegacyTheme as validateThemePackage,
  validateThemeSettings,
  migrateThemeSettings,
} from "../../scripts/extensions/format1/inspect.ts";
import { safeThemePath } from "../../scripts/extensions/playback/documents.ts";
import { validateThemePackage as validatePlayback, migrateThemeSettings as migratePlayback } from "../../scripts/extensions/format2/validate.ts";
import type { InspectedThemePackage } from "../../scripts/extensions/playback/theme.ts";
function fixture(name = "integrated-lyrics"): InspectedThemePackage {
  const root = path.resolve("examples/themes", name);
  const files = [] as any[];
  function walk(folder: string) {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const f = path.join(folder, item.name);
      if (item.isDirectory()) {
        walk(f);
        continue;
      }
      const data = readFileSync(f),
        rel = path.relative(root, f).split(path.sep).join("/");
      files.push({
        path: rel,
        size: data.length,
        hash: "a".repeat(64),
        mime: rel.endsWith(".json")
          ? "application/json"
          : rel.endsWith(".txt")
            ? "text/plain"
            : rel.endsWith(".png")
              ? "image/png"
              : "video/mp4",
        ...(rel.endsWith(".json") || rel.endsWith(".txt")
          ? { text: data.toString() }
          : rel.endsWith(".png")
            ? { width: 320, height: 180 }
            : { width: 320, height: 180, fps: 12 }),
      });
    }
  }
  walk(root);
  return { digest: "b".repeat(64), files };
}
function edit(
  report: InspectedThemePackage,
  file: string,
  mutate: (doc: any) => void,
) {
  const found = report.files.find((item) => item.path === file)! as any;
  const doc = JSON.parse(found.text);
  mutate(doc);
  found.text = JSON.stringify(doc);
  found.size = Buffer.byteLength(found.text);
  return report;
}
const invalid = (report: InspectedThemePackage) =>
  assert.throws(
    () => validateThemePackage(report),
    (e) => Boolean((e as any).code),
  );
for (const name of ["skin-minimal", "video-spectrum", "integrated-lyrics"])
  test(`minimal example: ${name}`, () =>
    assert.ok(validateThemePackage(fixture(name))));
for (const [file, mutate] of [
  ["manifest.json", (d: any) => (d.command = "invoke")],
  ["visual.json", (d: any) => (d.layers[0].shader = "void main(){}")],
  ["visual.json", (d: any) => (d.layers[0].onClick = "play")],
  ["manifest.json", (d: any) => d.capabilities.required.push("library.write")],
  ["manifest.json", (d: any) => (d.hostApi.major = 2)],
  ["manifest.json", (d: any) => (d.hostApi.minMinor = 1)],
  ["manifest.json", (d: any) => (d.id = "org.nanomusic.core")],
  [
    "manifest.json",
    (d: any) => (d.contributions.visuals[0].lyricMode = "host"),
  ],
  ["visual.json", (d: any) => (d.layers[1].asset = "../secret.png")],
  ["visual.json", (d: any) => (d.layers[1].asset = "pkg/other/image.png")],
  ["visual.json", (d: any) => (d.layers[2].rect = [0.8, 0, 0.5, 1])],
  ["visual.json", (d: any) => (d.layers[2].opacity = { setting: "text-size" })],
  ["visual.json", (d: any) => d.layers.push({ ...d.layers[0] })],
  [
    "visual.json",
    (d: any) => (d.layers[3].style.fontSize = { setting: "missing" }),
  ],
  ["visual.json", (d: any) => (d.layers[3].style.fontSize = 81)],
  ["manifest.json", (d: any) => (d.capabilities.optional = [])],
  ["manifest.json", (d: any) => d.capabilities.optional.push("settings.own")],
  [
    "manifest.json",
    (d: any) => d.capabilities.required.push("artwork.current"),
  ],
  [
    "manifest.json",
    (d: any) => (d.contributions.presets[0].lyrics = "unknown"),
  ],
  ["manifest.json", (d: any) => (d.settings.fields[0].min = 8)],
] as const)
  test(`reject ${file}: ${mutate.toString()}`, () =>
    invalid(edit(fixture(), file, mutate)));
for (const candidate of [
  "../a",
  "/tmp/x",
  "a\\b",
  "a:b",
  "con.png",
  "COM1/x",
  "a/./b",
  "a//b",
  "x.",
  "x ",
  "e\u0301.png",
])
  test(`portable path rejects ${candidate}`, () =>
    assert.throws(() => safeThemePath(candidate)));
test("video limit, media declaration and unknown skin tokens", () => {
  invalid(
    edit(fixture("video-spectrum"), "visual.json", (d) =>
      d.layers.push({ ...d.layers[1], id: "second-video" }),
    ),
  );
  invalid(
    edit(
      fixture("video-spectrum"),
      "manifest.json",
      (d) =>
        (d.capabilities.optional = d.capabilities.optional.filter(
          (v: string) => v !== "media.current",
        )),
    ),
  );
  invalid(
    edit(
      fixture("skin-minimal"),
      "skin.json",
      (d) => (d.tokens["display"] = "none"),
    ),
  );
  invalid(
    edit(
      fixture("skin-minimal"),
      "skin.json",
      (d) => (d.tokens["text.primary"] = "#111111"),
    ),
  );
  invalid(
    edit(
      fixture("skin-minimal"),
      "skin.json",
      (d) => (d.tokens["surface.base"] = "#11111100"),
    ),
  );
});
test("bounds: layer count, decode memory, JSON byte size and case conflicts", () => {
  invalid(
    edit(
      fixture(),
      "visual.json",
      (d) =>
        (d.layers = Array.from({ length: 33 }, (_, i) => ({
          ...d.layers[0],
          id: `layer-${i}`,
        }))),
    ),
  );
  const report = fixture();
  (report.files.find((f) => f.mime === "image/png") as any).width = 99999;
  invalid(report);
  const dup = fixture();
  (dup.files as any[]).push({
    ...dup.files[0],
    path: dup.files[0].path.toUpperCase(),
  });
  invalid(dup);
  const big = fixture();
  edit(big, "manifest.json", (d) => (d.description.en = "x".repeat(262144)));
  invalid(big);
});
test("validated package exposes immutable maps and settings, bad dynamic contrast rejected", () => {
  const pkg = validateThemePackage(fixture("skin-minimal"));
  assert.equal((pkg.skins as any).set, undefined);
  assert.throws(() => {
    (pkg.manifest as any).id = "other";
  });
  assert.throws(() => validateThemeSettings(pkg, { accent: "#101018" }));
  assert.throws(() => validateThemeSettings(pkg, { unknown: 1 }));
  assert.equal(
    validateThemeSettings(pkg, { accent: "#FFFFFF" }).accent,
    "#FFFFFF",
  );
});
test("copy-on-write migrations and collision handling", () => {
  const report = edit(fixture(), "manifest.json", (d) => {
    d.settings.version = 2;
    d.migrations = [{ fromVersion: 1, toVersion: 2, file: "migrate.json" }];
  });
  const text = JSON.stringify({
    formatVersion: 1,
    fromVersion: 1,
    toVersion: 2,
    operations: [
      { op: "rename", from: "old-size", to: "text-size" },
      { op: "remove", key: "obsolete" },
    ],
  });
  (report.files as any[]).push({
    path: "migrate.json",
    size: Buffer.byteLength(text),
    mime: "application/json",
    hash: "c".repeat(64),
    text,
  });
  const pkg = validateThemePackage(report),
    values = { "old-size": 40, obsolete: true };
  assert.deepEqual(migrateThemeSettings(pkg, 1, values), { "text-size": 40 });
  assert.deepEqual(values, { "old-size": 40, obsolete: true });
  assert.throws(() =>
    migrateThemeSettings(pkg, 1, { "old-size": 40, "text-size": 30 }),
  );
  assert.throws(() => migrateThemeSettings(pkg, 0, {}));
  invalid(
    edit(report, "migrate.json", (d) => (d.operations[0].op = "execute")),
  );
});
test("raised surfaces keep text readable; package-wide image decode cost is bounded", () => {
  invalid(
    edit(
      fixture("skin-minimal"),
      "skin.json",
      (d) => (d.tokens["surface.raised"] = "#FFFFFF"),
    ),
  );
  const report = fixture();
  for (let i = 0; i < 9; i++)
    (report.files as any[]).push({
      path: `extra-${i}.png`,
      size: 32,
      mime: "image/png",
      hash: "a".repeat(64),
      width: 4096,
      height: 4096,
    });
  invalid(report);
});

for (const name of ["skin-minimal", "video-spectrum", "integrated-lyrics"]) {
  test(`format 1 inspection cannot create playback contributions or access media: ${name}`, () => {
    const pkg = validateThemePackage(fixture(name));
    assert.equal(pkg.manifest.schemaVersion, 1);
    assert.throws(() => validatePlayback(fixture(name)), { code: "INCOMPATIBLE" });
    assert.throws(() => migratePlayback(pkg as any, 1, {}), /not validated/);
    for (const key of ["session", "handle", "readAsset", "readFrame", "setSettings"])
      assert.equal(key in pkg, false);
    for (const file of pkg.files.values()) {
      if (file.mime.startsWith("image/") || file.mime.startsWith("video/"))
        assert.equal(file.text, undefined);
    }
  });
}
