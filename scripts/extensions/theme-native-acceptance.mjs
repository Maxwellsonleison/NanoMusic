// Actual WKWebView acceptance. Windows is explicitly reported as unavailable here;
// its WebView2 runner must be executed on Windows, never simulated as a pass.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, mkdtemp, cp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { createServer } from "vite";
import { evaluateAcceptance, evaluateComponentTiming } from "./theme-acceptance-evaluate.mjs";
import {
  evaluateFollowup,
  evaluateProcessObservations,
} from "./theme-followup-evaluate.mjs";
const option = (name) => process.argv[process.argv.indexOf(name) + 1],
  output = option("--output");
if (!process.argv.includes("--output") || !path.isAbsolute(output))
  throw Error("--output absolute directory required");
const memoryControl = process.argv.includes("--memory-control");
const productionBaseline = process.argv.includes("--production-baseline");
const productionTiming = process.argv.includes("--production-timing");
if (productionTiming && ["--production-baseline", "--soak", "--memory-control", "--followup", "--long-only"].some(flag => process.argv.includes(flag)))
  throw Error("--production-timing is a separate component timing run");
if (productionTiming) process.env.VITE_THEME_P4_COMPONENT_TIMING = "1";
const production = process.argv.includes("--production") || productionBaseline || productionTiming;
if (production) {
  if (
    (!process.argv.includes("--soak") && !productionBaseline && !productionTiming) ||
    memoryControl
  )
    throw Error(
      "--production requires --soak and excludes timing-clear control",
    );
  process.env.VITE_THEME_P4_PRODUCTION = "1";
}
const soak = process.argv.includes("--soak");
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
await mkdir(output, { recursive: true });
if (process.platform !== "darwin") {
  await writeFile(
    path.join(output, "native-unavailable.json"),
    JSON.stringify(
      {
        status: "pending",
        requestedPlatform: "macos WKWebView",
        actualPlatform: process.platform,
        reason:
          "This native runner requires macOS; it cannot prove Windows WebView2 acceptance",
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
  const temp = await mkdtemp(path.join(os.tmpdir(), "nanomusic-p4-native-")),
    packages = path.join(temp, "中文 测试主题 与 空格");
  if (!productionTiming) {
    await mkdir(packages);
    for (const name of ["skin-minimal", "video-spectrum", "integrated-lyrics"])
      await cp(
        path.resolve("tests/extensions/fixtures/frozen-v1", name),
        path.join(packages, name),
        { recursive: true },
      );
    process.env.VITE_THEME_P4_PACKAGE_ROOT = packages;
  }
  const policy = JSON.parse(
    await readFile("scripts/extensions/acceptance-policy.v1.json", "utf8"),
  );
  await writeFile(
    path.join(output, "policy-before-run.json"),
    JSON.stringify(policy, null, 2),
  );
  if (productionTiming) {
    await writeFile(path.join(output, "scope-before-run.json"), JSON.stringify({
      scope: "Explicit production React/native release builtin component harness: frozen legacy dispatch versus current VisualThemeHost; no format 1 activation, no package/process acceptance; not full App/plugin coexistence or ordinary product OS/GPU performance",
      timingSampleVersion: 2, thresholdsChanged: false, policyVersion: policy.policyVersion,
      fullProductPerformance: "pending", windows: "pending",
    }, null, 2) + "\n");
    const files = ["src/dev/ThemeAcceptanceHarness.tsx", "src/dev/ThemeProductionAcceptanceBootstrap.ts", "src/dev/themeAcceptanceProbe.ts", "tests/extensions/fixtures/LegacyVisualBaseline.tsx", "scripts/extensions/theme-acceptance-evaluate.mjs", "scripts/extensions/theme-native-acceptance.mjs", "scripts/extensions/acceptance-policy.v1.json", "scripts/extensions/acceptance-controls.v1.json"];
    const sha = value => createHash("sha256").update(value).digest("hex");
    await writeFile(path.join(output, "source-before-run.json"), JSON.stringify({
      commit: (await promisify(execFile)("git", ["rev-parse", "HEAD"])).stdout.trim(),
      diffSha256: sha((await promisify(execFile)("git", ["diff", "--binary", "HEAD"])).stdout),
      files: Object.fromEntries(await Promise.all(files.map(async file => [file, sha(await readFile(file))]))),
    }, null, 2) + "\n");
  }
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
  if (production && !productionTiming)
    await cp(
      productionBaseline
        ? "scripts/extensions/acceptance-production-baseline.v1.json"
        : "scripts/extensions/acceptance-production.v1.json",
      path.join(output, "production-plan-before-run.json"),
    );
  const ps = async () => {
    const { stdout } = await promisify(execFile)("ps", [
      "-axo",
      "pid=,ppid=,rss=,time=,comm=",
    ]);
    return stdout.split("\n").flatMap((line) => {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
      return m
        ? [
            {
              pid: +m[1],
              ppid: +m[2],
              rssKiB: +m[3],
              cpuTime: m[4],
              command: m[5],
            },
          ]
        : [];
    });
  };
  const existing = new Set((await ps()).map((p) => p.pid));
  const server = production
    ? await (
        await import("./theme-production-build.mjs")
      ).productionFixture(temp, output)
    : await createServer({
        server: { host: "127.0.0.1", port: 1472, strictPort: true, hmr: false },
      });
  if (!production) await server.listen();
  const config = path.join(temp, "tauri.p4.conf.json");
  await writeFile(
    config,
    JSON.stringify({
      identifier: "com.nanomusic.p4acceptance",
      productName: "NanoMusic P4 Acceptance",
      app: {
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
        devUrl:
          "http://127.0.0.1:1472/scripts/extensions/theme-acceptance.html",
      },
    }),
  );
  const artifact = path.join(output, "theme-p4/native-acceptance.json"),
    phaseFile = path.join(output, "theme-p4/phase.json");
  await rm(artifact, { force: true });
  await rm(phaseFile, { force: true });
  const child = spawn(
    process.execPath,
    [
      "node_modules/.bin/tauri",
      "dev",
      ...(production ? ["--release"] : []),
      "--no-watch",
      "--no-dev-server",
      "--config",
      config,
    ],
    {
      detached: true,
      env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const awake = followup || productionTiming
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
    native,
    lastConsoleCheck = 0;
  const requireUnlocked = async () => {
    const state = (await promisify(execFile)("/usr/sbin/ioreg", ["-n", "Root", "-d", "1"])).stdout;
    if (/"IOConsoleLocked"\s*=\s*Yes/.test(state)) {
      await writeFile(path.join(output, "capture-environment-stop.json"), JSON.stringify({ at: Date.now(), consoleLocked: true, verdict: "incomplete; no timing verdict" }) + "\n");
      throw Error("Console locked during native acceptance; incomplete evidence retained");
    }
    lastConsoleCheck = Date.now();
  };
  try {
    const deadline =
      Date.now() + (soak ? 2400000 : followup ? 1200000 : 300000);
    while (!native) {
      if (Date.now() - lastConsoleCheck >= 5000) await requireUnlocked();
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
      const processes = await ps(),
        descendants = new Set([child.pid]);
      for (let i = 0; i < 5; i++)
        for (const p of processes)
          if (descendants.has(p.ppid)) descendants.add(p.pid);
      const host = processes.find(
        (p) => descendants.has(p.pid) && p.command.endsWith("/nanomusic"),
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
          ? { pid: host.pid, rssKiB: host.rssKiB, cpuTime: host.cpuTime }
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
    await requireUnlocked();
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
      : productionTiming ? evaluateComponentTiming(native, policy) : evaluateAcceptance(native, policy, samples);
    if (production) {
      const runtime = JSON.parse(
        await readFile(
          path.join(output, "theme-p4/production-runtime.json"),
          "utf8",
        ),
      );
      assert.equal(runtime.production, true);
      assert.equal(runtime.development, false);
      assert.equal(runtime.initialMeasureCount, 0);
      assert.ok(samples.some((s) => s.host && s.host.pid));
      assert.ok(
        log.includes("release") && log.includes("optimized"),
        "Release profile missing from native build log",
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
        );
      } catch {}
      await writeFile(
        path.join(output, "process-evaluation.json"),
        JSON.stringify(processEvaluation, null, 2),
      );
      assert.equal(
        followupEvaluation.longRun.status,
        "passed",
        JSON.stringify(followupEvaluation.longRun),
      );
      if (!longOnly)
        assert.equal(
          followupEvaluation.earth.failedAbBatches,
          0,
          JSON.stringify(followupEvaluation.earth),
        );
    }
    assert.equal(native.complete, true, native.failure);
    assert.equal(native.cleanupFailure, undefined);
    assert.equal(evaluation.functional, "passed");
    if (!productionBaseline) {
      if (!productionTiming) assert.equal(evaluation.managedResources, "passed");
      assert.equal(
        evaluation.renderComparison,
        "passed",
        JSON.stringify(evaluation.comparisons),
      );
      if (!productionTiming) assert.equal(
        evaluation.hostRssTrend.status,
        "passed",
        JSON.stringify(evaluation.hostRssTrend),
      );
    }
    console.log(
      productionBaseline
        ? "Production core baseline completed; 30min and performance gates not run"
        : "Native acceptance passed within recorded scope; WebContent/GPU and Windows release gates remain pending",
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
