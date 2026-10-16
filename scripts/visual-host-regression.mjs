// Real-browser comparison against the frozen P0 renderer. Tooling only.
// Usage: node scripts/visual-host-regression.mjs --output /absolute/directory
// Optional: --playwright /absolute/playwright/index.mjs --sharp /absolute/sharp/dist/index.mjs
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";

const option = name => process.argv[process.argv.indexOf(name) + 1];
const output = process.argv.includes("--output") ? option("--output") : undefined;
if (!output || !path.isAbsolute(output)) throw Error("--output must be an absolute directory");
const load = async (flag, name) => import(process.argv.includes(flag) ? pathToFileURL(option(flag)).href : name);
const { chromium } = await load("--playwright", "playwright");
const { default: sharp } = await load("--sharp", "sharp");
await mkdir(output, { recursive: true });
const server = await createServer({ server: { host: "127.0.0.1", port: 1433, strictPort: true, hmr: false, watch: null } });
await server.listen();
const browser = await chromium.launch({ headless: true });
const results = [];
const external = kind => ({ id: `fixture-${kind}`, kind, libraryRoot: "/fixtures", projectDirectory: `/fixtures/${kind}`, entryPath: "/src/assets/rainwindow.mp4", title: `Fixture ${kind}`, supportsAudio: kind !== "video", webUrl: "/tests/extensions/fixtures/visual-web.html" });
const cases = [
  ...["spatial", "ocean", "wave", "particles", "spectrum", "tunnel", "earth", "rain"].map(theme => ({ name: theme, theme, update: {} })),
  { name: "empty-lyrics", theme: "spatial", update: { text: "", lyrics: [], lyricIndex: -1 } },
  { name: "lyric-advance", theme: "spatial", update: { text: "跟随旋律", lyricIndex: 1 } },
  { name: "track-replace", theme: "earth", update: { text: "新歌曲", lyrics: [{ time: 0, text: "新歌曲" }], lyricIndex: 0 } },
  { name: "nonmac-reduce", theme: "earth", update: { reduceMotion: true } },
  { name: "mac-reduce", theme: "earth", update: { isMac: true, macReducedMotion: true } },
  { name: "resize-remount", theme: "particles", update: { viewportVersion: 1 }, viewport: { width: 960, height: 640 } },
  { name: "paused-resume", theme: "ocean", update: { playing: true } },
  { name: "external-video", theme: "wave", update: { external: external("video") } },
  { name: "external-web", theme: "wave", update: { external: external("web") } },
  { name: "external-scene-preview", theme: "wave", update: { external: external("scene") } },
  { name: "external-reduce", theme: "wave", update: { external: external("web"), reduceMotion: true } },
];

