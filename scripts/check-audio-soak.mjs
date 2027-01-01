// Independent release check for audio-extensions-regression.mjs stdout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const complete = "Built-in, external and combined playback passed.";
const hour = 3600_000;

export function checkAudioSoak(log, installation) {
  const lines = log.trim().split(/\r?\n/);
  let payloadSha256;
  if (installation !== undefined) {
    assert.ok(installation && Array.isArray(installation.steps), "invalid installation report");
    const hashes = lines.filter(line => line.startsWith("QA SHA256 "));
    assert.equal(hashes.length, 1, "expected one executable digest");
    assert.match(hashes[0], /^QA SHA256 [a-f0-9]{64}$/i);
    payloadSha256 = hashes[0].slice("QA SHA256 ".length).toUpperCase();
    assert.equal(installation.installationPassed, true, "installation incomplete");
    const verified = installation.steps.filter(s => s.step === "verify" && s.product === "NanoMusic Audio QA");
    assert.equal(verified.length, 1, "expected one installed QA image");
    assert.equal(payloadSha256, verified[0].sha256, "tested binary differs from installed QA image");
  }
  assert.equal(lines.at(-1), complete, "missing successful teardown");
  assert.equal(lines.filter(line => line === complete).length, 1, "expected one run");
  const rows = lines.filter(line => line.startsWith("{")).map(line => JSON.parse(line));
  assert.ok(rows.length > 1, "missing telemetry");
  const first = rows[0], last = rows.at(-1);
  assert.ok(first.elapsedMs < 5000, "missing initial sample");
  assert.ok(new Set(first.ids).size === 4 && first.ids.length === 4 && first.ids.every(id => Number.isSafeInteger(id) && id > 0));
  assert.ok([44100, 48000, 96000].includes(first.rate));
  let maxGapMs = 0;
  for (const [index, row] of rows.entries()) {
    for (const key of ["elapsedMs", "positionMs", "handles", "minQueued", "maxDriftMs", "blocks", "totalUs", "worstUs"]) {
      assert.ok(Number.isSafeInteger(row[key]) && row[key] >= 0, key);
    }
    assert.ok(Number.isFinite(row.privateMiB) && row.privateMiB > 0);
    assert.ok(Number.isFinite(row.cpuSec) && row.cpuSec >= 0);
    assert.ok(row.handles && row.minQueued && row.blocks && row.totalUs);
    assert.deepEqual(row.ids, first.ids, "worker set changed");
    assert.equal(row.rate, first.rate);
    assert.equal(row.lookahead, 1);
    for (const key of ["underruns", "late", "rejected", "bypasses"]) assert.equal(row[key], 0, key);
    assert.deepEqual(row.faults, []);
    assert.equal(row.buckets.length, 6);
    assert.ok(row.buckets.every(n => Number.isSafeInteger(n) && n >= 0));
    assert.equal(row.buckets.reduce((a, b) => a + b), row.blocks);
    const elapsed = row.elapsedMs - first.elapsedMs;
    assert.ok(row.maxDriftMs < 500 && Math.abs(row.positionMs - first.positionMs - elapsed) < 500, "playback drift");
    assert.ok(Math.abs(Date.parse(row.utc) - Date.parse(first.utc) - elapsed) < 5000, "wall clock mismatch");
    if (!index) continue;
    const previous = rows[index - 1];
    const gap = row.elapsedMs - previous.elapsedMs;
    assert.ok(gap > 0 && gap <= 45_000, "telemetry gap");
    maxGapMs = Math.max(gap, maxGapMs);
    assert.ok(row.positionMs > previous.positionMs && row.blocks > previous.blocks, "processing stalled");
    assert.ok(row.buckets.every((n, i) => n >= previous.buckets[i]), "histogram reset");
    assert.ok(row.totalUs >= previous.totalUs && row.worstUs >= previous.worstUs && row.cpuSec >= previous.cpuSec, "counter reset");
  }
  const elapsedMs = last.elapsedMs - first.elapsedMs;
  const playedMs = last.positionMs - first.positionMs;
  const wallMs = Date.parse(last.utc) - Date.parse(first.utc);
  assert.ok(Math.min(elapsedMs, playedMs, wallMs) >= hour, "less than one hour");
  assert.ok(last.privateMiB - first.privateMiB < 32, "private memory growth");
  assert.ok(last.handles - first.handles < 24, "handle growth");
  const total = key => ({ first: first[key], peak: Math.max(...rows.map(r => r[key])), last: last[key] });
  return {
    ...(installation ? { payloadSha256 } : {}),
    startUtc: first.utc, endUtc: last.utc, elapsedMs, playedMs, wallMs, samples: rows.length, maxGapMs,
    rate: first.rate, processes: first.ids.length, handles: total("handles"), privateMiB: total("privateMiB"),
    cpuSec: +(last.cpuSec - first.cpuSec).toFixed(2), minQueued: Math.min(...rows.map(r => r.minQueued)),
    maxDriftMs: Math.max(...rows.map(r => r.maxDriftMs)), blocks: last.blocks, buckets: last.buckets,
    meanUs: +(last.totalUs / last.blocks).toFixed(2), worstUs: last.worstUs,
    underruns: last.underruns, late: last.late, rejected: last.rejected, bypasses: last.bypasses, faults: last.faults,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const installation = process.argv[3] && JSON.parse(readFileSync(process.argv[3], "utf8").replace(/^\uFEFF/, ""));
  console.log(JSON.stringify(checkAudioSoak(readFileSync(process.argv[2], "utf8"), installation), null, 2));
}
