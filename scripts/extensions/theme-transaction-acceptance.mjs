// Kill only the private CLI at deterministic checkpoints. Read committed WAL
// state before restarting, so recovery cannot hide a half-written transaction.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RepositoryClient, install, packHarborFixture, seedInterruptedStore, sleep } from "./acceptance-support.mjs";

const output = process.argv[process.argv.indexOf("--output") + 1];
if (!process.argv.includes("--output") || !path.isAbsolute(output)) throw Error("--output absolute directory required");
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(os.tmpdir(), "nanomusic-transaction-"));
const results = [];
const phases = ["staged", "install-files", "before-install-commit", "after-install-commit",
  "cleanup", "safe-mode-commit", "archive-backup", "archive-commit"];

function stored(database) {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    const state = JSON.parse(db.prepare("SELECT body FROM state WHERE id=1").get().body);
    const archive = db.prepare("SELECT name FROM sqlite_master WHERE name='playback_archive'").get()
      ? db.prepare("SELECT body FROM playback_archive").get()?.body : undefined;
    return { state, archive };
  } finally {
    db.close();
  }
}

async function crash(phase, source) {
  const dir = path.join(root, phase);
  await mkdir(dir);
  const database = path.join(dir, "state.sqlite"), marker = path.join(dir, "checkpoint");
  const archive = phase.startsWith("archive-");
  let client = new RepositoryClient(database);
  try {
    const current = await install(client, source[0]);
    const id = client.state.packages[0].id;
    await client.command("toggle", { id, enabled: true });
    if (phase === "cleanup") await install(client, source[1]);
    await client.close();
    const historical = archive && await seedInterruptedStore(database);
    const before = stored(database);
    client = new RepositoryClient(database, {
      NANOMUSIC_THEME_TEST_CRASH_AT: phase, NANOMUSIC_THEME_TEST_CHECKPOINT: marker,
    });
    const trigger = async () => {
      await client.request({ op: "snapshot" });
      if (archive) throw Error("Missed archive checkpoint");
      if (phase === "safe-mode-commit") return client.command("safe", { enabled: true });
      return install(client, source[2]);
    };
    const pending = trigger().then(() => "completed", error => error.message);
    const deadline = Date.now() + 15000;
    while (await readFile(marker, "utf8").catch(() => "") !== phase) {
      const result = await Promise.race([pending, sleep(40)]);
      if (result !== undefined || Date.now() >= deadline) throw Error(phase + ": " + (result ?? "checkpoint timeout"));
    }
    await client.kill();
    await pending;
    const raw = stored(database);
    if (["staged", "install-files", "before-install-commit", "archive-backup"].includes(phase))
      assert.deepEqual(raw, before);
    // The interrupted store advances once for safe recovery and once for archiving.
    else assert.equal(raw.state.revision, before.state.revision + (archive ? 2 : 1));
    if (phase === "archive-commit") {
      assert.equal(raw.state.packages[1].enabled, false);
      assert.equal(raw.state.desired.preset, null);
      assert.equal(JSON.parse(raw.archive).preset, historical.desired.preset);
    }
    client = new RepositoryClient(database);
    const { state, reports } = await client.request({ op: "snapshot" });
    const plugin = state.packages[0];
    assert.ok(plugin.enabled && !plugin.quarantined);
    assert.equal(plugin.current, current);
    assert.equal(state.safeMode, archive || phase === "safe-mode-commit");
    if (archive) {
      assert.ok(state.packages[1].versions.every(v => !v.grants.length));
      const copy = JSON.parse(stored(database).archive);
      assert.equal(copy.preset, historical.desired.preset);
      assert.deepEqual(copy.versions.map(v => v.settings), historical.entry.versions.map(v => v.settings));
      assert.equal(state.revision, before.state.revision + 2);
    } else if (phase === "cleanup" || phase === "after-install-commit") {
      assert.equal(reports[plugin.candidate].plugin.version, "3.0.0");
      assert.equal(plugin.versions.length, 2);
    } else assert.equal(plugin.candidate, null);
    for (const entry of state.packages)
      for (const version of entry.versions) assert.ok(reports[version.digest]);
    results.push({ phase, passed: true, revision: state.revision, safeMode: state.safeMode });
    console.log("PASS crash at " + phase);
  } finally {
    if (!client.closed) await client.kill();
  }
}

try {
  const source = [packHarborFixture("examples/plugins/harbor", path.join(root, "current.nmplugin"))];
  for (const version of ["2.0.0", "3.0.0"]) {
    const dir = path.join(root, version);
    await cp("examples/plugins/harbor", dir, { recursive: true });
    const file = path.join(dir, "manifest.json");
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), version }));
    source.push(packHarborFixture(dir, dir + ".nmplugin"));
  }
  for (const phase of phases) await crash(phase, source);
  await writeFile(path.join(output, "transactions.json"), JSON.stringify({ platform: process.platform, results }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
