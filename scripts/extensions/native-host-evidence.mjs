import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Correlate IPC output with the newly generated application identifier.
// The user agent supplements the native process checks, never replaces them.
export function verifyDesktop(report, identifier, platform) {
  assert.ok(identifier && report.id === identifier, "Unexpected desktop identifier");
  if (platform === "darwin") {
    assert.match(report.platform, /^Mac/);
    assert.match(report.userAgent, /AppleWebKit\//);
    assert.doesNotMatch(report.userAgent, /Chrome|Chromium|Edg\//);
    return "WKWebView";
  }
  assert.equal(platform, "win32");
  assert.match(report.platform, /^Win/);
  assert.match(report.userAgent, /Edg\//);
  return "WebView2";
}

// The sustained playback and short switching runs have separate RSS samples.
export function verifyProductionSoak(longRun) {
  assert.equal(longRun?.status, "passed", JSON.stringify(longRun));
  assert.equal(longRun.hostRssTrend?.status, "passed", JSON.stringify(longRun.hostRssTrend));
}

export function verifyRendererCycles(result, cycles, control) {
  assert.equal(result.completedCycles, cycles, "Incomplete renderer run");
  if (!control) assert.equal(result.releasedCycles, cycles, "Incomplete theme unloads");
  assert.equal(result.themeImages?.live, 0, "Missing or unreleased theme images");
  assert.equal(result.themeImages.released, control ? 0 : cycles, "Unexpected theme image release count");
}

export function verifyReleasedRepository(repo, control) {
  for (const key of ["packages", "versions", "files", "settings"]) {
    assert.equal(repo[key], 0, "Unexpected residual " + key);
  }
  assert.equal(repo.skin, null);
  // Removing a package keeps its version/digest identity for future imports.
  assert.equal(repo.identities, control ? 0 : 1);
}

export function verifyRecoveryBoot(result, stage, previous) {
  assert.equal(result.stage, stage);
  const { before, after } = result;
  assert.equal(before.state.safeMode, stage !== "restart");
  assert.equal(after.state.safeMode, stage === "first");
  assert.ok(before.runtime.sessionId && before.runtime.sessionId === after.runtime.sessionId);
  assert.ok(after.runtime.sequence > before.runtime.sequence);
  if (previous) {
    assert.notEqual(before.runtime.sessionId, previous.runtime.sessionId);
    assert.equal(before.state.revision, previous.state.revision, "Unexpected write on restart");
  }
  assert.equal(after.state.revision, before.state.revision + Number(stage === "resume"));
  assert.equal(result.rejected, "INCOMPATIBLE");
  assert.deepEqual(result.retired, ["configure", "activate", "preset", "openPlayback", "playbackResult"]);
}

// LC_ALL=C fixes the five fields emitted by macOS ps lstart. Preserve paths
// with spaces and distinguish a new process that recycled an observed PID.
export function parseMacProcesses(stdout) {
  return stdout.split("\n").flatMap(line => {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || !/^\d+$/.test(fields[0])) return [];
    const [pid, ppid, rss, cpuTime] = fields;
    return [{ pid: Number(pid), ppid: Number(ppid), rssKiB: Number(rss), cpuTime,
      birth: fields.slice(4, 9).join(" "), command: fields.slice(9).join(" ") }];
  });
}

export async function macProcesses() {
  const { stdout } = await promisify(execFile)("/bin/ps", [
    "-axo", "pid=,ppid=,rss=,time=,lstart=,comm=",
  ], { env: { ...process.env, LC_ALL: "C" }, maxBuffer: 8 * 1024 * 1024 });
  return parseMacProcesses(stdout);
}

export function macCoalition(stdout, pid) {
  const coalitionId = Number(stdout.match(/^\s*"LSApplicationMemberCoalitionIDKey"\s*=\s*(\d+)\s*$/m)?.[1]);
  const actual = Number(stdout.match(/^\s*"pid"\s*=\s*(\d+)\s*$/m)?.[1]);
  return actual === pid && Number.isSafeInteger(coalitionId) && coalitionId > 0
    ? { pid, coalitionId } : null;
}
