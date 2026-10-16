// Seed only a NEW isolated QA repository. No production-library modification.
import {spawn,execFile} from "node:child_process";
import {promisify} from "node:util";
import {createInterface} from "node:readline";
import {mkdir,access,writeFile,readFile,cp} from "node:fs/promises";
import path from "node:path";
const arg=n=>process.argv[process.argv.indexOf(n)+1];
const store=arg("--store"),fixtures=arg("--fixtures"),output=arg("--output");
if(![store,fixtures,output].every(p=>path.isAbsolute(p??""))||!store.includes("/com.nanomusic.p4paths."))throw Error("Require new isolated p4paths --store and absolute --fixtures --output");
try{await access(store);throw Error("Existing store must not be overwritten");}catch(e){if(e.code!=="ENOENT")throw e;}
await mkdir(path.dirname(store),{recursive:true});await mkdir(output);
const binary=path.resolve("src-tauri/target/debug/theme_tool");
let child=spawn(binary,["repository",store],{stdio:["pipe","pipe","inherit"]});
const pending=new Map();let next=0,revision=0;
const attach=()=>createInterface({input:child.stdout}).on("line",line=>{const m=JSON.parse(line),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(m.error):p.resolve(m.result);});
attach();
const stop=async()=>{child.stdin.end();await new Promise((resolve,reject)=>child.once("exit",code=>code===0?resolve():reject(Error("Seed broker failed"))));};
const request=async(op,values={})=>{
 const result=await new Promise((resolve,reject)=>{const id=++next,timer=setTimeout(()=>reject(Error("QA seed timeout")),10000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({id,request:{op,...(op==="snapshot"||op==="inspect"?{}:{revision}),...values}})+"\n");});
 if(result.state)revision=result.state.revision;else if(result.revision!==undefined)revision=result.revision;
 return result;
};
const importPackage=async(input,grants,settings,approve)=>{
 const inspected=await request("inspect",{path:input});
 await request("install",{ticket:inspected.ticket});
 const m=JSON.parse(inspected.report.files.find(f=>f.path==="manifest.json").text);
 if(grants)await request("configure",{id:m.id,digest:inspected.report.digest,grants,settings});
 if(approve){const opened=await request("begin",{id:m.id,digest:inspected.report.digest,trial:true});await request("finish",{instance:opened.instance,success:true,error:""});}
 return {id:m.id,digest:inspected.report.digest};
};
try{
 await request("snapshot");
 const legacy=await importPackage(path.resolve("examples/themes/integrated-lyrics"),["assets.read-own","settings.own","lyrics.current"],{"text-size":40},false);
 const upgradePath=path.join(output,"format2-upgrade-source");
 await cp(path.join(fixtures,"packages/2.0.0"),upgradePath,{recursive:true});
 const upgradeManifest=JSON.parse(await readFile(path.join(upgradePath,"manifest.json"),"utf8"));
 upgradeManifest.id=legacy.id;upgradeManifest.settings.version=2;
 await writeFile(path.join(upgradePath,"manifest.json"),JSON.stringify(upgradeManifest,null,2));
 await importPackage(path.join(fixtures,"packages/2.0.0"),["lyrics.current","media.current"],{},true);
 await importPackage(path.join(fixtures,"packages/2.1.0"),null,{},false);
 const state=await request("snapshot");
 await writeFile(path.join(output,"seed-before-approved-legacy.json"),JSON.stringify(state,null,2));
 await stop();
 // Establish the historical approved version BEFORE importing a new candidate:
 // the real repository correctly discards superseded unapproved drafts.
 await promisify(execFile)("python3",["-c",`
import sqlite3,json,sys
db=sqlite3.connect(sys.argv[1]);state=json.loads(db.execute('SELECT body FROM state WHERE id=1').fetchone()[0]);entry=next(p for p in state['packages'] if p['id']==sys.argv[2])
entry.update(current=sys.argv[3],candidate=None,enabled=True);next(v for v in entry['versions'] if v['digest']==sys.argv[3])['prepared']=True
db.execute('UPDATE state SET body=? WHERE id=1',(json.dumps(state),));db.commit();db.execute('PRAGMA wal_checkpoint(TRUNCATE)');db.close()
`,store,legacy.id,legacy.digest],{timeout:10000});
 child=spawn(binary,["repository",store],{stdio:["pipe","pipe","inherit"]});attach();await request("snapshot");
 const legacyUpgrade=await importPackage(upgradePath,null,{},false);
 await writeFile(path.join(output,"seed-before-historical-state.json"),JSON.stringify(await request("snapshot"),null,2));
 await stop();
 const desired={schemaVersion:1,visual:{packageId:legacy.id,kind:"visual",id:"lyrics"},skin:null,lyrics:null,automatic:false,preset:null};
 const seed=path.join(output,"historical-state-input.json");
 await writeFile(seed,JSON.stringify({legacy,legacyUpgrade,desired,scope:"Owned fixture of retained approved format1 selection plus same-ID format2 with no configuration migration and interrupted transaction marker; not a real user database"},null,2));
 await promisify(execFile)("python3",["-c",`
import sqlite3,json,sys
db=sqlite3.connect(sys.argv[1]);seed=json.load(open(sys.argv[2]));state=json.loads(db.execute('SELECT body FROM state WHERE id=1').fetchone()[0])
entry=next(p for p in state['packages'] if p['id']==seed['legacy']['id'])
entry.update(current=seed['legacy']['digest'],candidate=seed['legacyUpgrade']['digest'],enabled=True)
next(v for v in entry['versions'] if v['digest']==seed['legacy']['digest'])['prepared']=True
state.update(desired=seed['desired'],effective=seed['desired'],safeMode=False,journal={'fixture':'interrupted-before-recovery'},recovery={'fixture':'interrupted-old-runtime'})
db.execute('UPDATE state SET body=? WHERE id=1',(json.dumps(state),));db.commit();db.execute('PRAGMA wal_checkpoint(TRUNCATE)');db.close()
`,store,seed],{timeout:10000});
 console.log(JSON.stringify({status:"seeded historical fixture; application must perform recovery on first open",store,legacy,desired}));
}finally{if(child.exitCode===null)child.kill("SIGTERM");}
