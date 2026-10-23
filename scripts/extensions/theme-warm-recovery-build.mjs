// Prepare full signed embedded release apps before either timed arm. No launch.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { build } from 'vite';
import { gunzipSync } from 'node:zlib';
const exec = promisify(execFile), arg = n => process.argv[process.argv.indexOf(n)+1];
const output=arg('--output'),fixtureRoot=arg('--fixtures'),smoke=process.argv.includes('--smoke'),posthoc=process.argv.includes('--posthoc'),serialization=process.argv.includes('--serialization');
assert([smoke,posthoc,serialization].filter(Boolean).length <= 1);
assert(process.platform==='darwin'&&path.isAbsolute(output??'')&&path.isAbsolute(fixtureRoot??''));
await mkdir(output);
const sha=b=>createHash('sha256').update(b).digest('hex');
const planPath=serialization?'scripts/extensions/native-serialization-plan.v1.json':posthoc?'scripts/extensions/native-posthoc-live-heap-plan.v1.json':smoke?'scripts/extensions/native-warm-recovery-smoke-plan.v1.json':'scripts/extensions/native-warm-recovery-plan.v1.json',plan=JSON.parse(await readFile(planPath,'utf8'));
const policy=await readFile('scripts/extensions/acceptance-policy.v1.json');
assert.equal(sha(policy),'d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832');
const fixture=await readFile(path.join(fixtureRoot,'inventory.json'));
if(!serialization) assert.equal(sha(fixture),'d1af9bb6c07f2cc0c54a32c28fc41b3105b4300309692e89b133b1da86d0e340');
for(const row of JSON.parse(fixture).files)assert.equal(sha(await readFile(path.join(fixtureRoot,row.path))),row.sha256,row.path);
await writeFile(path.join(output,'policy-before-run.json'),policy);
await writeFile(path.join(output,'fixture-inventory.json'),fixture);
await cp(planPath,path.join(output,'plan-before-run.json'));
const sourceCommit=(await exec('git',['rev-parse','HEAD'])).stdout.trim();
assert.equal((await exec('git',['status','--porcelain'])).stdout.trim(),'','Freeze QA before building');
await mkdir(path.join(output,'sources'));
const sourceFiles=['src/dev/nativeSerializationReplay.ts','src/dev/NativeWarmRecoveryControl.ts','src/dev/nativeWarmObservedCore.ts','src/dev/nativeControlWitness.ts',planPath,'scripts/extensions/warm-recovery-native.html','scripts/extensions/theme-warm-recovery-build.mjs','scripts/extensions/theme-warm-recovery-run.py','scripts/extensions/theme-process-births.py',...(posthoc?['scripts/extensions/theme-posthoc-native.py']:[])];
const sources=[];
for(const p of sourceFiles){const b=await readFile(p);await writeFile(path.join(output,'sources',path.basename(p)+'.txt'),b);sources.push({path:p,sha256:sha(b)});}
const dependencies=[];
for(const p of ['package.json','bun.lock','src-tauri/Cargo.lock','src-tauri/Cargo.toml','src-tauri/tauri.conf.json','src-tauri/tauri.macos.conf.json'])dependencies.push({path:p,sha256:sha(await readFile(p))});
const versions={node:process.version,rust:(await exec('rustc',['--version'])).stdout.trim(),cargo:(await exec('cargo',['--version'])).stdout.trim(),os:(await exec('sw_vers',[])).stdout};
for(const p of ['react','react-dom','three','vite','typescript','@tauri-apps/api','@tauri-apps/cli'])versions[p]=JSON.parse(await readFile('node_modules/'+p+'/package.json','utf8')).version;
const pair={sourceCommit,productSource:sourceCommit,historicalProductSource:'04721827c8bcba4312af8fe685666bc3307ba1a5',handleFix:'94096bc',sources,dependencies,versions,fixtureRoot,fixtureSha256:sha(fixture),policySha256:sha(policy),planSha256:sha(await readFile(planPath)),arms:[],productUnchanged:false,thresholdsChanged:false,windows:'pending',p5Started:false};
let replay;
if(serialization) {
 const raw=await readFile(plan.payloadSource), archive=JSON.parse(gunzipSync(raw));
 const records=archive.samples.map((_,i)=>({...archive,samples:archive.samples.slice(0,i+1)}));
 const hashes=records.map(record=>sha(Buffer.from(JSON.stringify(record,null,2))));
 replay={records,hashes};
 const payload={source:plan.payloadSource,sourceSha256:sha(raw),recordCount:records.length,records:records.map((record,i)=>({index:i,sha256:hashes[i],bytes:Buffer.byteLength(JSON.stringify(record,null,2))}))};
 await writeFile(path.join(output,'payload-inventory.json'),JSON.stringify(payload,null,2)+'\n');
 pair.serialization=payload;
 // The regenerated fixture is frozen for both arms. Confirm the owned WAV
 // matches the historical experiment even though AVFoundation MP4 metadata may differ.
 const historical=JSON.parse(await readFile('docs/plugin-p04-evidence/posthoc-live-heap-2026-10-18/fixture-inventory.json','utf8'));
 for(const file of ['media/Coex Audio.wav','media/Coex Audio.lrc']) assert.equal(sha(await readFile(path.join(fixtureRoot,file))),historical.files.find(row=>row.path===file).sha256,file);
}
await writeFile(path.join(output,'pair-manifest.json'),JSON.stringify(pair,null,2)+'\n');
for(const arm of smoke?['B']:['A','B']){
 const root=await mkdtemp(path.join(os.tmpdir(),'nanomusic-warm-recovery-')),frontend=path.join(root,'frontend');
 const identifier='com.nanomusic.p4warm.'+arm.toLowerCase()+'r'+Date.now(),productName='NanoMusic P4 Warm '+identifier.split('.').at(-1);
 await build({resolve:{alias:[{find:'@tauri-apps/api/core',replacement:path.resolve('src/dev/nativeWarmObservedCore.ts')}]},define:{__NATIVE_WARM_RECOVERY_CONFIG__:JSON.stringify({identifier,fixtureRoot,arm:serialization?"A":arm,plan,...(serialization?{serialization:{mode:arm==="A"?"S":"P",...replay}}:{})})},build:{outDir:frontend,emptyOutDir:true,rollupOptions:{input:path.resolve('scripts/extensions/warm-recovery-native.html')}}});
 const mac=JSON.parse(await readFile('src-tauri/tauri.macos.conf.json','utf8'));
 const config={productName,identifier,build:{beforeBuildCommand:'',frontendDist:frontend},app:{windows:[{...mac.app.windows[0],title:productName,devtools:true,url:'scripts/extensions/warm-recovery-native.html'}],security:{capabilities:['default','macos','macos-settings-commands',{identifier:'native-matrix-window',windows:['main'],permissions:['core:window:allow-show','core:window:allow-set-focus','core:window:allow-set-always-on-top']}]}},bundle:{active:true,targets:['app'],fileAssociations:[]}};
 const configFile=path.join(root,'tauri.warm.conf.json');await writeFile(configFile,JSON.stringify(config,null,2)+'\n');
 const armOutput=path.join(output,arm);await mkdir(armOutput);await cp(configFile,path.join(armOutput,'tauri.warm.conf.json'));
 console.log('BUILD',arm,identifier);
 const builder=spawn(process.execPath,['node_modules/.bin/tauri','build','--config',configFile,'--','--locked','--no-default-features','--features','tauri/devtools'],{stdio:['ignore','pipe','pipe']});let log='';for(const s of [builder.stdout,builder.stderr])s.on('data',d=>log+=d);
 const code=await new Promise(r=>builder.on('exit',r));await writeFile(path.join(armOutput,'native-build.txt'),log);assert.equal(code,0,log.slice(-3000));
 const app=path.resolve('src-tauri/target/release/bundle/macos/'+productName+'.app'),binary=path.join(app,'Contents/MacOS/nanomusic');
 const signed=await exec('codesign',['--verify','--deep','--strict','--verbose=2',app]);await writeFile(path.join(armOutput,'codesign.txt'),signed.stdout+signed.stderr);
 const manifest={arm,serializationMode:serialization?(arm==="A"?"S":"P"):undefined,identifier,productName,app,binary,binarySha256:sha(await readFile(binary)),frontend,configFile,sourceCommit,productionBuild:true,embeddedAssets:true,backendFeatures:'--no-default-features --features tauri/devtools; '+(posthoc?'Inspector only after natural result; separate diagnostic':'Inspector never opened'),posthocDiagnosticHold:posthoc,allocationStackLogging:false,policySha256:sha(policy)};
 await writeFile(path.join(armOutput,'runtime-manifest.json'),JSON.stringify(manifest,null,2)+'\n');pair.arms.push(manifest);await writeFile(path.join(output,'pair-manifest.json'),JSON.stringify(pair,null,2)+'\n');
}
console.log('READY pair prepared; neither arm launched',output);
