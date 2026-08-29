import { spawn } from "node:child_process";
import { mkdir, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

type ProbeFrame = { best_effort_timestamp_time?: string | number };
type ProbeResult = { frames?: ProbeFrame[] };

export function nativeVideoFramePlanFromProbe(probe: ProbeResult) {
  if (!Array.isArray(probe.frames) || probe.frames.length === 0) throw new Error("video probe contains no frame timestamps");
  return probe.frames.map((frame, sourceFrameIndex) => {
    const presentationTimestampSeconds = Number(frame.best_effort_timestamp_time);
    if (!Number.isFinite(presentationTimestampSeconds) || presentationTimestampSeconds < 0) {
      throw new Error(`frame ${sourceFrameIndex} has no finite non-negative presentation timestamp`);
    }
    return { sourceFrameIndex, presentationTimestampSeconds: Number(presentationTimestampSeconds.toFixed(6)) };
  }).sort((left, right) => left.presentationTimestampSeconds - right.presentationTimestampSeconds
    || left.sourceFrameIndex - right.sourceFrameIndex)
    .map((entry, outputFrameIndex) => ({
      ...entry,
      file: `frame_${String(outputFrameIndex).padStart(6, "0")}.png`,
    }));
}

export function nativeVideoTimingManifestFromProbe(probe: ProbeResult) {
  const frames = nativeVideoFramePlanFromProbe(probe).map(({ file, presentationTimestampSeconds }) => ({ file, presentationTimestampSeconds }));
  return { formatVersion: 1 as const, frames };
}

function argumentValue(args: readonly string[], name: string) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function runProcess(command: string, args: readonly string[], captureOutput: boolean) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: captureOutput ? ["ignore", "pipe", "inherit"] : "inherit" });
    let output = "";
    if (captureOutput) child.stdout?.on("data", (chunk) => { output += String(chunk); });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve(output) : reject(new Error(`${command} exited with code ${code}`)));
  });
}

async function main() {
  const args = process.argv.slice(2);
  const videoArg = argumentValue(args, "--video");
  const outputArg = argumentValue(args, "--out");
  if (!videoArg || !outputArg) throw new Error("Usage: scene:native:extract-video -- --video <absolute-video> --out <absolute-empty-directory>");
  if (!path.isAbsolute(videoArg) || !path.isAbsolute(outputArg)) throw new Error("--video and --out must be absolute paths");
  const video = path.resolve(videoArg);
  const output = path.resolve(outputArg);
  await mkdir(output, { recursive: true });
  if ((await readdir(output)).length > 0) throw new Error(`output directory must be empty: ${output}`);

  const probeJson = await runProcess("ffprobe", [
    "-v", "error",
    "-select_streams", "v:0",
    "-show_frames",
    "-show_entries", "frame=best_effort_timestamp_time",
    "-of", "json",
    video,
  ], true);
  const probe = JSON.parse(probeJson) as ProbeResult;
  const framePlan = nativeVideoFramePlanFromProbe(probe);
  const manifest = nativeVideoTimingManifestFromProbe(probe);
  await runProcess("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-i", video,
    "-map", "0:v:0",
    "-vsync", "0",
    "-start_number", "0",
    path.join(output, "decoded_%06d.png"),
  ], false);
  const decodedFrames = (await readdir(output)).filter((name) => /^decoded_\d{6}\.png$/.test(name)).sort();
  if (decodedFrames.length !== manifest.frames.length) {
    throw new Error(`decoded frame count/order does not match timestamps: frames=${decodedFrames.length}, timestamps=${manifest.frames.length}`);
  }
  // Decoders can emit B-frames in decode order even though their PTS order is
  // different. Preserve the exact container PTS and reorder the corresponding
  // decoded image files before assigning the stable zero-based frame names.
  for (const entry of framePlan) {
    const source = path.join(output, `decoded_${String(entry.sourceFrameIndex).padStart(6, "0")}.png`);
    await rename(source, path.join(output, entry.file));
  }
  const timestamps = path.join(output, "timestamps.json");
  await writeFile(timestamps, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  process.stdout.write(`Extracted ${decodedFrames.length} VFR-safe Native frames to ${output}\nTimestamp manifest: ${timestamps}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
