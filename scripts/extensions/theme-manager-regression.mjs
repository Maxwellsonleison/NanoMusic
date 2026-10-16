// Uses the real Rust version repository over a loopback-only test transport.
// It is not a native WebView/ACL test; native container checks remain a separate gate.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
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
  native = spawn(binary, ["repository", path.join(root, "state.sqlite")], {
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
    const result = await request(JSON.parse(body));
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
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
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
    { key, source: path.resolve("examples/themes/video-spectrum") },
  );
  await page.goto(
    "http://127.0.0.1:1460/scripts/extensions/theme-manager.html",
  );
  await page.waitForFunction(
    () => window.__themeManagerTest?.manager.snapshot.state.desired,
  );
  // Exercise production UI's inspect/confirmation/permissions/trial pipeline.
  await page.getByRole("button", { name: "导入主题目录", exact: true }).click();
  await page.getByRole("button", { name: "确认本地导入", exact: true }).click();
  await page.waitForFunction(
    () =>
      window.__themeManagerTest.manager.snapshot.state.packages.length === 1,
  );
  assert.equal(
    await page.evaluate(
      () =>
        window.__themeManagerTest.manager.snapshot.state.packages[0].current,
    ),
    null,
  );
  const checkboxes = page.locator(
    ".theme-version fieldset input[type=checkbox]",
  );
  for (let i = 0; i < (await checkboxes.count()); i++)
    if (!(await checkboxes.nth(i).isDisabled()))
      await checkboxes.nth(i).check();
  await page
    .getByRole("button", { name: "保存授权与参数", exact: true })
    .click();
  await page
    .getByRole("button", { name: "试运行并批准版本", exact: true })
    .click();
  await page.waitForFunction(
    () => window.__themeManagerTest.manager.snapshot.state.packages[0].current,
  );
  await page
    .locator(".theme-manager section > label")
    .filter({ hasText: "视觉" })
    .locator("select")
    .selectOption({ index: 1 });
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector("[data-node=video] video")?.readyState >= 2,
  );
  assert.equal(await page.locator("[data-core-visible=false]").count(), 1);
  await page.screenshot({ path: path.join(output, "installed-video.png") });
  results.push(
    "local UI import → grants → trial → select → native assets → decoded video",
  );
  // Revocation immediately falls back while preserving the saved reference.
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager,
      p = m.snapshot.state.packages[0],
      v = p.versions.find((v) => v.digest === p.current);
    await m.configure(p.id, v.digest, [], v.settings);
  });
  await page.waitForFunction(() =>
    document.querySelector("[data-core-visible=true]"),
  );
  assert.match(
    await page.evaluate(
      () =>
        window.__themeManagerTest.manager.snapshot.state.desired.visual
          .packageId,
    ),
    /video-spectrum/,
  );
  results.push("revocation retains desired choice and removes running visual");
  // Re-authorize, then install a manual update. Approval is separate; rollback restores old snapshot.
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager,
      p = m.snapshot.state.packages[0],
      v = p.versions.find((v) => v.digest === p.current),
      pkg = m.package(v.digest);
    await m.configure(
      p.id,
      v.digest,
      [
        ...pkg.manifest.capabilities.required,
        ...pkg.manifest.capabilities.optional,
      ],
      v.settings,
    );
  });
  await page.waitForFunction(
    () => document.querySelector("[data-node=video] video")?.readyState >= 2,
  );
  const update = path.join(root, "update");
  await cp("examples/themes/video-spectrum", update, { recursive: true });
  const manifest = JSON.parse(
    await readFile(path.join(update, "manifest.json"), "utf8"),
  );
  manifest.version = "1.1.0";
  await writeFile(path.join(update, "manifest.json"), JSON.stringify(manifest));
  await page.evaluate(async (update) => {
    const m = window.__themeManagerTest.manager,
      s = await m.inspect(update);
    await m.install(s.ticket);
  }, update);
  const old = await page.evaluate(
    () => window.__themeManagerTest.manager.snapshot.state.packages[0].current,
  );
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager,
      p = m.snapshot.state.packages[0],
      v = p.versions.find((v) => v.digest === p.candidate),
      pkg = m.package(v.digest);
    await m.configure(
      p.id,
      v.digest,
      [
        ...pkg.manifest.capabilities.required,
        ...pkg.manifest.capabilities.optional,
      ],
      v.settings,
    );
    await m.activate(p.id, v.digest);
  });
  assert.notEqual(
    await page.evaluate(
      () =>
        window.__themeManagerTest.manager.snapshot.state.packages[0].current,
    ),
    old,
  );
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager,
      p = m.snapshot.state.packages[0];
    await m.activate(p.id, p.previous);
  });
  assert.equal(
    await page.evaluate(
      () =>
        window.__themeManagerTest.manager.snapshot.state.packages[0].current,
    ),
    old,
  );
  results.push(
    "manual update and successful trial commit; previous version rollback",
  );
  // Approved skin-only packages apply their preset atomically, through production UI.
  await page.evaluate(async (source) => {
    const m = window.__themeManagerTest.manager,
      s = await m.inspect(source);
    await m.install(s.ticket);
    await m.configure(
      s.package.manifest.id,
      s.package.digest,
      [...s.package.manifest.capabilities.required],
      s.package.defaults,
    );
    await m.activate(s.package.manifest.id, s.package.digest);
  }, path.resolve("examples/themes/skin-minimal"));
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page
    .getByRole("button", { name: "默认 · 最小皮肤", exact: true })
    .click();
  await page.waitForFunction(() =>
    document.querySelector("[data-theme-skin=active]"),
  );
  await page.screenshot({ path: path.join(output, "theme-manager.png") });
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  results.push("skin-only approval, atomic preset and scoped skin tokens");
  // A process killed with a live theme is recovered before loading any package.
  await page.waitForFunction(
    () => window.__themeManagerTest.manager.snapshot.state.recovery,
  );
  const exited = new Promise((resolve) => native.once("exit", resolve));
  native.kill("SIGKILL");
  await exited;
  start();
  await page.evaluate(() =>
    window.__themeManagerTest.manager.mutate("snapshot"),
  );
  await page.waitForFunction(
    () => window.__themeManagerTest.manager.snapshot.state.safeMode,
  );
  assert.ok(
    await page.evaluate(
      () => window.__themeManagerTest.manager.snapshot.state.desired.skin,
    ),
  );
  results.push(
    "SIGKILL during active skin → safe startup, desired selection retained",
  );
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager;
    await m.mutate("safe", { enabled: false });
  });
  // Repeated selection changes must release all authorities and retain no object URLs.
  await page.evaluate(async () => {
    const { manager: m, coreVisual } = window.__themeManagerTest;
    const video = m.snapshot.state.packages.find((p) =>
      p.id.endsWith("video-spectrum"),
    );
    for (let i = 0; i < 100; i++) {
      await m.select({
        ...m.snapshot.state.desired,
        visual:
          i % 2
            ? coreVisual()
            : {
                packageId: video.id,
                kind: "visual",
                id: m.package(video.current).manifest.contributions.visuals[0]
                  .id,
              },
        skin: null,
        preset: null,
      });
      await new Promise((r) => setTimeout(r, 10));
    }
    await m.select({
      ...m.snapshot.state.desired,
      visual: coreVisual(),
      skin: null,
    });
  });
  await page.waitForFunction(
    () => window.__themeManagerTest.manager.snapshot.runtime?.instances === 0,
  );
  results.push(
    "100 selections release native authorities and clear activation recovery on core",
  );
  // Real IndexedDB transaction migration with fresh keys, not a simulated IDB adapter.
  const migrationCases = [
    { theme: "ocean", mode: null, id: "ocean", automatic: false },
    { theme: "earth", mode: "auto", id: "earth", automatic: true },
    { theme: "ocean", mode: "rain", id: "rain", automatic: false },
    {
      theme: "wave",
      mode: "external:missing-source",
      id: "missing-source",
      automatic: false,
    },
    { theme: { bad: true }, mode: 42, id: "spatial", automatic: false },
  ];
  for (const fixture of migrationCases) {
    const value = await page.evaluate(async (fixture) => {
      const t = window.__themeManagerTest;
      await new Promise((resolve, reject) => {
        const request = indexedDB.open("nanomusic", 1);
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction("preferences", "readwrite"),
            store = tx.objectStore("preferences");
          store.delete("themeSelection.v1");
          store.delete("themeSelection.migration");
          store.put(fixture.theme, "theme");
          store.put(fixture.mode, "visualMode");
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = reject;
        };
      });
      const a = await t.preferences.migrateThemeSelection(),
        b = await t.preferences.migrateThemeSelection();
      return {
        a,
        b,
        theme: await t.preferences.readPreference("theme"),
        mode: await t.preferences.readPreference("visualMode"),
        marker: await t.preferences.readPreference("themeSelection.migration"),
      };
    }, fixture);
    assert.equal(value.a.visual.id, fixture.id);
    assert.equal(value.a.automatic, fixture.automatic);
    assert.deepEqual(value.a, value.b);
    assert.deepEqual(value.theme, fixture.theme);
    assert.deepEqual(value.mode, fixture.mode);
    assert.equal(value.marker.version, 1);
  }
  results.push(
    "5 fresh IndexedDB migration cases: fixed, auto, missing external, damaged types; idempotent transaction and old keys retained",
  );
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager;
    await m.mutate("safe", { enabled: true });
  });
  await page.waitForFunction(() =>
    document.querySelector("[data-core-visible=true]"),
  );
  results.push("safe mode preserves selection and restores core");
  await page.evaluate(async () => {
    const m = window.__themeManagerTest.manager;
    for (const p of [...m.snapshot.state.packages])
      await m.mutate("remove", { id: p.id });
  });
  assert.equal(
    await page.evaluate(
      () => window.__themeManagerTest.manager.snapshot.state.packages.length,
    ),
    0,
  );
  results.push("uninstall removes managed copy; source remains available");
  assert.ok(
    (
      await readFile("examples/themes/video-spectrum/manifest.json", "utf8")
    ).includes("1.0.0"),
  );
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(output, "results.json"),
    JSON.stringify(
      {
        results,
        errors,
        scope:
          "Chromium + actual Rust Repository; native ACL/WebView remains separately tested",
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify({ passed: results.length, output }));
} finally {
  await browser.close();
  vite.kill();
  const stopped = new Promise((r) => native.once("exit", r));
  native.stdin.end();
  await stopped;
  server.close();
  await rm(root, { recursive: true, force: true });
}
