// Uses the real Rust version repository over a loopback-only test transport.
// It is not a native WebView/ACL test; native container checks remain a separate gate.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { createServer as createViteServer } from "vite";
import { createInterface } from "node:readline";
import { mkdtemp, mkdir, writeFile, readFile, rm, cp } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
const option = (name) => process.argv[process.argv.indexOf(name) + 1];
if (!process.argv.includes("--output") || !path.isAbsolute(option("--output")))
  throw Error("--output absolute directory required");
const output = option("--output");
await mkdir(output, { recursive: true });
const { chromium } = await import(
  process.argv.includes("--playwright")
    ? pathToFileURL(option("--playwright")).href
    : "playwright"
);
const root = await mkdtemp(path.join(os.tmpdir(), "nanomusic-p3-"));
const binary = path.resolve("src-tauri/target/debug/theme_tool");
let next = 0,
  native,
  pending = new Map();
function start() {
  native = spawn(binary, ["playback-fixture", path.join(root, "state.sqlite")], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  createInterface({ input: native.stdout }).on("line", (line) => {
    const value = JSON.parse(line),
      p = pending.get(value.id);
    if (!p) return;
    pending.delete(value.id);
    if (value.error) p.reject(value.error);
    else p.resolve(value.result);
  });
}
function request(value) {
  return new Promise((resolve, reject) => {
    pending.set(++next, { resolve, reject });
    native.stdin.write(JSON.stringify({ id: next, request: value }) + "\n");
  });
}
start();
const key = crypto.randomUUID();
const operations = [];
const server = createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "http://127.0.0.1:1460");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") {
    res.end();
    return;
  }
  if (req.url !== "/" + key || req.headers.origin !== "http://127.0.0.1:1460") {
    res.writeHead(403).end();
    return;
  }
  try {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 65536) throw Error("limit");
    }
    const message = JSON.parse(body);
    operations.push(message.op);
    const result = await request(message);
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ result }));
  } catch (error) {
    res.end(JSON.stringify({ error }));
  }
});
await new Promise((r) => server.listen(1461, "127.0.0.1", r));
const vite = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--mode", "playback-fixtures",
    "--host",
    "127.0.0.1",
    "--port",
    "1460",
    "--strictPort",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let logs = "";
