// Re-evaluate the independent Windows receipts. No inferred cross-platform release verdict.
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import policy from "./acceptance-policy.v1.json" with { type: "json" };
import { verifyRendererCoverage } from "./webview2-process-observation.mjs";
import { evaluateAcceptance } from "./theme-acceptance-evaluate.mjs";
import { evaluateFollowup } from "./theme-followup-evaluate.mjs";
import { evaluateNativeCoexistence } from "./native-coexistence-evaluate.mjs";
import { productionHostEvidence } from "./production-host-evidence.mjs";
import { verifyDesktop, verifyProductionSoak, verifyRecoveryBoot, verifyRendererCycles, verifyReleasedRepository } from "./native-host-evidence.mjs";

const saver = "a1841308-3541-4fab-bc81-f71556f20b4a";
const sha = /^[0-9a-f]{64}$/;
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
};

function verifyMonitor(m) {
  assert.deepEqual(m.errors, []);
  assert.equal(m.intervalMs, 2000);
  assert.ok(m.hostPid > 0 && m.endedAt > m.startedAt);
  assert.ok(m.samples.every(({ at, processes }, i) => (!i || at > m.samples[i - 1].at) &&
    processes[0]?.kind === "host" && processes[0].pid === m.hostPid &&
    processes[0].startedAt === m.samples[0].processes[0].startedAt));
  assert.ok(m.samples[0]?.at >= m.startedAt && m.samples.at(-1).at <= m.endedAt);
  assert.equal(m.rendererSamples, verifyRendererCoverage(m), "WebView2 sample count mismatch");
}

// Compare the same windows used in the original 60-cycle observation. Working
// sets include shared pages. A positive delta alone does not prove a leak.
export function workingSets(m) {
  verifyMonitor(m);
  return Object.fromEntries(["host", "renderer", "gpu"].map(kind => {
    const rows = m.samples.map(row => row.processes.filter(p => p.kind === kind)).filter(row => row.length);
    const key = p => p.pid + "/" + p.startedAt;
    assert.ok(rows.length >= 30 && rows.length >= 0.8 * m.samples.length &&
      rows.every(row => new Set(row.map(key)).size === row.length &&
        row.every(p => p.pid > 0 && p.startedAt > 0 && Number.isFinite(p.rssKiB) && p.rssKiB > 0)),
      "Invalid or insufficient " + kind + " samples");
    // WebView2 can briefly start a second GPU process. One and only one
    // identity must occur in every observed row. Never splice PIDs or add RSS.
    const groups = [...Map.groupBy(rows.flat(), key).values()];
    const continuous = groups.filter(group => group.length === rows.length);
    assert.ok(continuous.length === 1 && (kind === "gpu" || groups.length === 1),
      "Changed or ambiguous " + kind + " identity");
    const [samples] = continuous;
    const additional = groups.filter(group => group !== samples).map(group => ({
      pid: group[0].pid, startedAt: group[0].startedAt, samples: group.length,
      peak: Math.max(...group.map(p => p.rssKiB / 1024)),
    }));
    const values = samples.map(p => p.rssKiB / 1024);
    const warm = median(values.slice(10, 20)), tail = median(values.slice(-10));
    return [kind, { pid: samples[0].pid, startedAt: samples[0].startedAt, samples: samples.length,
      warm, tail, delta: tail - warm, peak: Math.max(...values), additional }];
  }));
}

export function compareTrials(trials) {
  assert.equal(trials.length, 6);
  const order = ["cycles", "control", "control", "cycles", "cycles", "control"];
  const ids = new Set();
  for (const [i, t] of trials.entries()) {
    assert.equal(t.arm, order[i]);
    assert.equal(t.round, 1 + Math.floor(i / 2));
    assert.equal(t.musicSha256, trials[0].musicSha256);
    assert.match(t.musicSha256, sha);
    assert.ok(!ids.has(t.id) && (!i || trials[i - 1].end <= t.start), "Reused or overlapping trial");
    ids.add(t.id);
  }
  const roles = {};
  for (const kind of ["host", "renderer", "gpu"]) {
    const series = arm => trials.filter(t => t.arm === arm).map(t => t.MiB[kind].delta);
    const cycles = series("cycles"), control = series("control");
    const paired = cycles.map((v, i) => v - control[i]);
    roles[kind] = { cycles, control, paired, medianPaired: median(paired) };
  }
  return { trials, deltaMiB: roles, diagnosticOnly: true };
}

