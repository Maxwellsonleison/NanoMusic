import assert from "node:assert/strict";
import test from "node:test";

import {
  compareFrameSequences,
  compareRgbaFrames,
  nativeComparisonPassesGate,
  type RgbaFrame,
  type VisualRegion,
} from "../scripts/scene-native-compare.ts";

function solidFrame(width: number, height: number, rgba: readonly [number, number, number, number]): RgbaFrame {
  const pixels = new Uint8Array(width * height * 4);
  for (let offset = 0; offset < pixels.length; offset += 4) pixels.set(rgba, offset);
  return { width, height, pixels };
}

function paint(frame: RgbaFrame, x: number, y: number, width: number, height: number, rgba: readonly [number, number, number, number]) {
  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) frame.pixels.set(rgba, (row * frame.width + column) * 4);
  }
  return frame;
}

test("identical Native and Graph frames receive a perfect visual score", () => {
  const native = paint(solidFrame(16, 16, [20, 40, 80, 255]), 4, 4, 8, 8, [220, 180, 120, 255]);
  const result = compareRgbaFrames(native, native);

  assert.equal(result.alphaAwareMae, 0);
  assert.equal(result.ssim, 1);
  assert.equal(result.edgeSimilarity, 1);
  assert.equal(result.luminanceSimilarity, 1);
  assert.equal(result.fidelityScore, 1);
  assert.deepEqual(result.anomalies, []);
});

test("an obviously blank Graph frame cannot pass an authored Native frame", () => {
  const native = solidFrame(24, 24, [240, 220, 180, 255]);
  const graph = solidFrame(24, 24, [0, 0, 0, 255]);
  const result = compareRgbaFrames(native, graph);

  assert.ok(result.fidelityScore < 0.5);
  assert.ok(result.anomalies.includes("global-fidelity-below-threshold"));
  assert.ok(result.anomalies.includes("luminance-divergence"));
});

test("a local face/attachment region fails independently even when the full frame is mostly equal", () => {
  const native = solidFrame(100, 100, [40, 40, 40, 255]);
  const graph = solidFrame(100, 100, [40, 40, 40, 255]);
  paint(native, 45, 45, 10, 10, [240, 180, 140, 255]);
  paint(graph, 45, 45, 10, 10, [0, 0, 0, 255]);
  const regions: VisualRegion[] = [{ id: "face", x: 0.45, y: 0.45, width: 0.1, height: 0.1, minFidelityScore: 0.85 }];
  const result = compareRgbaFrames(native, graph, regions);

  assert.ok(result.fidelityScore > 0.85, "large matching background should keep the global score high");
  assert.ok((result.regions[0]?.fidelityScore ?? 1) < 0.85);
  assert.ok(result.anomalies.includes("region:face:below-threshold"));
  assert.equal(nativeComparisonPassesGate(0.95, [result], 0.85), false,
    "an explicit Native region must not be hidden by a large matching background");
});

test("sparse temporal comparison detects missing candidate motion without requiring frame equality", () => {
  const native = [0, 1, 2].map((position) => paint(solidFrame(20, 10, [0, 0, 0, 255]), position * 4, 3, 4, 4, [255, 255, 255, 255]));
  const graph = [0, 1, 2].map(() => paint(solidFrame(20, 10, [0, 0, 0, 255]), 0, 3, 4, 4, [255, 255, 255, 255]));
  const result = compareFrameSequences(native, graph);

  assert.ok(result.nativeMotionMean > 0);
  assert.equal(result.candidateMotionMean, 0);
  assert.ok(result.temporalSimilarity < 0.5);
  assert.ok(result.anomalies.includes("temporal-motion-envelope-mismatch"));
});
