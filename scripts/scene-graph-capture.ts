import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { readFile, mkdtemp, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import { windowsWorkspaceCaptureCleanupScript, windowsWorkspaceCaptureProcessIdsScript } from "./sceneGraphCaptureProcesses.ts";
import { parseUserPropertyAssignments, parseWallClockEpoch, pcm16WavSpectrum } from "./sceneGraphCaptureInputs.ts";

type NativeCorpus = {
  profiles: Array<{
    timepoints: number[];
    warmupFrames?: number;
    continuousCapture?: { fps?: number };
  }>;
  scenes: Array<{ sceneId: string; sourceDirectory: string; baselineMetadata: string }>;
};

type CaptureScene = { sceneId: string; sourceDirectory: string; baselineMetadata?: string };

const args = process.argv.slice(2);
const value = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const values = (name: string) => args.flatMap((entry, index) => entry === name && args[index + 1] ? [args[index + 1]!] : []);
const projectRoot = path.resolve(import.meta.dirname, "..");
const requestedOutput = value("--out");
if (!requestedOutput) throw new Error("Usage: npm run scene:graph:capture -- --out <absolute-directory> [--scene <corpus-id> | --directory <absolute-scene-directory>] [--port <1024..65535>] [--asset-root <absolute-assets-directory>] [--live-startup] [--live-video-seconds <0..60>] [--live-music-path <absolute-audio-path>] [--profile-live] [--check-alias-equivalence] [--diagnose-aliases] [--check-probe-independence] [--media-artwork <absolute-image-path>] [--media-title <title>] [--media-artist <artist>] [--media-playing] [--state-preroll-frames <0..600>] [--audio-level <0..1>] [--audio-profile <flat|music> | --audio-wav <absolute-pcm16-wav>] [--pointer <normalized-x,normalized-y>] [--puppet-mode <full|atlas-only|pose-only>] [--user-property <name=value>] [--wall-clock <ISO>] [--timepoint <seconds>] [--dump-node <id>] [--dump-resource-prefix <prefix>] [--dump-time <seconds>] [--timeout-ms <ms>]");
const outputRoot = path.resolve(requestedOutput);
if (!path.isAbsolute(requestedOutput)) throw new Error("--out must be an absolute directory");
const protectedRoot = path.resolve(projectRoot, "tests", ".scene-acceptance");
if (outputRoot === protectedRoot || outputRoot.startsWith(`${protectedRoot}${path.sep}`)) {
  throw new Error("Automated Graph capture must not write tests/.scene-acceptance; choose an external output directory");
}

const requestedScenes = new Set(values("--scene"));
const requestedDirectoryArgs = values("--directory");
const assetRoots = values("--asset-root");
if (assetRoots.some(root => !path.isAbsolute(root))) throw Error("--asset-root must be absolute");
for (const directory of requestedDirectoryArgs) {
  if (!path.isAbsolute(directory)) throw new Error(`--directory must be absolute: ${directory}`);
}
const requestedDirectories = requestedDirectoryArgs.map((directory) => path.resolve(directory));
if (requestedDirectories.length > 0 && requestedScenes.size > 0) throw new Error("--scene and --directory are mutually exclusive");
// Explicit local packages are diagnostic inputs, not Native baseline entries.
// They must remain runnable on a new host without the Windows Native corpus.
const corpus: NativeCorpus = requestedDirectories.length > 0
  ? { profiles: [{ timepoints: [0, 1, 5, 10], warmupFrames: 0, continuousCapture: { fps: 60 } }], scenes: [] }
  : JSON.parse(await readFile(path.join(projectRoot, "tests", "scene-native-baselines", "corpus.json"), "utf8")) as NativeCorpus;
const scenes: CaptureScene[] = requestedDirectories.length > 0
  ? await Promise.all(requestedDirectories.map(async (directory) => {
      const project = JSON.parse(await readFile(path.join(directory, "project.json"), "utf8")) as { type?: unknown; workshopid?: unknown };
      if (typeof project.type !== "string" || project.type.toLowerCase() !== "scene") {
        throw new Error(`--directory is not a Wallpaper Engine Scene project: ${directory}`);
      }
      return {
        sceneId: typeof project.workshopid === "string" && project.workshopid.length > 0 ? project.workshopid : path.basename(directory),
        sourceDirectory: directory,
      };
    }))
  : corpus.scenes.filter((scene) => requestedScenes.size === 0 || requestedScenes.has(scene.sceneId));
if (new Set(scenes.map((scene) => scene.sceneId)).size !== scenes.length) throw new Error("Capture scene IDs must be unique");
if (scenes.length === 0) throw new Error("No matching scenes in the Native corpus");
const missing = [...requestedScenes].filter((sceneId) => !scenes.some((scene) => scene.sceneId === sceneId));
if (missing.length > 0) throw new Error(`Unknown corpus scene(s): ${missing.join(", ")}`);

const directories = scenes.map((scene) => path.resolve(projectRoot, scene.sourceDirectory));
const wallClockEntries = await Promise.all(scenes.map(async (scene) => {
  if (!scene.baselineMetadata) return undefined;
  try {
    const metadata = JSON.parse(await readFile(path.join(projectRoot, "tests", "scene-native-baselines", scene.baselineMetadata), "utf8")) as { inputs?: { wallClock?: unknown } };
    return typeof metadata.inputs?.wallClock === "string" ? [scene.sceneId, metadata.inputs.wallClock] as const : undefined;
  } catch {
    return undefined;
  }
}));
const profile = corpus.profiles[0];
const warmupFrameEntries = await Promise.all(scenes.map(async (scene) => {
  if (!scene.baselineMetadata) return [scene.sceneId, 0] as const;
  try {
    const metadata = JSON.parse(await readFile(path.join(projectRoot, "tests", "scene-native-baselines", scene.baselineMetadata), "utf8")) as {
      animationVariability?: { random?: unknown; eventDriven?: unknown };
    };
    // Discarded recorder frames do not identify a reproducible simulation
    // epoch for stochastic or event-triggered layers. Only deterministic
    // timelines can replay this pre-roll without inventing an unrecorded
    // random/event phase.
    const deterministic = metadata.animationVariability?.random === "absent"
      && metadata.animationVariability?.eventDriven === "absent";
    return [scene.sceneId, deterministic ? profile?.warmupFrames ?? 0 : 0] as const;
  } catch {
    return [scene.sceneId, 0] as const;
  }
}));
const dumpNodeIds = values("--dump-node");
const dumpPassTimes = values("--dump-time").map(Number);
const requestedTimePoints = values("--timepoint").map(Number);
if (dumpPassTimes.some((time) => !Number.isFinite(time) || time < 0)) {
  throw new Error("--dump-time values must be finite non-negative seconds");
}
if (requestedTimePoints.some((time) => !Number.isFinite(time) || time < 0)) {
  throw new Error("--timepoint values must be finite non-negative seconds");
}
const requestedAudioLevel = value("--audio-level");
const audioLevel = requestedAudioLevel === undefined ? undefined : Number(requestedAudioLevel);
if (audioLevel !== undefined && (!Number.isFinite(audioLevel) || audioLevel < 0 || audioLevel > 1)) {
  throw new Error("--audio-level must be a finite value in the range 0..1");
}
const requestedAudioProfile = value("--audio-profile");
if (requestedAudioProfile !== undefined && requestedAudioProfile !== "flat" && requestedAudioProfile !== "music") {
  throw new Error("--audio-profile must be flat or music");
}
const requestedAudioWav = value("--audio-wav");
if (requestedAudioWav !== undefined && !path.isAbsolute(requestedAudioWav)) throw new Error("--audio-wav must be an absolute path");
if (requestedAudioWav !== undefined && requestedAudioProfile !== undefined) throw new Error("--audio-wav and --audio-profile are mutually exclusive");
const wavSpectrum = requestedAudioWav === undefined
  ? undefined
  : pcm16WavSpectrum(await readFile(path.resolve(requestedAudioWav)), audioLevel ?? 0.85);
const requestedPointer = value("--pointer");
const pointerFixture = requestedPointer === undefined
  ? undefined
  : requestedPointer.split(",").map((entry) => Number(entry.trim()));
if (pointerFixture !== undefined && (pointerFixture.length !== 2 || pointerFixture.some((entry) => !Number.isFinite(entry) || entry < 0 || entry > 1))) {
  throw new Error("--pointer must contain two finite normalized values in the range 0..1, for example 0.5,0.5");
}
const requestedPuppetMode = value("--puppet-mode");
if (requestedPuppetMode !== undefined && requestedPuppetMode !== "full" && requestedPuppetMode !== "atlas-only" && requestedPuppetMode !== "pose-only") {
  throw new Error("--puppet-mode must be full, atlas-only, or pose-only");
}
const userPropertyOverrides = parseUserPropertyAssignments(values("--user-property"));
const requestedWallClock = value("--wall-clock");
const wallClockOverride = requestedWallClock === undefined ? undefined : parseWallClockEpoch(requestedWallClock);
const mediaArtworkPath = value("--media-artwork");
if (mediaArtworkPath !== undefined && !path.isAbsolute(mediaArtworkPath)) throw new Error("--media-artwork must be an absolute path");
const statePrerollFrames = value("--state-preroll-frames") === undefined ? 0 : Number(value("--state-preroll-frames"));
const liveVideoSeconds = value("--live-video-seconds") === undefined ? undefined : Number(value("--live-video-seconds"));
const liveMusicPath = value("--live-music-path");
if (liveMusicPath !== undefined && !path.isAbsolute(liveMusicPath)) throw new Error("--live-music-path must be absolute");
if (liveVideoSeconds !== undefined && (!Number.isFinite(liveVideoSeconds) || liveVideoSeconds <= 0 || liveVideoSeconds > 60)) throw new Error("--live-video-seconds must be in (0,60]");
if (!Number.isInteger(statePrerollFrames) || statePrerollFrames < 0 || statePrerollFrames > 600) throw new Error("--state-preroll-frames must be an integer in 0..600");
const options = {
  liveMusicPath,
  liveVideoSeconds,
  statePrerollFrames,
  checkProbeIndependence: args.includes("--check-probe-independence"),
  mediaArtworkPath,
  mediaFixture: (value("--media-title") || value("--media-artist") || args.includes("--media-playing"))
    ? { title: value("--media-title"), artist: value("--media-artist"), playing: args.includes("--media-playing") } : undefined,
  liveStartup: args.includes("--live-startup"),
  profileLive: args.includes("--profile-live"),
  checkAliasEquivalence: args.includes("--check-alias-equivalence"),
  diagnoseAliases: args.includes("--diagnose-aliases"),
  timePoints: requestedTimePoints.length > 0 ? requestedTimePoints : profile?.timepoints ?? [0, 1, 5, 10],
  warmupFrames: profile?.warmupFrames ?? 0,
  warmupFramesBySceneId: Object.fromEntries(warmupFrameEntries),
  captureFps: profile?.continuousCapture?.fps ?? 60,
  dumpPasses: dumpNodeIds.length > 0 || values("--dump-resource-prefix").length > 0,
  dumpResourcePrefixes: values("--dump-resource-prefix"),
  dumpNodeIds,
  dumpPassTimes: dumpPassTimes.length > 0 ? dumpPassTimes : undefined,
  audioFixture: wavSpectrum !== undefined
    ? { level: audioLevel ?? 0.85, profile: "wav" as const, spectrum: wavSpectrum, source: path.basename(requestedAudioWav!) }
    : audioLevel === undefined && requestedAudioProfile === undefined
      ? undefined
      : { level: audioLevel ?? (requestedAudioProfile === "music" ? 0.85 : 0.5), profile: requestedAudioProfile ?? "flat" },
  pointerFixture: pointerFixture as [number, number] | undefined,
  puppetPlaybackMode: requestedPuppetMode as "full" | "atlas-only" | "pose-only" | undefined,
  userPropertyOverrides,
  wallClockBySceneId: Object.fromEntries(scenes.map((scene) => [
    scene.sceneId,
    wallClockOverride ?? wallClockEntries.find((entry) => entry?.[0] === scene.sceneId)?.[1],
  ]).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
};
const timeoutMs = Math.max(60_000, Number(value("--timeout-ms") ?? 20 * 60_000));
const indexFile = path.join(outputRoot, "_index", "batch1_index.json");
if (existsSync(indexFile)) {
  throw new Error(`Output already contains a completed capture: ${indexFile}; choose a new run directory`);
}
const capturePort = Number(value("--port") ?? 5173);
if (!Number.isInteger(capturePort) || capturePort < 1024 || capturePort > 65535) throw Error("--port must be an integer in 1024..65535");
const captureConfig = JSON.stringify({
  identifier: `com.nanomusic.graph-capture.p${process.pid}`,
  app: { security: { capabilities: ["default", ...(process.platform === "darwin" ? ["macos", "macos-settings-commands"] : []), {
    identifier: "isolated-scene-capture-window", windows: ["main"],
    permissions: ["core:window:allow-show", "core:window:allow-set-focus"],
  }] } },
  build: { beforeDevCommand: `npm run dev -- --host 127.0.0.1 --port ${capturePort} --strictPort`, devUrl: `http://127.0.0.1:${capturePort}` },
});
const portBusy = await new Promise<boolean>((resolve) => {
  const socket = net.createConnection({ host: "127.0.0.1", port: capturePort });
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
  socket.setTimeout(1_000, () => { socket.destroy(); resolve(false); });
});
if (portBusy) throw new Error(`Port ${capturePort} is already in use; choose another --port for isolated capture`);

const runPowerShell = (script: string) => new Promise<string>((resolve) => {
  const process = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: ["ignore", "pipe", "ignore"] });
  let output = "";
  process.stdout.on("data", (chunk) => { output += String(chunk); });
  process.once("exit", () => resolve(output));
  process.once("error", () => resolve(output));
});
const baselineWorkspaceProcessIds = process.platform === "win32"
  ? (await runPowerShell(windowsWorkspaceCaptureProcessIdsScript(projectRoot)))
    .split(/\r?\n/)
    .map(Number)
    .filter(Number.isSafeInteger)
  : [];
