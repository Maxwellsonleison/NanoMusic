// Build the fixture with the development tool. Drive the actual release
// request decoder in a separate binary compiled without debug assertions.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { approve, binary, install, RepositoryClient, seedInterruptedStore } from "./acceptance-support.mjs";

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
  const digest = await install(client, path.resolve("examples/themes/coexistence-minimal"));
  const { id } = client.state.packages[0];
  await approve(client, id, digest);
  await client.command("preset", { id, digest, preset: "default" });
  const desired = client.state.desired;
  await client.close();
  await seedInterruptedStore(store);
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
    input: [snapshot, { op: "inspect", path: path.resolve("examples/themes/coexistence-minimal") },
      { op: "playbackResult", instance, outcome: "closed" }].map((request, id) => JSON.stringify({ id, request })).join("\n") + "\n",
    encoding: "utf8",
  });
  const [ordinary, oldImport, close] = standard.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(ordinary.result.reports[digest], reports[digest]);
  assert.equal(oldImport.error?.code, "INCOMPATIBLE");
  assert.equal(close.error?.code, "INVALID_PACKAGE");
  const [reopened] = run(snapshot);
  assert.deepEqual(reopened.result.state.desired, state.desired);
  const restored = JSON.parse(execFileSync(release, ["restore-playback", store, copy], { encoding: "utf8" }));
  assert.deepEqual(restored, { packages: 1, safeMode: true });
  const previous = new RepositoryClient(copy);
  try {
    const result = await previous.request(snapshot);
    assert.deepEqual(result.state.desired, desired);
    assert.ok(result.state.safeMode);
    assert.ok(!result.state.packages[0].enabled);
    assert.deepEqual(result.state.packages[0].versions[0].grants, []);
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
