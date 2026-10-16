// Read-only production-fixture allocation/residency checkpoints, no GC/cache relief.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  sanitizeVmmapSummary,
  parseHeapSummary,
} from "./theme-memory-analysis.mjs";
const arg = (k) =>
  process.argv.includes(k)
    ? process.argv[process.argv.indexOf(k) + 1]
    : undefined;
const input = arg("--input"),
  output = arg("--output");
if (
  process.platform !== "darwin" ||
  !path.isAbsolute(input ?? "") ||
  !path.isAbsolute(output ?? "")
)
  throw Error("macOS absolute --input and --output required");
await mkdir(output, { recursive: true });
const json = async (p) => JSON.parse(await readFile(p, "utf8")),
  exec = promisify(execFile);
const result = {
  plan: {
    writtenAt: Date.now(),
    runtime:
      "Vite production React, optimized native fixture; verify production-build.json and production-runtime.json",
    activeAtMs: [60000, 900000, 1740000],
    recoveryAtMs: [1000, 60000, 110000],
    actions: [
      "footprint --noCategories",
      "vmmap -summary",
      "heap --sortBySize --noContent --quiet",
    ],
    gc: "none forced",
    cacheRelief: "none",
    pauseWarning:
      "Native inspection may pause/touch process. Record duration, avoid p95 timing. Recovery snapshots must finish before resources/performance phases.",
  },
  samples: [],
  errors: [],
};
await writeFile(
  path.join(output, "plan-before-observation.json"),
  JSON.stringify(result.plan, null, 2),
);
const seen = new Set();
let pid, coalition;
try {
  const deadline = Date.now() + 2400000;
  while (Date.now() < deadline) {
    let f, m, phase;
    try {
      f = await json(path.join(input, "theme-p4/followup.json"));
      m = await json(path.join(input, "coalition-process-samples.json"));
      phase = await json(path.join(input, "theme-p4/phase.json"));
    } catch {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    if (f.failure) throw Error("Native followup failed: " + f.failure);
    let label, target;
    if (!f.productionRecovery) {
      target = result.plan.activeAtMs.find(
        (t) =>
          !seen.has(`active-${t}`) && Date.now() - f.longRun.startedAt >= t,
      );
      if (target !== undefined) label = `active-${target}`;
    } else {
      target = result.plan.recoveryAtMs.find(
        (t) =>
          !seen.has(`recovery-${t}`) &&
          Date.now() - f.productionRecovery.startedAt >= t,
      );
      if (target !== undefined) label = `recovery-${target}`;
    }
    if (!label) {
      if (seen.size === 6) {
        result.stopReason = "planned snapshots complete";
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    if (
      label.startsWith("recovery") &&
      !phase.name.startsWith("production-recovery")
    )
      throw Error("Recovery snapshot missed core phase");
    const last = m.samples.at(-1),
      roles = last.processes.filter((p) => p.kind === "renderer");
    if (roles.length !== 1 || Date.now() - last.at > 5000)
      throw Error("Ambiguous/stale renderer");
    const renderer = roles[0],
      v = m.verifications.find((v) => v.at === renderer.verifiedAt);
    if (
      v?.host.pid !== m.hostPid ||
      v.host.coalitionId !== renderer.coalitionId ||
      (pid && pid !== renderer.pid) ||
      (coalition && coalition !== renderer.coalitionId)
    )
      throw Error("Renderer attribution changed");
    pid = renderer.pid;
    coalition = renderer.coalitionId;
    const at = Date.now(),
      footfile = label + "-footprint.json",
      vmfile = label + "-vmmap.txt",
      heapfile = label + "-heap.txt";
    await exec(
      "/usr/bin/footprint",
      ["-p", String(pid), "--noCategories", "-j", path.join(output, footfile)],
      { timeout: 10000, maxBuffer: 1024 * 1024 },
    );
    const vm = await exec("/usr/bin/vmmap", ["-summary", String(pid)], {
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
    });
    await writeFile(path.join(output, vmfile), sanitizeVmmapSummary(vm.stdout));
    const heap = await exec(
      "/usr/bin/heap",
      ["--sortBySize", "--noContent", "--quiet", String(pid)],
      { timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
    );
    const sanitized = heap.stdout
      .split("\n")
      .filter(
        (line) =>
          !/^Process:|^Path:|^Identifier:|^UUID:|^Code Type:|^Parent Process:|^Date\/Time:|^OS Version:/.test(
            line,
          ),
      )
      .map((line) => line.replace(/0x[0-9a-f]+/gi, "[address]"))
      .join("\n");
    await writeFile(path.join(output, heapfile), sanitized);
    const mem = await json(path.join(output, footfile));
    const currentPhase = await json(path.join(input, "theme-p4/phase.json"));
    if (currentPhase.name.startsWith("performance-"))
      throw Error("Inspection overlapped p95 phase");
    result.samples.push({
      label,
      at,
      elapsedMs: at - f.longRun.startedAt,
      recoveryElapsedMs: f.productionRecovery
        ? at - f.productionRecovery.startedAt
        : null,
      phase: phase.name,
      phaseAfterInspection: currentPhase.name,
      durationMs: Date.now() - at,
      pid,
      coalitionId: coalition,
      attributionVerified: true,
      rssKiB: renderer.rssKiB,
      rssAt: last.at,
      footprintBytes: mem.processes.find((p) => p.pid === pid)?.footprint,
      ...parseHeapSummary(heap.stdout),
      footprintSource: footfile,
      vmmapSource: vmfile,
      heapSource: heapfile,
    });
    seen.add(label);
    await writeFile(
      path.join(output, "observations.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(
      `Production memory ${label}: measure objects ${result.samples.at(-1).performanceMeasureObjects}, malloc ${result.samples.at(-1).mallocBytes}`,
    );
  }
  if (seen.size !== 6) throw Error("Missing planned allocation checkpoints");
} catch (error) {
  result.errors.push(String(error));
  process.exitCode = 1;
} finally {
  result.endedAt = Date.now();
  await writeFile(
    path.join(output, "observations.json"),
    JSON.stringify(result, null, 2),
  );
}
