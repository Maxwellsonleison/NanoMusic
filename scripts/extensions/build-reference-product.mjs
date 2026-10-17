// Ordinary pre-plugin reference source, built with the shared pinned toolchain.
import {build} from "vite";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,writeFile,symlink,readdir,cp,realpath} from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
const exec=promisify(execFile),output=process.argv[process.argv.indexOf('--output')+1],repo=process.cwd();
if(process.platform!=='darwin'||!process.argv.includes('--output')||!path.isAbsolute(output))throw Error('macOS --output NEW_ABSOLUTE_DIRECTORY');
await mkdir(output);const source=path.join(await realpath(output),'source');await mkdir(source);
const reference='998d5c623a20eeeeaacdf562d3dc7f7bd9baba3e',sha=b=>createHash('sha256').update(b).digest('hex');
await exec('git',['archive','--format=tar','--output',path.join(output,'source.tar'),reference]);
await exec('tar',['-xf',path.join(output,'source.tar'),'-C',source]);
await symlink(path.join(repo,'node_modules'),path.join(source,'node_modules'),'dir');
const lock=await readFile(path.join(source,'bun.lock'),'utf8'),dependencies=[];
for(const name of ['@tauri-apps/api','@tauri-apps/plugin-dialog','@vitejs/plugin-react','acorn','react','react-dom','three','typescript','vite','@tauri-apps/cli']){
 const entry=lock.split('\n').find(l=>l.trim().startsWith(JSON.stringify(name)+': ['));
 const pinned=entry?.match(/:\s*\["([^"]+)"/)?.[1],actual=JSON.parse(await readFile(path.join(repo,'node_modules',name,'package.json'),'utf8')).version;
 if(pinned!==name+'@'+actual)throw Error('Reference core dependency mismatch: '+name);
 dependencies.push({name,version:actual,baselineBunEntry:pinned});
}
const before={reference,sourceArchiveSha256:sha(await readFile(path.join(output,'source.tar'))),baselineBunLockSha256:sha(await readFile(path.join(source,'bun.lock'))),baselineCargoLockSha256:sha(await readFile(path.join(source,'src-tauri/Cargo.lock'))),sharedInstalledLockFile:'bun.lock',sharedInstalledLockSha256:sha(await readFile(path.join(repo,'bun.lock'))),dependencies,dependencyScope:'Both ordinary builds use the same installed node_modules tree;10 core/build versions also match baseline Bun lock. Not a reproduction of a historical binary.',question:'Whole-version ordinary product comparison; do not label differences as isolated plugin overhead',thresholdsChanged:false};
await writeFile(path.join(output,'before-build.json'),JSON.stringify(before,null,2)+'\n');
const frontend=path.join(output,'frontend'),modules=new Set();
await build({root:source,configFile:path.join(source,'vite.config.ts'),plugins:[{name:'record-reference-module-graph',generateBundle(_o,b){for(const c of Object.values(b))if(c.type==='chunk')for(const id of Object.keys(c.modules))modules.add(id);}}],build:{outDir:frontend,emptyOutDir:true,rollupOptions:{input:path.join(source,'index.html')}}});
if(!modules.size||[...modules].some(n=>n.includes('/src/dev/')))throw Error('QA module in reference');
await writeFile(path.join(output,'frontend-module-graph.json'),JSON.stringify([...modules].sort(),null,2)+'\n');
const mac=JSON.parse(await readFile(path.join(source,'src-tauri/tauri.macos.conf.json'),'utf8'));
const identifier='com.nanomusic.p4ref.r'+Date.now(),productName='NanoMusic P4 Reference '+identifier.split('.').at(-1),configFile=path.join(output,'tauri.reference.conf.json');
await writeFile(configFile,JSON.stringify({productName,identifier,build:{beforeBuildCommand:'',frontendDist:frontend},app:{windows:[{...mac.app.windows[0],title:productName,url:'index.html',devtools:false}]},bundle:{active:true,targets:['app'],fileAssociations:[]}},null,2)+'\n');
const env={...process.env,CARGO_TARGET_DIR:path.join(repo,'src-tauri/target')};
for(const k of Object.keys(env))if(k.startsWith('NANOMUSIC_')||k.startsWith('VITE_NANOMUSIC_')||k.startsWith('Malloc')||k.startsWith('__XPC_Malloc'))delete env[k];
try{const r=await exec(process.execPath,[path.join(repo,'node_modules/.bin/tauri'),'build','--config',configFile,'--','--locked','--no-default-features'],{cwd:source,env,timeout:600000,maxBuffer:16*1024*1024});await writeFile(path.join(output,'native-build.txt'),r.stdout+r.stderr);}
catch(e){await writeFile(path.join(output,'native-build.txt'),String(e.stdout??'')+String(e.stderr??''));throw e;}
const app=path.join(repo,'src-tauri/target/release/bundle/macos',productName+'.app'),binary=path.join(app,'Contents/MacOS/nanomusic');
const signed=await exec('codesign',['--verify','--deep','--strict','--verbose=2',app]);await writeFile(path.join(output,'codesign.txt'),signed.stdout+signed.stderr);
const files=[];async function walk(dir){for(const d of await readdir(dir,{withFileTypes:true})){const f=path.join(dir,d.name);if(d.isDirectory())await walk(f);else{const b=await readFile(f);files.push({path:path.relative(frontend,f),bytes:b.length,sha256:sha(b)});}}}await walk(frontend);
await writeFile(path.join(output,'manifest.json'),JSON.stringify({...before,identifier,app,binary,binarySha256:sha(await readFile(binary)),frontendFiles:files,backendFeatures:'--locked --no-default-features',qaEntry:false,devtools:false,performance:'not run by builder',windows:'pending'},null,2)+'\n');
await cp('scripts/extensions/build-reference-product.mjs',path.join(output,'builder-source.mjs.txt'));console.log(JSON.stringify({app,identifier,reference}));
