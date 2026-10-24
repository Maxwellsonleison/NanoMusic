// Read-only replay of archived scope; never launches an app, rewrites evidence,
// enables accessibility, connects Inspector, performs GC or claims native truth.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
const root=import.meta.dirname;
const json=async name=>JSON.parse(await readFile(path.join(root,name),'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const inventory=await json('inventory.json');
for(const file of inventory.files){
  const bytes=await readFile(path.join(root,file.path));
  assert.equal(bytes.length,file.bytes,file.path); assert.equal(sha(bytes),file.sha256,file.path);
}
const v=await json('validation.json'),c=await json('raw/corpus-comparison.json');
assert.equal(v.productCommit,'a4eb640233a8eb08d6b9fee8c9d196cfc177a85a');
assert.equal(v.p4,'open'); assert.equal(v.thresholdsChanged,false); assert.equal(v.p5Started,false);
assert.deepEqual(v.node,{tests:843,pass:826,skipped:17,failed:0});
const nodeLog=gunzipSync(await readFile(path.join(root,'raw/final-node.log.gz'))).toString();
for(const text of ['tests 843','pass 826','fail 0','skipped 17'])assert.ok(nodeLog.includes(text),text);
const gpu=await json('raw/native-gpu-report.json'); assert.equal(gpu.status,'passed');
assert.equal(gpu.temporal.reduce((n,t)=>n+t.checks.length,0),36);assert.equal(gpu.sentinel.checks.length,6);
assert.equal(c.scenes,69);assert.equal(c.entries.length,69); assert.equal(c.missingSceneIds.length,0);
assert.equal(c.frames,276);assert.equal(c.exactMatches,272);
const pngs=c.entries.flatMap(e=>e.allPngs);
assert.equal(pngs.length,760);assert.equal(pngs.filter(i=>i.exactMatch).length,751);
for(const frame of pngs)assert.equal(frame.exactMatch,frame.candidateSha256===frame.referenceSha256);
assert.equal(c.entries.filter(e=>e.allPngs.every(p=>p.exactMatch)).length,67);
assert.deepEqual(c.entries.filter(e=>e.allPngs.some(p=>!p.exactMatch)).map(e=>e.sceneId).sort(),['3288381550','3509806978']);
assert.ok(c.entries.every(e=>e.sameInputs&&e.sameCompatibility&&e.samePreparedResourceIdentity&&e.sameResourceAvailabilityFailures));
assert.deepEqual(c.compatibilityCounts,{'bounded-degradation':64,pass:4,unsupported:1});
assert.equal(c.regressionStatus,'incomplete or differences require review');
for(const e of c.entries){
  const b=gunzipSync(await readFile(path.join(root,'raw/corpus-report-'+e.sceneId+'.json.gz')));
  assert.equal(sha(b),e.candidateReportSha256,e.sceneId);
}
const ordinary=await json('raw/ordinary-manifest.json');
assert.equal(ordinary.sourceCommit,v.productCommit);assert.equal(ordinary.qaEntry,false);assert.equal(ordinary.devtools,false);
assert.equal(ordinary.binarySha256,v.ordinaryBuild.binarySha256);
const cleanup=await json('raw/cleanup-observation.json'); assert.equal(cleanup.remainingOwnedProcesses,'');
assert.equal(v.voiceOver.captionAndSystemSwitch.voiceOverEnabled,false);
assert.equal(v.voiceOver.captionAndSystemSwitch.appleScriptControl,false);
assert.deepEqual(v.wallpaperEngineNativeTruth,{complete:0,total:69});
const scope=await json('source-scope.json');assert.equal(scope.finalProductMatchesCommit,true);
for(const [file,hash] of Object.entries(scope.hashes)){
  assert.equal(sha(execFileSync('git',['show',v.productCommit+':'+file],{cwd:root})),hash,file);
}
console.log(JSON.stringify({archiveFiles:inventory.files.length,sourceCommit:v.productCommit,
 node:v.node,nativeGpu:v.nativeGpu,graphPngs:{same:272,total:276},allPngs:{same:751,total:760},
 corpus:'incomplete; two video scenes unresolved',p4:'open',ordinaryBuild:'verified within archived scope',
 rawPngsRead:false,windows:'not run',wallpaperEngineNativeTruth:'0/69'},null,2));
