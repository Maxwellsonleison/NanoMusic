import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import Ajv from "ajv";

const root = fileURLToPath(new URL("../../", import.meta.url));
const examples = path.join(root, "examples/plugins");
const tool = path.join(root, "src-tauri/target/debug", process.platform === "win32" ? "theme_tool.exe" : "theme_tool");
const authorTool = path.join(root, "src-tauri/target/debug", process.platform === "win32" ? "plugin_sdk.exe" : "plugin_sdk");
const readJson = file => JSON.parse(readFileSync(file, "utf8"));
const compile = name => new Ajv({ strict: true }).compile(readJson(path.join(root,
  "src/extensions/contracts/schemas", `${name}.schema.json`)));
const manifest = compile("plugin3");
const dto = compile("pluginApi2");

function validate(validator, value) {
  assert.ok(validator(value), JSON.stringify(validator.errors));
}

function command(...args) {
  return runTool(authorTool, root, args);
}

function runTool(executable, cwd, args, env = process.env) {
  const result = spawnSync(executable, args, { cwd, env, encoding: "utf8", timeout: 15000 });
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  if (result.status !== 0) return { error: JSON.parse(result.stderr.trim()) };
  return JSON.parse(result.stdout);
}

test("offline upgrade checks use the installed schema and distinguish conflicts from missing migrations", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nanomusic-upgrade-"));
  try {
    const source = path.join(directory, "source");
    cpSync(path.join(examples, "lrclib"), source, {recursive:true});
    const file = path.join(source, "manifest.json");
    const declaration = readJson(file);
    declaration.permissions.required.push("settings.own");
    const gain = {type:"number", id:"gain", label:{en:"Gain"}, default:2, min:0, max:10};
    declaration.settings.fields = [gain];
    const run = (...args) => runTool(authorTool, root, args);
    const pack = version => {
      const output = path.join(directory, version + ".nmplugin");
      writeFileSync(file, JSON.stringify({...declaration,version}));
      assert.ok(run("plugin-pack", source, output).digest);
      return output;
    };
    const old = pack("1.0.0");
    assert.equal(run("plugin-check", old, "--from", old).error.code, "VERSION_CONFLICT");
    const rebuild = pack("1.0.0+build.2");
    assert.equal(run("plugin-check", rebuild, "--from", old).error.code, "VERSION_CONFLICT");
    const prerelease = pack("1.0.0-rc.1");
    assert.equal(run("plugin-check", old, "--from", prerelease).upgrade.fromVersion, "1.0.0-rc.1");
    declaration.settings = {version:2, fields:[{...gain,id:"level",max:5}]};
    const invalid = pack("2.0.0");
    assert.ok(run("plugin-check", invalid, "--ready").digest);
    assert.equal(run("plugin-check", invalid, "--from", old).error.field, "settings.migrations");
    declaration.settings.migrations = [{fromVersion:1, rename:[{from:"gain",to:"level"}]}];
    const next = pack("3.0.0");
    const compare = (...args) => run("plugin-check", next, "--from", old, ...args);
    assert.deepEqual(compare().upgrade, {fromVersion:"1.0.0", removed:[], conflicts:[]});
    const settings = path.join(directory, "old-settings.json");
    writeFileSync(settings, JSON.stringify({gain:9}));
    assert.deepEqual(compare("--settings", settings).upgrade,
      {fromVersion:"1.0.0", removed:[], conflicts:["level"]});
    writeFileSync(file, JSON.stringify({...declaration,version:"1.0.18446744073709551616"}));
    assert.equal(run("plugin-check", source).error.field, "version");
  } finally {
    rmSync(directory, {recursive:true, force:true});
  }
});

