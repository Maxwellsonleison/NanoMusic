import assert from "node:assert/strict";
import test from "node:test";
import { appendParticleTrail, PARTICLE_TRAIL_SEGMENTS, sampleParticleTrail, writeParticleTrailRow, type ParticleTrailSample } from "../src/lib/scene/sceneParticleTrail.ts";

test("rope resampling retains a curved trajectory instead of a velocity chord", () => {
  const samples: ParticleTrailSample[] = [];
  appendParticleTrail(samples, 0, [1, 0, 0], 1);
  appendParticleTrail(samples, 0.5, [0, 1, 0], 1);
  appendParticleTrail(samples, 1, [-1, 0, 0], 1);
  const pixels = new Float32Array((PARTICLE_TRAIL_SEGMENTS + 1) * 4);
  writeParticleTrailRow(pixels, 0, samples, 1, 1);
  assert.deepEqual([...pixels.slice(0, 4)], [1, 0, 0, 1]);
  assert.deepEqual([...pixels.slice(PARTICLE_TRAIL_SEGMENTS / 2 * 4, PARTICLE_TRAIL_SEGMENTS / 2 * 4 + 4)], [0, 1, 0, 1]);
  assert.deepEqual([...pixels.slice(-4)], [-1, 0, 0, 1]);
});

test("trail interpolation follows timestamps and brackets the visible tail", () => {
  const samples: ParticleTrailSample[] = [];
  for (const time of [0, 0.2, 0.9, 1.3]) appendParticleTrail(samples, time, [time, 2 * time, 0], 0.5);
  assert.equal(samples[0].time, 0.2);
  assert.deepEqual(sampleParticleTrail(samples, 0.8).map(v => +v.toFixed(5)), [0.8, 1.6, 0]);
  assert.deepEqual(sampleParticleTrail(samples, 10), [1.3, 2.6, 0]);
});

test("repeated timestamps do not grow history and a rewind discards the old trajectory", () => {
  const samples: ParticleTrailSample[] = [];
  appendParticleTrail(samples, 2, [1, 2, 3], 1);
  appendParticleTrail(samples, 2, [4, 5, 6], 1);
  assert.equal(samples.length, 1);
  appendParticleTrail(samples, 0, [7, 8, 9], 1);
  assert.deepEqual(samples, [{ time: 0, position: [7, 8, 9] }]);
  appendParticleTrail(samples, NaN, [0, 0, 0], 1);
  assert.equal(samples.length, 1);
});

test("long-lived particles keep bounded history while retaining the tail endpoint", () => {
  const samples: ParticleTrailSample[] = [];
  for (let i = 0; i < 1000; i++) appendParticleTrail(samples, i / 1000, [i, 0, 0], 10);
  assert.equal(samples.length, 256);
  assert.equal(samples[0].time, 0);
  assert.equal(samples.at(-1)?.time, 0.999);
});
