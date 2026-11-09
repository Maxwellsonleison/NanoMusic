// OS counters only. UI observations, Instruments, builds and heap diagnostics
// must be outside this quiet interval. No frozen callback/frame verdict is made.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
const exec=promisify(execFile),arg=n=>process.argv[process.argv.indexOf(n)+1];
const output=arg('--output'),launchPath=arg('--launch'),label=arg('--label'),configPath=arg('--configuration');
if(process.platform!=='darwin'||!path.isAbsolute(output??'')||!label||!launchPath||!configPath)throw Error('macOS --launch FILE --configuration FILE --label ARM-THEME --output NEW_ABSOLUTE_DIRECTORY required');
const launch=JSON.parse(await readFile(launchPath,'utf8')),manifest=launch.manifest,hostPid=launch.hostPid;
const preexistingPids=new Set((await readFile(path.join(path.dirname(launchPath),'processes-before-launch.txt'),'utf8')).split('\n').flatMap(l=>{const m=l.match(/^\s*(\d+)\s/);return m?[+m[1]]:[];}));
const excludedUnregistered=new Map();
const policyBytes=await readFile('scripts/extensions/acceptance-policy.v1.json'),sha=b=>createHash('sha256').update(b).digest('hex');
if(sha(policyBytes)!=='d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832'||manifest.qaEntry!==false||manifest.devtools!==false)throw Error('Frozen ordinary policy/manifest required');
if(sha(await readFile(manifest.binary))!==manifest.binarySha256)throw Error('Binary changed');
const config=JSON.parse(await readFile(configPath,'utf8'));
if(config.hostPid!==hostPid||config.quality!=='quality'||config.volume!==.08||config.hideDelay!==null||config.reduceMotion!==false||config.artistImageOnline!==false||!['wave','spatial','earth'].includes(config.theme)||!config.uiEvidence)throw Error('Recorded native UI configuration required');
if(!['reference-none','candidate-none','candidate-three-slots'].includes(config.arm))throw Error('Unknown ordinary comparison arm');
for(const evidence of config.uiEvidence){if(sha(await readFile(evidence.path))!==evidence.sha256)throw Error('UI evidence changed');}
await mkdir(output);
const policy=JSON.parse(policyBytes);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const identity=async pid=>{
 const {stdout}=await exec('/usr/bin/lsappinfo',['info','-long','-app',String(pid)],{timeout:5000});
 const p=+stdout.match(/^"pid"=(\d+)$/m)?.[1],coalition=+stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m)?.[1],identifier=stdout.match(/^"CFBundleIdentifier"="([^"]+)"$/m)?.[1];
 if(p!==pid||!coalition||!identifier)throw Error('Incomplete PID identity: '+pid);return{pid,coalition,identifier};
};
const members=async()=>{
 const host=await identity(hostPid);if(host.identifier!==manifest.identifier)throw Error('Host identity changed');
 const {stdout}=await exec('/bin/ps',['-axo','pid=,comm=']);const result=[{...host,kind:'host'}];
 for(const l of stdout.split('\n')){const m=l.match(/^\s*(\d+)\s+(.+)$/);if(!m||!/WebKit\.(WebContent|GPU)/.test(m[2]))continue;let id;try{id=await identity(+m[1]);}catch(error){if(!preexistingPids.has(+m[1]))throw error;excludedUnregistered.set(+m[1],{pid:+m[1],reason:'Already existed in saved pre-launch process inventory and has no complete LaunchServices identity; excluded, never attributed to this app'});continue;}if(id.coalition===host.coalition)result.push({...id,kind:/WebKit\.GPU/.test(m[2])?'gpu':'renderer'});}
 if(result.filter(p=>p.kind==='renderer').length!==1||result.filter(p=>p.kind==='gpu').length!==1)throw Error('Ambiguous WebContent/GPU coalition; never sum unrelated processes');
 return result.sort((a,b)=>a.pid-b.pid);
};
function seconds(value){const p=value.split(':').map(Number);if(![2,3].includes(p.length)||p.some(v=>!Number.isFinite(v)||v<0))throw Error('Invalid CPU time');return p.reduce((a,b)=>a*60+b,0);}
const counters=async bindings=>{
 const began=performance.now(),at=Date.now();const{stdout}=await exec('/bin/ps',['-p',bindings.map(p=>p.pid).join(','),'-o','pid=,rss=,time=,lstart=']);const ended=performance.now();
 const rows=stdout.trim().split('\n').map(l=>{const m=l.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);if(!m)throw Error('Malformed ps sample');return{pid:+m[1],rssKiB:+m[2],cpuTime:m[3],cpuSeconds:seconds(m[3]),started:m[4].trim()};});
 if(rows.length!==bindings.length||bindings.some(b=>!rows.some(r=>r.pid===b.pid)))throw Error('PID missing during interval');
 return{at,monotonicMidpointMs:(began+ended)/2,queryDurationMs:ended-began,raw:stdout,processes:rows};
};
const result={label,scope:'Uninstrumented ordinary renderer; separate host/WebContent/GPU-service CPU counters, not GPU execution utilization, VRAM or callback timing',plan:{...policy.performance,thresholds:'No new CPU/RSS numerical gate'},configuration:config,launchPath,manifestBinarySha256:manifest.binarySha256,policySha256:sha(policyBytes),startedAt:Date.now(),rounds:[],errors:[],formalCallbackFrameGpuVramAcceptance:'pending'};
const save=()=>writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2)+'\n');await save();
try{
 for(let round=1;round<=policy.performance.rounds;round++){
  const beforeIdentity=await members();await sleep(policy.performance.warmupMs);
  const before=await counters(beforeIdentity);await sleep(policy.performance.sampleMs);const after=await counters(beforeIdentity);
  const afterIdentity=await members();if(JSON.stringify(beforeIdentity)!==JSON.stringify(afterIdentity))throw Error('Membership/identity changed');
  const elapsedMs=after.monotonicMidpointMs-before.monotonicMidpointMs;
  const processes=beforeIdentity.map(id=>{const a=before.processes.find(p=>p.pid===id.pid),b=after.processes.find(p=>p.pid===id.pid);if(a.started!==b.started||b.cpuSeconds<a.cpuSeconds)throw Error('PID reused/counter reset');return{...id,cpuPercentOneCore:(b.cpuSeconds-a.cpuSeconds)*100000/elapsedMs,cpuSecondsDelta:b.cpuSeconds-a.cpuSeconds,rssMiBBefore:a.rssKiB/1024,rssMiBAfter:b.rssKiB/1024};});
  result.rounds.push({round,beforeIdentity,afterIdentity,before,after,elapsedMs,processes});await save();
 }
 result.status='complete OS CPU-counter intervals only; no mandatory frame/GPU/VRAM verdict';
}catch(error){result.status='incomplete';result.errors.push(String(error));process.exitCode=1;}
result.excludedUnregisteredPreexisting=[...excludedUnregistered.values()];result.endedAt=Date.now();await save();console.log(JSON.stringify({label,status:result.status,rounds:result.rounds.length,errors:result.errors}));
