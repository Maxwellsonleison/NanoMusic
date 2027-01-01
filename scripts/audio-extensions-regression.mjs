// Run only against a separate, hidden QA build. No account or music library required.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, truncateSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";

const [app, sdk, playwright] = process.argv.slice(2);
const soak = Number(process.env.NM_AUDIO_SOAK_SECONDS ?? 0);
assert.ok(Number.isInteger(soak) && soak >= 0 && soak <= 86400);
const cycles = Number(process.env.NM_AUDIO_CYCLES ?? 0);
assert.ok(Number.isInteger(cycles) && cycles >= 0 && cycles <= 1000);
const manual = process.env.NM_AUDIO_MANUAL_DEVICE;
if (manual) {
  assert.match(manual, /^(sleep|hibernate|unplug)-(playing|paused)$/);
  assert.ok(process.stdin.isTTY && !soak && !cycles && process.env.NM_AUDIO_FAULTS !== "1",
    "manual device capture requires an interactive terminal and a separate run");
}
if (process.platform !== "win32" || !app || !sdk)
  throw Error("Expected Windows QA executable and audio-sdk.exe paths");
// Catch accidental selection of the user's ordinary installer or application before launch.
{
  const image = readFileSync(app);
  for (const marker of ["com.nanomusic.audioqa.extensions", "NanoMusic Audio QA", "--nanomusic-audio-wasm-v1"])
    assert.ok(image.includes(marker), "expected the isolated NanoMusic Audio QA build");
  console.log("QA SHA256", createHash("sha256").update(image).digest("hex"));
}
const { chromium } = await import(playwright ? pathToFileURL(path.resolve(playwright)).href : "playwright-core");
const root = mkdtempSync(path.join(tmpdir(), "nm-audio-test-"));
const profile = path.join(root, "webview");
const run = (...args) => execFileSync(sdk, args, { windowsHide: true, encoding: "utf8" });
const packages = {};
for (const name of ["wave", "smooth", "unity"]) {
  const key = path.join(root, name + ".key");
  const output = path.join(root, name + ".nmaudio");
  const source = "examples/audio-extensions/" + name;
  run("keygen", key);
  try { run("pack", source + ".json", source + ".wat", key, output); }
  finally { unlinkSync(key); }
  packages[name] = readFileSync(output, "utf8");
}

// 8 kHz mono silence. Never grant the parent of the media directory.
const media = mkdtempSync(path.join(root, "media-"));
const file = path.join(media, "silence.wav");
const seconds = manual ? 180 : 20 + soak;
const size = seconds * 16000;
const pcm = Buffer.alloc(44);
pcm.write("RIFF");
pcm.writeUInt32LE(size + 36, 4);
pcm.write("WAVEfmt ", 8);
[16, 65537, 8000, 16000, 1048578].forEach((value, i) => pcm.writeUInt32LE(value, 16 + i * 4));
pcm.write("data", 36);
pcm.writeUInt32LE(size, 40);
writeFileSync(file, pcm);
// Extend the brand-new file with silence without allocating hours of PCM in Node.
truncateSync(file, pcm.length + size);
const proc = spawn(app, [], {
  windowsHide: true, stdio: "ignore",
  env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=0 --mute-audio" },
});
// Only count our own audio workers. Exclude WebView subprocesses from the totals.
async function resources() {
  const script = `
    $workers = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${proc.pid}' |
      Where-Object { $_.CommandLine -like '*--nanomusic-audio-wasm-v1*' } |
      Select-Object -ExpandProperty ProcessId)
    $rows = @(Get-Process -Id (@(${proc.pid}) + $workers) -ErrorAction Stop |
      Select-Object Id,Handles,PrivateMemorySize64,CPU)
    ConvertTo-Json -InputObject $rows -Compress`;
  const { stdout } = await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", script],
    { windowsHide: true, timeout: 10000 });
  return JSON.parse(stdout);
}

// Fault injection is limited to a single worker of the isolated QA process.
// Hold a Windows process handle across validation, termination and exit.
async function exitOnlyWorker() {
  const script = `
    $ErrorActionPreference = "Stop"
    $parent = Get-Process -Id ${proc.pid}
    $workers = @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${proc.pid}' |
      Where-Object { $_.CommandLine -like '*--nanomusic-audio-wasm-v1*' })
    if ($workers.Count -ne 1) { throw 'Expected a single QA worker' }
    $worker = Get-Process -Id $workers[0].ProcessId
    $null = $worker.Handle
    if ($worker.Path -ne $parent.Path -or !$worker.Path -or $worker.StartTime -lt $parent.StartTime) {
      throw 'Unexpected QA worker identity'
    }
    $worker.Kill()
    if (!$worker.WaitForExit(3000)) { throw 'Worker stuck' }`;
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-Command", script],
    { windowsHide: true, timeout: 10000 });
}

