// Supplementary native malloc reachability scan after the untouched active soak.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
const arg = (key) =>
  process.argv.includes(key)
    ? process.argv[process.argv.indexOf(key) + 1]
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
const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const result = {
  plan: {
    writtenAt: Date.now(),
    afterCoreMs: 85000,
    command: "leaks --noContent --nostacks --quiet PID",
    timeoutMs: 20000,
    scope:
      "OS native malloc reachability only; cannot prove absence of reachable retention or JS-cell leaks; no memory graph/content/stack logging or JSC GC API",
    pauseWarning:
      "Live process scan may suspend/touch target; run only during post-core recovery, not active soak or p95 comparisons",
  },
};
await writeFile(
  path.join(output, "plan-before-scan.json"),
  JSON.stringify(result.plan, null, 2),
);
try {
  const deadline = Date.now() + 2400000;
  let f;
  while (Date.now() < deadline) {
    try {
      f = await json(path.join(input, "theme-p4/followup.json"));
    } catch {
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    if (f.failure) throw Error("Native followup failure");
    if (
      f.productionRecovery &&
      Date.now() - f.productionRecovery.startedAt >= result.plan.afterCoreMs
    )
      break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!f?.productionRecovery) throw Error("Recovery not reached");
  const phase = await json(path.join(input, "theme-p4/phase.json")),
    m = await json(path.join(input, "coalition-process-samples.json")),
    last = m.samples.at(-1),
    roles = last.processes.filter((p) => p.kind === "renderer");
  if (
    !phase.name.startsWith("production-recovery") ||
    roles.length !== 1 ||
    Date.now() - last.at > 5000
  )
    throw Error("Missing fresh recovery renderer");
  const owner = roles[0],
    v = m.verifications.find((v) => v.at === owner.verifiedAt);
  if (v?.host.pid !== m.hostPid || v.host.coalitionId !== owner.coalitionId)
    throw Error("Unverified renderer");
  Object.assign(result, {
    at: Date.now(),
    pid: owner.pid,
    coalitionId: owner.coalitionId,
    phase: phase.name,
  });
  let stdout = "",
    stderr = "",
    exitCode = 0;
  try {
    ({ stdout, stderr } = await promisify(execFile)(
      "/usr/bin/leaks",
      ["--noContent", "--nostacks", "--quiet", String(owner.pid)],
      { timeout: result.plan.timeoutMs, maxBuffer: 8 * 1024 * 1024 },
    ));
  } catch (error) {
    stdout = String(error.stdout ?? "");
    stderr = String(error.stderr ?? "");
    exitCode = error.code ?? null;
    result.commandError = String(error.message).slice(0, 1024);
  }
  const sanitize = (s) =>
    s
      .split("\n")
      .filter(
        (line) =>
          !/^Process:|^Path:|^Identifier:|^UUID:|^Parent Process:|^Date\/Time:|^OS Version:/.test(
            line,
          ),
      )
      .map((line) => line.replace(/0x[0-9a-f]+/gi, "[address]"))
      .join("\n");
  await writeFile(path.join(output, "native-leaks.txt"), sanitize(stdout));
  await writeFile(
    path.join(output, "native-leaks-stderr.txt"),
    sanitize(stderr),
  );
  result.durationMs = Date.now() - result.at;
  result.exitCode = exitCode;
  result.phaseAfterScan = (
    await json(path.join(input, "theme-p4/phase.json"))
  ).name;
  if (!result.phaseAfterScan.startsWith("production-recovery"))
    throw Error("Scan exceeded recovery observation window");
  result.status = "observed; inspect raw result and scanning limitations";
} catch (error) {
  result.status = "pending";
  result.error = String(error);
  process.exitCode = 1;
} finally {
  result.endedAt = Date.now();
  await writeFile(
    path.join(output, "result.json"),
    JSON.stringify(result, null, 2),
  );
}
