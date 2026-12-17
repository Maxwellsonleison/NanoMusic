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
  // Ten consecutive preview loads exceed the authority's eight live instance limit.
  // Normal navigation dispatches pagehide; force-closing a context may bypass
  // lifecycle events and remains protected by the existing limit/TTL.
  for (let i = 0; i < 10; i++) {
    const page = await browser.newPage();
    page.on("pageerror", (e) => summary.pageErrors.push(e.message));
    await page.goto(url);
    await page.locator("[data-plugin-effect]").waitFor();
    await page.locator("[data-plugin-lyrics]").waitFor();
    await page.evaluate(
      () =>
        (window.__backdrop = document.querySelector("[data-preview-original]")),
    );
    if (i === 0) {
      assert.equal(await page.evaluate(() => "__themePreview" in window), false);
      for (const op of ["asset", "read", "releaseAsset", "settings"]) {
        const denial = await page.evaluate(async (op) => {
          const response = await fetch(location.pathname + "rpc", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ op }),
          });
          return [response.status, (await response.json()).error?.message];
        }, op);
        assert.deepEqual(denial, [400, "Operation denied"]);
      }
      summary.results.push({ name: "preview-denies-session-and-asset-access" });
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
    let status;
    for (let attempt = 0; attempt < 100; attempt++) {
      status = await fetch(url + "status").then((r) => r.json());
      if (status.instances === 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(status.instances, 0, JSON.stringify(status));
    assert.equal(status.revocations, i + 1);
    await page.close();
    summary.results.push({
      name: "normal-navigation-revokes-session",
      iteration: i + 1,
      nativeRevocations: i + 1,
      instances: 0,
    });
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