async function faultRecovery(invoke, ids, list) {
  const send = (action, args) => invoke("native_audio", { id: "faults", request: { action, ...args } });
  const snapshot = () => send("read", { visual: true });
  await send("prepare", { path: file });
  await send("level", { value: 0 });
  await send("configure", { backend: null, processors: [ids.smooth] });
  await send("play");
  await exitOnlyWorker();
  await wait(300);
  const dry = await snapshot();
  assert.ok(dry.playing && !dry.failed);
  assert.equal(dry.extensions.metrics.bypasses, 1);
  assert.equal(dry.extensions.metrics.faults[0][1], "worker-exit");
  await send("seek", { ms: 3500 });
  assert.equal((await resources()).length, 1, "seek restarted a failed node");
  assert.ok((await snapshot()).positionMs >= 3500);
  await send("pause");

  for (const mode of ["playing", "paused"]) {
    await send("seek", { ms: 8200 });
    await send("configure", { backend: ids.wave, processors: [] });
    if (mode === "playing") await send("play");
    await exitOnlyWorker();
    if (mode === "paused") await send("play");
    await wait(250);
    const parked = await snapshot();
    assert.equal(parked.extensionError, "worker-exit");
    assert.ok(!parked.failed && !parked.playing && !parked.ended && !parked.extensions);
    assert.ok(parked.positionMs >= 8199 && parked.positionMs < 14000);
    if (mode === "paused") assert.ok(Math.abs(parked.positionMs - 8200) <= 1);
    assert.ok((await list()).every(item => !item.attached));
    assert.equal((await send("play")).playing, false, "unacknowledged play must stay silent");
    await wait(180);
    assert.equal((await snapshot()).positionMs, parked.positionMs);
    const resumed = await send("resumeBuiltIn");
    assert.ok(resumed.playing && !resumed.extensionError && !resumed.extensions);
    await wait(450);
    const builtIn = await snapshot();
    assert.ok(builtIn.positionMs > parked.positionMs + 250);
    assert.equal(builtIn.analysis.rms, 0);
    await send("pause");
    console.log("Recovered", mode, parked.positionMs, builtIn.positionMs);
  }
  await send("release");
  assert.equal((await resources()).length, 1);
}

// Operator-driven only. This script never changes power state, devices or system volume.
async function captureDeviceLoss(invoke, ids, list) {
  const request = id => (action, args) => invoke("native_audio", { id, request: { action, ...args } });
  const send = request("device-loss");
  const read = () => send("read", { visual: false });
  await send("prepare", { path: file });
  await send("level", { value: 0 });
  await send("configure", { backend: ids.wave, processors: [ids.smooth, ids.unity] });
  await send("play");
  await wait(1000);
  const paused = manual.endsWith("-paused");
  const before = paused ? await send("pause") : await read();
  assert.ok(before.positionMs > 0 && before.playing === !paused && !before.failed);
  assert.deepEqual(before.extensions.metrics.faults, []);
  assert.equal((await resources()).length, 4);
  console.log("Ready for operator action", manual, new Date().toISOString(), before.rate, before.positionMs);
  let parked;
  for (let i = 0; i < 480; i++) {
    await wait(250);
    const frame = await read();
    assert.ok(!frame.ended && !frame.extensionError);
    if (frame.failed && !frame.extensions) { parked = frame; break; }
    if (!frame.failed) assert.equal(frame.playing, !paused);
    if (paused) assert.equal(frame.positionMs, before.positionMs);
  }
  assert.ok(parked && !parked.playing, "no confirmed device failure and release");
  if (paused) assert.equal(parked.positionMs, before.positionMs);
  await assert.rejects(send("play"), /device-lost/);
  await assert.rejects(send("resumeBuiltIn"), /no-recovery/);
  await wait(500);
  assert.equal((await read()).positionMs, parked.positionMs);
  assert.ok((await list()).every(item => !item.attached));
  assert.equal((await resources()).length, 1);
  await send("release");
  await assert.rejects(send("play"), /stale-session/);
  console.log("Parked", manual, new Date().toISOString(), parked.positionMs);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const reply = await terminal.question("Restore the test output. Type resume to request a silent built-in retry: ",
      { signal: AbortSignal.timeout(180000) });
    assert.equal(reply.trim(), "resume");
  } finally { terminal.close(); }
  const fresh = request("device-reopen");
  const opened = await fresh("prepare", { path: file });
  assert.ok(!opened.failed && !opened.playing && !opened.extensions);
  await fresh("level", { value: 0 });
  const seek = await fresh("seek", { ms: parked.positionMs });
  assert.ok(Math.abs(seek.positionMs - parked.positionMs) <= 1 && !seek.playing);
  await wait(250);
  assert.equal((await fresh("read", { visual: false })).positionMs, seek.positionMs);
  await fresh("play");
  await wait(600);
  const live = await fresh("read", { visual: true });
  assert.ok(live.playing && !live.failed && !live.extensions && live.positionMs > seek.positionMs);
  assert.equal(live.analysis.rms, 0);
  await fresh("release");
  assert.equal((await resources()).length, 1);
  console.log("Reopened", manual, new Date().toISOString(), live.rate, live.positionMs,
    "Attach separate OS or physical evidence for operator sign-off.");
}

