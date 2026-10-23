import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildSceneNativeCorpus, discoverSceneSamples, validateSceneNativeCorpus, type NativeCorpus } from "./scene-native-baselines.ts";

/** Audits every discovered source, including absent Native evidence. It never
 * generates oracle frames or writes into the source/baseline directories. */
export async function auditSceneCorpus(sourceRoot: string, baselineRoot: string) {
  const samples = await discoverSceneSamples(sourceRoot);
  const corpus = await buildSceneNativeCorpus(samples, baselineRoot);
  for (const scene of corpus.scenes) scene.sourceDirectory = samples.find(sample => sample.sceneId === scene.sceneId)!.directory;
  let registered: NativeCorpus | undefined;
  try { registered = JSON.parse(await readFile(path.join(baselineRoot, "corpus.json"), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const validation = await validateSceneNativeCorpus(samples, registered ?? corpus, baselineRoot);
  const discoveredIds = new Set(samples.map(sample => sample.sceneId));
  const registeredIds = new Set(registered?.scenes?.map(scene => scene.sceneId) ?? []);
  const registration = { manifestPresent: !!registered,
    missing: samples.filter(sample => !registeredIds.has(sample.sceneId)).map(sample => sample.sceneId),
    unexpected: [...registeredIds].filter(id => !discoveredIds.has(id)) };
  return { schemaVersion: 1, scope: "source inventory and authentic Wallpaper Engine Native evidence; no NanoMusic frames substituted",
    sourceRoot, baselineRoot, discovered: samples.length,
    currentNativeEvidence: corpus.scenes.filter(scene => scene.hasNativeBaseline).length,
    registration, corpus, issues: validation.errors,
    status: samples.length > 0 && validation.ok && registration.manifestPresent && registration.missing.length === 0 && registration.unexpected.length === 0
      ? "passed" : "incomplete-native-evidence" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), value = (name: string) => args[args.indexOf(name) + 1];
  for (const name of ["--source-root", "--baseline-root", "--output"]) if (!args.includes(name) || !path.isAbsolute(value(name) ?? "")) throw Error(`${name} absolute path required`);
  const result = await auditSceneCorpus(value("--source-root")!, value("--baseline-root")!);
  await writeFile(value("--output")!, JSON.stringify(result, null, 2) + "\n", { flag: "wx" });
  process.stdout.write(JSON.stringify({ status: result.status, discovered: result.discovered,
    currentNativeEvidence: result.currentNativeEvidence, issues: result.issues.length }) + "\n");
  if (result.status !== "passed") process.exitCode = 1;
}
