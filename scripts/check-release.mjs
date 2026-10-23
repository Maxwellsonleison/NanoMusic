import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] ?? "dist/assets");
const diagnosticOnly = ["__nanomusicRunAcceptance", "__nanomusicRunSentinel", "__nanomusicRunB3cSentinel", "__nanomusicRunLightingV1Probe", "__nanomusicDownloadGraphPassEvidence", "__nanomusicSetPuppetPlaybackMode", "__nanomusicSceneFrameSnapshot"];
const files = (await readdir(root)).filter(file => file.endsWith(".js"));
if (!files.length) throw new Error("Build the release frontend before checking its contents");
for (const file of files) {
  const source = await readFile(path.join(root, file), "utf8");
  for (const name of diagnosticOnly) {
    if (source.includes(name)) throw new Error(`Diagnostic entry ${name} was emitted in ${file}`);
  }
}
console.info(`Release boundary passed: ${files.length} JavaScript assets contain no Scene acceptance entries`);
