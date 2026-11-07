import { execFile } from "node:child_process";
import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { webView2Sample } from "./webview2-process-observation.mjs";

const [pid, executable, profile, output, duration] = process.argv.slice(2);
const hostPid = Number(pid);
const durationMs = Number(duration);
if (process.platform !== "win32" || !Number.isSafeInteger(hostPid) || hostPid < 1
  || ![executable, profile, output].every(value => value && path.isAbsolute(value))
  || !Number.isSafeInteger(durationMs) || durationMs <= 0) {
  throw Error("Windows and PID, executable, profile, output and duration are required");
}

const exec = promisify(execFile);
const intervalMs = 2000;
const startedAt = Date.now();
const observation = { hostPid, startedAt, intervalMs, samples: [], errors: [] };
const query = `
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.Encoding]::UTF8
  $rows = @(Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = ${hostPid} OR Name = 'msedgewebview2.exe'" | ForEach-Object {
    if ($_.CreationDate) {
      [pscustomobject]@{
        pid = [int]$_.ProcessId
        parentPid = [int]$_.ParentProcessId
        startedAt = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()
        name = $_.Name
        executable = $_.ExecutablePath
        commandLine = $_.CommandLine
        workingSetBytes = [long]$_.WorkingSetSize
      }
    }
  })
  ConvertTo-Json -InputObject $rows -Compress
`;
const encodedQuery = Buffer.from(query, "utf16le").toString("base64");

async function save() {
  const temporary = output + ".tmp";
  await writeFile(temporary, JSON.stringify(observation, null, 2));
  // A Windows reader can briefly deny replacement of the previous snapshot.
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, output);
      return;
    } catch (error) {
      if (attempt === 9 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await delay(50);
    }
  }
}

let hostBirth;
try {
  while (Date.now() - startedAt < durationMs) {
    const at = Date.now();
    const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedQuery],
      { windowsHide: true, timeout: 8000 });
    const processes = webView2Sample(JSON.parse(stdout.replace(/^\uFEFF/, "")), hostPid, executable, profile);
    const host = processes[0];
    if (!host || hostBirth !== undefined && host.startedAt !== hostBirth) {
      observation.stopReason = "host exited or changed identity";
      break;
    }
    hostBirth = host.startedAt;
    observation.samples.push({ at, processes });
    await save();
    await delay(Math.max(0, intervalMs - (Date.now() - at)));
  }
  const rendererSamples = observation.samples.filter(row => row.processes.some(process => process.kind === "renderer"));
  observation.rendererSamples = rendererSamples.length;
  if (rendererSamples.length < 3
    || rendererSamples[0].at - startedAt > 15000
    || observation.samples.at(-1).at - rendererSamples.at(-1).at > 10000
    || rendererSamples.length / observation.samples.length < 0.8) {
    throw Error("WebView2 renderer observations did not cover the run");
  }
} catch (error) {
  observation.errors.push(error.message);
  process.exitCode = 1;
} finally {
  observation.endedAt = Date.now();
  await save();
}
