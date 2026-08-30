import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type RgbaFrame = { width: number; height: number; pixels: Uint8Array };

export type VisualRegion = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Coordinates are normalized unless explicitly set to false. */
  normalized?: boolean;
  minFidelityScore?: number;
};

export type FrameMetrics = {
  alphaAwareMae: number;
  ssim: number;
  edgeSimilarity: number;
  luminanceSimilarity: number;
  alphaCoverageDifference: number;
  fidelityScore: number;
  anomalies: string[];
  regions: Array<{ id: string; fidelityScore: number; threshold: number; metrics: Omit<FrameMetrics, "regions"> }>;
};

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const round = (value: number) => Number(value.toFixed(6));

function validateFrame(frame: RgbaFrame) {
  if (!Number.isInteger(frame.width) || !Number.isInteger(frame.height) || frame.width <= 0 || frame.height <= 0
    || frame.pixels.length !== frame.width * frame.height * 4) throw new Error("RGBA frame dimensions do not match its pixel buffer");
}

function luminancePlane(frame: RgbaFrame) {
  const result = new Float64Array(frame.width * frame.height);
  for (let pixel = 0, offset = 0; pixel < result.length; pixel++, offset += 4) {
    const alpha = frame.pixels[offset + 3]! / 255;
    result[pixel] = (0.2126 * frame.pixels[offset]! + 0.7152 * frame.pixels[offset + 1]! + 0.0722 * frame.pixels[offset + 2]!) / 255 * alpha;
  }
  return result;
}

function windowedSsim(left: Float64Array, right: Float64Array, width: number, height: number) {
  const windowSize = 8;
  const c1 = 0.01 ** 2;
  const c2 = 0.03 ** 2;
  let total = 0;
  let windows = 0;
  for (let top = 0; top < height; top += windowSize) {
    for (let start = 0; start < width; start += windowSize) {
      const valuesLeft: number[] = [];
      const valuesRight: number[] = [];
      for (let y = top; y < Math.min(height, top + windowSize); y++) {
        for (let x = start; x < Math.min(width, start + windowSize); x++) {
          valuesLeft.push(left[y * width + x]!);
          valuesRight.push(right[y * width + x]!);
        }
      }
      const count = valuesLeft.length;
      const meanLeft = valuesLeft.reduce((sum, value) => sum + value, 0) / count;
      const meanRight = valuesRight.reduce((sum, value) => sum + value, 0) / count;
      let varianceLeft = 0;
      let varianceRight = 0;
      let covariance = 0;
      for (let index = 0; index < count; index++) {
        const deltaLeft = valuesLeft[index]! - meanLeft;
        const deltaRight = valuesRight[index]! - meanRight;
        varianceLeft += deltaLeft * deltaLeft;
        varianceRight += deltaRight * deltaRight;
        covariance += deltaLeft * deltaRight;
      }
      const divisor = Math.max(1, count - 1);
      varianceLeft /= divisor;
      varianceRight /= divisor;
      covariance /= divisor;
      total += ((2 * meanLeft * meanRight + c1) * (2 * covariance + c2))
        / ((meanLeft ** 2 + meanRight ** 2 + c1) * (varianceLeft + varianceRight + c2));
      windows++;
    }
  }
  return clamp01(total / Math.max(1, windows));
}

function edgePlane(luminance: Float64Array, width: number, height: number) {
  const edges = new Float64Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const horizontal = luminance[y * width + x + 1]! - luminance[y * width + x - 1]!;
      const vertical = luminance[(y + 1) * width + x]! - luminance[(y - 1) * width + x]!;
      edges[y * width + x] = Math.min(1, (Math.abs(horizontal) + Math.abs(vertical)) / 2);
    }
  }
  return edges;
}

function cropFrame(frame: RgbaFrame, region: VisualRegion): RgbaFrame {
  const normalized = region.normalized !== false;
  const x = normalized ? Math.floor(region.x * frame.width) : Math.floor(region.x);
  const y = normalized ? Math.floor(region.y * frame.height) : Math.floor(region.y);
  const width = normalized ? Math.ceil(region.width * frame.width) : Math.ceil(region.width);
  const height = normalized ? Math.ceil(region.height * frame.height) : Math.ceil(region.height);
  const left = Math.max(0, Math.min(frame.width - 1, x));
  const top = Math.max(0, Math.min(frame.height - 1, y));
  const right = Math.max(left + 1, Math.min(frame.width, left + width));
  const bottom = Math.max(top + 1, Math.min(frame.height, top + height));
  const pixels = new Uint8Array((right - left) * (bottom - top) * 4);
  for (let row = top; row < bottom; row++) {
    const sourceStart = (row * frame.width + left) * 4;
    pixels.set(frame.pixels.subarray(sourceStart, sourceStart + (right - left) * 4), (row - top) * (right - left) * 4);
  }
  return { width: right - left, height: bottom - top, pixels };
}