vite.stdout.on("data", (d) => (logs += d));
vite.stderr.on("data", (d) => (logs += d));
const browser = await chromium.launch({ headless: true });
const results = [];
let page;
try {
  const ordinary = await createViteServer({
    cacheDir: path.join(root, "ordinary-vite"),
    server: { host: "127.0.0.1", port: 1462, strictPort: true },
  });
  const normalPage = await browser.newPage();
  try {
    await ordinary.listen();
    const legacy = [];
    normalPage.on("request", request => {
      const url = new URL(request.url());
      if (/\/(?:src\/dev\/playback|scripts\/extensions\/(?:format[12]|playback))\//.test(url.pathname))
        legacy.push(url.pathname);
    });
    await normalPage.goto("http://127.0.0.1:1462/");
    const enabled = await normalPage.evaluate(async () => {
      await import("/src/App.tsx");
      return (await import("/src/extensions/manager/themeManager.ts")).playbackToolsEnabled;
    });
    assert.equal(enabled, false);
    assert.deepEqual(legacy, []);
    results.push("ordinary app startup excludes playback fixtures and legacy schemas");
  } finally {
    await normalPage.close();
    await ordinary.close();
  }
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(
        "http://127.0.0.1:1460/scripts/extensions/theme-manager.html",
      );
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  });
  page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.addInitScript(
    ({ key, source }) => {
      window.__source = source;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (cmd, args) => {
          if (cmd === "plugin:event|listen") return 1;
          if (cmd === "plugin:event|unlisten") return;
          if (cmd === "plugin:dialog|open") return window.__source;
          const value = await fetch("http://127.0.0.1:1461/" + key, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(args.request),
          }).then((r) => r.json());
          if (value.error) throw value.error;
          return value.result;
        },
      };
    },
    { key, source: path.resolve("examples/themes/coexistence-minimal") },
  );
  await page.goto(
    "http://127.0.0.1:1460/scripts/extensions/theme-manager.html",
  );
  page.setDefaultTimeout(8000);
  await page.waitForFunction(() => window.__themeManagerTest?.manager.pluginStoreStatus === "ready");
  const button = name => page.getByRole("button", { name, exact: true });
  const layers = async (visible) => {
    for (const selector of ["[data-plugin-effect]", "[data-plugin-lyrics]", "[data-theme-skin]"])
      await page.locator(selector).waitFor({ state: visible ? "attached" : "detached" });
    assert.equal(await page.locator("[data-core-visible=true]").count(), 1);
    await page.evaluate(() => window.__themeManagerTest.manager.run(async () => undefined));
    assert.ok(!operations.some(op => ["openPlayback", "playbackResult"].includes(op)));
  };
  assert.equal(await page.locator(".plugin-slots").count(), 0);
  await button("导入扩展目录").click();
  await button("确认本地导入").click();
  await page.waitForFunction(() => window.__themeManagerTest.manager.snapshot.state.packages.length === 1);
  assert.equal((await request({ op: "snapshot" })).state.packages[0].current, null);
  const grants = page.locator(".plugin-card-details fieldset input[type=checkbox]");
  assert.equal(await grants.count(), 2);
  for (const input of await grants.all()) await input.check();
  await button("保存授权与参数").click();
  await page.waitForFunction(() =>
    window.__themeManagerTest.manager.snapshot.state.packages[0].versions[0].grants.length === 2);
  await button("校验并批准版本").click();
  await page.waitForFunction(() => window.__themeManagerTest.manager.snapshot.state.packages[0].current);
  await layers(false);
  assert.equal(operations.filter(op => op === "activate").length, 1);
  assert.ok(!operations.includes("openPlayback"));
  results.push("import, permissions and activation without playback");
  await button("关闭").click();
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager;
    const { id, current } = m.snapshot.state.packages[0];
    await m.playback.applyPreset(id, current, "default");
  });
  await layers(true);
  const initial = (await request({ op: "snapshot" })).state;
  results.push("preset opens two host layers over the original background");

  const canvas = await page.locator("[data-plugin-effect] canvas").elementHandle();
  const sameCanvas = async () => assert.ok(await canvas.evaluate(c =>
    c.isConnected && c === document.querySelector("[data-plugin-effect] canvas") && c.width > 0));
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager;
    const { id, current, versions } = m.snapshot.state.packages[0];
    const { grants, settings } = versions.find(v => v.digest === current);
    await m.playback.configure(id, current, [...grants].reverse(), settings);
    await m.playback.applyPreset(id, current, "default");
  });
  await layers(true);
  assert.equal((await request({ op: "snapshot" })).state.revision, initial.revision);
  await sameCanvas();
  results.push("unchanged configuration and preset keep canvas and revision");
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager;
    const { id, current } = m.snapshot.state.packages[0];
    await m.playback.configure(id, current, ["media.current"], {});
  });
  await page.locator("[data-plugin-lyrics]").waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-plugin-effect]").count(), 1);
  await sameCanvas();
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager;
    const { id, current } = m.snapshot.state.packages[0];
    await m.playback.configure(id, current, ["lyrics.current", "media.current"], {});
  });
  await layers(true);
  await sameCanvas();
  await canvas.dispose();
  results.push("revoking and restoring optional lyrics leaves the effect running");

  const update = path.join(root, "update");
  await cp("examples/themes/coexistence-minimal", update, { recursive: true });
  const manifest = path.join(update, "manifest.json");
  const updated = JSON.parse(await readFile(manifest, "utf8"));
  updated.version = "2.0.1";
  await writeFile(manifest, JSON.stringify(updated));
  await page.evaluate(async source => {
    const m = window.__themeManagerTest.manager;
    const staged = await m.inspect(source);
    await m.install(staged.ticket);
    await m.playback.configure(staged.package.manifest.id, staged.package.digest,
      ["lyrics.current", "media.current"], staged.package.defaults);
    await m.playback.activate(staged.package.manifest.id, staged.package.digest);
  }, update);
  await layers(true);
  const original = initial.packages[0].current;
  assert.notEqual((await request({ op: "snapshot" })).state.packages[0].current, original);
  await button("Manage").click();
  await page.locator(".plugin-card-details summary").click();
  await button("校验并回退").click();
  await page.waitForFunction(digest =>
    window.__themeManagerTest.manager.snapshot.state.packages[0].current === digest, original);
  await layers(true);
  results.push("upgrade and UI rollback preserve playback");
  await button("进入安全模式").click();
  await layers(false);
  assert.deepEqual((await request({ op: "snapshot" })).state.desired, initial.desired);
  await button("退出安全模式").click();
  await layers(true);
  await button("停用").click();
  await layers(false);
  await button("启用").click();
  await layers(true);
  results.push("safe mode and disable restore the original selection");
  await page.locator(".plugin-slots summary").click();
  const effectSwitch = page.getByRole("checkbox", { name: "启用叠加特效" });
  // The controlled switch reflects the committed repository snapshot.
  assert.ok(await effectSwitch.isChecked());
  await effectSwitch.click();
  await page.locator("[data-plugin-effect]").waitFor({ state: "detached" });
  assert.equal(await page.locator("[data-plugin-lyrics]").count(), 1);
  const disabled = (await request({ op: "snapshot" })).state.desired;
  assert.deepEqual(disabled, {
    ...initial.desired, preset: null, enabled: { ...initial.desired.enabled, effect: false },
  });
  assert.equal(await effectSwitch.isChecked(), false);
  await effectSwitch.click();
  await layers(true);
  assert.ok(await effectSwitch.isChecked());
  results.push("effect switch clears preset and preserves all choices and live lyrics");
  if (!await page.locator(".plugin-card-details[open]").count())
    await page.locator(".plugin-card-details summary").click();
  await button("卸载扩展").click();
  await layers(false);
  assert.equal((await request({ op: "snapshot" })).state.packages.length, 0);
  // Even without an installed package, preserve controls for clearing saved references.
  assert.equal(await page.locator(".plugin-slots").count(), 1);
  assert.deepEqual(operations.filter(op =>
    ["begin", "finish", "asset", "read", "releaseAsset"].includes(op)), []);
  results.push("uninstall releases both slots without legacy commands");
  if (!await page.locator(".plugin-slots[open]").count())
    await page.locator(".plugin-slots summary").click();
  await page.getByRole("combobox", { name: "叠加特效" }).selectOption("");
  await page.waitForFunction(() => !window.__themeManagerTest.manager.selection.effect);
  assert.deepEqual((await request({ op: "snapshot" })).state.desired.lyrics, initial.desired.lyrics);
  await page.getByRole("combobox", { name: "歌词插件" }).selectOption("");
  await page.locator(".plugin-slots").waitFor({ state: "detached" });
  const cleared = (await request({ op: "snapshot" })).state.desired;
  assert.deepEqual(cleared, { ...initial.desired, effect: null, lyrics: null, preset: null });
  results.push("clearing unavailable playback choices preserves saved skin");
  // A historical snapshot cannot be created through the current import API.
  // Use real inspected documents and inject only the old repository metadata.
  const archived = path.resolve("examples/themes/skin-minimal");
  const inspect = folder => JSON.parse(execFileSync(binary, ["inspect", folder], { encoding: "utf8" }));
  const previous = inspect(archived);
  const source = JSON.parse(await readFile(path.join(archived, "manifest.json"), "utf8"));
  updated.id = source.id;
  updated.settings = source.settings;
  updated.capabilities.required = ["settings.own"];
  await writeFile(manifest, JSON.stringify(updated));
  const candidate = inspect(update);
  const callsBefore = operations.length;
  await page.evaluate(({ previous, candidate, id }) => {
    const m = window.__themeManagerTest.manager;
    const snapshot = structuredClone(m.snapshot);
    snapshot.runtime.sequence++;
    snapshot.reports = {
      [previous.digest]: { digest: previous.digest, files: [], archivedFormat: 1 },
      [candidate.digest]: candidate,
    };
    snapshot.state.packages = [{
      id, current: previous.digest, candidate: candidate.digest, previous: null,
      enabled: false, quarantined: false, failures: 0, lastError: null,
      versions: [
        { digest: previous.digest, version: "1.0.0", grants: ["settings.own"],
          settings: { accent: "#998877" }, settingsVersion: 1, prepared: true },
        { digest: candidate.digest, version: "2.0.1", grants: [],
          settings: { accent: "#B9A0FF" }, settingsVersion: 1, prepared: false },
      ],
    }];
    m.accept(snapshot);
  }, { previous, candidate, id: source.id });
  const old = page.locator(".theme-version").filter({ hasText: "格式 1 · 只读" });
  await old.waitFor();
  assert.equal(await old.locator("input,button").count(), 0);
  assert.equal(await button("启用").count(), 0);
  assert.equal(await button("卸载扩展").count(), 1);
  assert.equal(await button("保存授权与参数").isDisabled(), true);
  await page.getByLabel("使用新默认配置", { exact: false }).check();
  assert.equal(await button("保存授权与参数").isEnabled(), true);
  assert.equal(await button("校验并批准版本").isDisabled(), true);
  assert.equal(await page.locator(".plugin-card-details fieldset input:checked").count(), 0);
  assert.deepEqual(operations.slice(callsBefore), []);
  results.push("injected historical snapshot is read-only and candidate requires separate reset and approval");
  await page.evaluate(() => {
    const m = window.__themeManagerTest.manager;
    const snapshot = structuredClone(m.snapshot);
    const entry = snapshot.state.packages[0];
    delete snapshot.reports[entry.candidate];
    entry.candidate = null;
    entry.versions = entry.versions.filter(v => v.digest === entry.current);
    snapshot.runtime.sequence++;
    m.accept(snapshot);
  });
  await button("保存授权与参数").waitFor({ state: "detached" });
  assert.equal(await page.locator(".plugin-card-details input").count(), 0);
  assert.equal(await page.locator(".plugin-card-details button").count(), 1);
  assert.equal(await button("卸载扩展").count(), 1);
  assert.equal(await button("启用").count(), 0);
  assert.deepEqual(operations.slice(callsBefore), []);
  results.push("archived-only package offers removal without configuration or activation");
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(output, "results.json"),
    JSON.stringify(
      {
        results,
        errors,
        scope:
          "Chromium + Rust Repository, with one injected historical snapshot; native ACL/WebView tested separately",
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ passed: results.length, output }));
} catch (error) {
  console.error(operations, await page?.locator("body").innerText({ timeout: 1000 }).catch(() => logs));
  throw error;
} finally {
  await browser.close();
  vite.kill();
  const stopped = new Promise((r) => native.once("exit", r));
  native.stdin.end();
  await stopped;
  server.close();
  await rm(root, { recursive: true, force: true });
}
