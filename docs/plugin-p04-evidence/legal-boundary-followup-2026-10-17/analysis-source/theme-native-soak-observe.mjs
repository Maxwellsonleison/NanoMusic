// Read-only isolated-QA memory observations. No GC, cache relief or clock changes.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  sanitizeVmmapSummary,
  parseHeapSummary,
} from "./theme-memory-analysis.mjs";
const exec = promisify(execFile),
  arg = (n) => process.argv[process.argv.indexOf(n) + 1],
  input = arg("--input"),
  output = arg("--output");
const boundary = process.argv.includes("--boundary");
if (
  process.platform !== "darwin" ||
  !path.isAbsolute(input ?? "") ||
  !path.isAbsolute(output ?? "")
)
  throw Error("macOS absolute --input --output required");
await mkdir(output);
const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const result = {
  startedAt: Date.now(),
  plan: {
    naturalFootprintAtMs: boundary ? [60000, 210000, 450000, 590000] : Array.from(
      { length: 15 },
      (_, i) => 60000 + i * 120000,
    ),
    naturalHeapVmAtMs: boundary ? [60000, 210000, 450000, 590000] : [60000, 900000, 1740000],
    recoveryAtMs: [1000, 60000, 170000],
    gc: "passive logging only; no forced collection",
    cache: "no relief/pressure",
    scope:
      "read-only scans may suspend/touch process; diagnostic, no new numerical gates",
  },
  samples: [],
  errors: [],
  gcEvents: [],
  gcStderr: "",
};
const save = () =>
  writeFile(
    path.join(output, "observations.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
await writeFile(
  path.join(output, "plan-before-observation.json"),
  JSON.stringify(result.plan, null, 2) + "\n",
);
const clean = (s) =>
  s
    .split("\n")
    .filter(
      (l) =>
        !/^Process:|^Path:|^Identifier:|^UUID:|^Parent Process:|^Date\/Time:/.test(
          l,
        ),
    )
    .join("\n")
    .replace(/0x[0-9a-f]+/gi, "[address]");
const identity = async (pid) => {
  const { stdout } = await exec(
    "/usr/bin/lsappinfo",
    ["info", "-long", "-app", String(pid)],
    { timeout: 5000 },
  );
  return {
    pid: Number(stdout.match(/^"pid"=(\d+)$/m)?.[1]),
    coalition: Number(
      stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m)?.[1],
    ),
  };
};
let logger,
  rendererPid,
  coalition,
  seen = new Set(),
  recoveryStart;
try {
  const deadline = Date.now() + 2400000;
  while (Date.now() < deadline) {
    let soak, monitor, phase;
    try {
      soak = await json(path.join(input, "native-coexistence/soak.json"));
      monitor = await json(path.join(input, "coalition-process-samples.json"));
      phase = await json(path.join(input, "native-coexistence/phase.json"));
    } catch {
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    if (soak.errors.length)
      throw Error("Soak failed: " + JSON.stringify(soak.errors));
    if (!rendererPid) {
      const last = monitor.samples.at(-1),
        candidates = last?.processes.filter((p) => p.kind === "renderer") ?? [];
      if (candidates.length !== 1 || Date.now() - last.at > 5000)
        throw Error("Ambiguous/stale renderer before observation");
      rendererPid = candidates[0].pid;
      coalition = candidates[0].coalitionId;
      const a = await identity(rendererPid),
        h = await identity(monitor.hostPid);
      if (
        a.pid !== rendererPid ||
        a.coalition !== coalition ||
        h.coalition !== coalition
      )
        throw Error("Renderer attribution mismatch");
      result.rendererPid = rendererPid;
      result.coalition = coalition;
      logger = spawn(
        "/usr/bin/log",
        [
          "stream",
          "--style",
          "ndjson",
          "--level",
          "debug",
          "--process",
          String(rendererPid),
          "--predicate",
          'subsystem CONTAINS[c] "JavaScriptCore" OR category CONTAINS[c] "GC" OR eventMessage CONTAINS[c] "garbage"',
          "--timeout",
          "40m",
          "--no-backtrace",
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let pending = "";
      logger.stdout.on("data", (chunk) => {
        pending += chunk;
        const lines = pending.split("\n");
        pending = lines.pop();
        for (const line of lines) {
          try {
            const e = JSON.parse(line);
            if (e.processID === rendererPid && result.gcEvents.length < 5000)
              result.gcEvents.push({
                timestamp: e.timestamp,
                subsystem: e.subsystem,
                category: e.category,
                eventMessage: clean(String(e.eventMessage ?? "")).slice(
                  0,
                  1024,
                ),
              });
          } catch {}
        }
      });
      logger.stderr.on("data", (x) => {
        result.gcStderr = (result.gcStderr + x).slice(-16384);
      });
    }
    if (phase.name.startsWith("soak-recovery") && !recoveryStart)
      recoveryStart = soak.afterRelease?.at ?? Date.now();
    const elapsed = Date.now() - soak.startedAt;
    let target,
      label,
      full = false;
    if (!soak.endedAt) {
      target = result.plan.naturalFootprintAtMs.find(
        (t) => t <= elapsed && !seen.has("active-" + t),
      );
      if (target !== undefined) {
        label = "active-" + target;
        full = result.plan.naturalHeapVmAtMs.includes(target);
      }
    } else if (recoveryStart) {
      target = result.plan.recoveryAtMs.find(
        (t) => Date.now() - recoveryStart >= t && !seen.has("recovery-" + t),
      );
      if (target !== undefined) {
        label = "recovery-" + target;
        full = true;
      }
    }
    if (!label) {
      if (seen.size === result.plan.naturalFootprintAtMs.length + result.plan.recoveryAtMs.length) {
        result.stopReason = "all planned checkpoints complete";
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    const at = Date.now(),
      before = await identity(rendererPid),
      hostBefore = await identity(monitor.hostPid);
    if (
      before.pid !== rendererPid ||
      before.coalition !== coalition ||
      hostBefore.coalition !== coalition
    )
      throw Error("Attribution changed before " + label);
    const sample = {
      label,
      at,
      elapsedMs: elapsed,
      phase: phase.name,
      pid: rendererPid,
      coalitionId: coalition,
      full,
      errors: [],
    };
    try {
      const fp = label + "-footprint.json";
      await exec(
        "/usr/bin/footprint",
        [
          "-p",
          String(rendererPid),
          "--noCategories",
          "-j",
          path.join(output, fp),
        ],
        { timeout: 12000, maxBuffer: 2 * 1024 * 1024 },
      );
      const f = await json(path.join(output, fp));
      sample.footprintBytes = f.processes.find(
        (p) => p.pid === rendererPid,
      )?.footprint;
      sample.footprintFile = fp;
      if (full) {
        const vm = await exec(
          "/usr/bin/vmmap",
          ["-summary", String(rendererPid)],
          { timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
        );
        await writeFile(
          path.join(output, label + "-vmmap.txt"),
          sanitizeVmmapSummary(vm.stdout),
        );
        const heap = await exec(
          "/usr/bin/heap",
          ["--sortBySize", "--noContent", "--quiet", String(rendererPid)],
          { timeout: 15000, maxBuffer: 8 * 1024 * 1024 },
        );
        await writeFile(
          path.join(output, label + "-heap.txt"),
          clean(heap.stdout),
        );
        Object.assign(sample, parseHeapSummary(heap.stdout));
      }
    } catch (error) {
      sample.errors.push(String(error));
      result.errors.push(label + ": " + String(error));
    }
    const after = await identity(rendererPid),
      hostAfter = await identity(monitor.hostPid);
    if (
      after.pid !== rendererPid ||
      after.coalition !== coalition ||
      hostAfter.coalition !== coalition
    )
      throw Error("Attribution changed after " + label);
    sample.attributionVerified = true;
    sample.durationMs = Date.now() - at;
    sample.phaseAfter = (
      await json(path.join(input, "native-coexistence/phase.json"))
    ).name;
    result.samples.push(sample);
    seen.add(label);
    await save();
    console.log(
      label +
        " footprint=" +
        sample.footprintBytes +
        " full=" +
        full +
        " errors=" +
        sample.errors.length,
    );
  }
  const expected = result.plan.naturalFootprintAtMs.length + result.plan.recoveryAtMs.length;
  if (seen.size !== expected)
    throw Error("Missing planned checkpoints " + seen.size + "/" + expected);
} catch (error) {
  result.errors.push(String(error));
  process.exitCode = 1;
} finally {
  logger?.kill("SIGTERM");
  result.endedAt = Date.now();
  await save();
}