const configDirectory = await mkdtemp(path.join(os.tmpdir(), "nanomusic-graph-capture-"));
const configPath = path.join(configDirectory, "capture.conf.json");
await writeFile(configPath, captureConfig);
const consoleLocked = async () => /"IOConsoleLocked"\s*=\s*Yes/.test(
  (await promisify(execFile)("/usr/sbin/ioreg", ["-n", "Root", "-d", "1"])).stdout,
);
if (process.platform === "darwin") {
  const locked = await consoleLocked();
  await mkdir(outputRoot, { recursive: true });
  await writeFile(path.join(outputRoot, "console-preflight.json"), JSON.stringify({ locked, at: Date.now() }));
  if (locked) throw Error("Mac console is locked; no capture app started. Unlock before native capture.");
}
const command = process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "npm";
const commandArgs = process.platform === "win32"
  ? ["/d", "/s", "/c", `npm run tauri -- dev --config "${configPath}"`]
  : ["run", "tauri", "--", "dev", "--config", configPath];
const child = spawn(command, commandArgs, {
  cwd: projectRoot,
  // Own one isolated process group on POSIX so cleanup includes Cargo, the
  // dedicated WebView and Vite, never a user's separately running release.
  detached: process.platform !== "win32",
  env: {
    ...process.env,
    NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: outputRoot,
    VITE_NANOMUSIC_SCENE_ACCEPTANCE_AUTORUN: JSON.stringify({ directories, options, assetRoots }),
  },
  stdio: "inherit",
});
const awake = process.platform === "darwin" ? spawn("/usr/bin/caffeinate", ["-d", "-i", "-u", "-t", String(Math.ceil(timeoutMs / 1000) + 30), "-w", String(child.pid)], { stdio: "ignore" }) : undefined;
awake?.on("error", error => console.error("Capture sleep assertion unavailable:", error));

