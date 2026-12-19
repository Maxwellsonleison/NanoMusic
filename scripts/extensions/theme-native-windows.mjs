// Exercise the same production renderer as the WKWebView acceptance runner.
// The Tauri host is an isolated debug build, with playback tools disabled.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { buildHost, launch, newOutput, receipt } from "./native-host-launch.mjs";
import { verifyDesktop, verifyProductionSoak } from "./native-host-evidence.mjs";
import { productionHostEvidence } from "./production-host-evidence.mjs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { productionFixture } from "./theme-production-build.mjs";
import { evaluateAcceptance } from "./theme-acceptance-evaluate.mjs";
import { evaluateFollowup } from "./theme-followup-evaluate.mjs";

if (process.platform !== "win32") throw Error("Windows WebView2 required");
const output = await newOutput();
const soak = process.argv.includes("--soak");
const read = async file => JSON.parse(await readFile(file, "utf8"));
const save = (name, value) => writeFile(path.join(output, name), JSON.stringify(value, null, 2));
const artifact = name => receipt(output, "theme-p4", name);
const policy = await read("scripts/extensions/acceptance-policy.v1.json");
await save("policy-before-run.json", policy);
await save("controls-before-run.json", await read("scripts/extensions/acceptance-controls.v1.json"));
if (soak) {
  await save("followup-before-run.json", await read("scripts/extensions/acceptance-soak.v1.json"));
  await save("production-plan-before-run.json", await read("scripts/extensions/acceptance-production.v1.json"));
}
const config = {
  identifier: "com.nanomusic.hosttest.w" + Date.now(),
  productName: "NanoMusic WebView2 Acceptance",
  build: { devUrl: "http://127.0.0.1:1472/" },
  app: {
    windows: [{ label: "main", title: "NanoMusic WebView2 Acceptance",
      url: "scripts/extensions/theme-acceptance.html", width: policy.viewport.width,
      height: policy.viewport.height, decorations: false }],
    security: { capabilities: ["default", {
      identifier: "host-test-window", windows: ["main"],
      permissions: ["set-size", "set-focus", "show", "set-fullscreen"]
        .map(name => "core:window:allow-" + name),
    }] },
  },
};
process.env.VITE_HOST_WEBVIEW2 = "1";
process.env.VITE_THEME_P4_PRODUCTION = "1";
process.env.VITE_THEME_P4_FOLLOWUP = soak ? "soak" : "";
const exe = await buildHost(output, config);
const server = await productionFixture(output, output);
const duration = (soak ? 42 : 8) * 60000;
const observations = path.join(output, "webview-processes.json");
let child, monitorExit, report;
try {
  child = launch(exe, output);
  await once(child, "spawn");
  const monitor = spawn(process.execPath, [
    "scripts/extensions/webview2-process-monitor.mjs", String(child.pid), exe,
    path.join(output, "webview-data"), observations, String(duration),
  ], { windowsHide: true, stdio: "inherit" });
  monitorExit = once(monitor, "exit");
  const started = Date.now();
  let last;
  while (Date.now() - started < duration) {
    if (child.exitCode !== null || child.signalCode) throw Error("Desktop exited before receipt");
    if (monitor.exitCode !== null || monitor.signalCode) throw Error("WebView2 process monitor stopped early");
    report = await artifact("native-acceptance");
    if (report) break;
    const stage = (await artifact("phase"))?.name ?? "startup";
    if (stage !== last) console.log(new Date().toISOString(), stage);
    if (stage === "startup" && Date.now() - started > 60000 && !await artifact("production-runtime"))
      throw Error("Missing production runtime receipt");
    last = stage;
    await delay(500);
  }
  if (!report) throw Error("WebView2 acceptance timeout");
} finally {
  // The monitor finalizes on loss of this exact PID and process creation time.
  if (child?.pid && child.exitCode === null) child.kill();
  await server.close();
  await monitorExit;
}

const monitor = await read(observations);
const samples = monitor.samples.map(({ at, processes }) => ({
  at, host: processes.find(process => process.kind === "host"),
}));
const evaluation = evaluateAcceptance(report, policy, samples);
const runtime = await artifact("production-runtime");
evaluation.engine = verifyDesktop(runtime, config.identifier, process.platform);
evaluation.productionHost = productionHostEvidence(report, runtime, soak);
const followup = soak ? evaluateFollowup(report.followup, policy, samples) : null;
await save("native-evaluation.json", evaluation);
if (soak) await save("followup-evaluation.json", followup);
console.log(JSON.stringify({ functional: evaluation.functional, resources: evaluation.managedResources,
  performance: evaluation.renderComparison, hostRSS: evaluation.hostRssTrend.status,
  productionHost: evaluation.productionHost, longRun: followup?.longRun?.status,
  longRunHostRSS: followup?.longRun?.hostRssTrend?.status,
  rendererSamples: monitor.rendererSamples }));
assert.equal(report.complete, true, report.failure);
assert.equal(report.cleanupFailure, undefined);
assert.equal((await monitorExit)[0], 0, JSON.stringify(monitor.errors));
assert.equal(evaluation.productionHost.status, "passed");
assert.equal(evaluation.functional, "passed");
assert.equal(evaluation.managedResources, "passed");
if (soak) verifyProductionSoak(followup?.longRun);
assert.equal(evaluation.renderComparison, "passed", JSON.stringify(evaluation.comparisons));
assert.equal(evaluation.hostRssTrend.status, "passed", JSON.stringify(evaluation.hostRssTrend));
