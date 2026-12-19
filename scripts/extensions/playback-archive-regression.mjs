// Exercise frozen rows through the release decoder and check that the
// ordinary tool cannot bypass read-only archival either.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { verifySafeCopy, binary, RepositoryClient, seedInterruptedStore } from "./acceptance-support.mjs";

const release = process.argv[2];
if (!release) throw Error("Pass a theme_tool executable built without debug assertions");
const root = await mkdtemp(path.join(tmpdir(), "nano-playback-"));
const store = path.join(root, "state.sqlite");
const copy = path.join(root, "restored.sqlite");
const client = new RepositoryClient(store);
function run(...requests) {
  const input = requests.map((request, id) => JSON.stringify({ id, request })).join("\n") + "\n";
  const lines = execFileSync(release, ["repository", store], { input, encoding: "utf8" });
  const responses = lines.trim().split("\n").map(line => JSON.parse(line));
  assert.equal(responses.length, requests.length);
  return responses;
}

try {
  await client.request({ op: "snapshot" });
  await client.close();
  const seeded = await seedInterruptedStore(store);
  const { id, digest } = seeded;
  await writeFile(path.join(root, "retired.nmtheme"), "not an accepted archive");
  const instance = "retired";
  const snapshot = { op: "snapshot" };
  const target = { id, digest, revision: 0 };
  const [first, ...denied] = run(snapshot,
    { op: "configure", ...target, grants: [], settings: {} },
    { op: "preset", ...target, preset: "default" },
    { op: "activate", ...target, settings: {} },
    { op: "openPlayback", ...target, slot: "effect" },
    { op: "close", instance },
    ...["healthy", "playbackFailed"].map(op => ({ op, instance, revision: 0 })),
    ...["closed", "failed", "healthy"].map(outcome => ({ op: "playbackResult", instance, outcome })),
    { op: "restorePlayback", ...target },
  );
  assert.ok(denied.every(message => message.error?.code === "INVALID_PACKAGE"));
  const { state, runtime, reports } = first.result;
  assert.ok(state.safeMode);
  assert.ok(!("instances" in runtime) && !("playbackEpochs" in runtime));
  assert.equal(state.packages[0].enabled, false);
  assert.deepEqual(state.packages[0].versions[0].grants, []);
  assert.deepEqual(reports[digest], { digest, files: [], archivedFormat: 2 });
  for (const key of ["skin", "effect", "lyrics", "preset"]) assert.equal(state.desired[key], null);
  const fixture = spawnSync(release, ["playback-fixture", store], { input: "", encoding: "utf8" });
  assert.equal(fixture.status, 1);
  assert.equal(JSON.parse(fixture.stderr).field, "args");
  const standard = execFileSync(binary, ["repository", store], {
    input: [snapshot, { op: "inspect", path: path.join(root, "retired.nmtheme") },
      { op: "playbackResult", instance, outcome: "closed" }].map((request, id) => JSON.stringify({ id, request })).join("\n") + "\n",
    encoding: "utf8",
  });
  const [ordinary, oldImport, close] = standard.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(ordinary.result.reports[digest], reports[digest]);
  assert.ok(["INVALID_PACKAGE", "INCOMPATIBLE"].includes(oldImport.error?.code));
  assert.equal(close.error?.code, "INVALID_PACKAGE");
  const [reopened] = run(snapshot);
  assert.deepEqual(reopened.result.state.desired, state.desired);
  const restored = JSON.parse(execFileSync(release, ["restore-playback", store, copy], { encoding: "utf8" }));
  assert.deepEqual(restored, { packages: 1, safeMode: true });
  await verifySafeCopy(copy, seeded);
  const previous = new RepositoryClient(copy);
  try {
    const result = await previous.request(snapshot);
    assert.deepEqual(result.state.desired, state.desired);
    assert.ok(result.state.safeMode);
    assert.ok(!result.state.packages[0].enabled);
    assert.ok(result.state.packages[0].versions.every(v => !v.grants.length));
    assert.ok(!("instances" in result.runtime));
  } finally {
    await previous.close();
  }
  assert.deepEqual(run(snapshot)[0].result.state.desired, state.desired);
  console.log("PASS interrupted playback, release archive, retired IPC, safe offline copy and unchanged source");
} finally {
  await client.close();
  await rm(root, { recursive: true, force: true });
}