function trial(read, digest, baseline, round, arm) {
  const prefix = "build-" + arm + (round > 1 ? "-" + round : "") + "/";
  const get = name => read(prefix + name);
  const l = get("launcher");
  assert.equal(l.status, "passed", l.error);
  const b = get("build"), t = get("trial");
  const r = get("plugin-renderer/result"), m = get("memory");
  assert.equal(t.commit, baseline.commit);
  assert.equal(t.round, round);
  assert.equal(t.arm, arm);
  assert.match(t.before, /^[0-9a-f-]{36}$/);
  assert.ok(baseline.scheme.toLowerCase().includes(t.before) && t.before === t.after);
  assert.equal(l.memoryExitCode, 0);
  assert.equal(l.engine, "WebView2");
  assert.equal(l.identifier, b.identifier);
  assert.equal(b.binarySha256, digest(prefix + "nanomusic-renderer-qa.exe"));
  assert.equal(b.musicSha256, digest(prefix + "music/Renderer Continuity.wav"));
  assert.equal(l.binarySha256, b.binarySha256);
  assert.equal(b.cycles, 60);
  assert.equal(l.cycles, 60);
  assert.equal(b.control, arm === "control");
  assert.equal(l.control, b.control);
  assert.equal(r.passed, true);
  verifyDesktop(r.desktop, b.identifier, "win32");
  verifyRendererCycles(r, 60, b.control);
  verifyReleasedRepository(l.repository, b.control);
  assert.equal(l.checkpoint.stage, "idle");
  assert.equal(l.checkpoint.cycle, 60);
  assert.ok(r.end.time > r.timeline[0].time && r.end.draws > r.timeline[0].draws &&
    r.end.elapsedMs >= 60 * 3000 && m.endedAt - m.startedAt >= r.end.elapsedMs);
  return { round, arm, id: b.identifier, musicSha256: b.musicSha256,
    start: m.startedAt, end: m.endedAt, cycles: r.completedCycles, live: r.themeImages.live, repository: l.repository, released: r.themeImages.released,
    elapsedMs: r.end.elapsedMs, draws: r.end.draws, samples: m.rendererSamples, MiB: workingSets(m) };
}

function soak(read) {
  const raw = read("soak/theme-p4/native-acceptance"), runtime = read("soak/theme-p4/production-runtime");
  verifyDesktop(runtime, read("soak/host-config").identifier, "win32");
  assert.deepEqual(read("soak/policy-before-run"), policy);
  const monitor = read("soak/webview-processes");
  verifyMonitor(monitor);
  const samples = monitor.samples.map(({ at, processes }) => ({ at, host: processes[0] }));
  const e = evaluateAcceptance(raw, policy, samples);
  const { longRun } = evaluateFollowup(raw.followup, policy, samples);
  verifyProductionSoak(longRun);
  for (const gate of [productionHostEvidence(raw, runtime, true).status, e.functional, e.renderComparison,
    e.managedResources, e.protocolConformance.status, e.hostRssTrend.status]) assert.equal(gate, "passed");
  return { wallMs: longRun.wallElapsedMs, hostGrowthMiB: longRun.hostRssTrend.growthMiB,
    switchingGrowthMiB: e.hostRssTrend.growthMiB, rendererSamples: monitor.rendererSamples };
}

function matrix(read) {
  const raw = read("matrix/native-coexistence/result");
  verifyDesktop(raw.runtime, read("matrix/host-config").identifier, "win32");
  const gate = evaluateNativeCoexistence(raw, read("matrix/host-samples"), policy, "win32");
  assert.equal(gate.functional, "passed within owned native fixture matrix");
  for (const status of [gate.faultCleanup, gate.nativeWebDocumentAndBridge, gate.resourceCycles,
    gate.hostRss.status]) assert.equal(status, "passed");
  return { backgrounds: raw.cases.length, groups: raw.results.length,
    faults: raw.injectedEffectContextFailures, switches: raw.resourceSelections.length };
}

