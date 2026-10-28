// Explicit physical-device diagnostic. Replay keeps every authored operation;
// this measures fence-completed frame sensitivity, not shader timer queries.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { withAndroidWebview, adb, delay } from './android-test-support.mjs';

const option = (key, fallback) => process.argv.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const passIds = option('passes', '').split(',').filter(Boolean);
const repeats = Number(option('repeats', '32')), iterations = Number(option('iterations', '3'));
const output = resolve(option('output', 'tests/.android-gpu-perf/new-pass-profile'));
if (!passIds.length || !Number.isInteger(repeats) || repeats < 1 || repeats > 64
  || !Number.isInteger(iterations) || iterations < 1 || iterations > 5) {
  throw Error('Specify --passes=pass:id,..., --repeats=1..64 and --iterations=1..5');
}
if (existsSync(join(output, 'sensitivity.json'))) throw Error('Choose a fresh output directory');
mkdirSync(output, { recursive: true });
const apkPath = adb(['shell', 'pm', 'path', 'com.nanomusic.player']).toString().trim().split('\n')[0].replace('package:', '');
const apkSha256 = adb(['exec-out', 'sha256sum', apkPath]).toString().split(/\s+/)[0];
await withAndroidWebview(async ({ evaluate }) => {
  const native = action => evaluate(`window.__TAURI_INTERNALS__.invoke('android_media',{request:{op:'playback',action:${JSON.stringify(action)},includeAnalysis:false}})`);
  const before = await native('state');
  const scene = await evaluate(`({id:document.querySelector('.external-visual-theme')?.dataset.resourceId,state:document.querySelector('.external-visual-theme')?.dataset.visualState})`);
  if (scene.state !== 'ready') throw Error('Select an actual ready Android Scene first');
  try {
    if (before.playing) { await native('pause'); await delay(400); }
    const result = await evaluate(`window.__nanomusicProfilePassSensitivity(${JSON.stringify(passIds)},${repeats},${iterations})`);
    writeFileSync(join(output, 'sensitivity.json'), JSON.stringify({ capturedAt: new Date().toISOString(), apkSha256, scene: scene.id, ...result }, null, 2));
    if (!result.results.some(sample => sample.extraDraws > 0)) throw Error('Selected passes did not contain eligible fullscreen overwrite draws; no timing attribution is valid');
    console.log(JSON.stringify({ output, apkSha256, scene: scene.id, mode: result.mode, note: result.note, resolution: result.resolution, samples: result.results }, null, 2));
  } finally {
    if (before.playing) await native('play');
  }
}, { timeoutMs: 180000 });
