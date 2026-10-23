import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  validateThemePackage,
  validateThemeSettings,
  migrateThemeSettings,
  safeThemePath,
} from "../../src/extensions/package/validate.ts";
import {
  ThemeSession,
  type ThemeAssetBackend,
} from "../../src/extensions/runtime/themeSession.ts";
import type {
  InspectedThemePackage,
  ThemeHostSnapshot,
} from "../../src/extensions/contracts/theme.ts";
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
const input: ThemeHostSnapshot = {
  media: {
    revision: 1,
    trackToken: "opaque",
    title: "<script>test</script>",
    artist: "artist",
    album: "album",
    playing: true,
    positionSeconds: 2,
    durationSeconds: 20,
    sampledAtMonotonicMs: 0,
    artwork: "/private/cover.png",
  },
  lyrics: {
    revision: 1,
    trackToken: "opaque",
    lines: [{ startSeconds: 0, text: "hello" }],
    activeIndex: 0,
  },
  audio: {
    sequence: 1,
    sampledAtMonotonicMs: 0,
    active: true,
    bands: [2, -1, NaN, 0.5],
    energy: 2,
    bass: 0.5,
    mid: 0.4,
    treble: 0.3,
    beat: 0.2,
  },
};
function backend(): ThemeAssetBackend {
  return {
    readAsset: async () => new Uint8Array(0),
    writeSettings: async () => {},
    revoke: async () => {},
  };
}
test("required grants enforced; optional denial yields no media/lyrics and zero audio", async () => {
  const pkg = validateThemePackage(fixture());
  assert.throws(() => new ThemeSession(pkg, [], backend()));
  assert.throws(
    () =>
      new ThemeSession(
        pkg,
        ["assets.read-own", "settings.own", "artwork.current"],
        backend(),
      ),
  );
  const s = new ThemeSession(
    pkg,
    ["assets.read-own", "settings.own"],
    backend(),
  );
  s.publish(input);
  assert.equal(s.readFrame().media, null);
  assert.equal(s.readFrame().lyrics, null);
  assert.deepEqual(s.readFrame().audio.bands, Array(64).fill(0));
  await s.dispose();
});
test("snapshots are bounded copies; no paths, PCM, settings secrets or mutation of the player", async () => {
  let now = 0;
  const pkg = validateThemePackage(fixture());
  const s = new ThemeSession(
    pkg,
    [
      ...pkg.manifest.capabilities.required,
      ...pkg.manifest.capabilities.optional,
    ],
    backend(),
    () => now,
  );
  const raw = {
    ...input,
    media: { ...input.media!, path: "/music/song.wav", apiKey: "secret" },
  };
  s.publish(raw);
  const frame = s.readFrame();
  assert.equal(frame.media?.artwork, null);
  assert.equal((frame.media as any).path, undefined);
  assert.equal((frame.media as any).apiKey, undefined);
  assert.deepEqual(frame.audio.bands.slice(0, 4), [1, 0, 0, 0.5]);
  assert.equal(frame.audio.bands.length, 64);
  assert.throws(() => {
    (frame.audio.bands as number[])[0] = 0;
  });
  assert.equal(input.audio.bands[0], 2);
  now = 1000;
  assert.equal(s.readFrame().media?.positionSeconds, 3);
  s.suspend();
  assert.equal(s.readFrame().media, null);
  s.resume();
  assert.equal(s.readFrame().lyrics, null);
  s.publish({
    ...input,
    lyrics: {
      ...input.lyrics!,
      lines: Array.from({ length: 4097 }, () => ({
        startSeconds: 0,
        text: "x",
      })),
    },
  });
  assert.equal(s.readFrame().lyrics, null);
  await s.dispose();
});
test("disposed or expired sessions revoke access and clean late resource completions", async () => {
  const pkg = validateThemePackage(fixture());
  let complete!: (v: Uint8Array) => void,
    revoke = 0;
  const s = new ThemeSession(pkg, pkg.manifest.capabilities.required, {
    ...backend(),
    readAsset: () => new Promise((resolve) => (complete = resolve)),
    revoke: async () => {
      revoke++;
    },
  });
  const promise = s.asset("assets/poster.png");
  await s.dispose();
  complete(new Uint8Array(pkg.files.get("assets/poster.png")!.size));
  await assert.rejects(promise);
  assert.equal(s.statistics.assetBytes, 0);
  assert.equal(s.statistics.objectUrls, 0);
  assert.equal(s.statistics.pending, 0);
  await s.dispose();
  assert.equal(revoke, 1);
  let clock = 0;
  const expired = new ThemeSession(
    pkg,
    pkg.manifest.capabilities.required,
    backend(),
    () => clock,
  );
  clock = 600001;
  assert.throws(() => expired.readFrame());
  assert.equal(expired.statistics.disposed, true);
});
test("settings writes serialize and reject undeclared keys; resources cannot read JSON or foreign paths", async () => {
  const pkg = validateThemePackage(fixture());
  const written: any[] = [];
  const s = new ThemeSession(pkg, pkg.manifest.capabilities.required, {
    ...backend(),
    writeSettings: async (values) => {
      written.push(values);
    },
  });
  await Promise.all([
    s.setSettings({ "text-size": 30 }),
    s.setSettings({ "text-size": 42 }),
  ]);
  assert.equal(s.settings["text-size"], 42);
  assert.equal(written.length, 2);
  await assert.rejects(s.setSettings({ path: "/private" }));
  await assert.rejects(s.asset("manifest.json"));
  await assert.rejects(s.asset("../secret"));
  await s.dispose();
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
test("optional settings grant denial preserves defaults and blocks writes", async () => {
  const report = edit(fixture(), "manifest.json", (d) => {
    d.capabilities.required = d.capabilities.required.filter(
      (c: string) => c !== "settings.own",
    );
    d.capabilities.optional.push("settings.own");
  });
  const pkg = validateThemePackage(report),
    s = new ThemeSession(pkg, ["assets.read-own"], backend());
  assert.equal(s.settings["text-size"], 36);
  await assert.rejects(s.setSettings({ "text-size": 40 }));
  await s.dispose();
});

test("abort-aware native backends expose CANCELLED, not the DOM numeric error code", async () => {
  const pkg = validateThemePackage(fixture());
  const s = new ThemeSession(pkg, pkg.manifest.capabilities.required, {
    ...backend(),
    readAsset: (_path, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      }),
  });
  const rejected = assert.rejects(
    s.asset("assets/poster.png"),
    (error) => (error as any).code === "CANCELLED",
  );
  await s.dispose();
  await rejected;
  assert.equal(s.statistics.pending, 0);
  assert.equal(s.statistics.assetBytes, 0);
  assert.equal(s.statistics.objectUrls, 0);
});

test("immutable lyrics reuse the validated DTO while mutable inputs remain isolated", async () => {
  const pkg = validateThemePackage(fixture());
  const session = new ThemeSession(pkg, [...pkg.manifest.capabilities.required, ...pkg.manifest.capabilities.optional], backend());
  const lyrics = Object.freeze({ ...input.lyrics!, lines: Object.freeze(input.lyrics!.lines.map(line => Object.freeze({ ...line }))) });
  session.publish({ ...input, lyrics });
  const first = session.readFrame().lyrics;
  for (let i = 0; i < 300; i++) session.publish({ ...input, lyrics });
  assert.equal(session.readFrame().lyrics, first);
  const mutable = { ...input.lyrics!, lines: [{ startSeconds: 0, text: "safe" }] };
  session.publish({ ...input, lyrics: mutable });
  mutable.lines[0].text = "changed";
  assert.equal(session.readFrame().lyrics?.lines[0].text, "safe");
  session.publish({ ...input, lyrics: mutable });
  assert.equal(session.readFrame().lyrics?.lines[0].text, "changed");
  session.resume();
  session.publish({ ...input, lyrics });
  assert.equal(session.readFrame().lyrics?.lines[0].text, "hello");
  await session.dispose();
});