function candidate(read, stock, stage) {
  const r = read(stage + "/report");
  if (r.passed === false) throw Error(r.failure?.split("\n")[0] ?? "Native candidate failed");
  assert.equal(r.passed, true);
  assert.equal(r.buildRef, stock.commit);
  assert.equal(r.binarySha256, stock.binarySha256);
  assert.equal(r.identifier, stock.identifier);
  assert.equal(r.platform, "win32");
  verifyDesktop({ ...r.engine, id: r.identifier }, stock.identifier, "win32");
  assert.equal(r.desktop.isWindows, true);
  assert.ok(r.checks.every(c => c.passed === true));
  const online = ["downloads", "lyrics"].includes(stage);
  assert.equal(r.mode, online ? stage : "playback");
  assert.equal(r.checks.length, online ? 6 : 8);
  const p = r.playback;
  assert.ok(p.upgraded && p.after > p.before);
  if (stage === "downloads") assert.ok(p.downloadedBytes > 0);
  if (stage === "lyrics") assert.equal(p.lyricsSaved, true);
  if (!online) assert.ok(p.source && p.lyric === "播放继续" && p.videoTime > 0);
  if (stage === "energy") {
    const power = read("energy/power");
    assert.equal(power.before, saver);
    assert.equal(power.after, saver);
    assert.ok(r.checks.every(check => check.scheme === saver), "Power saver interrupted");
    assert.ok(power.original && power.restored === power.original);
    return { checks: r.checks.length, power };
  }
  return { checks: r.checks.length, pid: r.pid, binarySha256: r.binarySha256, playback: p };
}

function recovery(read, stock) {
  const e = read("recovery/recovery-evaluation");
  assert.equal(e.status, "passed");
  assert.equal(e.binarySha256, stock.binarySha256);
  assert.equal(e.identifier, stock.identifier);
  assert.ok(e.immutableBackup && e.safeCopy);
  assert.deepEqual(e.boots.map(b => b.stage), ["first", "resume", "restart"]);
  let previous;
  for (const b of e.boots) {
    const r = read("recovery/" + b.stage + "/report");
    assert.ok(r.passed && r.pid === b.pid && b.quarantined === 1 && r.mode === "recovery");
    assert.equal(r.binarySha256, stock.binarySha256);
    verifyDesktop(r.recovery, stock.identifier, "win32");
    verifyRecoveryBoot(r.recovery, b.stage, previous);
    previous = r.recovery.after;
    assert.equal(b.revision, previous.state.revision);
  }
  return { revisions: e.boots.map(b => b.revision), immutableBackup: e.immutableBackup, safeCopy: e.safeCopy };
}

export function summarize(checks) {
  const sections = {};
  for (const [name, check] of Object.entries(checks)) {
    try {
      sections[name] = { status: "passed", ...check() };
    } catch (error) {
      sections[name] = { status: error.code === "ENOENT" ? "pending" : "failed", reason: error.message };
    }
  }
  const names = status => Object.keys(sections).filter(k => sections[k].status === status);
  const failed = names("failed"), pending = names("pending");
  return { status: failed.length ? "failed" : pending.length ? "pending" : "passed", failed, pending, sections };
}

export function windowsReport(root) {
  const json = file => JSON.parse(readFileSync(file, "utf8"));
  const baseline = json(path.join(root, "baseline.json"));
  assert.match(baseline.commit, /^[a-f0-9]{40}$/);
  const read = name => {
    const file = path.join(root, name + ".json");
    assert.ok(statSync(file).mtimeMs >= baseline.started, "Stale evidence: " + name);
    return json(file);
  };
  const digest = name => createHash("sha256").update(readFileSync(path.join(root, name))).digest("hex");
  let verified;
  const stock = () => {
    if (verified) return verified;
    const b = read("stock/build");
    assert.equal(b.commit, baseline.commit);
    assert.deepEqual(b.features, ["plugin-release-candidate"]);
    assert.equal(b.binarySha256, digest("stock/nanomusic.exe"));
    verified = b;
    return b;
  };
  return { scope: "Windows WebView2", commit: baseline.commit, macOS: "separate",
    hasBattery: baseline.hasBattery,
    ...summarize({
      soak: () => soak(read), matrix: () => matrix(read),
      candidate: () => candidate(read, stock(), "candidate"),
      downloads: () => candidate(read, stock(), "downloads"),
      lyrics: () => candidate(read, stock(), "lyrics"),
      energy: () => candidate(read, stock(), "energy"),
      recovery: () => recovery(read, stock()),
      memory: () => compareTrials([1, 2, 3].flatMap(round =>
        (round === 2 ? ["control", "cycles"] : ["cycles", "control"]).map(arm => trial(read, digest, baseline, round, arm)))),
    }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2]);
  const report = windowsReport(root);
  writeFileSync(path.join(root, "windows-summary.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ status: report.status, failed: report.failed, pending: report.pending }));
  if (report.status !== "passed") process.exitCode = 1;
}
