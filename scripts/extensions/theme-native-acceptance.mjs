// Actual WKWebView acceptance. Windows is explicitly reported as unavailable here;
// its WebView2 runner must be executed on Windows, never simulated as a pass.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdtemp, cp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createServer } from "vite";
import { macProcesses, verifyDesktop } from "./native-host-evidence.mjs";
import { newOutput } from "./native-host-launch.mjs";
import { productionHostEvidence } from "./production-host-evidence.mjs";
import { evaluateAcceptance } from "./theme-acceptance-evaluate.mjs";
import {
  evaluateFollowup,
  evaluateProcessObservations,
} from "./theme-followup-evaluate.mjs";
const withRecovery = process.argv.includes("--with-recovery");
const memoryControl = process.argv.includes("--memory-control");
const productionBaseline = process.argv.includes("--production-baseline");
const production = process.argv.includes("--production") || productionBaseline;
if (production) {
  if (
    (!process.argv.includes("--soak") && !productionBaseline) ||
    memoryControl
  )
    throw Error(
      "--production requires --soak and excludes timing-clear control",
    );
  process.env.VITE_THEME_P4_PRODUCTION = "1";
}
const soak = process.argv.includes("--soak");
if (withRecovery && (!soak || !production || productionBaseline))
  throw Error("--with-recovery requires the production soak");
const output = await newOutput();
const longOnly =
  process.argv.includes("--long-only") ||
  soak ||
  memoryControl ||
  productionBaseline;
const followup = process.argv.includes("--followup") || longOnly;
if (followup)
  process.env.VITE_THEME_P4_FOLLOWUP = productionBaseline
    ? "production-baseline"
    : memoryControl
      ? "memory-control"
      : soak
        ? "soak"
        : longOnly
          ? "long-only"
          : "1";
