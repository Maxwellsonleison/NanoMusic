// Build only. Ordinary product entry, no QA alias/entry/devtools/fault probes.
// Native UI actions and OS profiler attachment are separate recorded stages.
import {build} from "vite";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFile,writeFile,mkdir,readdir,cp} from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
const exec=promisify(execFile),arg=n=>process.argv[process.argv.indexOf(n)+1];
const output=arg("--output");
if(process.platform!=="darwin"||!process.argv.includes("--output")||!path.isAbsolute(output))throw Error("macOS --output NEW_ABSOLUTE_DIRECTORY required");
await mkdir(output);
const git=async args=>(await exec("git",args)).stdout.trim();
await exec("git",["diff","--quiet","HEAD","--","src","src-tauri","package.json","package-lock.json","vite.config.ts"]);
const commit=await git(["rev-parse","HEAD"]),identifier="com.nanomusic.p4perf.r"+Date.now(),productName="NanoMusic P4 Product "+identifier.split('.').at(-1);
const sha=b=>createHash("sha256").update(b).digest("hex");
const policy=await readFile("scripts/extensions/acceptance-policy.v1.json");
if(sha(policy)!=="d459e8d2777bb6198ca4513682f6b6009c1bf00b490bc45b2574e2e1bf99c832")throw Error("Frozen policy changed");
await writeFile(path.join(output,"policy-before-build.json"),policy);
const env={...process.env};
for(const key of Object.keys(env))if(key.startsWith("NANOMUSIC_")||key.startsWith("VITE_NANOMUSIC_")||key.startsWith("Malloc"))delete env[key];
const frontend=path.join(output,"frontend");
const moduleIds=new Set();
await build({plugins:[{name:"record-product-module-graph",generateBundle(_options,bundle){
  for(const chunk of Object.values(bundle))if(chunk.type==="chunk")for(const id of Object.keys(chunk.modules))moduleIds.add(id);
}}],build:{outDir:frontend,emptyOutDir:true,rollupOptions:{input:path.resolve("index.html")}}});
if(!moduleIds.size||[...moduleIds].some(id=>id.includes('/src/dev/')))throw Error("Ordinary product module graph missing or contains QA modules");
await writeFile(path.join(output,"frontend-module-graph.json"),JSON.stringify([...moduleIds].sort(),null,2)+'\n');
const files=[];
async function walk(dir){for(const d of await readdir(dir,{withFileTypes:true})){const file=path.join(dir,d.name);if(d.isDirectory())await walk(file);else{const b=await readFile(file);files.push({path:path.relative(frontend,file),bytes:b.length,sha256:sha(b)});}}}
await walk(frontend);
// Ordinary main.tsx retains its existing dormant Scene diagnostic functions;
// no acceptance autorun or those functions are invoked by this builder.
const forbidden=["NativeCoexistenceBootstrap","nativeCoexistenceProbe","nativeObservedCore","NativeBoundaryReceipts","NativeUserPathBootstrap"];
for(const f of files.filter(f=>f.path.endsWith('.js'))){const text=(await readFile(path.join(frontend,f.path))).toString();if(forbidden.some(n=>text.includes(n)))throw Error("QA entry leaked into ordinary build");}
const mac=JSON.parse(await readFile("src-tauri/tauri.macos.conf.json","utf8"));
const config={productName,identifier,build:{beforeBuildCommand:"",frontendDist:frontend},app:{windows:[{...mac.app.windows[0],title:productName,url:"index.html",devtools:false}]},bundle:{active:true,targets:["app"],fileAssociations:[]}};
const configFile=path.join(output,"tauri.product.conf.json");await writeFile(configFile,JSON.stringify(config,null,2)+'\n');
let result;
try{result=await exec(process.execPath,["node_modules/.bin/tauri","build","--config",configFile,"--","--locked","--no-default-features"],{env,timeout:600000,maxBuffer:16*1024*1024});}
catch(error){await writeFile(path.join(output,"native-build.txt"),String(error.stdout??'')+String(error.stderr??''));throw error;}
await writeFile(path.join(output,"native-build.txt"),result.stdout+result.stderr);
const app=path.resolve("src-tauri/target/release/bundle/macos/"+productName+".app"),binary=path.join(app,"Contents/MacOS/nanomusic");
const sign=await exec("codesign",["--verify","--deep","--strict","--verbose=2",app]);await writeFile(path.join(output,"codesign.txt"),sign.stdout+sign.stderr);
const manifest={sourceCommit:commit,sourceTree:await git(["rev-parse","HEAD^{tree}"]),identifier,app,binary,binarySha256:sha(await readFile(binary)),configurationSha256:sha(await readFile(configFile)),policySha256:sha(policy),frontendFiles:files,productEntry:"index.html → src/main.tsx",backendFeatures:"--locked --no-default-features",qaAliases:[],qaEntry:false,qaArtifactEnvironment:false,devtools:false,diagnostics:"Ordinary dormant Scene hooks unchanged and not invoked; no extra functional/fault observers",performance:"not run by builder",thresholdsChanged:false,windows:"pending"};
await writeFile(path.join(output,"manifest.json"),JSON.stringify(manifest,null,2)+'\n');
await cp("scripts/extensions/build-product-performance-candidate.mjs",path.join(output,"builder-source.mjs.txt"));
console.log(JSON.stringify({identifier,app,binarySha256:manifest.binarySha256,sourceCommit:commit,performance:"not run"}));