async function endurance(send) {
  const begin = performance.now();
  const initialMs = (await send("read", { visual: false })).positionMs;
  let previous = 0, last, base, minQueued = Infinity, maxDrift = 0;
  let nextSample = 0;
  do {
    const frame = await send("read", { visual: true });
    const elapsed = performance.now() - begin;
    assert.ok(frame.playing && !frame.failed && !frame.extensionError, JSON.stringify(frame.extensionError));
    assert.equal(frame.analysis.rms, 0);
    assert.ok(frame.positionMs > previous, "playback stalled");
    assert.deepEqual(frame.extensions.metrics.faults, []);
    assert.equal(frame.underruns, 0);
    previous = frame.positionMs;
    minQueued = Math.min(minQueued, frame.extensions.queuedFrames);
    maxDrift = Math.max(maxDrift, Math.abs(previous - initialMs - elapsed));
    if (elapsed >= nextSample || elapsed >= soak * 1000) {
      const rows = await resources();
      assert.equal(rows.length, 4);
      const ids = rows.map(r => r.Id).sort();
      const sum = key => rows.reduce((s, r) => s + r[key], 0);
      last = { ids, handles: sum("Handles"), privateMiB: +(sum("PrivateMemorySize64") / 1048576).toFixed(2),
        cpuSec: +sum("CPU").toFixed(2) };
      base ??= last;
      assert.deepEqual(ids, base.ids);
      console.log(JSON.stringify({ utc: new Date().toISOString(), elapsedMs: Math.round(elapsed),
        positionMs: frame.positionMs, rate: frame.rate, ...last, minQueued,
        maxDriftMs: Math.round(maxDrift), underruns: frame.underruns, ...frame.extensions.metrics }));
      nextSample = elapsed + 30000;
    }
    if (elapsed >= soak * 1000) break;
    await wait(1000);
  } while (true);
  assert.ok(maxDrift < 500, "clock drift > 500 ms");
  assert.ok(last.privateMiB - base.privateMiB < 32, "private bytes grew by >=32 MiB");
  assert.ok(last.handles - base.handles < 24, "handle count grew by >=24");
}

