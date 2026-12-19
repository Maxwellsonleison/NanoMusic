import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
const { windowsReport, compareTrials, workingSets, idleMetrics, summarize } =
  await import("../../scripts/extensions/windows-playback-report.mjs");

function observations() {
  return { errors: [], intervalMs: 2000, hostPid: 10, startedAt: 1000, endedAt: 82000, rendererSamples: 40,
    samples: Array.from({ length: 40 }, (_, index) => ({
      at: 1000 + index * 2000,
      processes: ["host", "renderer", "gpu"].map((kind, role) => ({
        kind, pid: 10 + role, startedAt: 1000, rssKiB: (index + 1) * 1024,
      })),
    })) };
}

test("working set windows exclude startup and cannot combine changed or missing processes", () => {
  const m = observations();
  m.samples[0].processes[1].rssKiB = 999 * 1024;
  assert.deepEqual(workingSets(m).renderer, {
    pid: 11, startedAt: 1000, samples: 40, warm: 15.5, tail: 35.5, delta: 20, peak: 999, additional: [],
  });
  for (const change of [{ startedAt: 2000 }, { pid: 123 }, { rssKiB: 0 }]) {
    const copy = observations();
    Object.assign(copy.samples[20].processes[1], change);
    assert.throws(() => workingSets(copy));
  }
  assert.throws(() => workingSets({ ...m, rendererSamples: 39 }));
  const truncated = observations();
  for (const sample of truncated.samples.slice(-7)) sample.processes.splice(1, 1);
  assert.throws(() => workingSets({ ...truncated, rendererSamples: 33 }), /did not cover/);
  assert.throws(() => workingSets({ ...m, errors: ["monitor stopped"] }));
  assert.throws(() => workingSets({ ...m, samples: m.samples.slice(0, 20), rendererSamples: 20 }));
});

test("a concurrent GPU process is reported separately and cannot replace the continuous one", () => {
  const m = observations();
  const extra = { kind: "gpu", pid: 99, startedAt: 1000, rssKiB: 120 * 1024 };
  m.samples[12].processes.unshift({ ...extra });
  assert.throws(() => workingSets(m)); // Lost host at the head of the observation.
  m.samples[12].processes.shift();
  m.samples[12].processes.splice(2, 0, extra);
  const gpu = workingSets(m).gpu;
  assert.equal(gpu.pid, 12);
  assert.equal(gpu.peak, 40);
  assert.equal(gpu.delta, 20);
  assert.deepEqual(gpu.additional, [{ pid: 99, startedAt: 1000, samples: 1, peak: 120 }]);
  for (const sample of m.samples.slice(15)) sample.processes[2] = extra;
  assert.throws(() => workingSets(m), /ambiguous gpu/);
  const parallel = observations();
  for (const sample of parallel.samples) sample.processes.push(extra);
  assert.throws(() => workingSets(parallel), /ambiguous gpu/);
});

test("three paired deltas use the measured execution order without creating a memory gate", () => {
  const trials = ["cycles", "control", "control", "cycles", "cycles", "control"].map((arm, i) => ({
    id: String(i), arm, round: Math.floor(i / 2) + 1, musicSha256: "a".repeat(64), start: 2*i, end: 2*i+1,
    MiB: { ...workingSets(observations()), renderer: { delta: [30, 2, 5, 2, 1, 0][i] } },
  }));
  const result = compareTrials(trials);
  assert.equal(result.diagnosticOnly, true);
  assert.deepEqual(result.deltaMiB.renderer.paired, [28, -3, 1]);
  assert.equal(result.deltaMiB.renderer.medianPaired, 1);
  assert.throws(() => compareTrials(trials.slice(1)));
  for (const change of [{ arm: "control" }, { id: "3" }, { round: 2 }, { musicSha256: "b".repeat(64) }, { start: 0 }]) {
    const copy = structuredClone(trials);
    Object.assign(copy[4], change);
    assert.throws(() => compareTrials(copy));
  }
});

test("summary retains completed sections and distinguishes failure from missing evidence", () => {
  const checks = { soak: () => ({}), missing: () => { throw Object.assign(Error("missing"), { code: "ENOENT" }); } };
  assert.equal(summarize({ soak: checks.soak }).status, "passed");
  assert.equal(summarize(checks).status, "pending");
  const report = summarize({ ...checks, energy: () => { throw Error("not restored"); } });
  assert.equal(report.status, "failed");
  assert.equal(report.sections.soak.status, "passed");
  assert.deepEqual(report.pending, ["missing"]);
  assert.deepEqual(report.failed, ["energy"]);
});

