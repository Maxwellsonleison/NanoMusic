// Exercise the ordinary desktop IPC and a fresh app data directory on both platforms.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { build, preview } from "vite";
import { verifyDesktop, verifyRecoveryBoot } from "./native-host-evidence.mjs";
import { buildBinary, buildHost, launch, newOutput, receipt } from "./native-host-launch.mjs";

const windows = process.platform === "win32";
if (!windows && process.platform !== "darwin") throw Error("Windows or macOS required");
const output = await newOutput();
// Build the SDK and the private fixture tool independently. Never enable
// either tool feature on the process that handles real desktop IPC.
const sdk = await buildBinary(output, "plugin_sdk", { feature: "plugin-sdk" });
process.env.NANOMUSIC_THEME_TOOL_BINARY = await buildBinary(output, "theme_tool", { feature: "theme-tools" });
const { verifySafeCopy, binary, install, RepositoryClient, seedInterruptedStore, sleep } = await import("./acceptance-support.mjs");

const appData = windows ? process.env.APPDATA : path.join(homedir(), "Library/Application Support");
// Candidate metadata comes from a dedicated QA build, never from a user profile.
const candidateIndex = process.argv.indexOf("--candidate");
const candidateDir = candidateIndex < 0 ? null : process.argv[candidateIndex + 1];
if (candidateIndex >= 0) assert.ok(windows && candidateDir && path.isAbsolute(candidateDir));
const candidate = candidateDir && JSON.parse(await readFile(path.join(candidateDir, "build.json"), "utf8"));
if (candidate) assert.match(candidate.identifier, /^com\.nanomusic\.pluginqa\.closeout[0-9]+$/);
const profile = candidate
  ? path.join(appData, candidate.identifier)
  : await mkdtemp(path.join(appData, "com.nanomusic.recovery."));
// Fail before entering cleanup if the candidate profile already exists.
if (candidate) await mkdir(profile);
const identifier = path.basename(profile);
const store = path.join(profile, "extensions/state.sqlite");
const read = async file => JSON.parse(await readFile(file, "utf8"));

async function interruptPlayback() {
  await mkdir(path.dirname(store));
  const archive = path.join(output, "harbor.nmplugin");
  execFileSync(sdk, ["plugin-pack", "examples/plugins/harbor", archive]);
  const controlDir = path.join(output, "control");
  await cp("examples/plugins/harbor", controlDir, { recursive: true });
  const controlManifest = path.join(controlDir, "manifest.json");
  const control = "com.example.recovery-control";
  await writeFile(controlManifest, JSON.stringify({ ...await read(controlManifest), id: control }));
  const healthy = path.join(output, "control.nmplugin");
  execFileSync(sdk, ["plugin-pack", controlDir, healthy]);
  const client = new RepositoryClient(store);
  try {
    const damaged = await install(client, archive);
    const plugin = client.state.packages[0].id;
    await client.command("toggle", { id: plugin, enabled: true });
    await install(client, healthy);
    await client.command("toggle", { id: control, enabled: true });
    assert.ok(client.state.packages.every(p => p.enabled && !p.quarantined));
    await client.close();
    const fixture = await seedInterruptedStore(store);
    const db = new DatabaseSync(store);
    try {
      assert.equal(db.prepare("UPDATE files SET body=x'00' WHERE digest=? AND path='manifest.json'").run(damaged).changes, 1);
    } finally {
      db.close();
    }
    return { ...fixture, plugin, control };
  } finally {
    await client.close();
  }
}

function backup(id) {
  const db = new DatabaseSync(store, { readOnly: true });
  try {
    const row = db.prepare("SELECT body, checksum FROM playback_archive WHERE package=?").get(id);
    assert.ok(row?.checksum);
    return row;
  } finally {
    db.close();
  }
}

const outDir = path.join(output, "dist");
const boots = [];
async function fixtureBoot(exe, folder, stage) {
  await writeFile(path.join(outDir, "boot.json"), JSON.stringify({ id: identifier, stage }));
  await mkdir(folder);
  const child = launch(exe, folder);
  await once(child, "spawn");
  const exited = once(child, "exit");
  try {
    for (let attempt = 0; attempt < 180; attempt++) {
      assert.ok(child.exitCode === null && !child.signalCode, "Early desktop exit");
      const result = await receipt(folder, "host-recovery", "receipt");
      if (!result) { await sleep(250); continue; }
      return { result, pid: child.pid };
    }
    throw Error("Native recovery receipt timeout at " + stage);
  } finally {
    // Terminate only this isolated process. The first interruption must
    // happen while safe mode is still set, before any acknowledgement.
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    const [, signal] = await exited;
    assert.equal(signal, "SIGKILL");
  }
}

