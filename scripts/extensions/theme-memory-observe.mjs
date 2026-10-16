// Read-only macOS VM observations attached to an already running acceptance app.
// Does not force GC, alter playback, trim memory, or change acceptance thresholds.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { sanitizeVmmapSummary } from "./theme-memory-analysis.mjs";
const exec = promisify(execFile),
  arg = (name) =>
    process.argv.includes(name)
      ? process.argv[process.argv.indexOf(name) + 1]
      : undefined;
const input = arg("--input"),
  output = arg("--output");
if (
  process.platform !== "darwin" ||
  !path.isAbsolute(input ?? "") ||
  !path.isAbsolute(output ?? "")
)
  throw Error(
    "macOS --input absolute-run-directory --output absolute-observer-directory required",
  );
await mkdir(output, { recursive: true });
const plan = {
  protocol: "read-only-webcontent-vm-v1",
  writtenAt: Date.now(),
  intervalMs: 120000,
  vmmapAtOrAfterMs: [0, 900000, 1740000],
  endMs: 1802000,
  thresholdsAdded: false,
  actions: [
    "footprint -p attributed-renderer --noCategories -j FILE",
    "vmmap -summary attributed-renderer at selected checkpoints",
  ],
  gcPolicy:
    "No forced GC, heap dump, memory-pressure command or cache trimming. GC attribution requires actual heap/GC evidence; VM/RSS drops alone are not proof.",
};
await writeFile(
  path.join(output, "plan-before-observation.json"),
  JSON.stringify(plan, null, 2),
);
const result = {
  plan,
  samples: [],
  errors: [],
  scope:
    "Native acceptance fixture; verify runtime against the run's build/runtime metadata. Diagnostic VM data only, not GPU VRAM or full product release acceptance",
};
const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const save = async () => {
  const target = path.join(output, "observations.json");
  await writeFile(target + ".tmp", JSON.stringify(result, null, 2));
  await rename(target + ".tmp", target);
};
const identity = async (pid) => {
  const { stdout } = await exec("/usr/bin/lsappinfo", [
    "info",
    "-long",
    "-app",
    String(pid),
  ]);
  const id = stdout.match(/^"pid"=(\d+)$/m),
    coalition = stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m);
  return id && coalition && +id[1] === pid ? +coalition[1] : null;
};
let start,
  next = 0,
  vmIndex = 0,
  lastPid;
const deadline = Date.now() + 2400000;
try {
  while (Date.now() < deadline) {
    let data, monitor;
    try {
      data = await json(path.join(input, "theme-p4/followup.json"));
      monitor = await json(path.join(input, "coalition-process-samples.json"));
    } catch {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    start = data.longRun?.startedAt;
    if (!start) {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    const elapsed = Date.now() - start;
    if (data.failure) {
      result.stopReason = "native followup failed";
      break;
    }
    if (elapsed < next) {
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    const latest = monitor.samples.at(-1),
      candidates = latest?.processes.filter((p) => p.kind === "renderer") ?? [];
    if (candidates.length !== 1 || Date.now() - latest.at > 5000)
      throw Error("Missing/freshness/ambiguous renderer attribution");
    const candidate = candidates[0],
      verification = monitor.verifications.find(
        (v) => v.at === candidate.verifiedAt,
      );
    if (
      !verification ||
      verification.host.pid !== monitor.hostPid ||
      verification.host.coalitionId !== candidate.coalitionId ||
      (await identity(candidate.pid)) !== candidate.coalitionId ||
      (await identity(monitor.hostPid)) !== candidate.coalitionId
    )
      throw Error("Renderer/host coalition not verified");
    if (lastPid && lastPid !== candidate.pid)
      throw Error("Renderer PID changed; cannot join VM curves");
    lastPid = candidate.pid;
    const at = Date.now(),
      index = result.samples.length,
      filename = `footprint-${String(index).padStart(2, "0")}.json`;
    await exec(
      "/usr/bin/footprint",
      [
        "-p",
        String(candidate.pid),
        "--noCategories",
        "-j",
        path.join(output, filename),
      ],
      { timeout: 10000, maxBuffer: 1024 * 1024 },
    );
    const memory = await json(path.join(output, filename));
    const entry = {
      at,
      elapsedMs: at - start,
      pid: candidate.pid,
      coalitionId: candidate.coalitionId,
      attributionVerified: true,
      rssKiB: candidate.rssKiB,
      rssSampleAt: latest.at,
      footprintBytes: memory.processes.find((p) => p.pid === candidate.pid)
        ?.footprint,
      reclaimableBytes: memory.summary?.total?.reclaimable,
      dirtyBytes: memory.summary?.total?.dirty,
      cleanBytes: memory.summary?.total?.clean,
      source: filename,
    };
    if (
      vmIndex < plan.vmmapAtOrAfterMs.length &&
      elapsed >= plan.vmmapAtOrAfterMs[vmIndex]
    ) {
      const { stdout } = await exec(
        "/usr/bin/vmmap",
        ["-summary", String(candidate.pid)],
        { timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
      );
      const vmfile = `vmmap-${String(index).padStart(2, "0")}.txt`;
      await writeFile(path.join(output, vmfile), sanitizeVmmapSummary(stdout));
      entry.vmmapSource = vmfile;
      vmIndex++;
    }
    entry.observationDurationMs = Date.now() - at;
    result.samples.push(entry);
    await save();
    console.log(
      `VM observation ${Math.round(entry.elapsedMs / 1000)}s: RSS ${(entry.rssKiB / 1024).toFixed(2)} MiB, footprint ${(entry.footprintBytes / 1048576).toFixed(2)} MiB`,
    );
    if (elapsed >= plan.endMs || data.complete) {
      result.stopReason = "long run completed";
      break;
    }
    next = Math.min(
      (Math.floor(elapsed / plan.intervalMs) + 1) * plan.intervalMs,
      plan.endMs,
    );
  }
} catch (error) {
  result.errors.push(String(error));
  process.exitCode = 1;
} finally {
  result.endedAt = Date.now();
  await save();
}