test("candidate receipts must match the build and verify power saver throughout and restoration", () => {
  const root = mkdtempSync(path.join(tmpdir(), "nm-windows-report-"));
  const put = (name: string, data: object) => writeFileSync(path.join(root, name + ".json"), JSON.stringify(data));
  const commit = "a".repeat(40), identifier = "com.nanomusic.pluginqa.closeout123";
  const binarySha256 = createHash("sha256").update("candidate").digest("hex");
  const scheme = "a1841308-3541-4fab-bc81-f71556f20b4a";
  try {
    mkdirSync(path.join(root, "stock"));
    mkdirSync(path.join(root, "energy"));
    put("baseline", { commit, started: 1 });
    writeFileSync(path.join(root, "stock/nanomusic.exe"), "candidate");
    put("stock/build", { commit, identifier, binarySha256, features: ["plugin-release-candidate"] });
    const receipt = { identifier, binarySha256, buildRef: commit, mode: "playback", passed: true,
      engine: { platform: "Win32", userAgent: "Chrome/100 Edg/100" }, platform: "win32", desktop: { isWindows: true },
      checks: Array.from({ length: 8 }, () => ({ passed: true, scheme })),
      playback: { source: "audio", upgraded: "new", before: 1, after: 2, lyric: "播放继续", videoTime: 1 } };
    put("energy/report", receipt);
    assert.equal(windowsReport(root).sections.energy.status, "pending");
    const power = { original: "normal", before: scheme, after: scheme, restored: "normal" };
    put("energy/power", power);
    const valid = windowsReport(root);
    assert.equal(valid.macOS, "separate");
    assert.equal(valid.sections.energy.status, "passed");
    assert.equal(valid.status, "pending");
    assert.equal(valid.sections.memory.status, "pending");
    mkdirSync(path.join(root, "build-cycles"));
    put("build-cycles/launcher", { status: "failed", error: "renderer initialization failed" });
    assert.equal(windowsReport(root).sections.memory.status, "failed");
    for (const change of [{ before: "normal" }, { restored: scheme }]) {
      put("energy/power", { ...power, ...change });
      assert.equal(windowsReport(root).sections.energy.status, "failed");
    }
    put("energy/power", power);
    for (const change of [{ binarySha256: "wrong" }, { buildRef: "other" }, { passed: false }]) {
      put("energy/report", { ...receipt, ...change });
      assert.equal(windowsReport(root).sections.energy.status, "failed");
    }
    mkdirSync(path.join(root, "blocked", "restart"), { recursive: true });
    const playback = { task: "same", reason: "MEDIA_TEMPORARY", revision: 9, retries: 2, attempt: 1 };
    put("blocked/report", { ...receipt, mode: "blocked", checks: receipt.checks.slice(0, 6), playback });
    const restart = { ...receipt, mode: "blocked-restart", checks: receipt.checks.slice(0, 2) };
    put("blocked/restart/report", { ...restart, playback: { ...playback, attempt: 2 } });
    const network = windowsReport(root, true);
    assert.equal(network.sections.blocked.status, "passed");
    assert.equal(network.status, "pending");
    assert.deepEqual(network.pending, ["downloads", "lyrics"]);
    for (const change of [{ task: "another" }, { revision: 10 }, { retries: 0 }, { attempt: 1 }]) {
      put("blocked/restart/report", { ...restart, playback: { ...playback, attempt: 2, ...change } });
      assert.equal(windowsReport(root, true).sections.blocked.status, "failed");
    }
    receipt.checks[2].scheme = "normal";
    put("energy/report", receipt);
    assert.equal(windowsReport(root).sections.energy.status, "failed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only the expected identity survives the post-exit repository check", async () => {
  const { verifyReleasedRepository } = await import("../../scripts/extensions/native-host-evidence.mjs");
  const base = { packages: 0, versions: 0, files: 0, settings: 0, skin: null, identities: 1 };
  verifyReleasedRepository(base, false);
  verifyReleasedRepository({ ...base, identities: 0 }, true);
  for (const change of [{ packages: 1 }, { files: 1 }, { versions: 1 }, { settings: 1 },
    { skin: "old" }, { identities: 2 }]) {
    assert.throws(() => verifyReleasedRepository({ ...base, ...change }, false));
  }
  assert.throws(() => verifyReleasedRepository(base, true));
});

test("ten minute idle observation separates private commit and RSS and rejects incomplete release", () => {
  const first = observations();
  const samples = Array.from({ length: 410 }, (_, i) => ({
    at: 1000 + i * 2000, processes: first.samples[0].processes.map(p => ({
      ...p, privateKiB: (i < 40 ? 8 : i <= 100 ? 16 : 10) * 1024,
    })),
  }));
  const monitor = { ...first, endedAt: 821000, rendererSamples: samples.length, samples };
  const idle = Array.from({ length: 11 }, (_, i) => ({
    at: 203000 + i * 60000, elapsedMs: i * 60000, paused: true, time: 199, hidden: false,
    loads: 1, inputs: 0, resumes: 0, images: 0, packages: 0, staging: 0, layers: 0, skin: null,
  }));
  const result = { end: { at: 201000, elapsedMs: 198000, time: 198 }, idle };
  const { renderer } = idleMetrics(monitor, result);
  assert.equal(renderer.workingSet.idleChange, 0);
  assert.equal(renderer.privateCommit.activeGrowth, 8);
  assert.equal(renderer.privateCommit.idleChange, -6);
  assert.equal(renderer.privateCommit.residual, 2);
  for (const change of [{ inputs: 1 }, { resumes: 1 }, { paused: false }, { hidden: true }, { time: 201 }, { packages: 1 },
    { images: 1 }, { staging: 1 }, { layers: 1 }, { loads: 2 }, { elapsedMs: 599999 }]) {
    const copy = structuredClone(result);
    Object.assign(copy.idle[10], change);
    assert.throws(() => idleMetrics(monitor, copy));
  }
  assert.throws(() => idleMetrics(monitor, { ...result, idle: idle.slice(0, 10) }));
  samples[400].processes[1].privateKiB = 0;
  assert.throws(() => idleMetrics(monitor, result));
});
