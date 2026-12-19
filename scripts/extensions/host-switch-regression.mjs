// Run the isolated host harness with actual Chromium media and canvas APIs.
// Window commands are simulated. This does not award native performance gates.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { productionFixture } from "./theme-production-build.mjs";
import { evaluateAcceptance } from "./theme-acceptance-evaluate.mjs";

const option = process.argv.indexOf("--playwright");
const { chromium } = await import(option < 0 ? "playwright" : pathToFileURL(path.resolve(process.argv[option + 1])).href);
const policy = JSON.parse(await readFile("scripts/extensions/acceptance-policy.v1.json", "utf8"));
const temp = await mkdtemp(path.join(os.tmpdir(), "nano-host-switch-"));
let browser, server;
try {
  server = await productionFixture(temp, temp);
  browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const { width, height } = policy.viewport;
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", e => { errors.push(e.message); console.error(e.message); });
  await page.exposeFunction("__resizeHost", (width, height) => page.setViewportSize({ width, height }));
  await page.addInitScript(() => {
    let fullscreen = false;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      async invoke(command, args) {
        if (command === "write_acceptance_artifact") {
          if (args.fileName === "native-acceptance.json")
            window.__hostReport = JSON.parse(new TextDecoder().decode(Uint8Array.from(args.contents)));
          return;
        }
        switch (command) {
          case "plugin:app|identifier": return "simulated-browser";
          case "plugin:window|set_size": return window.__resizeHost(args.value.size.width, args.value.size.height);
          case "plugin:window|set_fullscreen": fullscreen = args.value; return;
          case "plugin:window|is_fullscreen": return fullscreen;
          case "plugin:window|show":
          case "plugin:window|hide":
          case "plugin:window|set_focus": return;
          default: throw Error("Unexpected host IPC: " + command);
        }
      },
    };
  });
  await page.goto("http://127.0.0.1:1472/scripts/extensions/theme-acceptance.html");
  // Observe completion from Node. A page-side RAF/timer poll would appear in
  // the counts being measured by the fixture.
  const deadline = Date.now() + 240000;
  let report;
  while (!report && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    report = await page.evaluate(() => window.__hostReport);
    assert.deepEqual(errors, []);
  }
  assert.ok(report, "Host switch run timed out");
  const { functional, managedResources } = evaluateAcceptance(report, policy);
  assert.deepEqual(errors, []);
  assert.equal(functional, "passed", report.failure ?? report.cleanupFailure);
  assert.equal(managedResources, "passed", JSON.stringify(report.resources));
  for (const key of ["objectUrls", "canvases", "iframes", "videosWithSource", "detachedPlayingVideos", "timers", "raf"])
    assert.equal(report.final[key], 0, "Final host resource: " + key);
  console.log(JSON.stringify({ platform: "Chromium", simulatedWindow: true, functional, managedResources,
    rounds: report.resources.filter(s => s.released).map(s => s.released) }));
} finally {
  await browser?.close();
  await server?.close();
  await rm(temp, { recursive: true, force: true });
}
