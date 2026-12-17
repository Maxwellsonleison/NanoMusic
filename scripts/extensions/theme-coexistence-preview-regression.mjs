// Developer preview only; no installation or product-state mutation.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
const option = (n) => process.argv[process.argv.indexOf(n) + 1],
  output = option("--output");
if (!process.argv.includes("--output") || !path.isAbsolute(output))
  throw Error("NEW absolute --output required");
await mkdir(output);
const child = spawn(
  process.execPath,
  [
    "--experimental-strip-types",
    "scripts/extensions/theme-tool.mjs",
    "preview",
    "examples/themes/coexistence-minimal",
    "--port=1492",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let log = "",
  stderr = "";
child.stdout.on("data", (x) => (log += x));
child.stderr.on("data", (x) => (stderr += x));
const url = await new Promise((resolve, reject) => {
  const timer = setTimeout(
    () => reject(Error("preview startup timeout")),
    15000,
  );
  const read = (x) => {
    const match = log.match(
      /Theme developer preview \(no installation\): (http:\/\/127\.0\.0\.1:1492\/\S+)/,
    );
    if (match) {
      clearTimeout(timer);
      child.stdout.off("data", read);
      resolve(match[1]);
    }
  };
  child.stdout.on("data", read);
  child.on("exit", () => {
    clearTimeout(timer);
    reject(Error("preview exited before ready"));
  });
}).catch((error) => {
  child.kill("SIGTERM");
  throw error;
});
const { chromium } = await import(
  process.argv.includes("--playwright")
    ? pathToFileURL(option("--playwright")).href
    : "playwright"
).catch((error) => {
  child.kill("SIGTERM");
  throw error;
});
const browser = await chromium.launch({ headless: true }).catch((error) => {
  child.kill("SIGTERM");
  throw error;
});
const summary = {
  scope: "format2 developer preview, not complete App or native platform",
  results: [],
  pageErrors: [],
};
try {
  // Repeated navigation must work with no activation, RPC or cleanup traffic.
  for (let i = 0; i < 10; i++) {
    const page = await browser.newPage();
    page.on("pageerror", (e) => summary.pageErrors.push(e.message));
    const requests = [];
    page.on("request", req => {
      if (req.url().startsWith(url)) requests.push([req.method(), req.url().slice(url.length)]);
    });
    await page.goto(url);
    await page.locator("[data-plugin-effect]").waitFor();
    await page.locator("[data-plugin-lyrics]").waitFor();
    await page.evaluate(
      () =>
        (window.__backdrop = document.querySelector("[data-preview-original]")),
    );
    if (i === 0) {
      assert.equal(await page.evaluate(() => "__themePreview" in window), false);
      assert.deepEqual(requests, [["GET", ""], ["GET", "package"]]);
      for (const op of ["activate", "revoke", "asset", "read", "releaseAsset", "settings"]) {
        const response = await page.request.post(url + "rpc", {
          headers: { Origin: new URL(url).origin }, data: { op },
        });
        assert.equal(response.status(), 404);
      }
      assert.equal((await page.request.get(url + "status")).status(), 404);
      const response = await page.request.get(url + "package");
      const snapshot = await response.json();
      assert.deepEqual(Object.keys(snapshot).sort(), ["grants", "report"]);
      assert.deepEqual(Object.keys(snapshot.report).sort(), ["digest", "files"]);
      summary.results.push({ name: "preview-has-only-read-only-inventory" });
      await page.getByRole("checkbox", { name: "skin enabled" }).uncheck();
      assert.equal(await page.locator("[data-theme-control]").count(), 0);
      assert.equal(await page.locator("[data-plugin-effect]").count(), 1);
      await page.getByRole("checkbox", { name: "effect enabled" }).uncheck();
      assert.equal(await page.locator("[data-plugin-effect]").count(), 0);
      await page.getByRole("checkbox", { name: "lyrics enabled" }).uncheck();
      assert.equal(await page.locator("[data-plugin-lyrics]").count(), 0);
      assert.ok(
        await page.evaluate(
          () =>
            window.__backdrop.isConnected &&
            window.__backdrop ===
              document.querySelector("[data-preview-original]"),
        ),
      );
      summary.results.push({
        name: "independent-toggles-preserve-host-backdrop",
      });
    }
    await page.goto("about:blank");
    await page.close();
    assert.deepEqual(requests, [["GET", ""], ["GET", "package"]]);
    summary.results.push({ name: "navigation-without-session", iteration: i + 1 });
  }
  assert.deepEqual(summary.pageErrors, []);
  summary.status = "passed within developer preview scope";
} catch (error) {
  summary.status = "failed";
  summary.error = String(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  child.kill("SIGTERM");
  await new Promise((resolve) =>
    child.exitCode !== null ? resolve() : child.once("exit", resolve),
  );
  await writeFile(
    path.join(output, "summary.json"),
    JSON.stringify(summary, null, 2) + "\n",
  );
  await writeFile(path.join(output, "stderr.txt"), stderr);
}
console.log(JSON.stringify(summary));
