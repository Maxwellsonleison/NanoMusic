import { spawn, execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { discoverSceneProjects } from './sceneWindowsInventory.mjs';

if (process.platform !== 'win32') throw Error('Run this regression on Windows.');
const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const root = path.resolve(import.meta.dirname, '..');
const requestedLibrary = option('--library', process.env.NANOMUSIC_SCENE_LIBRARY);
if (!requestedLibrary || !path.isAbsolute(requestedLibrary)) throw Error('Supply an absolute --library Workshop directory.');
const library = path.resolve(requestedLibrary);
const output = option('--out');
if (!output || !path.isAbsolute(output)) throw Error('Supply a fresh absolute --out directory.');
const batchSize = Number(option('--batch-size', '8'));
if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 32) throw Error('Batch size must be in 1..32.');
if (!['silent', 'flat', 'music'].includes(option('--audio-profile', 'silent'))) throw Error('Invalid audio profile.');
if (existsSync(path.join(output, 'inventory.json'))) throw Error('Output already has an inventory; choose a fresh directory.');
await mkdir(output, { recursive: true });
const scenes = await discoverSceneProjects(library);
if (!scenes.length) throw Error('No Scene packages found.');
const inventory = { startedAt: new Date().toISOString(), sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), library, scenes };
const sourcePatch = execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: root });
inventory.workingTreePatchSha256 = createHash('sha256').update(sourcePatch).digest('hex');
await writeFile(path.join(output, 'source.patch'), sourcePatch);
await writeFile(path.join(output, 'inventory.json'), JSON.stringify(inventory, null, 2));
const config = path.join(output, 'tauri-capture.json');
await writeFile(config, JSON.stringify({ identifier: 'com.nanomusic.scene-regression' }));
const results = new Map();
const runs = [];
async function saveSummary() {
  const entries = [...results.values()];
  const summary = {
    ...inventory, updatedAt: new Date().toISOString(),
    scope: 'Windows WebView2 GPU regression, not controlled Wallpaper Engine Native fidelity certification.',
    captureSize: [1280, 720], timepoints: [0, 1, 5, 10],
    audioProfile: option('--audio-profile', 'silent'),
    attempted: entries.length, captured: entries.filter(x => x.status === 'captured').length,
    healthy: entries.filter(x => x.visualAccepted).length,
    compatibility: Object.fromEntries(['pass', 'bounded-degradation', 'unsupported', 'capture-failed'].map(key => [key, entries.filter(x => x.compatibilityStatus === key).length])),
    repeatable: entries.filter(x => x.repeatable === true).length,
    probeIndependent: entries.filter(x => x.probeIndependent === true).length,
    strictPassed: entries.filter(x => x.compatibilityStatus === 'pass' && x.repeatable && x.probeIndependent).length,
    allChecksPassed: entries.length === scenes.length && entries.every(x => x.compatibilityStatus === 'pass' && x.repeatable && x.probeIndependent),
    results: entries, runs,
  };
  await writeFile(path.join(output, 'summary.json'), JSON.stringify(summary, null, 2));
}
async function capture(selected, name, timeout) {
  const destination = path.join(output, name);
  const log = createWriteStream(path.join(output, `${name}.log`));
  const argv = ['--experimental-strip-types', path.join(root, 'scripts/scene-graph-capture.ts'), '--release', '--tauri-config', config, '--out', destination, '--check-probe-independence', '--timeout-ms', String(timeout)];
  for (const scene of selected) argv.push('--directory', scene.directory);
  const audio = option('--audio-profile', 'silent');
  if (audio !== 'silent') argv.push('--audio-profile', audio);
  const startedAt = new Date().toISOString();
  console.log(`START ${name}: ${selected.map(x => x.id).join(', ')}`);
  const child = spawn(process.execPath, argv, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  await new Promise(resolve => log.end(resolve));
  runs.push({ name, startedAt, finishedAt: new Date().toISOString(), exitCode: code });
  for (const scene of selected) {
    const reportPath = path.join(destination, scene.id, 'batch1_report.json');
    try {
      const report = JSON.parse(await readFile(reportPath, 'utf8'));
      const repeat = report.timeSeries.find(x => x['t0-repeat'])?.['t0-repeat'];
      results.set(scene.id, {
        sceneId: scene.id, title: scene.title, status: 'captured', reportPath,
        backendAccepted: report.backend.accepted, visualAccepted: report.acceptance.visual.pass,
        compatibilityStatus: report.acceptance.compatibilityStatus,
        reasons: report.acceptance.compatibilityReasons,
        repeatable: repeat?.pass, repeatability: repeat,
        probeIndependent: report.probeIndependence?.pass,
        effectFailures: report.backend.effectFailures,
        resourceFailures: report.backend.resourceAvailabilityFailures,
        unresolvedDiagnostics: report.acceptance.unresolvedDiagnostics,
        gpuMemory: report.backend.gpuMemory,
      });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const errorFile = path.join(destination, scene.id, 'batch1_error.txt');
      results.set(scene.id, { sceneId: scene.id, title: scene.title, status: 'failed', compatibilityStatus: 'capture-failed', error: existsSync(errorFile) ? await readFile(errorFile, 'utf8') : `No completed report; inspect ${name}.log` });
    }
  }
  await saveSummary();
  console.log(`END ${name}: ${results.size}/${scenes.length} accounted for`);
}
for (let offset = 0; offset < scenes.length; offset += batchSize) {
  await capture(scenes.slice(offset, offset + batchSize), `batch-${String(offset / batchSize + 1).padStart(2, '0')}`, Number(option('--timeout-ms', '600000')));
}
for (const scene of scenes.filter(scene => results.get(scene.id)?.status !== 'captured')) {
  await capture([scene], `retry-${scene.id}`, 180000);
}
await saveSummary();
console.log(`FINISHED ${scenes.length} scenes: ${path.join(output, 'summary.json')}`);
if ([...results.values()].some(x => x.compatibilityStatus !== 'pass' || !x.repeatable || !x.probeIndependent)) process.exitCode = 1;