async function preparePage(mode, item) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    let time = 0, seed = 123456, nextId = 0;
    const frames = new Map();
    Math.random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    Object.defineProperty(performance, "now", { value: () => time });
    Date.now = () => 1792022400000 + time;
    window.requestAnimationFrame = callback => { frames.set(++nextId, callback); return nextId; };
    window.cancelAnimationFrame = id => frames.delete(id);
    window.__advanceVisual = count => {
      for (let i = 0; i < count; i++) {
        time += 1000 / 60;
        const pending = [...frames.values()]; frames.clear();
        pending.forEach(callback => callback(time));
      }
    };
    window.__pendingVisualFrames = () => frames.size;
    window.__TAURI_INTERNALS__ = {
      convertFileSrc: value => value,
      invoke: async (command, args) => {
        if (command === "open_web_visual_session") return {token:"fixture-token",url:"/tests/extensions/fixtures/visual-web.html"};
        if (command === "close_web_visual_session" || command === "renew_web_visual_session") return;
        if (command === "prepare_scene_wallpaper" && window.__deferScenePreparation) return new Promise(resolve => {
          (window.__pendingScenePreparations ??= []).push({ directory: args.wallpaperDirectory, resolve });
        });
        if (command === "prepare_scene_wallpaper") return {
          cacheKey: "fixture-preview", rootDir: "/fixtures", previewPath: "/src/assets/effect-previews/rain.jpg", manifestPath: "/fixtures/manifest.json",
          compatibility: { level: "preview-only", supportedFeatures: [], unsupportedFeatures: [], warnings: [] }, manifest: { manifestVersion: 1, decoderSchemaVersion: 1, conversionProfile: "fixture", assets: [], dependencies: { materials: [], nodes: [] } },
        };
        throw Error(`Unexpected native command in visual fixture: ${command}`);
      },
    };
  });
  await page.goto(`http://127.0.0.1:1433/scripts/visual-host-regression.html?mode=${mode}&theme=${item.theme}`);
  await page.waitForFunction(() => window.__visualRegression);
  await page.evaluate(() => document.fonts.ready);
  // Includes the asynchronous bundled Earth point data; no simulated clock yet.
  await page.waitForTimeout(350);
  await page.evaluate(update => window.__visualRegression.update(update), item.update);
  if (item.viewport) await page.setViewportSize(item.viewport);
  await page.waitForTimeout(150);
  await page.evaluate(async () => {
    await Promise.all([...document.images].map(image => image.decode().catch(() => {})));
    for (const video of document.querySelectorAll("video")) {
      if (video.readyState < 2) await new Promise(resolve => { video.addEventListener("loadeddata", resolve, { once: true }); setTimeout(resolve, 1500); });
      video.pause(); video.currentTime = 0;
    }
    window.__advanceVisual(90);
    for (const animation of document.getAnimations()) { animation.pause(); animation.currentTime = 2000; }
  });
  const screenshot = await page.screenshot({ path: path.join(output, `${item.name}-${mode}.png`) });
  const state = await page.evaluate(() => ({
    canvasCount: document.querySelectorAll(".visual-layer canvas").length,
    scheduledFrames: window.__pendingVisualFrames(),
    standaloneLyrics: document.querySelectorAll(".lyric-gather").length,
    externalLyrics: document.querySelector(".external-visual-lyric")?.textContent ?? null,
    iframeSandbox: document.querySelector("iframe")?.getAttribute("sandbox") ?? null,
    videos: [...document.querySelectorAll("video")].map(video => ({ muted: video.muted, loop: video.loop, volume: video.volume })),
  }));
  assert.deepEqual(errors, [], `${item.name} ${mode}: page exceptions`);
  if (item.name === "wave") {
    await page.evaluate(() => {
      for (let i = 0; i < 100; i++) {
        window.__visualRegression.update({ theme: ["wave", "ocean", "particles"][i % 3] });
        window.__advanceVisual(1);
        if (window.__pendingVisualFrames() !== 1) throw Error("Duplicate visual loop after switch");
      }
    });
  }
  if (item.name === "external-scene-preview") {
    for (const id of ["slow-a", "fast-b"]) {
      await page.evaluate(resource => {
        window.__deferScenePreparation = true;
        window.__visualRegression.update({ external: resource });
      }, { ...external("scene"), id, projectDirectory: `/fixtures/${id}` });
    }
    await page.waitForFunction(() => window.__pendingScenePreparations?.length === 2);
    for (const [index, poster] of [[1, "rain"], [0, "ocean"]]) {
      await page.evaluate(({ index, poster }) => window.__pendingScenePreparations[index].resolve({
        cacheKey: `prepared-${index}`, rootDir: "/fixtures", previewPath: `/src/assets/effect-previews/${poster}.jpg`, manifestPath: "/fixtures/manifest.json",
        compatibility: { level: "preview-only", supportedFeatures: [], unsupportedFeatures: [], warnings: [] }, manifest: { manifestVersion: 1, decoderSchemaVersion: 1, conversionProfile: "fixture", assets: [], dependencies: { materials: [], nodes: [] } },
      }), { index, poster });
      await page.waitForTimeout(30);
    }
    assert.ok((await page.locator(".external-visual-media").getAttribute("src")).endsWith("rain.jpg"), "Late scene result must not replace the current resource");
  }
  await page.evaluate(() => window.__visualRegression.unmount());
  assert.equal(await page.evaluate(() => window.__pendingVisualFrames()), 0, `${item.name} ${mode}: scheduler must stop on disposal`);
  await page.close();
  return { screenshot, state };
}

try {
  for (const item of cases) {
    const before = await preparePage("legacy", item);
    const after = await preparePage("host", item);
    assert.deepEqual(after.state, before.state, `${item.name}: ownership/media DOM changed`);
    const a = await sharp(before.screenshot).ensureAlpha().raw().toBuffer();
    const b = await sharp(after.screenshot).ensureAlpha().raw().toBuffer();
    assert.equal(a.length, b.length);
    let changed = 0, absoluteError = 0;
    for (let i = 0; i < a.length; i += 4) {
      let max = 0;
      for (let c = 0; c < 3; c++) { const delta = Math.abs(a[i+c] - b[i+c]); absoluteError += delta; max = Math.max(max, delta); }
      if (max > 2) changed++;
    }
    const ratio = changed / (a.length / 4), meanAbsoluteError = absoluteError / (a.length / 4 * 3);
    const result = { name: item.name, changedPixelRatio: ratio, meanAbsoluteError, state: after.state, pass: ratio <= .001 };
    results.push(result); console.log(JSON.stringify(result));
  }
  const thumbs = await Promise.all(["spatial", "ocean", "wave", "particles", "spectrum", "tunnel", "earth", "rain"].map(async (name, i) => ({ input: await sharp(path.join(output, `${name}-host.png`)).resize(320, 205).png().toBuffer(), left: (i % 4) * 320, top: Math.floor(i / 4) * 205 })));
  await sharp({ create: { width: 1280, height: 410, channels: 4, background: "#07070b" } }).composite(thumbs).png().toFile(path.join(output, "builtins-contact-sheet.png"));
  assert.ok(results.every(result => result.pass), "Visual comparison exceeded the frozen 0.1% changed-pixel threshold (channel delta > 2)");
} finally {
  await writeFile(path.join(output, "results.json"), JSON.stringify({ browser: browser.version(), note: "Chromium comparison, not native WKWebView/WebView2 acceptance", threshold: { changedPixelRatio: .001, channelDelta: 2 }, results }, null, 2) + "\n");
  await browser.close(); await server.close();
}
