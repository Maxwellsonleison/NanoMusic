export function parseUserPropertyAssignments(assignments: readonly string[]) {
  const result: Record<string, unknown> = {};
  for (const assignment of assignments) {
    const separator = assignment.indexOf("=");
    if (separator < 0) throw new Error(`user property must use name=value: ${assignment}`);
    const name = assignment.slice(0, separator).trim();
    if (!name) throw new Error(`user property requires a non-empty name: ${assignment}`);
    if (Object.prototype.hasOwnProperty.call(result, name)) throw new Error(`duplicate user property: ${name}`);
    const sourceValue = assignment.slice(separator + 1);
    try {
      result[name] = JSON.parse(sourceValue);
    } catch {
      result[name] = sourceValue;
    }
  }
  return result;
}

export function parseWallClockEpoch(value: string) {
  const epoch = Date.parse(value);
  if (!Number.isFinite(epoch)) throw new Error(`wall clock must be an ISO date/time: ${value}`);
  return new Date(epoch).toISOString();
}

/** Build a deterministic 64-band witness from a PCM16 WAV without depending
 * on system audio or an external decoder. The result is a validation input,
 * not a replacement for the player's live analyser. */
export function pcm16WavSpectrum(bytes: Uint8Array, level = 0.85, bandCount = 64) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (bytes.byteLength < 44 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WAVE") throw new Error("audio fixture must be a RIFF/WAVE file");
  let formatOffset = -1;
  let formatLength = 0;
  let dataOffset = -1;
  let dataLength = 0;
  for (let offset = 12; offset + 8 <= bytes.byteLength;) {
    const chunkLength = view.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (ascii(offset, 4) === "fmt ") { formatOffset = payload; formatLength = chunkLength; }
    if (ascii(offset, 4) === "data") { dataOffset = payload; dataLength = Math.min(chunkLength, bytes.byteLength - payload); }
    offset = payload + chunkLength + (chunkLength & 1);
  }
  if (formatOffset < 0 || formatLength < 16 || dataOffset < 0) throw new Error("audio fixture is missing a WAV fmt or data chunk");
  const format = view.getUint16(formatOffset, true);
  const channels = view.getUint16(formatOffset + 2, true);
  const bitsPerSample = view.getUint16(formatOffset + 14, true);
  if (format !== 1 || bitsPerSample !== 16 || channels < 1) throw new Error("audio fixture must use PCM16 samples");
  const frameBytes = channels * 2;
  const availableFrames = Math.floor(dataLength / frameBytes);
  const fftSize = Math.min(4096, 2 ** Math.floor(Math.log2(Math.max(2, availableFrames))));
  if (fftSize < 64) throw new Error("audio fixture is too short for spectrum analysis");
  const startFrame = Math.max(0, Math.floor((availableFrames - fftSize) * 0.25));
  const samples = new Float64Array(fftSize);
  for (let frame = 0; frame < fftSize; frame += 1) {
    let mixed = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      mixed += view.getInt16(dataOffset + (startFrame + frame) * frameBytes + channel * 2, true) / 32768;
    }
    samples[frame] = mixed / channels * (0.5 - 0.5 * Math.cos(2 * Math.PI * frame / (fftSize - 1)));
  }
  const magnitudes = new Float64Array(fftSize / 2);
  let peak = 0;
  for (let bin = 0; bin < magnitudes.length; bin += 1) {
    let real = 0;
    let imaginary = 0;
    const step = 2 * Math.PI * bin / fftSize;
    for (let sample = 0; sample < fftSize; sample += 1) {
      real += samples[sample]! * Math.cos(step * sample);
      imaginary -= samples[sample]! * Math.sin(step * sample);
    }
    const magnitude = Math.hypot(real, imaginary);
    magnitudes[bin] = magnitude;
    peak = Math.max(peak, magnitude);
  }
  const gain = Math.min(1, Math.max(0, Number.isFinite(level) ? level : 0.85));
  const bands = Math.max(1, Math.floor(bandCount));
  return Array.from({ length: bands }, (_, band) => {
    const start = Math.min(magnitudes.length - 1, Math.floor((band / bands) ** 1.7 * magnitudes.length));
    const end = Math.min(magnitudes.length, Math.max(start + 1, Math.floor(((band + 1) / bands) ** 1.7 * magnitudes.length)));
    let sumSquares = 0;
    for (let bin = start; bin < end; bin += 1) sumSquares += (magnitudes[bin]! / Math.max(peak, Number.EPSILON)) ** 2;
    return Math.min(1, Math.sqrt(sumSquares / Math.max(1, end - start)) * gain);
  });
}
