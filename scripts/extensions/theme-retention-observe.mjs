// Read-only malloc/class snapshots. Used in a separate diagnostic, never forces GC.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
const arg = (k) =>
  process.argv.includes(k)
    ? process.argv[process.argv.indexOf(k) + 1]
    : undefined;
const input = arg("--input"),
  output = arg("--output"),
  mode = arg("--mode");
if (
  process.platform !== "darwin" ||
  !path.isAbsolute(input ?? "") ||
  !path.isAbsolute(output ?? "") ||
  !["soak-late", "control"].includes(mode)
)
  throw Error(
    "macOS --input DIR --output DIR --mode soak-late|control required",
  );
await mkdir(output, { recursive: true });
const json = async (p) => JSON.parse(await readFile(p, "utf8")),
  exec = promisify(execFile);
const result = {
  plan: {
    writtenAt: Date.now(),
    mode,
    actions: [
      "footprint -p PID --noCategories -j FILE",
      "heap --sortBySize --noContent --quiet PID",
    ],
    gc: "none forced",
    pauseWarning:
      "Heap walking may briefly pause/touch the target; duration recorded. Not performed during timed render comparisons.",
  },
  samples: [],
  errors: [],
};
await writeFile(
  path.join(output, "plan-before-retention.json"),
  JSON.stringify(result.plan, null, 2),
);
let lastPid;
const seen = new Set(),
  deadline = Date.now() + 2400000;
try {
  while (Date.now() < deadline) {
    let monitor, phase;
    try {
      monitor = await json(path.join(input, "coalition-process-samples.json"));
      phase = await json(path.join(input, "theme-p4/phase.json"));
    } catch {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    let label;
    if (mode === "soak-late") {
      const f = await json(path.join(input, "theme-p4/followup.json"));
      if (f.failure) {
        result.stopReason = "native followup failure";
        break;
      }
      if (Date.now() - f.longRun.startedAt >= 1740000) label = "soak-late";
    } else if (
      [
        "memory-control-before-clear",
        "memory-control-after-clear",
        "memory-control-after-natural",
      ].includes(phase.name)
    )
      label = phase.name;
    if (!label || seen.has(label)) {
      await new Promise((r) => setTimeout(r, 250));
      continue;
    }
    const sample = monitor.samples.at(-1),
      roles = sample.processes.filter((p) => p.kind === "renderer");
    if (roles.length !== 1 || Date.now() - sample.at > 5000)
      throw Error("Ambiguous or stale renderer");
    const renderer = roles[0],
      verification = monitor.verifications.find(
        (v) => v.at === renderer.verifiedAt,
      );
    if (verification?.host.coalitionId !== renderer.coalitionId)
      throw Error("Unverified coalition");
    if (lastPid && lastPid !== renderer.pid) throw Error("PID changed");
    lastPid = renderer.pid;
    const at = Date.now(),
      footfile = `${label}-footprint.json`,
      heapfile = `${label}-heap.txt`;
    await exec(
      "/usr/bin/footprint",
      [
        "-p",
        String(renderer.pid),
        "--noCategories",
        "-j",
        path.join(output, footfile),
      ],
      { timeout: 10000, maxBuffer: 1024 * 1024 },
    );
    const { stdout } = await exec(
      "/usr/bin/heap",
      ["--sortBySize", "--noContent", "--quiet", String(renderer.pid)],
      { timeout: 10000, maxBuffer: 4 * 1024 * 1024 },
    );
    const sanitized = stdout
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
    const measure = stdout.match(
        /^\s*(\d+)\s+(\d+)\s+\S+\s+WebCore::PerformanceMeasure\s/m,
      ),
      total = stdout.match(/All zones:\s*(\d+) nodes \((\d+) bytes\)/),
      mem = await json(path.join(output, footfile));
    result.samples.push({
      label,
      at,
      durationMs: Date.now() - at,
      pid: renderer.pid,
      coalitionId: renderer.coalitionId,
      rssKiB: renderer.rssKiB,
      rssAt: sample.at,
      footprintBytes: mem.processes.find((p) => p.pid === renderer.pid)
        ?.footprint,
      performanceMeasureObjects: measure ? Number(measure[1]) : null,
      performanceMeasureObjectBytes: measure ? Number(measure[2]) : null,
      mallocNodes: total ? Number(total[1]) : null,
      mallocBytes: total ? Number(total[2]) : null,
      footprintSource: footfile,
      heapSource: heapfile,
    });
    seen.add(label);
    await writeFile(
      path.join(output, "retention.json"),
      JSON.stringify(result, null, 2),
    );
    console.log(
      `Retention observation ${label}: ${measure?.[1] ?? "unavailable"} PerformanceMeasure objects`,
    );
    if (mode === "soak-late" || seen.size === 3) {
      result.stopReason = "planned snapshots complete";
      break;
    }
  }
} catch (error) {
  result.errors.push(String(error));
  process.exitCode = 1;
} finally {
  result.endedAt = Date.now();
  await writeFile(
    path.join(output, "retention.json"),
    JSON.stringify(result, null, 2),
  );
}