delete process.env.VITE_HOST_WEBVIEW2;
if (process.platform !== "darwin") {
  await writeFile(
    path.join(output, "native-unavailable.json"),
    JSON.stringify(
      {
        status: "pending",
        requestedPlatform: "macos WKWebView",
        actualPlatform: process.platform,
        reason:
          "WKWebView and native macOS recovery require a macOS desktop",
      },
      null,
      2,
    ),
  );
  process.exitCode = 2;
} else {
  // Read one boolean only; never persist the ioreg tree, usernames or session IDs.
  const { stdout: consoleState } = await promisify(execFile)(
    "/usr/sbin/ioreg",
    ["-n", "Root", "-d", "1"],
  );
  const consoleLocked = /"IOConsoleLocked"\s*=\s*Yes/.test(consoleState);
  await writeFile(
    path.join(output, "console-preflight.json"),
    JSON.stringify({ at: Date.now(), consoleLocked }, null, 2),
  );
  if (consoleLocked) {
    await writeFile(
      path.join(output, "native-unavailable.json"),
      JSON.stringify(
        {
          status: "pending",
          platform: "macos WKWebView",
          reason:
            "Console is locked; visible native acceptance requires the user to unlock. No app, server or sleep assertion started.",
        },
        null,
        2,
      ),
    );
    process.exit(2);
  }
  if (withRecovery) {
    // Run separately so the fixture tools cannot leak into the desktop app.
    const dir = path.join(output, "recovery");
    await promisify(execFile)(process.execPath, [
      "scripts/extensions/theme-native-recovery.mjs", "--output", dir,
    ], { maxBuffer: 8 * 1024 * 1024 });
    const recovery = JSON.parse(await readFile(path.join(dir, "recovery-evaluation.json"), "utf8"));
    assert.equal(recovery.status, "passed");
    assert.deepEqual(recovery.boots.map(b => b.engine), ["WKWebView", "WKWebView", "WKWebView"]);
  }
  const identifier = "com.nanomusic.hosttest.m" + Date.now();
  const temp = await mkdtemp(path.join(os.tmpdir(), "nanomusic-p4-native-"));
  const policy = JSON.parse(
    await readFile("scripts/extensions/acceptance-policy.v1.json", "utf8"),
  );
  await writeFile(
    path.join(output, "policy-before-run.json"),
    JSON.stringify(policy, null, 2),
  );
  await cp(
    "scripts/extensions/acceptance-controls.v1.json",
    path.join(output, "controls-before-run.json"),
  );
  if (followup)
    await cp(
      productionBaseline
        ? "scripts/extensions/acceptance-production-baseline.v1.json"
        : memoryControl
          ? "scripts/extensions/memory-control-plan.v1.json"
          : soak
            ? "scripts/extensions/acceptance-soak.v1.json"
            : "scripts/extensions/acceptance-followup.v1.json",
      path.join(output, "followup-before-run.json"),
    );
  if (production)
    await cp(
      productionBaseline
        ? "scripts/extensions/acceptance-production-baseline.v1.json"
        : "scripts/extensions/acceptance-production.v1.json",
      path.join(output, "production-plan-before-run.json"),
    );
  const existing = new Set((await macProcesses()).map((p) => p.pid));
  const server = production
    ? await (
        await import("./theme-production-build.mjs")
      ).productionFixture(temp, output)
    : await createServer({
        server: { host: "127.0.0.1", port: 1472, strictPort: true, hmr: false },
      });
  if (!production) await server.listen();
  const config = path.join(temp, "tauri.p4.conf.json");
  const mac = JSON.parse(await readFile("src-tauri/tauri.macos.conf.json", "utf8"));
  await writeFile(
    config,
    JSON.stringify({
      identifier,
      productName: "NanoMusic P4 Acceptance",
      app: {
        windows: [{ ...mac.app.windows[0],
          url: "scripts/extensions/theme-acceptance.html" }],
        security: {
          capabilities: [
            "default",
            "macos",
            "macos-settings-commands",
            {
              identifier: "p4-test-window-size",
              windows: ["main"],
              permissions: [
                "core:window:allow-set-size",
                "core:window:allow-show",
                "core:window:allow-set-focus",
                "core:window:allow-set-always-on-top",
              ],
            },
          ],
        },
      },
      build: {
        beforeDevCommand: "",
        devUrl: "http://127.0.0.1:1472/",
      },
    }),
  );
  const artifact = path.join(output, "theme-p4/native-acceptance.json"),
    phaseFile = path.join(output, "theme-p4/phase.json");
  const child = spawn(
    process.execPath,
    [
      "node_modules/@tauri-apps/cli/tauri.js",
      "dev",
      "--no-watch",
      "--no-dev-server",
      "--config",
      config,
      "--", "--locked", "--no-default-features",
    ],
    {
      detached: true,
      env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const awake = followup
    ? spawn(
        "/usr/bin/caffeinate",
        ["-d", "-i", "-u", "-t", "2400", "-w", String(child.pid)],
        { stdio: "ignore" },
      )
    : undefined;
  if (awake)
    await writeFile(
      path.join(output, "awake-plan.json"),
      JSON.stringify(
        {
          scope:
            "Temporary process-bound display/system idle prevention, no persistent settings",
          command: "caffeinate -d -i -u -t 2400 -w acceptance-launcher-pid",
          pid: awake.pid,
        },
        null,
        2,
      ),
    );
  let log = "",
    monitor,
    monitorLog = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (d) => (log = (log + d).slice(-131072)));
  const samples = [];
  let lastPhase = "",
    native;
  try {
    const deadline =
      Date.now() + (soak ? 2400000 : followup ? 1200000 : 300000);
    while (!native) {
      try {
        native = JSON.parse(await readFile(artifact, "utf8"));
        break;
      } catch {}
      let phase;
      try {
        phase = JSON.parse(await readFile(phaseFile, "utf8"));
        if (phase.name !== lastPhase) {
          console.log(`Native phase: ${phase.name}`);
          lastPhase = phase.name;
        }
      } catch {}
      const processes = await macProcesses(),
        descendants = new Set([child.pid]);
      for (let i = 0; i < 5; i++)
        for (const p of processes)
          if (descendants.has(p.ppid)) descendants.add(p.pid);
      const host = processes.find(
        (p) => descendants.has(p.pid) && path.basename(p.command) === "nanomusic",
      );
      if (followup && host && !monitor) {
        monitor = spawn(
          process.execPath,
          [
            "scripts/extensions/theme-process-monitor.mjs",
            "--host-pid",
            String(host.pid),
            "--output",
            path.join(output, "coalition-process-samples.json"),
            "--duration-ms",
            soak ? "2400000" : "1200000",
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        for (const stream of [monitor.stdout, monitor.stderr])
          stream.on(
            "data",
            (d) => (monitorLog = (monitorLog + d).slice(-16384)),
          );
      }
      samples.push({
        at: Date.now(),
        phase: phase?.name ?? "startup",
        host: host
          ? { pid: host.pid, birth: host.birth, rssKiB: host.rssKiB, cpuTime: host.cpuTime }
          : null,
        webContentCandidates: processes
          .filter(
            (p) => !existing.has(p.pid) && /WebKit\.WebContent/.test(p.command),
          )
          .map((p) => ({
            pid: p.pid,
            rssKiB: p.rssKiB,
            cpuTime: p.cpuTime,
            attributionVerified: false,
          })),
        gpuCandidates: processes
          .filter((p) => !existing.has(p.pid) && /WebKit\.GPU/.test(p.command))
          .map((p) => ({
            pid: p.pid,
            rssKiB: p.rssKiB,
            cpuTime: p.cpuTime,
            attributionVerified: false,
          })),
      });
      if (child.exitCode !== null || child.signalCode !== null)
        throw Error("Native launcher exited: " + log.slice(-2500));
      if (Date.now() > deadline)
        throw Error("Native acceptance timeout: " + log.slice(-2500));
      await new Promise((r) => setTimeout(r, 450));
    }
    await writeFile(
      path.join(output, "process-samples.json"),
      JSON.stringify(
        {
          scope:
            "host process verified by ancestry; new WebContent/GPU PIDs are candidates only, not attributed memory",
          samples,
        },
        null,
        2,
      ),
    );
    const evaluation = productionBaseline
      ? {
          functional:
            native.complete &&
            native.checks?.length >= 10 &&
            native.checks.every((c) => c.passed)
              ? "passed"
              : "failed",
          managedResources: "not run",
          renderComparison: "not run",
          hostRssTrend: { status: "not run" },
          scope:
            "Short core baseline, not a numerical performance acceptance run",
        }
      : evaluateAcceptance(native, policy, samples);
    if (production) {
      const runtime = JSON.parse(
        await readFile(
          path.join(output, "theme-p4/production-runtime.json"),
          "utf8",
        ),
      );
      evaluation.engine = verifyDesktop(runtime, identifier, process.platform);
      evaluation.identifier = identifier;
      if (!productionBaseline)
        evaluation.productionHost = productionHostEvidence(native, runtime, soak);
      assert.equal(runtime.production, true);
      assert.equal(runtime.development, false);
      assert.equal(runtime.initialMeasureCount, 0);
      assert.ok(samples.some((s) => s.host && s.host.pid));
      assert.ok(
        /`dev` profile/.test(log),
        "Debug fixture profile missing from native build log",
      );
    }
    await writeFile(
      path.join(output, "native-evaluation.json"),
      JSON.stringify(evaluation, null, 2),
    );
    if (productionBaseline) {
      await writeFile(
        path.join(output, "baseline-evaluation.json"),
        JSON.stringify(
          {
            status: native.followup?.complete
              ? "diagnostic completed"
              : "failed",
            scope:
              "Short core baseline only; no 30min, switching or p95 gate run",
            complete: native.complete,
            pageErrors: native.pageErrors,
            performanceGates: "not run",
            releaseAcceptance: "pending",
          },
          null,
          2,
        ),
      );
      assert.equal(native.followup?.complete, true, native.followup?.failure);
    } else if (memoryControl && native.followup) {
      await writeFile(
        path.join(output, "memory-control-evaluation.json"),
        JSON.stringify(
          {
            status: native.followup.complete
              ? "diagnostic completed"
              : "failed",
            thresholdsChanged: false,
            clearedEntries: native.followup.beforeClearCount,
            immediateAfterClear: native.followup.immediateAfterClearCount,
            playbackAndCleanup: native.followup.complete,
            releaseAcceptance: "pending",
          },
          null,
          2,
        ),
      );
      assert.equal(native.followup.complete, true, native.followup.failure);
    } else if (followup && native.followup) {
      const followupEvaluation = evaluateFollowup(
        native.followup,
        policy,
        samples,
      );
      await writeFile(
        path.join(output, "followup-evaluation.json"),
        JSON.stringify(followupEvaluation, null, 2),
      );
      let processEvaluation = {
        status: "pending",
        reason: "Coalition observation unavailable",
      };
      try {
        processEvaluation = evaluateProcessObservations(
          native.followup,
          JSON.parse(
            await readFile(
              path.join(output, "coalition-process-samples.json"),
              "utf8",
            ),
          ),
          samples.find(sample => sample.host)?.host ?? null,
        );
      } catch (error) {
        processEvaluation.reason = String(error);
      }
      await writeFile(
        path.join(output, "process-evaluation.json"),
        JSON.stringify(processEvaluation, null, 2),
      );
      assert.equal(
        followupEvaluation.longRun.status,
        "passed",
        JSON.stringify(followupEvaluation.longRun),
      );
      if (production) {
        assert.equal(followupEvaluation.longRun.hostRssTrend.status, "passed",
          JSON.stringify(followupEvaluation.longRun.hostRssTrend));
        if (withRecovery)
          assert.equal(processEvaluation.status, "measured, release gates pending",
            "Missing attributed WKWebView process samples. See process-evaluation.json");
      }
      if (!longOnly)
        assert.equal(
          followupEvaluation.earth.failedAbBatches,
          0,
          JSON.stringify(followupEvaluation.earth),
        );
    }
    if (production && !productionBaseline) {
      assert.equal(native.followup?.complete, true, "Missing production soak");
      const hostIds = new Set(samples.filter(s => s.host).map(s => [s.host.pid, s.host.birth].join("/")));
      assert.equal(hostIds.size, 1, "Missing or replaced native host");

      assert.equal(evaluation.productionHost.status, "passed", JSON.stringify(evaluation.productionHost));
    }
    assert.equal(native.complete, true, native.failure);
    assert.equal(native.cleanupFailure, undefined);
    assert.equal(evaluation.functional, "passed");
    if (!productionBaseline) {
      assert.equal(evaluation.managedResources, "passed");
      assert.equal(
        evaluation.renderComparison,
        "passed",
        JSON.stringify(evaluation.comparisons),
      );
      assert.equal(
        evaluation.hostRssTrend.status,
        "passed",
        JSON.stringify(evaluation.hostRssTrend),
      );
    }
    if (withRecovery)
      await writeFile(path.join(output, "mac-acceptance.json"), JSON.stringify({
        status: "passed", identifier, engine: evaluation.engine, recovery: "recovery/recovery-evaluation.json",
        soak: "followup-evaluation.json", switches: "native-evaluation.json", processes: "process-evaluation.json",
        releaseAcceptance: "pending",
      }, null, 2));
    console.log(
      productionBaseline
        ? "Production core baseline completed; 30min and performance gates not run"
        : "WKWebView acceptance passed within the recorded scope. Product release remains pending.",
    );
  } finally {
    await writeFile(
      path.join(output, "process-samples.json"),
      JSON.stringify(
        {
          scope:
            "host verified by ancestry; WebContent/GPU candidates require the separate coalition evidence",
          samples,
        },
        null,
        2,
      ),
    );
    await writeFile(path.join(output, "native-run.log"), log);
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
    if (monitor && monitor.exitCode === null && monitor.signalCode === null) {
      await Promise.race([
        new Promise((resolve) => monitor.once("exit", resolve)),
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]);
      if (monitor.exitCode === null) monitor.kill("SIGTERM");
      await writeFile(path.join(output, "process-monitor.log"), monitorLog);
    }
    awake?.kill("SIGTERM");
    await server.close();
    await rm(temp, { recursive: true, force: true });
  }
}
