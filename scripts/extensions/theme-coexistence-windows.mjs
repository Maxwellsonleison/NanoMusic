// Real WebView2 window and player controls, isolated app profile and owned media.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { build, preview } from "vite";
import { hostFixtureBuild } from "./host-fixture-build.mjs";
import { evaluateNativeCoexistence } from "./native-coexistence-evaluate.mjs";
import { buildHost, launch, newOutput, receipt } from "./native-host-launch.mjs";
import { verifyDesktop } from "./native-host-evidence.mjs";

if (process.platform !== "win32") throw Error("Windows WebView2 required");
const exec = promisify(execFile);
const output = await newOutput();
const fixtureRoot = path.join(output, "fixtures");
const ffmpeg = process.argv.indexOf("--ffmpeg");
await exec("python", ["-X", "utf8", "scripts/extensions/generate-native-coexistence-fixtures.py",
  "--out", fixtureRoot, ...(ffmpeg < 0 ? [] : ["--ffmpeg", process.argv[ffmpeg + 1]])]);
const policy = JSON.parse(await readFile("scripts/extensions/acceptance-policy.v1.json", "utf8"));
const identifier = "com.nanomusic.p4matrix.w" + Date.now();
const entry = "scripts/extensions/coexistence-native.html";
const outDir = path.join(output, "frontend");
await build({
  plugins: [hostFixtureBuild()],
  resolve: { alias: { "@tauri-apps/api/core": path.resolve("src/dev/nativeObservedCore.ts") } },
  define: {
    __NATIVE_COEXISTENCE_CONFIG__: JSON.stringify({ identifier, fixtureRoot, windows: true }),
    __NANOMUSIC_SCENE_DIAGNOSTICS__: "false",
    __NATIVE_FRAME_OWNER_DIAGNOSTICS__: "false",
    __NATIVE_BOUNDARY_RECEIPTS__: "false",
  },
  build: { outDir, emptyOutDir: true, rollupOptions: { input: path.resolve(entry) } },
});
const exe = await buildHost(output, {
  identifier, productName: "NanoMusic Windows Matrix", build: { devUrl: "http://127.0.0.1:1472/" },
  app: {
    windows: [{ label: "main", url: entry, title: "NanoMusic Windows Matrix", width: 1280, height: 820 }],
    security: {
      assetProtocol: { enable: true, scope: [
        "$APPCACHE/wallpaper-scenes/**",
        path.join(fixtureRoot, "media", "Coex Audio.wav"),
        path.join(fixtureRoot, "media", "Coex Movie.mp4"),
        path.join(fixtureRoot, "visuals", "video", "loop.mp4"),
      ] },
      capabilities: ["default", { identifier: "matrix-window", windows: ["main"],
        permissions: ["show", "set-focus", "set-always-on-top"].map(name => "core:window:allow-" + name) }],
    },
  },
});
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 1472, strictPort: true } });
const read = name => receipt(output, "native-coexistence", name);
const samples = [];
let child, last;
try {
  child = launch(exe, output);
  const deadline = Date.now() + 600000;
  let completed = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode) throw Error("Unexpected desktop exit");
    const result = await read("result");
    if (result) {
      assert.ok(!result.error, result.error);
      const engine = verifyDesktop(result.runtime, identifier, "win32");
      assert.deepEqual(result.sceneDiagnosticHooks, { enabled: false, published: [], afterUnmount: [] });
      const evaluation = evaluateNativeCoexistence(result, samples, policy, "host-layers", "win32");
      await writeFile(path.join(output, "evaluation.json"), JSON.stringify({ engine, ...evaluation }, null, 2));
      assert.equal(evaluation.functional, "passed within owned native fixture matrix", evaluation.missing.join(", "));
      assert.equal(evaluation.resourceCycles, "passed");
      assert.equal(evaluation.hostRss.status, "passed");
      console.log(JSON.stringify({ engine, cases: result.cases.length, groups: result.results.length,
        faults: result.injectedEffectContextFailures, switches: result.resourceSelections.length, hostRSS: evaluation.hostRss.status }));
      completed = true;
      break;
    }
    const phase = await read("phase");
    if (phase && last !== phase.name) console.log(last = phase.name);
    if (phase && /^resource-(warmup|round-\d+)$/.test(last) && samples.at(-1)?.phase !== last) {
      const { stdout } = await exec("powershell.exe", ["-NoProfile", "-Command", "(Get-Process -Id " + child.pid + ").WorkingSet64"]);
      const after = await read("phase");
      if (after?.name === last && phase.at === after.at && child.exitCode === null)
        samples.push({ pid: child.pid, phase: last, at: Date.now(), phaseAt: phase.at, phaseAfterAt: after.at,
          phaseStable: true, rssKiB: Number(stdout.trim()) / 1024 });
    }
    await delay(80);
  }
  if (!completed) throw Error("Timed out at " + last);
} finally {
  if (child?.pid && child.exitCode === null) child.kill();
  await server.close();
  await writeFile(path.join(output, "host-samples.json"), JSON.stringify(samples, null, 2));
}
