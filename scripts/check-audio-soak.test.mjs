import test from "node:test";
import assert from "node:assert/strict";
import { checkAudioSoak } from "./check-audio-soak.mjs";

// Synthetic telemetry only. Never used as release evidence.
function fixture() {
  return Array.from({ length: 121 }, (_, i) => ({
    utc: new Date(i * 30000).toISOString(), elapsedMs: i * 30000, positionMs: 1330 + i * 30000,
    ids: [1, 2, 3, 4], privateMiB: 34, handles: 800, cpuSec: i, rate: 48000, lookahead: 1,
    blocks: 66 + i * 1406, totalUs: 500 + i * 400000, worstUs: 500, buckets: [0, 66 + i * 1406, 0, 0, 0, 0],
    minQueued: 3328, maxDriftMs: 12, late: 0, underruns: 0, rejected: 0, bypasses: 0, faults: [],
  }));
}
const encode = rows => rows.map(row => JSON.stringify(row)).join("\n") + "\nBuilt-in, external and combined playback passed.\n";

test("summarizes one complete session without exporting process identifiers", () => {
  const summary = checkAudioSoak(encode(fixture()));
  assert.equal(summary.playedMs, 3600000);
  assert.equal(summary.processes, 4);
  assert.ok(!("ids" in summary));
});

test("requires an hour of both playback and wall time plus successful teardown", () => {
  const rows = fixture();
  assert.throws(() => checkAudioSoak(encode(rows.slice(1))));
  assert.throws(() => checkAudioSoak(encode(rows.slice(0, -1))));
  assert.throws(() => checkAudioSoak(encode(rows).split("Built-in")[0]));
  assert.throws(() => checkAudioSoak(encode(rows) + encode(rows)));
  rows.at(-1).positionMs -= 1;
  assert.throws(() => checkAudioSoak(encode(rows)));
  rows.splice(10, 1);
  rows.at(-1).positionMs += 1;
  assert.throws(() => checkAudioSoak(encode(rows)));
});

test("cannot hide a fault, stalled counter or changed worker behind a clean last sample", () => {
  for (const patch of [
    { ids: [1, 2, 3, 5] }, { rate: 44100 }, { faults: [["test", "worker-exit"]] },
    { utc: "invalid" }, { minQueued: 0 }, { maxDriftMs: 500 }, { blocks: 1 },
    { underruns: 1 }, { late: 1 }, { bypasses: 1 }, { rejected: 1 }, { totalUs: 0 },
  ]) {
    const rows = fixture();
    Object.assign(rows[17], patch);
    assert.throws(() => checkAudioSoak(encode(rows)), JSON.stringify(patch));
  }
});

test("enforces end-to-start memory and handle limits", () => {
  for (const patch of [{ handles: 824 }, { privateMiB: 66 }]) {
    const rows = fixture();
    Object.assign(rows.at(-1), patch);
    assert.throws(() => checkAudioSoak(encode(rows)));
  }
});

test("retest must match the actual lab installation, even if two builds share a version", () => {
  const sha256 = "AB".repeat(32);
  const report = { installationPassed: true, steps: [{ step: "verify", product: "NanoMusic Audio QA", sha256 }] };
  const log = encode(fixture());
  const line = "QA SHA256 " + sha256.toLowerCase() + "\n";
  assert.equal(checkAudioSoak(line + log, report).payloadSha256, sha256);
  assert.throws(() => checkAudioSoak(log, report));
  assert.throws(() => checkAudioSoak(line + log, null));
  assert.throws(() => checkAudioSoak(line + line + log, report));
  assert.throws(() => checkAudioSoak(line.replace("ab", "cd") + log, report));
  assert.throws(() => checkAudioSoak(line + log, { ...report, installationPassed: false }));
  assert.throws(() => checkAudioSoak(line + log, { ...report, steps: [{ step: "verify", product: "NanoMusic", sha256 }] }));
});
