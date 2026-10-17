// Launch an already frozen ordinary .app; no renderer hooks or preference injection.
import {readFile,writeFile,mkdir,open} from 'node:fs/promises';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import path from 'node:path';
const exec=promisify(execFile),arg=n=>process.argv[process.argv.indexOf(n)+1];
const source=arg('--manifest'),output=arg('--output');
if(process.platform!=='darwin'||!process.argv.includes('--manifest')||!path.isAbsolute(output??''))throw Error('macOS --manifest FILE --output NEW_ABSOLUTE_DIRECTORY required');
const manifest=JSON.parse(await readFile(source,'utf8'));
if(manifest.qaEntry!==false||manifest.devtools!==false||!/com\.nanomusic\.p4(perf|ref)\.r\d+$/.test(manifest.identifier))throw Error('Only frozen isolated ordinary product manifests');
if(createHash('sha256').update(await readFile(manifest.binary)).digest('hex')!==manifest.binarySha256)throw Error('Binary changed');
await mkdir(output);
const before=await exec('/bin/ps',['-axo','pid=,ppid=,rss=,time=,comm=']);
await writeFile(path.join(output,'processes-before-launch.txt'),before.stdout);
const env={...process.env},removed=[];
for(const k of Object.keys(env))if(/^(NANOMUSIC_|VITE_NANOMUSIC_|Malloc|DYLD_|__XPC_Malloc)/.test(k)){removed.push(k);delete env[k];}
const log=await open(path.join(output,'app-console.txt'),'a');
const child=spawn(manifest.binary,[],{env,stdio:['ignore',log.fd,log.fd]});
const launch={hostPid:child.pid,startedAt:Date.now(),manifest,removedEnvironmentKeys:removed,rendererInjected:false,performance:'not measured by launcher'};
await writeFile(path.join(output,'launch.json'),JSON.stringify(launch,null,2)+'\n');
const awake=spawn('/usr/bin/caffeinate',['-d','-i','-u','-t','7200','-w',String(child.pid)],{stdio:'ignore'});
console.log(JSON.stringify({hostPid:child.pid,identifier:manifest.identifier,output}));
const ended=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',(code,signal)=>resolve({code,signal}));});
await writeFile(path.join(output,'exit.json'),JSON.stringify({...ended,at:Date.now()},null,2)+'\n');
awake.kill();await log.close();
