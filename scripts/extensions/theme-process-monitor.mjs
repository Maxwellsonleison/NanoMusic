// macOS read-only process attribution. No privileges, private WebKit APIs or process mutation.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
const exec = promisify(execFile),
  arg = (name) =>
    process.argv.includes(name)
      ? process.argv[process.argv.indexOf(name) + 1]
      : undefined;
const hostPid = Number(arg("--host-pid")),
  output = arg("--output"),
  duration = Number(arg("--duration-ms") ?? 720000);
if (
  process.platform !== "darwin" ||
  !Number.isSafeInteger(hostPid) ||
  !path.isAbsolute(output ?? "") ||
  !Number.isFinite(duration) ||
  duration < 1
)
  throw Error(
    "macOS, --host-pid PID --output absolute-file [--duration-ms N] required",
  );
await mkdir(path.dirname(output), { recursive: true });
const result = {
  scope:
    "OS LaunchServices coalition matched to separately ancestry-verified acceptance host; RSS is process residency, GPU service RSS is not total VRAM",
  startedAt: Date.now(),
  plan: {
    intervalMs: 2000,
    verifyEveryMs: 30000,
    durationMs: duration,
    thresholds: "none added; diagnostic data only",
  },
  hostPid,
  verifications: [],
  samples: [],
  errors: [],
};
await writeFile(output, JSON.stringify(result, null, 2));
async function identity(pid) {
  const result = await exec("/usr/bin/lsappinfo", [
    "info",
    "-long",
    "-app",
    String(pid),
  ], { timeout: 2000 }).catch(() => null);
  if (!result) return null;
  const { stdout } = result;
  const coal = stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m),
    actual = stdout.match(/^"pid"=(\d+)$/m);
  return coal && actual && +actual[1] === pid
    ? { pid, coalitionId: +coal[1] }
    : null;
}
const bindings = new Map();
let lastVerify = 0;
try {
  while (Date.now() - result.startedAt < duration) {
    const { stdout } = await exec("ps", [
      "-axo",
      "pid=,ppid=,rss=,time=,comm=",
    ]);
    const processes = stdout.split("\n").flatMap((line) => {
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
    const host = processes.find(
      (p) => p.pid === hostPid && p.command.endsWith("/nanomusic"),
    );
    if (!host) {
      result.stopReason = "host exited";
      break;
    }
    const now = Date.now();
    if (now - lastVerify >= result.plan.verifyEveryMs) {
      const owner = await identity(hostPid);
      if (!owner || owner.coalitionId === 0) {
        if (now - result.startedAt > 30000)
          throw Error("No verified host coalition");
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      const members = [];
      for (const p of processes.filter(
        (p) => p.pid === hostPid || /WebKit\.(WebContent|GPU)/.test(p.command),
      )) {
        const id = await identity(p.pid);
        if (!id || id.coalitionId !== owner.coalitionId) {
          bindings.delete(p.pid);
          continue;
        }
        const kind =
          p.pid === hostPid
            ? "host"
            : /WebKit\.GPU/.test(p.command)
              ? "gpu"
              : "renderer";
        bindings.set(p.pid, { ...id, kind, verifiedAt: now });
        members.push({ ...id, kind });
      }
      result.verifications.push({ at: now, host: owner, members });
      lastVerify = now;
    }
    result.samples.push({
      at: now,
      processes: processes
        .filter((p) => bindings.has(p.pid))
        .map((p) => ({
          pid: p.pid,
          rssKiB: p.rssKiB,
          cpuTime: p.cpuTime,
          ...bindings.get(p.pid),
        })),
    });
    await writeFile(output, JSON.stringify(result, null, 2));
    await new Promise((resolve) => setTimeout(resolve, result.plan.intervalMs));
  }
} catch (error) {
  result.errors.push(String(error));
  process.exitCode = 1;
} finally {
  result.endedAt = Date.now();
  await writeFile(output, JSON.stringify(result, null, 2));
}