export function compareRgbaFrames(
  native: RgbaFrame,
  candidate: RgbaFrame,
  regions: readonly VisualRegion[] = [],
  minFidelityScore = 0.85,
): FrameMetrics {
  validateFrame(native);
  validateFrame(candidate);
  if (native.width !== candidate.width || native.height !== candidate.height) throw new Error("Native and candidate frames must have identical dimensions");
  let absoluteError = 0;
  let nativeCoverage = 0;
  let candidateCoverage = 0;
  const pixels = native.width * native.height;
  for (let offset = 0; offset < native.pixels.length; offset += 4) {
    const nativeAlpha = native.pixels[offset + 3]! / 255;
    const candidateAlpha = candidate.pixels[offset + 3]! / 255;
    nativeCoverage += nativeAlpha;
    candidateCoverage += candidateAlpha;
    for (let channel = 0; channel < 3; channel++) {
      absoluteError += Math.abs(native.pixels[offset + channel]! / 255 * nativeAlpha - candidate.pixels[offset + channel]! / 255 * candidateAlpha);
    }
    absoluteError += Math.abs(nativeAlpha - candidateAlpha);
  }
  const alphaAwareMae = absoluteError / (pixels * 4);
  const nativeLuminance = luminancePlane(native);
  const candidateLuminance = luminancePlane(candidate);
  let luminanceError = 0;
  for (let index = 0; index < nativeLuminance.length; index++) luminanceError += Math.abs(nativeLuminance[index]! - candidateLuminance[index]!);
  const luminanceSimilarity = clamp01(1 - luminanceError / pixels);
  const nativeEdges = edgePlane(nativeLuminance, native.width, native.height);
  const candidateEdges = edgePlane(candidateLuminance, candidate.width, candidate.height);
  let edgeError = 0;
  for (let index = 0; index < nativeEdges.length; index++) edgeError += Math.abs(nativeEdges[index]! - candidateEdges[index]!);
  const edgeSimilarity = clamp01(1 - edgeError / pixels);
  const ssim = windowedSsim(nativeLuminance, candidateLuminance, native.width, native.height);
  const alphaCoverageDifference = Math.abs(nativeCoverage - candidateCoverage) / pixels;
  const fidelityScore = clamp01(0.4 * ssim + 0.25 * (1 - alphaAwareMae) + 0.2 * edgeSimilarity + 0.15 * luminanceSimilarity);
  const anomalies: string[] = [];
  if (fidelityScore < minFidelityScore) anomalies.push("global-fidelity-below-threshold");
  if (ssim < 0.7) anomalies.push("structural-divergence");
  if (luminanceSimilarity < 0.7) anomalies.push("luminance-divergence");
  if (alphaCoverageDifference > 0.15) anomalies.push("alpha-coverage-divergence");
  const regionResults = regions.map((region) => {
    const threshold = region.minFidelityScore ?? minFidelityScore;
    const metrics = compareRgbaFrames(cropFrame(native, region), cropFrame(candidate, region), [], threshold);
    if (metrics.fidelityScore < threshold) anomalies.push(`region:${region.id}:below-threshold`);
    const { regions: ignored, ...withoutRegions } = metrics;
    void ignored;
    return { id: region.id, fidelityScore: metrics.fidelityScore, threshold, metrics: withoutRegions };
  });
  return {
    alphaAwareMae: round(alphaAwareMae),
    ssim: round(ssim),
    edgeSimilarity: round(edgeSimilarity),
    luminanceSimilarity: round(luminanceSimilarity),
    alphaCoverageDifference: round(alphaCoverageDifference),
    fidelityScore: round(fidelityScore),
    anomalies,
    regions: regionResults,
  };
}

function meanMotion(frames: readonly RgbaFrame[]) {
  if (frames.length < 2) return 0;
  let total = 0;
  for (let index = 1; index < frames.length; index++) total += compareRgbaFrames(frames[index - 1]!, frames[index]!, [], 0).alphaAwareMae;
  return total / (frames.length - 1);
}

export function compareFrameSequences(native: readonly RgbaFrame[], candidate: readonly RgbaFrame[]) {
  if (native.length !== candidate.length || native.length === 0) throw new Error("Native and candidate sequences must contain the same non-zero number of frames");
  const nativeMotionMean = meanMotion(native);
  const candidateMotionMean = meanMotion(candidate);
  const temporalSimilarity = clamp01(1 - Math.abs(nativeMotionMean - candidateMotionMean) / Math.max(nativeMotionMean, candidateMotionMean, 0.005));
  const anomalies = temporalSimilarity < 0.65 ? ["temporal-motion-envelope-mismatch"] : [];
  return {
    nativeMotionMean: round(nativeMotionMean),
    candidateMotionMean: round(candidateMotionMean),
    temporalSimilarity: round(temporalSimilarity),
    anomalies,
  };
}

