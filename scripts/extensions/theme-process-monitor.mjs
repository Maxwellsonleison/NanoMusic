// macOS read-only process attribution. No privileges, private WebKit APIs or process mutation.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { macProcesses, macCoalition } from "./native-host-evidence.mjs";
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
async function save() {
  // The runner reads this file while monitoring is still active.
  await writeFile(output + ".tmp", JSON.stringify(result, null, 2));
  await rename(output + ".tmp", output);
}
await save();
async function identity(pid) {
  const result = await exec("/usr/bin/lsappinfo", [
    "info",
    "-long",
    "-app",
    String(pid),
  ], { timeout: 2000 }).catch(() => null);
  return result && macCoalition(result.stdout, pid);
}
const bindings = new Map();
let lastVerify = 0, hostBirth;
try {
  while (Date.now() - result.startedAt < duration) {
    const processes = await macProcesses();
    const host = processes.find(
      (p) => p.pid === hostPid && path.basename(p.command) === "nanomusic",
    );
    if (!host || hostBirth && host.birth !== hostBirth) {
      result.stopReason = "host exited or changed identity";
      break;
    }
    hostBirth = host.birth;
    const now = Date.now();
    if (now - lastVerify >= result.plan.verifyEveryMs) {
      const owner = await identity(hostPid);
      if (!owner) {
        if (now - result.startedAt > 30000)
          throw Error("No verified host coalition");
        await new Promise((resolve) => setTimeout(resolve, 2000));
        continue;
      }
      bindings.clear();
      const members = [];
      for (const p of processes.filter(
        (p) => p.pid === hostPid || /WebKit\.(WebContent|GPU)/.test(p.command),
      )) {
        const id = await identity(p.pid);
        if (!id || id.coalitionId !== owner.coalitionId) {
          continue;
        }
        const kind =
          p.pid === hostPid
            ? "host"
            : /WebKit\.GPU/.test(p.command)
              ? "gpu"
              : "renderer";
        const member = { ...id, kind, birth: p.birth };
        bindings.set(p.pid, { ...member, verifiedAt: now });
        members.push(member);
      }
      result.verifications.push({ at: now, host: owner, members });
      lastVerify = now;
    }
    result.samples.push({
      at: now,
      processes: processes
        .filter((p) => bindings.get(p.pid)?.birth === p.birth)
        .map((p) => ({
          pid: p.pid,
          rssKiB: p.rssKiB,
          cpuTime: p.cpuTime,
          ...bindings.get(p.pid),
        })),
    });
    await save();
    await new Promise(resolve => setTimeout(resolve, Math.max(0, result.plan.intervalMs - (Date.now() - now))));
  }
} catch (error) {
  result.errors.push(String(error));
  process.exitCode = 1;
} finally {
  result.endedAt = Date.now();
  await save();
}
