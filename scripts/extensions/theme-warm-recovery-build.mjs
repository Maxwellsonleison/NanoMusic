// Prepare full embedded debug playback fixtures before either timed arm. No launch.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { build } from 'vite';
import { hostFixtureBuild } from './host-fixture-build.mjs';
const exec = promisify(execFile), arg = n => process.argv[process.argv.indexOf(n)+1];
const output=arg('--output'),fixtureRoot=arg('--fixtures'),smoke=process.argv.includes('--smoke'),posthoc=process.argv.includes('--posthoc');
assert(!(smoke&&posthoc));
assert(process.platform==='darwin'&&path.isAbsolute(output??'')&&path.isAbsolute(fixtureRoot??''));
await mkdir(output);
const sha=b=>createHash('sha256').update(b).digest('hex');
const planPath=posthoc?'scripts/extensions/native-posthoc-live-heap-plan.v1.json':smoke?'scripts/extensions/native-warm-recovery-smoke-plan.v1.json':'scripts/extensions/native-warm-recovery-plan.v1.json',plan=JSON.parse(await readFile(planPath,'utf8'));
// Preserve the frozen schedule and thresholds, disclose the new workload separately.
delete plan.package;
plan.workload = 'host-layers';
plan.presentation = 'A stays on Wave. B toggles host controls, effect and lyrics. Both repositories remain empty.';
if (!posthoc) plan.question = 'Do host playback layers leave extra allocation or retired payload after equal prewarming?';
const effectivePlan = JSON.stringify(plan, null, 2) + '\n';
const policy=await readFile('scripts/extensions/acceptance-policy.v1.json');
assert.equal(sha(policy),'d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832');
const fixture=await readFile(path.join(fixtureRoot,'inventory.json'));
// Pin only the three media rows from the archived one-hour reference inventory.
const media = JSON.parse(fixture).files.filter(row => row.path.startsWith('media/'));
assert.equal(sha(JSON.stringify(media)), 'b5c74dec96d290550c51232194e7fe9a1f33351748d47c06c548f85c5f81d19e');
for (const row of media) assert.equal(sha(await readFile(path.join(fixtureRoot, row.path))), row.sha256, row.path);
await writeFile(path.join(output,'policy-before-run.json'),policy);
await writeFile(path.join(output,'fixture-inventory.json'),fixture);
await writeFile(path.join(output,'plan-before-run.json'),effectivePlan);
const sourceCommit=(await exec('git',['rev-parse','HEAD'])).stdout.trim();
assert.equal((await exec('git',['status','--porcelain'])).stdout.trim(),'','Freeze QA before building');
await mkdir(path.join(output,'sources'));
const sourceFiles=['src/dev/hostFixture.tsx','src/dev/hostLayerDefinitions.ts','scripts/extensions/host-fixture-build.mjs','src/dev/hostLayerProbe.ts','scripts/extensions/host-layer-evidence.mjs','src/dev/NativeWarmRecoveryControl.ts','src/dev/nativeWarmObservedCore.ts','src/dev/nativeControlWitness.ts',planPath,'scripts/extensions/warm-recovery-native.html','scripts/extensions/theme-warm-recovery-build.mjs','scripts/extensions/theme-warm-recovery-run.py','scripts/extensions/theme-process-births.py',...(posthoc?['scripts/extensions/theme-posthoc-native.py']:[])];
const sources=[];
for(const p of sourceFiles){const b=await readFile(p);await writeFile(path.join(output,'sources',path.basename(p)+'.txt'),b);sources.push({path:p,sha256:sha(b)});}
const dependencies=[];
for(const p of ['package.json','bun.lock','src-tauri/Cargo.lock','src-tauri/Cargo.toml','src-tauri/tauri.conf.json','src-tauri/tauri.macos.conf.json'])dependencies.push({path:p,sha256:sha(await readFile(p))});
const versions={node:process.version,rust:(await exec('rustc',['--version'])).stdout.trim(),cargo:(await exec('cargo',['--version'])).stdout.trim(),os:(await exec('sw_vers',[])).stdout};
for(const p of ['react','react-dom','three','vite','typescript','@tauri-apps/api','@tauri-apps/cli'])versions[p]=JSON.parse(await readFile('node_modules/'+p+'/package.json','utf8')).version;
const pair={sourceCommit,productSource:sourceCommit,sources,dependencies,versions,fixtureRoot,fixtureSha256:sha(fixture),policySha256:sha(policy),workload:plan.workload,planSha256:sha(effectivePlan),arms:[],presentationBinding:'hostFixture',thresholdsChanged:false,windows:'pending',p5Started:false};
await writeFile(path.join(output,'pair-manifest.json'),JSON.stringify(pair,null,2)+'\n');
for(const arm of smoke?['B']:['A','B']){
 const root=await mkdtemp(path.join(os.tmpdir(),'nanomusic-warm-recovery-')),frontend=path.join(root,'frontend');
 const identifier='com.nanomusic.p4warm.'+arm.toLowerCase()+'r'+Date.now(),productName='NanoMusic P4 Warm '+identifier.split('.').at(-1);
 await build({plugins:[hostFixtureBuild()],resolve:{alias:[{find:'@tauri-apps/api/core',replacement:path.resolve('src/dev/nativeWarmObservedCore.ts')}]},define:{__NATIVE_WARM_RECOVERY_CONFIG__:JSON.stringify({identifier,fixtureRoot,arm,plan})},build:{outDir:frontend,emptyOutDir:true,rollupOptions:{input:path.resolve('scripts/extensions/warm-recovery-native.html')}}});
 const mac=JSON.parse(await readFile('src-tauri/tauri.macos.conf.json','utf8'));
 const config={productName,identifier,build:{beforeBuildCommand:'',frontendDist:frontend},app:{windows:[{...mac.app.windows[0],title:productName,devtools:true,url:'scripts/extensions/warm-recovery-native.html'}],security:{capabilities:['default','macos','macos-settings-commands',{identifier:'native-matrix-window',windows:['main'],permissions:['core:window:allow-show','core:window:allow-set-focus','core:window:allow-set-always-on-top']}]}},bundle:{active:true,targets:['app'],fileAssociations:[]}};
 const configFile=path.join(root,'tauri.warm.conf.json');await writeFile(configFile,JSON.stringify(config,null,2)+'\n');
 const armOutput=path.join(output,arm);await mkdir(armOutput);await cp(configFile,path.join(armOutput,'tauri.warm.conf.json'));
 console.log('BUILD',arm,identifier);
 const builder=spawn(process.execPath,['node_modules/.bin/tauri','build','--debug','--config',configFile,'--','--locked','--no-default-features','--features','tauri/devtools'],{stdio:['ignore','pipe','pipe']});let log='';for(const s of [builder.stdout,builder.stderr])s.on('data',d=>log+=d);
 const code=await new Promise(r=>builder.on('exit',r));await writeFile(path.join(armOutput,'native-build.txt'),log);assert.equal(code,0,log.slice(-3000));
 const app=path.resolve('src-tauri/target/debug/bundle/macos/'+productName+'.app'),binary=path.join(app,'Contents/MacOS/nanomusic');
 const signed=await exec('codesign',['--verify','--deep','--strict','--verbose=2',app]);await writeFile(path.join(armOutput,'codesign.txt'),signed.stdout+signed.stderr);
 const manifest={arm,workload:plan.workload,identifier,productName,app,binary,binarySha256:sha(await readFile(binary)),frontend,configFile,sourceCommit,productionBuild:false,embeddedAssets:true,backendFeatures:'--no-default-features --features tauri/devtools; '+(posthoc?'Inspector only after natural result; separate diagnostic':'Inspector never opened'),posthocDiagnosticHold:posthoc,allocationStackLogging:false,policySha256:sha(policy)};
 await writeFile(path.join(armOutput,'runtime-manifest.json'),JSON.stringify(manifest,null,2)+'\n');pair.arms.push(manifest);await writeFile(path.join(output,'pair-manifest.json'),JSON.stringify(pair,null,2)+'\n');
}
console.log('READY pair prepared; neither arm launched',output);
