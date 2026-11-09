// Actual Rust repository IPC plus the product byte-reader; no WebView decode.
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {createInterface} from "node:readline";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import path from "node:path";
import {readNativeThemeAsset} from "../../src/extensions/runtime/readNativeAsset.ts";
const arg=n=>process.argv[process.argv.indexOf(n)+1],output=arg("--output"),fixture=arg("--fixture");
if(![output,fixture].every(p=>path.isAbsolute(p??'')))throw Error("absolute --output NEW_DIRECTORY --fixture OWNED_PACKAGE required");
await mkdir(output);const binary=path.resolve("src-tauri/target/debug/theme_tool"),sha=b=>createHash('sha256').update(b).digest('hex');
const before={sourceCommit:(await promisify(execFile)('git',['rev-parse','HEAD'])).stdout.trim(),binarySha256:sha(await readFile(binary)),readerSha256:sha(await readFile('src/extensions/runtime/readNativeAsset.ts')),fixture,fixtureManifestSha256:sha(await readFile(path.join(fixture,'manifest.json'))),scope:"Native CLI repository and unchanged product reader, not image decode/cache/UI or performance acceptance",question:"Do128 real owned assets read and release through the new repository opcode while64 simultaneous handle budget remains unchanged?",thresholdsChanged:false};
await writeFile(path.join(output,'before-run.json'),JSON.stringify(before,null,2)+'\n');
const child=spawn(binary,['repository',path.join(output,'store/state.sqlite')],{stdio:['pipe','pipe','pipe']});
const exited=new Promise(resolve=>child.once('exit',resolve));
const pending=new Map();let next=0,revision=0,stderr='';
child.stderr.on('data',data=>stderr+=data);
createInterface({input:child.stdout}).on('line',line=>{const m=JSON.parse(line),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(m.error):p.resolve(m.result);});
const request=async r=>{const v=await new Promise((resolve,reject)=>{const id=++next,timer=setTimeout(()=>reject(Error('Native request timeout')),15000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,request:r})+'\n');});if(v?.state)revision=v.state.revision;else if(v?.revision!==undefined)revision=v.revision;return v;};
const report={...before,assets:[],startedAt:Date.now(),status:'running'};
try{
 await request({op:'snapshot'});const inspected=await request({op:'inspect',path:fixture});
 const m=JSON.parse(inspected.report.files.find(f=>f.path==='manifest.json').text);report.packageDigest=inspected.report.digest;
 await request({op:'install',revision,ticket:inspected.ticket});
 await request({op:'configure',revision,id:m.id,digest:inspected.report.digest,grants:[...m.capabilities.required,...m.capabilities.optional],settings:{}});
 const opened=await request({op:'begin',revision,id:m.id,digest:inspected.report.digest,trial:true});
 const assets=inspected.report.files.filter(f=>f.mime.startsWith('image/'));assert.equal(assets.length,128);
 for(const file of assets){const bytes=await readNativeThemeAsset(request,opened.instance,file.path,new AbortController().signal);assert.equal(bytes.length,file.size);assert.equal(sha(bytes),sha(await readFile(path.join(fixture,file.path))));report.assets.push({path:file.path,bytes:bytes.length,sha256:sha(bytes),nativeBlake3:file.hash});}
 await request({op:'finish',revision,instance:opened.instance,success:true,error:''});
 await request({op:'close',instance:opened.instance});report.final=await request({op:'snapshot'});
 assert.deepEqual(report.final.runtime,{instances:0,staging:0});report.status='passed within native byte-read/release scope';
}catch(error){report.status='failed';report.failure=error instanceof Error?{message:error.message,stack:error.stack}:error;process.exitCode=1;}
finally{child.stdin.end();await exited;report.endedAt=Date.now();report.stderr=stderr;await writeFile(path.join(output,'result.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({status:report.status,assets:report.assets.length,failure:report.failure}));}
