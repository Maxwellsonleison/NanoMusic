/** Evaluated particle trajectory; render/readback never appends history. */
export type ParticleTrailSample = { time: number; position: [number, number, number] };
export const PARTICLE_TRAIL_SEGMENTS = 16;

export function appendParticleTrail(samples: ParticleTrailSample[], time: number, position: ArrayLike<number>, duration: number): void {
  const point: ParticleTrailSample = { time, position: [position[0]!, position[1]!, position[2]!] };
  if (!Number.isFinite(time) || !point.position.every(Number.isFinite)) return;
  if (samples.length && time < samples[samples.length - 1]!.time) samples.length = 0;
  if (samples.length && time === samples[samples.length - 1]!.time) samples[samples.length - 1] = point;
  else samples.push(point);
  // Keep the sample bracketing the oldest requested time for interpolation.
  while (samples.length > 2 && samples[1]!.time < time - duration) samples.shift();
  while (samples.length > 256) samples.splice(1, 1);
}

export function sampleParticleTrail(samples: readonly ParticleTrailSample[], time: number): [number, number, number] {
  if (!samples.length) return [0, 0, 0];
  if (time <= samples[0]!.time) return [...samples[0]!.position];
  for (let i = 1; i < samples.length; i++) {
    const next = samples[i]!;
    if (time > next.time) continue;
    const previous = samples[i - 1]!;
    const fraction = (time - previous.time) / Math.max(1e-9, next.time - previous.time);
    return previous.position.map((value, axis) => value + (next.position[axis]! - value) * fraction) as [number, number, number];
  }
  return [...samples[samples.length - 1]!.position];
}

/** Tail-to-head resampling keeps the authored UV along a curved ribbon. */
export function writeParticleTrailRow(output: Float32Array, row: number, samples: readonly ParticleTrailSample[], time: number, duration: number): void {
  const width = PARTICLE_TRAIL_SEGMENTS + 1;
  for (let i = 0; i < width; i++) {
    const point = sampleParticleTrail(samples, time - duration * (1 - i / PARTICLE_TRAIL_SEGMENTS));
    output.set([...point, 1], (row * width + i) * 4);
  }
}