export function nativeComparisonPassesGate(
  overallFidelity: number,
  frames: readonly Pick<FrameMetrics, "regions">[],
  threshold: number,
) {
  return overallFidelity >= threshold && frames.every((frame) => frame.regions.every(
    (region) => region.fidelityScore >= region.threshold,
  ));
}

function argumentValue(args: string[], name: string) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function decodePng(file: string): Promise<RgbaFrame> {
  const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", file], { encoding: "utf8" })) as { streams: Array<{ width: number; height: number }> };
  const stream = probe.streams[0];
  if (!stream) throw new Error(`no image stream: ${file}`);
  const pixels = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgba", "-frames:v", "1", "-"], { maxBuffer: stream.width * stream.height * 4 + 1024 });
  return { width: stream.width, height: stream.height, pixels: new Uint8Array(pixels) };
}

async function pngFiles(directory: string) {
  return (await readdir(directory)).filter((file) => /^frame_\d+\.png$/i.test(file)).sort((left, right) => left.localeCompare(right, "en"));
}

async function main() {
  const args = process.argv.slice(2);
  const nativeDirectory = argumentValue(args, "--native-dir");
  const candidateDirectory = argumentValue(args, "--candidate-dir");
  const output = argumentValue(args, "--out");
  const regionsFile = argumentValue(args, "--regions");
  const threshold = Number(argumentValue(args, "--threshold") ?? 0.85);
  if (!nativeDirectory || !candidateDirectory || !output || !Number.isFinite(threshold)) {
    throw new Error("requires --native-dir, --candidate-dir, --out, and optional --regions/--threshold");
  }
  const nativeFiles = await pngFiles(path.resolve(nativeDirectory));
  const candidateFiles = await pngFiles(path.resolve(candidateDirectory));
  if (nativeFiles.length === 0 || nativeFiles.join("\0") !== candidateFiles.join("\0")) throw new Error("Native and candidate directories must contain the same frame_*.png names");
  const regionsDocument = regionsFile ? JSON.parse(await readFile(path.resolve(regionsFile), "utf8")) as { regions?: VisualRegion[] } : {};
  const nativeFrames: RgbaFrame[] = [];
  const candidateFrames: RgbaFrame[] = [];
  const frames = [];
  for (const file of nativeFiles) {
    const native = await decodePng(path.join(path.resolve(nativeDirectory), file));
    const candidate = await decodePng(path.join(path.resolve(candidateDirectory), file));
    nativeFrames.push(native);
    candidateFrames.push(candidate);
    frames.push({ file, ...compareRgbaFrames(native, candidate, regionsDocument.regions ?? [], threshold) });
  }
  const temporal = compareFrameSequences(nativeFrames, candidateFrames);
  const meanFidelity = frames.reduce((sum, frame) => sum + frame.fidelityScore, 0) / frames.length;
  const overallFidelity = round(0.85 * meanFidelity + 0.15 * temporal.temporalSimilarity);
  // The Native gate is an aggregate fidelity target, not an exact-frame gate:
  // stochastic particles, event-driven layers and capture cadence may move a
  // local feature without making the Scene visibly incompatible. Preserve the
  // former all-frames/all-regions result as `strictPass` for diagnosis, while
  // the acceptance result follows the agreed whole-Scene threshold.
  const strictPass = overallFidelity >= threshold
    && frames.every((frame) => frame.anomalies.length === 0)
    && temporal.anomalies.length === 0;
  // Explicit regions are authored precisely for small but important features
  // (faces, attachments, clocks and audio geometry) that a large matching
  // background can otherwise hide. They are mandatory gates, while random
  // whole-frame phase still remains an aggregate 85% comparison.
  const regionPass = frames.every((frame) => frame.regions.every((region) => region.fidelityScore >= region.threshold));
  const pass = nativeComparisonPassesGate(overallFidelity, frames, threshold);
  const compatibilityStatus = pass
    ? "pass"
    : overallFidelity >= 0.65 ? "bounded-degradation" : "unsupported";
  const report = {
    formatVersion: 1,
    truthSource: "wallpaper-engine-native",
    threshold,
    pass,
    regionPass,
    strictPass,
    compatibilityStatus,
    overallFidelity,
    meanFrameFidelity: round(meanFidelity),
    temporal,
    frames,
  };
  await mkdir(path.dirname(path.resolve(output)), { recursive: true });
  await writeFile(path.resolve(output), JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(`${report.pass ? "PASS" : compatibilityStatus.toUpperCase()} fidelity=${overallFidelity} strict=${strictPass} frames=${frames.length}\n`);
  if (!report.pass) process.exitCode = 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exitCode = 1;
});