test("all SDK manifests pack and revalidate with the native inspector", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nanomusic-plugin-sdk-"));
  try {
    for (const name of ["harbor", "lrclib", "audio-demo", "bilibili-audio"]) {
      const source = path.join(examples, name);
      const declaration = readJson(path.join(source, "manifest.json"));
      validate(manifest, declaration);
      const output = path.join(directory, `${name}.nmplugin`);
      const checked = command("plugin-check", source);
      assert.equal(checked.plugin?.id, declaration.id, JSON.stringify(checked));
      assert.equal(command("plugin-pack", source, output).digest, checked.digest);
      assert.equal(command("plugin-check", output).digest, checked.digest);
      assert.equal(command("plugin-check", output, "--ready").digest, checked.digest);
      const bytes = readFileSync(output);
      assert.equal(command("plugin-pack", source, output).error?.code, "VERSION_CONFLICT");
      assert.deepEqual(readFileSync(output), bytes);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the exported SDK checks a customized source without the host checkout", () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), "nanomusic-plugin-standalone-"));
  try {
    const archive = path.join(temporary, "SDK preview.zip");
    const exporter = path.join(root, "scripts/extensions/export-plugin-sdk.mjs");
    const receipt = execFileSync(process.execPath, [exporter, archive, authorTool], { encoding: "utf8", timeout: 60000 });
    const exported = readFileSync(archive);
    const sha256 = createHash("sha256").update(exported).digest("hex");
    assert.equal(receipt.trimEnd().split(/\r?\n/).at(-1), `${sha256}  ${path.basename(archive)}`);
    assert.equal(spawnSync(process.execPath, [exporter, archive, authorTool], { timeout: 60000 }).status, 1);
    assert.deepEqual(readFileSync(archive), exported);
    execFileSync("tar", ["-xf", archive, "-C", temporary], { timeout: 30000 });
    const directory = path.join(temporary, "NanoMusic-Plugin-SDK");
    const executable = path.join(directory, path.basename(authorTool));
    const env = process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {};
    const run = (...args) => runTool(executable, directory, args, env);
    for (const relative of ["README.md", "docs/Plugin_SDK_Quickstart.md",
      "docs/Plugin_API2_Development_Contract.md", "examples/plugins/README.md"]) {
      const markdown = readFileSync(path.join(directory, relative), "utf8");
      for (const [, href] of markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        if (/^https?:\/\//.test(href) || href.startsWith("#")) continue;
        assert.ok(existsSync(path.resolve(directory, path.dirname(relative), href.split("#")[0])), href);
      }
    }
    assert.ok(!existsSync(path.join(directory, "src-tauri")));
    const contracts = path.join(directory, "src/extensions/contracts");
    const limits = readJson(path.join(contracts, "limits.json"));
    const worker = readJson(path.join(contracts, "plugin-api2-limits.json"));
    assert.deepEqual(Object.keys(limits).sort(), [
      "archiveBytes", "expandedBytes", "fileBytes", "fileCount", "imageSide",
      "inspectionDecodedBytes", "jsonBytes", "jsonDepth", "settingsBytes",
    ]);
    assert.equal(limits.settingsBytes, 65536);
    assert.equal(worker.lyricsBytes, 524288);
    assert.equal(worker.controlBytes, 65536);
    for (const old of ["visual", "manifest2", "skin2", "effect2", "lyrics2", "migration"])
      assert.ok(!existsSync(path.join(contracts, "schemas", old + ".schema.json")));
    const authorTypes = path.join(directory, "author-types.ts");
    writeFileSync(authorTypes, `
import type { SourceHandlers } from "./src/extensions/contracts/plugin.ts";
export const source: SourceHandlers = {
  activate: () => true,
  "lyrics.search": () => [],
  "lyrics.fetch": () => ({ format: "lrc", content: "[00:00.00]Test" }),
};
`);
    execFileSync(process.execPath, [
      path.join(root, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict",
      "--allowImportingTsExtensions", "--module", "ESNext", "--moduleResolution", "Bundler", authorTypes,
    ], { cwd: directory, timeout: 15000 });
    assert.equal(run("repository", "unused.sqlite").error?.field, "args");
    for (const name of ["harbor", "lrclib", "audio-demo", "bilibili-audio"]) {
      const checked = run("plugin-check", `packages/${name}.nmplugin`, "--ready");
      assert.ok(checked.digest, JSON.stringify(checked));
    }
    const source = path.join(directory, "lyrics-source");
    cpSync(path.join(directory, "examples/plugins/lrclib"), source, { recursive: true });
    const declaration = readJson(path.join(source, "manifest.json"));
    declaration.id = "com.example.author.lyrics";
    declaration.permissions.required.push("settings.own");
    declaration.settings.fields.push({
      id: "ready", type: "boolean", label: { en: "Ready for local test" }, default: false,
    });
    const shippedManifest = new Ajv({ strict: true }).compile(readJson(path.join(
      directory, "src/extensions/contracts/schemas/plugin3.schema.json",
    )));
    validate(shippedManifest, declaration);
    writeFileSync(path.join(source, "manifest.json"), JSON.stringify(declaration));
    const script = path.join(source, declaration.entry);
    const content = `({
      activate({ settings, network }) {
        return settings.ready && Object.isFrozen(settings) && network === undefined;
      },
      "lyrics.search"() { return []; },
      "lyrics.fetch"() { return { format: "lrc", content: "[00:00.00]Test" }; }
    })`;
    writeFileSync(script, content);
    const packed = run("plugin-pack", "lyrics-source", "Author Lyrics.nmplugin");
    assert.ok(packed.digest, JSON.stringify(packed));
    assert.equal(run("plugin-check", "Author Lyrics.nmplugin", "--ready").error?.code, "RUNTIME_FAILED");
    writeFileSync(path.join(directory, "settings.json"), '{"ready":true}');
    const preflight = input => run("plugin-check", input, "--ready", "--settings", "settings.json");
    assert.equal(preflight("Author Lyrics.nmplugin").digest, packed.digest);

    writeFileSync(script, content.replace('"lyrics.fetch"', '"wrong.handler"'));
    assert.ok(run("plugin-check", "lyrics-source").digest);
    assert.equal(preflight("lyrics-source").error?.code, "RUNTIME_FAILED");
    writeFileSync(script, "({");
    assert.ok(run("plugin-check", "lyrics-source").digest);
    assert.equal(preflight("lyrics-source").error?.code, "RUNTIME_FAILED");

    writeFileSync(path.join(directory, "settings.json"), '{"ready":"yes"}');
    assert.equal(preflight("Author Lyrics.nmplugin").error?.field, "settings");
    writeFileSync(path.join(directory, "settings.json"), " ".repeat(65537));
    assert.equal(preflight("Author Lyrics.nmplugin").error?.code, "RESOURCE_LIMIT");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("schema and native tool reject unsupported declarations and package files", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nanomusic-plugin-sdk-invalid-"));
  try {
    const source = path.join(directory, "source");
    cpSync(path.join(examples, "harbor"), source, { recursive: true });
    const manifestPath = path.join(source, "manifest.json");
    const original = readJson(manifestPath);
    for (const declaration of [
      { ...original, id: "org.nanomusic.author" },
      { ...original, hostApi: { major: 2, minMinor: 2 } },
      { ...original, contributions: [{ ...original.contributions[0], type: "navigation.page" }] },
      { ...original, extra: true },
    ]) {
      assert.equal(manifest(declaration), false);
      writeFileSync(manifestPath, JSON.stringify(declaration));
      assert.ok(command("plugin-check", source).error);
    }
    writeFileSync(manifestPath, JSON.stringify(original));
    assert.equal(command("plugin-pack", source, path.join(source, "inside.nmplugin")).error?.code, "INVALID_REFERENCE");
    writeFileSync(path.join(source, "unused.txt"), "Unlisted resource");
    assert.equal(command("plugin-check", source).error?.code, "INVALID_PACKAGE");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a customized SDK theme installs, enables, selects and uninstalls in a clean repository", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "nanomusic-plugin-author-"));
  try {
    const source = path.join(directory, "source");
    cpSync(path.join(examples, "harbor"), source, { recursive: true });
    const manifestPath = path.join(source, "manifest.json");
    const declaration = readJson(manifestPath);
    declaration.id = "com.example.author.morning";
    declaration.name = { en: "Morning", "zh-CN": "晨光" };
    declaration.contributions[0].palette.accent = "#EEA85D";
    validate(manifest, declaration);
    writeFileSync(manifestPath, JSON.stringify(declaration));
    const archive = path.join(directory, "Morning.nmplugin");
    const digest = command("plugin-pack", source, archive).digest;
    assert.ok(digest);
    const requests = [
      { op: "inspect", path: archive },
      { op: "install", revision: 0 },
      { op: "toggle", revision: 1, id: declaration.id, enabled: true },
      { op: "select", revision: 2, desired: {
        schemaVersion: 2, skin: { kind: "skin", packageId: declaration.id, id: "harbor" },
        effect: null, lyrics: null, enabled: { skin: true, effect: true, lyrics: true }, preset: null,
      } },
      { op: "toggle", revision: 3, id: declaration.id, enabled: false },
      { op: "remove", revision: 4, id: declaration.id },
    ];
    // Keep one repository process, since staging tickets are process-owned.
    return runRepository(path.join(directory, "state.sqlite"), requests, digest)
      .finally(() => rmSync(directory, { recursive: true, force: true }));
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
});

async function runRepository(database, requests, digest) {
  const { spawn } = await import("node:child_process");
  const { createInterface } = await import("node:readline");
  const child = spawn(tool, ["repository", database], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  const timer = setTimeout(() => child.kill(), 15000);
  try {
    let ticket;
    let result;
    for (const [id, request] of requests.entries()) {
      if (request.op === "install") request.ticket = ticket;
      child.stdin.write(JSON.stringify({ id, request }) + "\n");
      const reply = await replies.next();
      assert.equal(reply.done, false);
      const envelope = JSON.parse(reply.value);
      assert.equal(envelope.id, id);
      assert.equal(envelope.error, undefined, JSON.stringify(envelope.error));
      result = envelope.result;
      if (request.op === "inspect") {
        ticket = result.ticket;
        assert.equal(result.report.digest, digest);
      } else if (request.op === "select") {
        assert.equal(result.state.desired.skin.packageId, request.desired.skin.packageId);
        assert.equal(result.reports[digest].plugin.contributions[0].palette.accent, "#EEA85D");
      }
    }
    assert.deepEqual(result.state.packages, []);
    assert.equal(result.state.desired.skin, null);
    child.stdin.end();
    const code = await new Promise(resolve => child.once("close", resolve));
    assert.equal(code, 0);
  } finally {
    clearTimeout(timer);
    child.kill();
    lines.close();
  }
}

function handlers(example) {
  return runInNewContext(readFileSync(path.join(examples, example, "source.js"), "utf8"), {}, { timeout: 1000 });
}

async function call(plugin, name, inputName, outputName, input, network) {
  validate(dto, { [inputName]: input });
  const result = await plugin[name](input, { settings: {}, network });
  validate(dto, { [outputName]: result });
  return result;
}

test("source examples exchange DTOs described by the published schema", async () => {
  const lyrics = handlers("lrclib");
  const audio = handlers("audio-demo");
  const bilibili = handlers("bilibili-audio");
  for (const source of [lyrics, audio, bilibili])
    await call(source, "activate", "ActivateInput", "ActivateResult", { protocol: 1, settings: {} });

  const track = { id: 12, trackName: "Song", artistName: "Artist", syncedLyrics: "[00:01.00]Song" };
  const lyricsNetwork = { get: async url => JSON.stringify(url.includes("/search?") ? [track] : track) };
  const matches = await call(lyrics, "lyrics.search", "LyricsSearchInput", "LyricsSearchResult",
    { sourceId: "lrclib", title: "Song", artist: "Artist", album: "" }, lyricsNetwork);
  await call(lyrics, "lyrics.fetch", "LyricsFetchInput", "LyricsFetchResult",
    { sourceId: "lrclib", sourceDataVersion: 1, sourceData: matches[0].sourceData }, lyricsNetwork);

  const media = { id: 30280, mimeType: "audio/mp4", codecs: "mp4a.40.2",
    baseUrl: "https://test.bilivideo.com/audio.m4a", bandwidth: 192000 };
  const video = { bvid: "BV1GJ411x7h7", title: "Song", owner: { name: "Artist" }, pages: [{ page: 1, cid: 123 }] };
  const biliNetwork = { get: async url => JSON.stringify({
    code: 0, data: url.includes("/view?") ? video : { dash: { audio: [media] } },
  }) };
  for (const [source, sourceId, input, network] of [
    [audio, "demo", "t-rex-roar", undefined],
    [bilibili, "bilibili", "BV1GJ411x7h7", biliNetwork],
  ]) {
    const { items } = await call(source, "download.resolve", "DownloadResolveInput", "DownloadResolveResult",
      { sourceId, input, cursor: null }, network);
    const [{ mediaId, sourceData, qualities: [{ id: qualityId, format }] }] = items;
    const selection = { sourceId, mediaId, sourceData, sourceDataVersion: 1, qualityId, format };
    const first = await call(source, "download.prepare", "DownloadPrepareInput", "DownloadStreamPlan",
      { ...selection, reason: null }, network);
    const refreshed = await call(source, "download.refresh", "DownloadRefreshInput", "DownloadStreamPlan",
      { ...selection, reason: "URL_EXPIRED" }, network);
    assert.equal(first.streamKey, refreshed.streamKey);
  }
});

test("LRCLIB normalizes provider labels to the host's UTF-8 byte limit", async () => {
  const lyrics = handlers("lrclib");
  const syncedLyrics = "[00:01.00]Song";
  const records = [null, { id: 1, trackName: "\u0000\u001f", syncedLyrics }, ...Array.from({ length: 22 }, (_, index) => ({
    id: index + 2,
    trackName: "🎵".repeat(160),
    artistName: "Artist\ud800\u0085Name",
    albumName: "名".repeat(200),
    syncedLyrics,
  }))];
  const candidates = await call(lyrics, "lyrics.search", "LyricsSearchInput", "LyricsSearchResult",
    { sourceId: "lrclib", title: "Song", artist: "Artist", album: "" },
    { get: async () => JSON.stringify(records) });
  assert.equal(candidates.length, 20);
  assert.equal(candidates[0].sourceData.id, 2);
  assert.equal(candidates[0].title, "🎵".repeat(128));
  assert.equal(candidates[0].artist, "Artist  Name");
  assert.ok(candidates.every(({ title, artist, album }) =>
    [title, artist, album].every(text => Buffer.byteLength(text, "utf8") <= 512)));
});

test("Bilibili normalizes AV and short links without storing the URL", async () => {
  const plugin = handlers("bilibili-audio");
  const requests = [];
  const network = {
    redirect: async url => {
      requests.push(url);
      return "https://www.bilibili.com/video/BV1GJ411x7h7/?p=1&tracking=provider";
    },
    get: async url => {
      requests.push(url);
      const data = url.includes("/view?")
        ? { bvid: "BV1GJ411x7h7", title: "Song", pages: [{ page: 1, cid: 123 }, { page: 2, cid: 456 }] }
        : { dash: { audio: [{ id: 30280, mimeType: "audio/mp4", codecs: "mp4a.40.2",
          baseUrl: "https://test.bilivideo.com/audio.m4a" }] } };
      return JSON.stringify({ code: 0, data });
    },
  };
  const resolve = input => call(plugin, "download.resolve", "DownloadResolveInput", "DownloadResolveResult",
    { sourceId: "bilibili", input, cursor: null }, network);
  const av = await resolve("https://www.bilibili.com/video/av80433022/?p=2");
  assert.equal(requests[0], "https://api.bilibili.com/x/web-interface/view?aid=80433022");
  assert.equal(av.items.length, 1);
  const short = await resolve("分享视频 https://b23.tv/AbCdE12?p=2&share_id=private");
  assert.equal(requests[2], "https://b23.tv/AbCdE12");
  assert.equal(requests[3], "https://api.bilibili.com/x/web-interface/view?bvid=BV1GJ411x7h7");
  assert.equal(short.items[0].mediaId, av.items[0].mediaId);
  assert.equal(short.items[0].mediaId, "BV1GJ411x7h7:456");
  assert.deepEqual(JSON.parse(JSON.stringify(short.items[0].sourceData)), { bvid: "BV1GJ411x7h7", cid: 456 });
  const count = requests.length;
  assert.equal((await resolve("https://b23.tv.example.org/AbCdE12")).items.length, 0);
  assert.equal(requests.length, count);
});

test("lyrics and audio locator DTOs reject credential fields and embedded URLs", () => {
  for (const sourceData of [
    { nested: [{ tOkEn: "private" }] },
    { nested: [{ "ACCESS_token": "private" }] },
    { track: "https://example.org/audio.m4a" },
    { track: "prefix HTTPs://example.org/audio.m4a" },
    { track: "file:///tmp/private" },
  ]) {
    assert.equal(dto({ DownloadPrepareInput: {
      sourceId: "bilibili", sourceDataVersion: 1, sourceData, mediaId: "track-1",
      qualityId: "original", format: "m4a", reason: null,
    } }), false);
    assert.equal(dto({ LyricsSearchResult: [{ title: "Track", sourceData }] }), false);
    assert.equal(dto({ LyricsFetchInput: { sourceId: "lrclib", sourceDataVersion: 1, sourceData } }), false);
  }
  validate(dto, { LyricsFetchInput: { sourceId: "lrclib", sourceDataVersion: 1, sourceData: { id: 42 } } });
});
