import{execFile}from'node:child_process';import{promisify}from'node:util';import fs from'node:fs/promises';
const exec=promisify(execFile),r='/tmp/nanomusic-native-soak-fixed30-20261016-attempt1',o='/tmp/nanomusic-native-soak-fixed30-observations-20261016';
const phase=JSON.parse(await fs.readFile(r+'/native-coexistence/phase.json','utf8')),s=JSON.parse(await fs.readFile(r+'/native-coexistence/soak.json','utf8')),obs=JSON.parse(await fs.readFile(o+'/observations.json','utf8'));
if(phase.name!=='soak-diagnostic-hold'||!s.endedAt||s.recovery.length!==4||obs.samples.length!==18||obs.errors.length)throw Error('Only after natural+recovery and18 verified observations');
const output=process.argv[2];if(!output?.startsWith('/tmp/'))throw Error('New tmp output required');await fs.mkdir(output);
const pid=obs.rendererPid,host=18761,records=[],ids=new Map();let id=0;
const clean=t=>t.replace(/^Process:.*$|^Path:.*$|^Identifier:.*$|^UUID:.*$|^Parent Process:.*$|^Date\/Time:.*$/gm,'').replace(/0x[0-9a-f]+/gi,a=>{if(!ids.has(a))ids.set(a,`[block-${++id}]`);return ids.get(a)});
async function identity(){const x=await exec('/usr/bin/lsappinfo',['info','-long','-app',String(pid)]);const h=await exec('/usr/bin/lsappinfo',['info','-long','-app',String(host)]);const c=x.stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m)?.[1];if(+x.stdout.match(/^"pid"=(\d+)$/m)?.[1]!==pid||+h.stdout.match(/^"pid"=(\d+)$/m)?.[1]!==host||+c!==obs.coalition||h.stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m)?.[1]!==c)throw Error('Identity mismatch');return{pid,host,coalition:+c,at:Date.now()}}
const before=await identity();
let raw='';
for(const [label,args]of[['webgl-context-addresses',['--noContent','--addresses=WebCore::WebGL2RenderingContext',String(pid)]]]){
 const at=Date.now();const q=await exec('/usr/bin/heap',args,{timeout:25000,maxBuffer:16*1024*1024});raw=q.stdout;await fs.writeFile(output+'/'+label+'-raw.txt',raw);await fs.writeFile(output+'/'+label+'.txt',clean(raw));records.push({label,at,endedAt:Date.now(),exitCode:0});
}
const addresses=[...new Set([...raw.matchAll(/^\s*(0x[0-9a-f]+)(?=[:\s])/gim)].map(x=>x[1]))];
// Only exact context rows, bounded number; no arbitrary full-memory contents.
for(const [i,address]of addresses.slice(0,8).entries()){
 const at=Date.now();let q,exitCode=0;try{q=await exec('/usr/bin/leaks',['--noContent','--quiet','--traceTree='+address,String(pid)],{timeout:25000,maxBuffer:16*1024*1024})}catch(e){q=e;exitCode=e.code}
 await fs.writeFile(output+`/webgl-context-${i+1}-trace.txt`,clean((q.stdout??'')+'\n'+(q.stderr??'')));records.push({label:`context-${i+1}-trace`,target:ids.get(address),at,endedAt:Date.now(),exitCode});
}
const result={before,after:await identity(),addressesFound:addresses.length,records,scope:'Post-natural/recovery only; read-only malloc reverse references may pause/touch target. Pseudonymous block labels preserve pointer equality within this scan only. No content descriptions, no forcedGC/cache pressure. Root chain does not prove JS owner or actualGL payload.'};
await fs.writeFile(output+'/summary.json',JSON.stringify(result,null,2)+'\n');console.log(result);
