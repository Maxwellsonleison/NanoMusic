import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const { macCoalition, parseMacProcesses, verifyDesktop, verifyProductionSoak, verifyRecoveryBoot, verifyRendererCycles } =
  await import("../../scripts/extensions/native-host-evidence.mjs");

test("production soak requires a separate passing sustained host RSS measurement", () => {
  const run = { status: "passed", hostRssTrend: { status: "passed" } };
  verifyProductionSoak(run);
  assert.throws(() => verifyProductionSoak({ ...run, status: "failed" }));
  assert.throws(() => verifyProductionSoak({ status: "passed" }));
  for (const status of ["pending", "failed"]) {
    assert.throws(() => verifyProductionSoak({ ...run, hostRssTrend: { status } }));
  }
});

test("multi-cycle receipts account for every unload, including the zero-image control", () => {
  const run = { completedCycles: 60, releasedCycles: 60, themeImages: { live: 0, released: 60 } };
  verifyRendererCycles(run, 60, false);
  for (const change of [
    { completedCycles: 59 }, { releasedCycles: 59 }, { themeImages: undefined },
    { themeImages: { live: 1, released: 60 } }, { themeImages: { live: 0, released: 59 } },
  ]) assert.throws(() => verifyRendererCycles({ ...run, ...change }, 60, false));
  verifyRendererCycles({ completedCycles: 60, themeImages: { live: 0, released: 0 } }, 60, true);
  assert.throws(() => verifyRendererCycles(run, 60, true));
});

test("WKWebView receipt requires this application and a macOS WebKit runtime", () => {
  const report = { id: "unique", platform: "MacIntel", userAgent: "Mozilla/5.0 AppleWebKit/605.1.15" };
  assert.equal(verifyDesktop(report, "unique", "darwin"), "WKWebView");
  assert.throws(() => verifyDesktop(report, "stale", "darwin"));
  assert.throws(() => verifyDesktop({ ...report, userAgent: report.userAgent + " Chrome/100" }, "unique", "darwin"));
  assert.throws(() => verifyDesktop(report, "unique", "win32"));
  const win = { ...report, platform: "Win32", userAgent: "Mozilla/5.0 Chrome/132 Edg/132" };
  assert.equal(verifyDesktop(win, "unique", "win32"), "WebView2");
  assert.throws(() => verifyDesktop(win, "unique", "darwin"));
});

test("LaunchServices attribution requires the exact PID and a positive coalition", () => {
  const valid = '   "pid" = 47\n  "LSApplicationMemberCoalitionIDKey"=12\n';
  assert.deepEqual(macCoalition(valid, 47), { pid: 47, coalitionId: 12 });
  assert.equal(macCoalition(valid, 48), null);
  assert.equal(macCoalition(valid.replace("12", "0"), 47), null);
  assert.equal(macCoalition('"pid"=47', 47), null);
});

test("macOS process evidence retains birth time and paths containing spaces", () => {
  const rows = parseMacProcesses(
    "   47  22  2048  0:13.56 Tue Dec  1 12:00:00 2026 /Apps/Nano Music/nanomusic\n" +
    "   48   1  8192  0:05.00 Tue Dec  1 12:00:01 2026 /WebKit.WebContent\n",
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { pid: 47, ppid: 22, rssKiB: 2048, cpuTime: "0:13.56",
    birth: "Tue Dec 1 12:00:00 2026", command: "/Apps/Nano Music/nanomusic" });
  assert.notEqual(rows[0].birth, rows[1].birth);
});

test("recovery survives a second interruption and resumes only in a fresh desktop session", () => {
  const run = (stage: string, revision: number) => {
    const snapshot = (sequence: number, safeMode: boolean, rev: number) => ({
      state: { safeMode, revision: rev }, runtime: { sessionId: stage, sequence },
    });
    return { stage, rejected: "INCOMPATIBLE", retired: ["configure", "activate", "preset", "openPlayback", "playbackResult"],
      before: snapshot(1, stage !== "restart", revision),
      after: snapshot(2, stage === "first", revision + Number(stage === "resume")) };
  };
  const first = run("first", 8), resume = run("resume", 8), restart = run("restart", 9);
  verifyRecoveryBoot(first, "first");
  verifyRecoveryBoot(resume, "resume", first.after);
  verifyRecoveryBoot(restart, "restart", resume.after);
  assert.throws(() => verifyRecoveryBoot(resume, "resume", resume.before));
  assert.throws(() => verifyRecoveryBoot(restart, "restart", first.after));
  assert.throws(() => verifyRecoveryBoot({ ...restart, retired: [] }, "restart", resume.after));
  first.after.state.safeMode = false;
  assert.throws(() => verifyRecoveryBoot(first, "first"));
});

test("full WKWebView runner remains pending outside macOS", { skip: process.platform === "darwin" }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "wk-preflight-"));
  try {
    const out = path.join(dir, "results");
    assert.throws(() => execFileSync(process.execPath, ["scripts/extensions/theme-native-acceptance.mjs",
      "--production", "--soak", "--with-recovery", "--output", out]), { status: 2 });
    const result = JSON.parse(readFileSync(path.join(out, "native-unavailable.json"), "utf8"));
    assert.equal(result.status, "pending");
    assert.equal(result.actualPlatform, process.platform);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
