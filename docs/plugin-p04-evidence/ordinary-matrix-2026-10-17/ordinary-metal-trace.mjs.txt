// Separate profiler windows, never part of ordinary OS CPU-counter intervals.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
const exec=promisify(execFile),arg=n=>process.argv[process.argv.indexOf(n)+1];
const output=arg('--output'),input=arg('--cpu-result'),launchFile=arg('--launch');
if(process.platform!=='darwin'||!path.isAbsolute(output??'')||!input||!launchFile)throw Error('macOS --cpu-result FILE --launch FILE --output NEW_ABSOLUTE_DIRECTORY');
const cpu=JSON.parse(await readFile(input,'utf8')),launch=JSON.parse(await readFile(launchFile,'utf8'));
const hash=b=>createHash('sha256').update(b).digest('hex'),policy=await readFile('scripts/extensions/acceptance-policy.v1.json');
if(hash(policy)!=='d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832'||launch.manifest.qaEntry!==false||launch.manifest.devtools!==false||hash(await readFile(launch.manifest.binary))!==cpu.manifestBinarySha256||cpu.rounds.length!==3||cpu.errors.length)throw Error('Frozen ordinary completed CPU arm required');
const bindings=cpu.rounds.at(-1).afterIdentity,host=bindings.find(p=>p.kind==='host'),gpu=bindings.find(p=>p.kind==='gpu');
if(host.pid!==launch.hostPid)throw Error('Host changed');
const verify=async()=>{
 const rows=[];
 for(const expected of bindings){const{stdout}=await exec('/usr/bin/lsappinfo',['info','-long','-app',String(expected.pid)]);const actual={pid:+stdout.match(/^"pid"=(\d+)$/m)?.[1],coalition:+stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m)?.[1],identifier:stdout.match(/^"CFBundleIdentifier"="([^"]+)"$/m)?.[1]};if(actual.pid!==expected.pid||actual.coalition!==expected.coalition||actual.identifier!==expected.identifier)throw Error('Trace process identity changed');rows.push(actual);}return rows;
};
await mkdir(output);
const result={label:cpu.label,configuration:cpu.configuration,binarySha256:cpu.manifestBinarySha256,policySha256:hash(policy),scope:'Separate Metal System Trace profiler run; process-filtered GPU execution intervals only, not unprofiled CPU or renderer callback timing',startedAt:Date.now(),plan:{template:'Metal System Trace',attachPid:gpu.pid,extraProfilerStartupSettleMs:4000,warmupMs:1500,sampleMs:2500,rounds:3,timeLimitMs:16000,windows:[{round:1,startNs:5500000000,endNs:8000000000},{round:2,startNs:9500000000,endNs:12000000000},{round:3,startNs:13500000000,endNs:16000000000}],noPrompt:true,inducedGpuPerformanceState:'Default; no recording options override',thresholdsChanged:false},before:await verify(),errors:[],mandatoryCallbackFrameVramVerdict:'pending; hardware/OS rows must not substitute callback or exact VRAM'};
const save=()=>writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2)+'\n');await save();
const run=async(args,file)=>{try{const r=await exec('/usr/bin/xcrun',['xctrace',...args],{timeout:180000,maxBuffer:4*1024*1024});await writeFile(path.join(output,file),r.stdout+r.stderr);}catch(e){await writeFile(path.join(output,file),String(e.stdout??'')+String(e.stderr??''));throw e;}};
try{
 const trace=path.join(output,'recording.trace');await run(['record','--template','Metal System Trace','--attach',String(gpu.pid),'--time-limit','16s','--no-prompt','--output',trace],'record-console.txt');
 result.after=await verify();result.recordingEndedAt=Date.now();await save();
 await run(['export','--input',trace,'--toc','--output',path.join(output,'toc.xml')],'toc-console.txt');
 for(const schema of ['metal-gpu-intervals','metal-resource-allocations'])await run(['export','--input',trace,'--xpath',`/trace-toc/run[@number="1"]/data/table[@schema="${schema}"]`,'--output',path.join(output,schema+'.xml')],schema+'-export-console.txt');
 result.status='recorded and exported; requires owned-process filtering and coverage review';
}catch(e){result.status='incomplete';result.errors.push(String(e));process.exitCode=1;}
result.endedAt=Date.now();await save();console.log(JSON.stringify({label:result.label,status:result.status,errors:result.errors}));
