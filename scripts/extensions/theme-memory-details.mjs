// Passive GC-log listening and selected sanitized VM summaries. No GC/pressure APIs.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { sanitizeVmmapSummary } from "./theme-memory-analysis.mjs";
const arg = (k) => process.argv[process.argv.indexOf(k) + 1],
  input = arg("--input"),
  output = arg("--output");
if (
  !process.argv.includes("--input") ||
  !process.argv.includes("--output") ||
  !path.isAbsolute(input) ||
  !path.isAbsolute(output) ||
  process.platform !== "darwin"
)
  throw Error(
    "macOS --input absolute-run-directory --output absolute-directory required",
  );
await mkdir(output, { recursive: true });
const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const m = await json(path.join(input, "coalition-process-samples.json")),
  candidates = m.samples.at(-1).processes.filter((p) => p.kind === "renderer");
if (candidates.length !== 1) throw Error("Ambiguous renderer");
const owner = candidates[0],
  v = m.verifications.find((v) => v.at === owner.verifiedAt);
if (v?.host.coalitionId !== owner.coalitionId)
  throw Error("Unverified coalition");
const state = {
  at: Date.now(),
  pid: owner.pid,
  coalitionId: owner.coalitionId,
  scope:
    "Passive logging only; no enabling of runtime GC tracing, no forced collection. Absence of emitted logs is not absence of GC.",
  predicate:
    'subsystem CONTAINS[c] "JavaScriptCore" OR category CONTAINS[c] "GC" OR eventMessage CONTAINS[c] "garbage"',
  vmTargetsMs: [900000, 1740000, 1802000],
  events: [],
  vm: [],
  errors: [],
  discardedNonJsonLines: 0,
};
await writeFile(
  path.join(output, "plan-before-details.json"),
  JSON.stringify(state, null, 2),
);
const child = spawn(
  "/usr/bin/log",
  [
    "stream",
    "--style",
    "ndjson",
    "--level",
    "debug",
    "--process",
    String(owner.pid),
    "--predicate",
    state.predicate,
    "--timeout",
    "35m",
    "--no-backtrace",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
let pending = "",
  stderr = "";
child.stdout.on("data", (chunk) => {
  pending += chunk;
  const lines = pending.split("\n");
  pending = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e.processID === owner.pid && state.events.length < 1000)
        state.events.push({
          timestamp: e.timestamp,
          subsystem: e.subsystem,
          category: e.category,
          eventMessage: String(e.eventMessage ?? "").slice(0, 1024),
        });
    } catch {
      state.discardedNonJsonLines++;
    }
  }
});
child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2048)));
let target = 0;
const deadline = Date.now() + 2400000;
try {
  while (Date.now() < deadline) {
    let data;
    try {
      data = await json(path.join(input, "theme-p4/followup.json"));
    } catch {
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    if (data.failure) {
      state.stopReason = "native failure";
      break;
    }
    const elapsed = Date.now() - data.longRun.startedAt;
    if (elapsed >= state.vmTargetsMs[target]) {
      const at = Date.now();
      const { stdout } = await promisify(execFile)(
        "/usr/bin/vmmap",
        ["-summary", String(owner.pid)],
        { timeout: 15000, maxBuffer: 2 * 1024 * 1024 },
      );
      const file = `vmmap-full-${target}.txt`;
      await writeFile(path.join(output, file), sanitizeVmmapSummary(stdout));
      state.vm.push({
        at,
        elapsedMs: at - data.longRun.startedAt,
        durationMs: Date.now() - at,
        source: file,
      });
      target++;
    }
    await writeFile(
      path.join(output, "details.json"),
      JSON.stringify(state, null, 2),
    );
    if (target === state.vmTargetsMs.length || data.complete) {
      state.stopReason = "long run completed";
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
} catch (error) {
  state.errors.push(String(error));
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
  state.stderr = stderr;
  state.endedAt = Date.now();
  await writeFile(
    path.join(output, "details.json"),
    JSON.stringify(state, null, 2),
  );
}