async function repeatSessions(invoke, ids, list) {
  let baseline;
  for (let index = 0; index < cycles; index++) {
    const id = "repeat-" + index;
    const send = (action, args) => invoke("native_audio", { id, request: { action, ...args } });
    const opened = await send("prepare", { path: file });
    assert.ok(!opened.playing && !opened.extensions && !opened.extensionError);
    await send("level", { value: 0 });
    const processors = index % 2 ? [ids.smooth, ids.unity] : [ids.unity, ids.smooth];
    const start = await send("configure", { backend: ids.wave, processors });
    assert.deepEqual(start.extensions.metrics.faults, []);
    await send("play");
    await wait(120);
    await send("mix", { amounts: [0.4, 0.8], bypass: index % 3 === 0 });
    const ms = 1000 + (index * 317) % 12000;
    const positioned = await send("seek", { ms });
    assert.ok(positioned.playing && Math.abs(positioned.positionMs - ms) <= 100);
    await wait(180);
    const paused = await send("pause");
    assert.ok(!paused.failed && !paused.playing && paused.positionMs > ms);
    assert.equal(paused.underruns, 0);
    assert.deepEqual(paused.extensions.metrics.faults, []);
    if (index % 2) await send("stop");
    await send("release");
    await assert.rejects(send("play"), /stale-session/);
    assert.ok((await list()).every(item => !item.attached));
    if (!index || (index + 1) % 10 === 0 || index + 1 === cycles) {
      const rows = await resources();
      assert.equal(rows.length, 1, "worker survived release");
      const [host] = rows;
      baseline ??= host;
      console.log("Released", index + 1, host.Handles, host.PrivateMemorySize64);
      assert.ok(host.Handles - baseline.Handles < 24);
      assert.ok(host.PrivateMemorySize64 - baseline.PrivateMemorySize64 < 32 * 1048576);
    }
  }
}
let browser;
try {
  let port;
  for (let i = 0; i < 100 && proc.exitCode === null; i++) {
    await wait(200);
    try {
      port = parseInt(readFileSync(path.join(profile, "EBWebView", "DevToolsActivePort"), "utf8"));
      if (port) break;
    } catch { /* waiting for the isolated WebView */ }
  }
  assert.ok(port, "QA WebView unavailable");
  browser = await chromium.connectOverCDP("http://127.0.0.1:" + port);
  const page = browser.contexts()[0].pages()[0];
  await page.waitForSelector(".app-nav");
  const invoke = (name, args) => page.evaluate(([n, a]) => window.__TAURI_INTERNALS__.invoke(n, a), [name, args]);
  assert.equal(await invoke("plugin:app|identifier"), "com.nanomusic.audioqa.extensions");
  assert.ok((await invoke("desktop_platform")).audioExtensions);
  const title = "NanoMusic isolated audio test";
  const pick = promisify(execFile)("powershell.exe", [
    "-NoProfile", "-File", path.resolve("scripts/windows-native-window.ps1"), "-Action", "choose-folder",
    "-Directory", media, "-DialogTitle", title, "-ExpectedPid", String(proc.pid), "-WindowTitle", "NanoMusic Audio QA",
  ], { windowsHide: true, timeout: 16000 });
  const [chosen] = await Promise.all([invoke("plugin:dialog|open", { options: { directory: true, multiple: false, title } }), pick]);
  assert.equal(chosen, media);
  await invoke("scan_media_directory", { directory: media });
  const manage = request => invoke("audio_extensions", { request });
  const list = async () => (await manage({ action: "list" })).items;
  const ids = {};
  for (const item of await list()) {
    assert.equal(item.enabled, false, "no automatic execution on startup");
    assert.ok(["example.wave", "example.unity", "example.smooth"].includes(item.info.manifest.id));
    await manage({ action: "remove", digest: item.info.digest });
  }
  for (const [name, raw] of Object.entries(packages)) {
    const { digest, signer } = await manage({ action: "review", raw });
    await manage({ action: "install", raw, digest, signer });
    assert.equal((await list()).find(p => p.info.digest === digest).enabled, false);
    await manage({ action: "enable", digest });
    ids[name] = digest;
  }

  for (const [id, backend, processors] of [
    ["builtin", null, []], ["guest", ids.wave, []], ["combined", ids.wave, [ids.smooth, ids.unity]],
  ]) {
    const send = (action, args) => invoke("native_audio", { id, request: { action, ...args } });
    const start = await send("prepare", { path: file });
    assert.equal(start.durationMs, seconds * 1000);
    assert.equal(start.extensions, null);
    const config = { backend, processors };
    if (backend) {
      await send("configure", config);
      await assert.rejects(manage({ action: "remove", digest: backend }), /in-use/);
      await assert.rejects(send("configure", { ...config, backend: ids.unity }), /incompatible-backend/);
    }
    await send("level", { value: 0 });
    await send("play");
    await wait(1300);
    const live = await send("read", { visual: true });
    assert.ok(live.playing && live.positionMs >= 900 && live.positionMs < 3000);
    assert.equal(live.analysis.rms, 0);
    assert.equal(live.underruns, 0);
    assert.equal(live.extensions?.backend ?? null, backend);
    console.log(id, live.positionMs, live.rate, live.latencyMs, live.extensions?.metrics);
    if (processors.length) {
      assert.deepEqual(live.extensions.metrics.faults, []);
      assert.ok(live.extensions.metrics.blocks > 5);
      if (soak) await endurance(send);
      await assert.rejects(send("configure", config), /pause-required/);
      await send("mix", { amounts: [.4, 1], bypass: true });
    }
    const paused = await send("pause");
    await wait(100);
    assert.equal((await send("read", { visual: false })).positionMs, paused.positionMs);
    if (processors.length) {
      const swapped = await send("configure", { backend, processors: [...processors].reverse() });
      assert.deepEqual(swapped.extensions.amounts, [1, .4]);
      await send("mix", { amounts: [1, .4], bypass: false });
    }
    const target = seconds * 1000 - 300;
    const seek = await send("seek", { ms: target });
    assert.ok(Math.abs(seek.positionMs - target) <= 1 && !seek.playing);
    await send("play");
    await wait(650);
    assert.equal((await send("read", { visual: false })).ended, true);
    const stopped = await send("stop");
    assert.equal(stopped.extensions, null);
    assert.equal(stopped.positionMs, 0);
    await send("release");
    await assert.rejects(send("play"), /stale-session/);
    assert.ok((await list()).every(item => !item.attached));
    if (soak) assert.equal((await resources()).length, 1);
  }
  if (manual) await captureDeviceLoss(invoke, ids, list);
  if (process.env.NM_AUDIO_FAULTS === "1") await faultRecovery(invoke, ids, list);
  if (cycles) await repeatSessions(invoke, ids, list);
  for (const digest of Object.values(ids)) await manage({ action: "remove", digest });
  assert.deepEqual(await list(), []);
  console.log("Built-in, external and combined playback passed.");
} finally {
  await browser?.close();
  if (proc.exitCode === null) proc.kill();
}