async function candidateBoot(folder, stage) {
  execFileSync(process.execPath, ["scripts/windows-native-regression.mjs", "--plugins"], {
    env: { ...process.env, NANOMUSIC_RECOVERY_STAGE: stage, NANOMUSIC_RECOVERY_ID: identifier,
      NANOMUSIC_WINDOWS_QA_OUTPUT: folder, NANOMUSIC_WINDOWS_QA_EXE: path.join(candidateDir, "nanomusic.exe") },
    stdio: "inherit", windowsHide: true,
  });
  const report = await read(path.join(folder, "report.json"));
  assert.equal(report.binarySha256, candidate.binarySha256);
  assert.equal(report.passed, true);
  assert.equal(report.identifier, identifier);
  return { result: report.recovery, pid: report.pid };
}

async function boot(exe, fixture, stage, previous) {
  const folder = path.join(output, stage);
  const { result, pid } = candidate
    ? await candidateBoot(folder, stage)
    : await fixtureBoot(exe, folder, stage);
  assert.ok(!result.failure, result.failure);
  const engine = verifyDesktop(result, identifier, process.platform);
  verifyRecoveryBoot(result, stage, previous);
  for (const { state, reports, runtime } of [result.before, result.after]) {
    assert.ok(!("instances" in runtime) && !("playbackEpochs" in runtime));
    assert.ok(!state.recovery && !state.journal);
    const control = state.packages.find(p => p.id === fixture.control);
    assert.ok(control.api2 && control.enabled && !control.quarantined);
    const old = state.packages.find(p => p.id === fixture.id);
    assert.equal(old.enabled, false);
    assert.ok(old.versions.every(v => v.grants.length === 0));
    assert.deepEqual(reports[fixture.digest], { digest: fixture.digest, files: [], archivedFormat: 2 });
    const bad = state.packages.find(p => p.id === fixture.plugin);
    assert.ok(bad.quarantined && !bad.enabled);
    assert.equal(bad.failures, 1, "Repeated startup must not count the same failure twice");
    assert.equal(control.failures, 0);
    for (const slot of ["skin", "effect", "lyrics", "preset"]) assert.equal(state.desired[slot], null);
  }
  boots.push({ stage, engine, pid, safeMode: result.after.state.safeMode,
    revision: result.after.state.revision,
    quarantined: result.after.state.packages.filter(p => p.quarantined).length });
  return result.after;
}

async function verifyCopy(fixture) {
  const copy = path.join(output, "restored.sqlite");
  const restored = JSON.parse(execFileSync(binary, ["restore-playback", store, copy]));
  assert.deepEqual(restored, { packages: 1, safeMode: true });
  await verifySafeCopy(copy, fixture);
}

let server;
try {
  const fixture = await interruptPlayback();
  let exe;
  if (!candidate) {
    const port = 1473;
    const url = "scripts/extensions/host-recovery.html";
    exe = await buildHost(output, {
      identifier, productName: "NanoMusic Recovery Acceptance",
      build: { devUrl: "http://127.0.0.1:" + port + "/" },
      app: { windows: [{ label: "main", title: "Recovery test", url, visible: false }] },
    });
    await build({ configFile: false, publicDir: false,
      define: { "import.meta.env.VITE_RECOVERY_ID": JSON.stringify(identifier) },
      build: { outDir, rollupOptions: { input: path.resolve(url) } } });
    server = await preview({ configFile: false, build: { outDir },
      preview: { host: "127.0.0.1", port, strictPort: true } });
  }
  const first = await boot(exe, fixture, "first");
  const original = backup(fixture.id);
  await verifyCopy(fixture);
  assert.deepEqual(backup(fixture.id), original);
  const resumed = await boot(exe, fixture, "resume", first);
  assert.deepEqual(backup(fixture.id), original);
  await boot(exe, fixture, "restart", resumed);
  assert.deepEqual(backup(fixture.id), original);
  await writeFile(path.join(output, "recovery-evaluation.json"),
    JSON.stringify({ identifier, binarySha256: candidate?.binarySha256, boots, immutableBackup: true, safeCopy: true, status: "passed" }, null, 2));
  console.log("PASS", process.platform, "native interruption, quarantine, archive, safe copy and restart");
} finally {
  if (server) await server.close();
  // Preserve the candidate profile for inspection. Only remove the mkdtemp fixture.
  if (!candidate) await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
