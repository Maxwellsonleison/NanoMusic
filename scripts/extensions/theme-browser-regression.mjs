// Explicit development preview tests. Requires the built Rust tool and an external Playwright runtime.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
const option = (name) => process.argv[process.argv.indexOf(name) + 1];
const output = option("--output");
if (!process.argv.includes("--output") || !path.isAbsolute(output))
  throw Error("--output needs an absolute directory");
const { chromium } = await import(
  process.argv.includes("--playwright")
    ? pathToFileURL(option("--playwright")).href
    : "playwright"
);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
const results = [];
async function scenario(name, pkg, deny, verify, index) {
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      "scripts/extensions/theme-tool.mjs",
      "preview",
      `examples/themes/${pkg}`,
      `--port=${1440 + index}`,
      `--deny=${deny}`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let logs = "";
  child.stdout.on("data", (data) => (logs += data));
  child.stderr.on("data", (data) => (logs += data));
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    let url;
    const start = Date.now();
    while (!(url = logs.match(/http:\/\/127\.0\.0\.1:\d+\/[^\s]+\//)?.[0])) {
      if (Date.now() - start > 15000) throw Error(logs);
      await new Promise((r) => setTimeout(r, 50));
    }
    await page.addInitScript(() => {
      const pending = new Set();
      const request = requestAnimationFrame,
        cancel = cancelAnimationFrame;
      window.requestAnimationFrame = (fn) => {
        const id = request((time) => {
          pending.delete(id);
          fn(time);
        });
        pending.add(id);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        pending.delete(id);
        cancel(id);
      };
      window.__pendingThemeFrames = () => pending.size;
    });
    await page.goto(url);
    await page.waitForSelector("[data-declarative-theme]");
    await page.waitForFunction(
      () => window.__themePreview.session.statistics.pending === 0,
    );
    await page.waitForTimeout(250);
    const info = await verify(page, url);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: path.join(output, name + ".png") });
    await page.evaluate(() => window.__themePreview.session.dispose());
    await page.waitForTimeout(80);
    const stats = await page.evaluate(
      () => window.__themePreview.session.statistics,
    );
    assert.equal(stats.objectUrls, 0);
    assert.equal(stats.assetBytes, 0);
    assert.equal(stats.disposed, true);
    results.push({ name, passed: true, ...info, disposed: stats });
  } finally {
    await page.close();
    child.kill();
  }
}
try {
  await scenario(
    "skin-minimal",
    "skin-minimal",
    "",
    async (page) => {
      const colors = await page
        .locator("[data-declarative-theme]")
        .evaluate((el) => ({
          base: getComputedStyle(el).backgroundColor,
          accent: getComputedStyle(el).getPropertyValue(
            "--theme-accent-primary",
          ),
          fontScale:
            getComputedStyle(el).getPropertyValue("--theme-font-scale"),
        }));
      assert.equal(colors.base, "rgb(16, 16, 24)");
      assert.equal(colors.accent, "#B9A0FF");
      await page.locator("input[type=color]").fill("#101018");
      await page.waitForFunction(() =>
        document
          .querySelector("[role=status]")
          .textContent.includes("contrast"),
      );
      assert.equal(
        await page.evaluate(
          () => window.__themePreview.session.settings.accent,
        ),
        "#B9A0FF",
      );
      return { colors, contrastRejected: true };
    },
    0,
  );
  await scenario(
    "video-spectrum",
    "video-spectrum",
    "",
    async (page, url) => {
      await page.waitForFunction(
        () => document.querySelector("video")?.readyState >= 2,
      );
      const before = await page
        .locator("video")
        .evaluate((v) => ({
          muted: v.muted,
          volume: v.volume,
          playing: !v.paused,
          time: v.currentTime,
        }));
      assert.equal(before.muted, true);
      assert.equal(before.volume, 0);
      assert.equal(before.playing, true);
      await page.getByRole("button", { name: "暂停", exact: true }).click();
      await page.waitForFunction(() => document.querySelector("video")?.paused);
      const time = await page.locator("video").evaluate((v) => v.currentTime);
      await page.waitForTimeout(150);
      assert.equal(
        await page.locator("video").evaluate((v) => v.currentTime),
        time,
      );
      await page.getByRole("button", { name: "挂起", exact: true }).click();
      await page.waitForTimeout(100);
      assert.equal(await page.locator("video").count(), 0);
      assert.equal(await page.evaluate(() => window.__pendingThemeFrames()), 0);
      await page.getByRole("button", { name: "恢复", exact: true }).click();
      await page.getByText("减少动态效果", { exact: true }).check();
      await page.waitForFunction(() =>
        document.querySelector("[data-fallback]"),
      );
      assert.equal(await page.locator("video").count(), 0);
      await page.waitForSelector("[data-declarative-theme] img");
      assert.equal(
        await page.locator("[data-declarative-theme] img").count(),
        1,
      );
      await page.getByText("减少动态效果", { exact: true }).uncheck();
      await page.waitForSelector("video");
      await page
        .locator("video")
        .evaluate((v) => v.dispatchEvent(new Event("error")));
      await page.waitForSelector('[data-fallback="RUNTIME_FAILED"]');
      assert.equal(await page.locator("video").count(), 0);
      const denied = await page.evaluate(async (base) => {
        const response = await fetch(base + "rpc", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ op: "invoke", cmd: "list_library" }),
        });
        return response.status;
      }, url);
      assert.equal(denied, 400);
      return {
        video: before,
        pauseStable: true,
        suspendStoppedFrames: true,
        reducedPoster: true,
        decodeFailurePoster: true,
        arbitraryOperationDenied: denied,
      };
    },
    1,
  );
  await scenario(
    "integrated-lyrics",
    "integrated-lyrics",
    "",
    async (page) => {
      assert.equal(
        await page.locator("[data-node=lyrics-template]").count(),
        1,
      );
      assert.equal(await page.locator("[data-host-lyrics]").count(), 0);
      assert.equal(await page.locator("[data-current=true]").count(), 1);
      await page.locator("input[type=range]").fill("48");
      await page.waitForFunction(
        () => window.__themePreview.session.settings["text-size"] === 48,
      );
      const select = page.locator("select").first();
      for (let i = 0; i < 100; i++) {
        await select.selectOption(i % 2 ? "lyrics" : "");
        await page.waitForFunction(
          () => window.__themePreview.session.statistics.pending === 0,
        );
      }
      await page.waitForTimeout(100);
      const stats = await page.evaluate(
        () => window.__themePreview.session.statistics,
      );
      assert.equal(stats.objectUrls, 1);
      assert.equal(stats.pending, 0);
      return { switches: 100, statistics: stats, integratedOwner: true };
    },
    2,
  );
  await scenario(
    "permissions-denied",
    "video-spectrum",
    "media.current,audio.analysis,lyrics.current",
    async (page) => {
      assert.equal(await page.locator("video").count(), 0);
      assert.equal(await page.locator("[data-host-lyrics]").count(), 1);
      const frame = await page.evaluate(() =>
        window.__themePreview.session.readFrame(),
      );
      assert.equal(frame.media, null);
      assert.equal(frame.lyrics, null);
      assert.deepEqual(frame.audio.bands, Array(64).fill(0));
      return { deniedMedia: true, hostLyrics: true, audioZero: true };
    },
    3,
  );
  await writeFile(
    path.join(output, "browser-regression.json"),
    JSON.stringify({ browser: browser.version(), results }, null, 2),
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
