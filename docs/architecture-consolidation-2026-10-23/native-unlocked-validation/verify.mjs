// Replays recorded evidence only; does not start apps or modify the workspace.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { evaluateNativeBoundary } from "../../../scripts/extensions/native-boundary-evaluate.mjs";
import { evaluateNativeCoexistence } from "../../../scripts/extensions/native-coexistence-evaluate.mjs";
import { evaluateComponentTiming } from "../../../scripts/extensions/theme-acceptance-evaluate.mjs";

const bytes = name => readFile(new URL(name, import.meta.url));
const json = async name => JSON.parse((name.endsWith(".gz") ? gunzipSync(await bytes(name)) : await bytes(name)).toString("utf8"));
for (const file of (await json("inventory.json")).files) {
  const data = await bytes(file.path);
  assert.equal(data.length, file.bytes, file.path);
  assert.equal(createHash("sha256").update(data).digest("hex"), file.sha256, file.path);
}
const result = await json("raw/boundary-result.json.gz");
const policy = await json("raw/boundary-policy-before-run.json");
assert.equal(createHash("sha256").update(await bytes("raw/boundary-policy-before-run.json")).digest("hex"), "d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832");
const boundary = evaluateNativeBoundary(result.soak,
  await json("raw/boundary-resource-receipts.json.gz"),
  await json("raw/boundary-input-inventory.json"),
  await json("raw/boundary-soak-plan-before-run.json"));
assert.deepEqual(boundary, await json("raw/boundary-unique-resource-evaluation.json"));
assert.deepEqual(boundary.missing, []);
const matrix = evaluateNativeCoexistence(result, await json("raw/boundary-host-process-samples.json.gz"), policy);
assert.deepEqual(matrix, await json("raw/boundary-evaluation.json"));
assert.equal(matrix.functional, "passed within owned native fixture matrix");
assert.equal(matrix.resourceCycles, "passed");
assert.equal(matrix.hostRss.status, "passed");
const timing = evaluateComponentTiming(await json("raw/timing-native-acceptance.json.gz"), policy);
assert.deepEqual(timing, await json("raw/timing-native-evaluation.json"));
assert.equal(timing.functional, "passed");
assert.equal(timing.renderComparison, "passed");
assert.equal(timing.releaseAcceptance, "pending");
const gpu = await json("raw/wkwebview-final.json");
assert.equal(gpu.status, "passed");
assert.equal(gpu.temporal.reduce((sum, value) => sum + value.checks.length, 0), 36);
assert.equal(gpu.sentinel.checks.length, 6);
const corpus = await json("corpus.json");
assert.equal(corpus.regressionStatus, "exact within local reference scope");
assert.equal(corpus.entries.length, 69);
assert.equal(new Set(corpus.entries.map(value => value.sceneId)).size, 69);
assert.equal(corpus.exactMatches, 276);
assert.deepEqual(corpus.compatibilityCounts, { "bounded-degradation": 64, pass: 4, unsupported: 1 });
assert(corpus.entries.every(value => value.sameInputs && value.sameCompatibility && value.samePreparedResourceIdentity && value.sameResourceAvailabilityFailures &&
  value.images.length === 4 && value.images.every(frame => /^[0-9a-f]{64}$/.test(frame.candidateSha256) && frame.candidateSha256 === frame.referenceSha256 && frame.exactMatch)));
console.log("Archive hashes, recorded native gates and 276 reported image hash pairs verified; no live run, source-PNG audit or product release verdict.");
