// node --experimental-strip-types scripts/check-audio-preset.mjs pack.nmeq [sampleRate]
import { statSync, readFileSync } from "node:fs";
import { compatible, maxPackBytes, measureCurve, validPack } from "../src/lib/playback/equalizer.ts";

try {
  const path = process.argv[2];
  const rate = Number(process.argv[3] ?? 48000);
  if (!path || !Number.isInteger(rate) || rate < 8000 || rate > 384000) throw Error("Expected a pack path and optional sample rate in Hz");
  const info = statSync(path);
  if (!info.isFile() || info.size > maxPackBytes) throw Error("Expected one file up to 64 KiB");
  const pack = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(path)));
  if (!validPack(pack)) throw Error("Invalid pack. Check schema, IDs, fields, bands and parameter ranges.");
  console.log(pack.id, "revision", pack.revision, rate, "Hz");
  for (const preset of pack.presets) {
    if (!compatible(preset, rate)) {
      console.error(preset.id, "incompatible frequency");
      process.exitCode = 1;
    } else {
      const { peak, recommended } = measureCurve(preset, rate);
      console.log(preset.id, "estimated peak gain", (peak + preset.preamp).toFixed(2), "dB, recommended preamp", recommended, "dB");
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