let finished = false;
let timedOut = false;
let lockedDuringCapture = false;
let consoleCheckError: unknown;
let lastConsoleCheck = Date.now();
const captureRunning = () => child.exitCode === null && child.signalCode === null;
const startedAt = Date.now();
while (Date.now() - startedAt < timeoutMs) {
  if (existsSync(indexFile)) {
    finished = true;
    break;
  }
  if (!captureRunning()) break;
  if (process.platform === "darwin" && Date.now() - lastConsoleCheck >= 5_000) {
    lastConsoleCheck = Date.now();
    try { lockedDuringCapture = await consoleLocked(); }
    catch (error) { consoleCheckError = error; }
    if (lockedDuringCapture || consoleCheckError) break;
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
if (!finished && captureRunning() && !lockedDuringCapture && !consoleCheckError) timedOut = true;

if (captureRunning()) {
  const gracefulDeadline = Date.now() + 10_000;
  while (captureRunning() && Date.now() < gracefulDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
if (process.platform !== "win32" && child.pid) {
  try { process.kill(-child.pid, "SIGTERM"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EPERM") child.kill("SIGTERM");
    else if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
}
if (captureRunning()) {
  child.kill();
  if (process.platform === "win32" && child.pid) {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
      killer.once("exit", () => resolve());
      killer.once("error", () => resolve());
    });
  }
}
if (process.platform === "win32") {
  await runPowerShell(windowsWorkspaceCaptureCleanupScript(projectRoot, baselineWorkspaceProcessIds));
}
awake?.kill("SIGTERM");
if (lockedDuringCapture || consoleCheckError) {
  await writeFile(path.join(outputRoot, "capture-environment-stop.json"), JSON.stringify({ at: Date.now(), lockedDuringCapture, error: consoleCheckError ? String(consoleCheckError) : undefined }));
  throw Error(lockedDuringCapture ? "Mac locked during capture; incomplete native evidence retained, no scene verdict" : "Cannot verify Mac console state; incomplete capture retained");
}
if (timedOut) throw new Error(`Graph capture timed out after ${timeoutMs} ms`);
if (!finished) throw new Error(`Graph capture exited before writing ${indexFile}`);

const report = JSON.parse(await readFile(indexFile, "utf8")) as {
  results?: Array<{
    sceneId: string;
    status: string;
    backendAccepted?: boolean;
    visualAccepted?: boolean;
    compatibilityStatus?: "pass" | "bounded-degradation" | "unsupported" | "capture-failed";
    compatibilityReasons?: string[];
    error?: string;
  }>;
};
const failed = (report.results ?? []).filter((result) => result.status !== "captured" || result.backendAccepted === false || result.visualAccepted === false || result.compatibilityStatus !== "pass");
if ((report.results?.length ?? 0) !== scenes.length || failed.length > 0) {
  throw new Error(`Graph capture gate failed: ${JSON.stringify(failed.length > 0 ? failed : report.results ?? [])}`);
}
process.stdout.write(`Captured ${scenes.length}/${scenes.length} Graph scenes to ${outputRoot}\n`);
