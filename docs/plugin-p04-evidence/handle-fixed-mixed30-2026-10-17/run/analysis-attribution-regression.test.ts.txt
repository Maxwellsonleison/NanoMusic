import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// A foreign WebKit peer can share the host's coalition. Its large RSS must
// neither become a page peak nor silently disappear from attribution limits.
function runAnalysis(extra: boolean, binding?: Record<string, unknown>) {
  const root = mkdtempSync(path.join(tmpdir(), "nanomusic-pid-attribution-"));
  const put = (file: string, value: unknown) => writeFileSync(path.join(root, file), JSON.stringify(value));
  try {
    mkdirSync(path.join(root, "native-coexistence"));
    mkdirSync(path.join(root, "observations"));
    put("native-coexistence/soak.json", { startedAt: 1, endedAt: 4, samples: [], rotations: [], recovery: [], errors: [] });
    put("soak-plan-before-run.json", { durationMs: 3, sampleEveryMs: 1, rotations: [], recoveryMs: 0 });
    put("observations/observations.json", { rendererPid: 10, samples: [], gcEvents: [], errors: [] });
    const owned = [{ kind: "host", pid: 1, rssKiB: 1024 }, { kind: "renderer", pid: 10, rssKiB: 2048 }, { kind: "gpu", pid: 20, rssKiB: 3072 }];
    put("coalition-process-samples.json", { hostPid: 1, samples: [
      { at: 2, processes: owned },
      { at: 3, processes: extra ? [...owned, { kind: "renderer", pid: 30, rssKiB: 99999999 }, { kind: "gpu", pid: 40, rssKiB: 88888888 }] : owned },
    ] });
    const args = ["scripts/extensions/native-coexistence-soak-analysis.mjs", "--input", root, "--observations", path.join(root, "observations"), "--output", path.join(root, "result.json")];
    if (binding) { put("bindings.json", binding); args.push("--bindings", path.join(root, "bindings.json")); }
    const processResult = spawnSync(process.execPath, args, { encoding: "utf8" });
    return { status: processResult.status, stderr: processResult.stderr, result: processResult.status === 0 ? JSON.parse(readFileSync(path.join(root, "result.json"), "utf8")) : null };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test("unambiguous single PID per role remains usable without a binding file", () => {
  const run = runAnalysis(false);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.result.groups.renderer.maximumMiB, 2);
});
test("same-role peers fail closed instead of becoming an application RSS peak", () => {
  const run = runAnalysis(true);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Ambiguous renderer PIDs/);
});
test("explicit PID series exclude peers but preserve their unresolved identity", () => {
  const run = runAnalysis(true, { host: 1, renderer: 10, gpu: 20 });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.result.groups.renderer.maximumMiB, 2);
  assert.equal(run.result.groups.gpu.maximumMiB, 3);
  assert.deepEqual(run.result.processAttribution.additionalPids, [30, 40]);
  assert.match(run.result.processAttribution.scope, /not proven unrelated/);
});
test("explicit bindings cannot substitute a different page for the observed page", () => {
  const run = runAnalysis(true, { host: 1, renderer: 30, gpu: 20 });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /Bindings must match observed host\/page/);
});
