// Real App and real native store; user actions are performed through macOS UI.
import {invoke} from "@tauri-apps/api/core";
import {getIdentifier} from "@tauri-apps/api/app";
import {getCurrentWindow} from "@tauri-apps/api/window";
import {writePreference,readPreference} from "../lib/preferences";
import {themeManager as manager} from "../extensions/manager/themeManager";
import {installNativeCoexistenceProbe} from "./nativeCoexistenceProbe";
import {nativeIdentitySnapshot} from "./nativeIdentitySnapshot";
declare const __NATIVE_USER_PATH_CONFIG__: {identifier:string;fixtureRoot:string;sceneInputs:string[]};
const config=__NATIVE_USER_PATH_CONFIG__;
if(!import.meta.env.PROD||!config.identifier.startsWith("com.nanomusic.p4paths."))throw Error("Explicit production UI QA required");
const probe=installNativeCoexistenceProbe();
const report:any={scope:"Real isolated historical repository fixture and native UI actions; functional observation, not performance",history:[],errors:probe.errors,windows:"pending",thresholdsChanged:false,p5Started:false};
const delay=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const save=(fileName:string,value:unknown)=>invoke("write_acceptance_artifact",{sceneId:"native-userpaths",fileName,contents:Array.from(new TextEncoder().encode(JSON.stringify(value,null,2)))});
async function snapshot(action:Record<string,unknown>){
 const legacyBackup=await readPreference("themeSelection.legacy-repository.v1");
 const visualMode=await readPreference("visualMode");
 const identity=probe.identity();
 return {at:Date.now(),action,visualMode,legacyBackup,state:structuredClone(manager.snapshot.state),runtime:manager.snapshot.runtime,
  background:nativeIdentitySnapshot<object>(identity,probe.id),main:identity.main?probe.mediaInfo(identity.main):null,
  resources:probe.resources(),focus:document.activeElement?{tag:document.activeElement.tagName,label:document.activeElement.getAttribute("aria-label"),role:document.activeElement.getAttribute("role"),value:document.activeElement.getAttribute("aria-valuenow"),valueText:document.activeElement.getAttribute("aria-valuetext"),disabled:document.activeElement.getAttribute("aria-disabled"),text:document.activeElement.textContent?.slice(0,120)}:null,
  alerts:[...document.querySelectorAll('[role="alert"]')].map(n=>n.textContent?.slice(0,500)),measureEntries:performance.getEntriesByType("measure").length};
}
let chain=Promise.resolve();
const record=(action:Record<string,unknown>)=>{chain=chain.then(async()=>{await delay(150);report.history.push(await snapshot(action));if(report.history.length>256)report.history.shift();await save("checkpoints.json",report);});};
async function run(){
 if(await getIdentifier()!==config.identifier)throw Error("Wrong app identity");
 await getCurrentWindow().show();await getCurrentWindow().setFocus();
 for(const [key,value] of Object.entries({theme:"earth",visualMode:"wave",reduceMotion:false,hideDelay:null,artistImageOnline:false,language:"en",volume:0.08,muted:false,loopMode:"all",externalDisclaimerAccepted:true,macRenderMode:"quality"}))await writePreference(key,value);
 await invoke("import_macos_media_paths",{paths:[config.fixtureRoot+"/media/Coex Audio.wav",config.fixtureRoot+"/media/Coex Movie.mp4"]});
 await invoke("scan_visual_directory",{directory:config.fixtureRoot+"/visuals",kinds:["video","web","scene"]});
 for(const directory of config.sceneInputs)await invoke("scan_visual_directory",{directory,kinds:["scene"]});
 await import("../main");
 const until=Date.now()+30000;
 while(!manager.ready||!document.querySelector(".app-shell,.library-page,.library-screen,.home-shell,button")){if(Date.now()>until)throw Error("App startup timeout");await delay(25);}
 report.initial=await snapshot({kind:"first-product-open-after-historical-seed"});
 if(!manager.snapshot.state.safeMode)throw Error("Interrupted historical store did not enter safe mode");
 if((manager.snapshot.state.desired as any)?.schemaVersion!==1)throw Error("Old desired selection was not retained");
 document.title="NanoMusic native user-path QA ready";
 await save("phase.json",{name:"user-paths-ready",at:Date.now()});
 document.addEventListener("keydown",event=>record({kind:"native-key",key:event.key,shift:event.shiftKey,meta:event.metaKey,alt:event.altKey}),true);
 document.addEventListener("click",event=>{const target=(event.target as Element)?.closest("button,input,select");if(target)record({kind:"native-click",tag:target.tagName,text:target.textContent?.slice(0,120),label:target.getAttribute("aria-label")});},true);
 const finish=document.createElement("button");finish.textContent="Finish user path observation";finish.style.cssText="position:fixed;right:8px;top:8px;z-index:99999";document.body.append(finish);
 await save("ready.json",report);
 await new Promise<void>(resolve=>{finish.onclick=()=>resolve();});
 await chain;report.final=await snapshot({kind:"explicit-finish"});
 report.status="recorded native user path observation; acceptance requires artifact review";
 finish.remove();
}
void run().catch(error=>{report.status="failed";report.failure=error instanceof Error?{message:error.message,stack:error.stack}:error;}).finally(async()=>{report.endedAt=Date.now();await save("result.json",report);});
