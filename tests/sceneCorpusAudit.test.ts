import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { auditSceneCorpus } from "../scripts/scene-corpus-audit.ts";

test("full corpus audit rejects absent Native evidence and cannot pass an empty directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "scene-native-audit-"));
  const source = path.join(root, "sources"), baselines = path.join(root, "native");
  await mkdir(source); await mkdir(baselines);
  try {
    const empty = await auditSceneCorpus(source, baselines);
    assert.equal(empty.status, "incomplete-native-evidence"); assert.equal(empty.discovered, 0);
    await mkdir(path.join(source, "123"));
    await writeFile(path.join(source, "123/project.json"), JSON.stringify({ type: "scene", title: "owned", file: "scene.json" }));
    await writeFile(path.join(source, "123/scene.json"), "{}");
    const report = await auditSceneCorpus(source, baselines);
    assert.equal(report.discovered, 1); assert.equal(report.currentNativeEvidence, 0);
    assert.deepEqual(report.registration.missing, ["123"]);
    assert.ok(report.issues.some(issue => issue.code === "NativeBaselineMetadataMissing"));
    // A populated manifest with fabricated hashes cannot satisfy the gate.
    await writeFile(path.join(baselines, "corpus.json"), JSON.stringify({ ...report.corpus,
      scenes: report.corpus.scenes.map(scene => ({ ...scene, sceneResourceHash: "stale" })) }));
    const stale = await auditSceneCorpus(source, baselines);
    assert.equal(stale.registration.manifestPresent, true);
    assert.equal(stale.status, "incomplete-native-evidence");
    assert.ok(stale.issues.some(issue => issue.code === "CorpusResourceHashMismatch"));
  } finally { await rm(root, { recursive: true }); }
});
