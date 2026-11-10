import { parse } from "acorn";
import { newQuickJSWASMModuleFromVariant, newVariant } from "quickjs-emscripten-core";
import RELEASE_SYNC from "@jitl/quickjs-wasmfile-release-sync";
import type { QuickJSContext, QuickJSRuntime, QuickJSHandle } from "quickjs-emscripten-core";
import type { RuntimeProperty } from "./sceneIr.ts";
import { fingerprintSceneScript } from "./sceneScriptInventory.ts";
import type { SceneScriptInventory } from "./sceneScriptInventory.ts";
import type { SceneScriptCoreRegistration, SceneScriptRuntimeHealthReport } from "./sceneScriptCore.ts";

type Binding = { node: string; path: string; source: string; initial: unknown; properties: Record<string, unknown>; links?: Record<string, string>; property?: RuntimeProperty<unknown> };
export type DynamicModelLayer = { id: string; image: string; origin: number[]; scale: number[]; angles: number[]; color: number[]; alpha: number; visible: boolean };
const encode = (value: unknown) => JSON.stringify(value);
const decodeRaw = (value: unknown, key: string): unknown => {
  if (value && typeof value === "object" && "value" in value) value = (value as {value: unknown}).value;
  if (typeof value === "string" && /^(origin|angles|scale|color|size)$/.test(key)) { const n=value.trim().split(/\s+/).map(Number); if(n.every(Number.isFinite)) return n; }
  return value;
};
const userValue = (raw: unknown, key: string, users: Readonly<Record<string, unknown>>) => {
  if (!raw || typeof raw !== "object") return decodeRaw(raw,key);
  const record=raw as Record<string,unknown>, link=record.user;
  if(typeof link==='string' && link in users)return decodeRaw(users[link],key);
  if(link&&typeof link==='object'&&'name'in link&&String(link.name) in users){
    const actual=users[String(link.name)], condition=String((link as {condition?:unknown}).condition);
    const active=String(actual)===condition || actual===true&&condition==='1' || actual===false&&condition==='0';
    return typeof record.value==='boolean'?active:active?decodeRaw(record.value,key):0;
  }
  return decodeRaw(raw,key);
};
const safeOutput = (value:unknown, depth=0):boolean => depth<8 && (value===null || value===undefined || typeof value==='boolean' || typeof value==='string'&&value.length<=8192 || typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=1e12 || Array.isArray(value)&&value.length<=4&&value.every(v=>safeOutput(v,depth+1)));

// This source runs exclusively inside a bounded QuickJS WASM heap. It has no
// browser globals, network, filesystem, Tauri handles, or host eval capability.
const CAPTURE_PRELUDE = String.raw`
let modelWallClock = 0;
const NativeDate = Date;
const captureDate = new Proxy(NativeDate, {
  apply: () => new NativeDate(modelWallClock).toString(),
  construct: (target, args, type) => Reflect.construct(target, args.length ? args : [modelWallClock], type),
  get: (target, key, receiver) => key === "now" ? () => modelWallClock : Reflect.get(target, key, receiver),
});
globalThis.Date = captureDate;
Object.defineProperty(NativeDate.prototype, "constructor", { value: captureDate, writable: true, configurable: true });
let captureRandomState = 0x9e3779b9;
Math.random = () => {
  captureRandomState ^= captureRandomState << 13;
  captureRandomState ^= captureRandomState >>> 17;
  captureRandomState ^= captureRandomState << 5;
  return (captureRandomState >>> 0) / 0x100000000;
};`;

const PRELUDE = String.raw`
class Vec3 {
 constructor(x=0,y=x,z=x){if(typeof x==='object'){this.x=x.x??x[0]??0;this.y=x.y??x[1]??0;this.z=x.z??x[2]??0}else{this.x=x;this.y=y;this.z=z}}
 add(v){return this.op(v,(a,b)=>a+b)} subtract(v){return this.op(v,(a,b)=>a-b)} multiply(v){return this.op(v,(a,b)=>a*b)} divide(v){return this.op(v,(a,b)=>a/b)}
 op(v,f){return new Vec3(f(this.x,typeof v==='number'?v:v.x),f(this.y,typeof v==='number'?v:v.y),f(this.z,typeof v==='number'?v:v.z))}
 copy(){return new Vec3(this)} length(){return Math.hypot(this.x,this.y,this.z)} normalize(){return this.divide(this.length()||1)} dot(v){return this.x*v.x+this.y*v.y+this.z*v.z} cross(v){return new Vec3(this.y*v.z-this.z*v.y,this.z*v.x-this.x*v.z,this.x*v.y-this.y*v.x)}
}
class Vec2 extends Vec3 {constructor(x=0,y=x){super(x,y,0)}}
class Vec4 extends Vec3 {constructor(x=0,y=x,z=x,w=x){super(x,y,z);this.w=w}}
const vector=v=>Array.isArray(v)&&v.length>=2&&v.length<=4?new (v.length===2?Vec2:v.length===4?Vec4:Vec3)(...v):v;
const plain=v=>{const out=v&&typeof v==='object'&&'x'in v&&'y'in v?('w'in v?[v.x,v.y,v.z,v.w]:[v.x,v.y,v.z]):v;if(typeof out==='number'&&!Number.isFinite(out)||Array.isArray(out)&&out.some(x=>typeof x==='number'&&!Number.isFinite(x)))throw Error('Nonfinite model output');return out};
function assignProps(target,props){for(const[k,v]of Object.entries(props)){const current=target[k];target[k]=current instanceof Vec3?vector(typeof v==='string'?v.trim().split(/\s+/).map(Number):v):vector(v)}}
const shared=Object.create(null), layers=Object.create(null), dynamic=[], modules=[], audio=Object.create(null);
const input={cursorWorldPosition:new Vec3(),cursorScreenPosition:new Vec2()};
class AssetHandle{constructor(path){this.path=path;Object.freeze(this)}}
const registeredAssets=new Map();
const engine={runtime:0,frametime:0,canvasSize:new Vec2(),screenResolution:new Vec2(),AUDIO_RESOLUTION_16:16,AUDIO_RESOLUTION_32:32,AUDIO_RESOLUTION_64:64,
 registerAsset(path){if(typeof path!=='string'||path.includes('..')||/^[\/]|[:\x00-\x1f]/.test(path))throw Error('Unaudited script asset '+path);if(!registeredAssets.has(path)){if(registeredAssets.size>=512)throw Error('Asset reference capacity exceeded');registeredAssets.set(path,new AssetHandle(path))}return registeredAssets.get(path)},
 registerAudioBuffers(n=64){if(![16,32,64].includes(n))throw Error('Unsupported audio resolution');return audio[n]??= {left:Array(n).fill(0),right:Array(n).fill(0),average:Array(n).fill(0)}}};
const WEMath={mix:(a,b,t)=>typeof a==='number'?a+(b-a)*t:a.add(b.subtract(a).multiply(t)),clamp:(x,a,b)=>Math.max(a,Math.min(b,x)),smoothstep:(a,b,x)=>{let t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t)},radians:x=>x*Math.PI/180,degrees:x=>x*180/Math.PI};
const WEColor={normalizeColor:v=>new Vec3(v).divide(255)};
const __imports={WEMath,WEColor};
const console={log(){},warn(){},error(){},info(){},debug(){},trace(){}};
function createScriptProperties(){const values={};const builder=new Proxy({}, {get:(_,k)=>k==='finish'?()=>values:k.startsWith('add')?o=>{values[o.name]=k==='addColor'&&typeof o.value==='string'?vector(o.value.trim().split(/\s+/).map(Number)):vector(o.value);return builder}:undefined});return builder}
const thisScene={getLayer:id=>layers[id]??Object.values(layers).find(x=>x.name===id),createLayer:o=>{if(o instanceof AssetHandle)o={image:o.path};if(dynamic.length>=2048)throw Error('Dynamic layer capacity exceeded');if(o.image!=='models/ta.json')throw Error('Unaudited dynamic image '+o.image);const layer={id:'dynamic-'+dynamic.length,origin:new Vec3(),angles:new Vec3(),scale:new Vec3(1),color:new Vec3(1),alpha:1,visible:true,...o};dynamic.push(layer);return layer},destroyLayer:layer=>{layer.visible=false}};
function layerSnapshot(layer){let out={};for(const[k,v]of Object.entries(layer))if(['origin','angles','scale','color','alpha','visible','size','text','brightness','id','image'].includes(k))out[k]=plain(v);return out}
var __modelDynamicBuffer=new ArrayBuffer(2048*14*4);const __modelDynamicView=new Float32Array(__modelDynamicBuffer);
function snapshot(){for(let i=0;i<dynamic.length;i++){const l=dynamic[i],o=i*14,p=l.origin,s=l.scale,a=l.angles,c=l.color,v=__modelDynamicView;v[o]=p.x;v[o+1]=p.y;v[o+2]=p.z;v[o+3]=s.x;v[o+4]=s.y;v[o+5]=s.z;v[o+6]=a.x;v[o+7]=a.y;v[o+8]=a.z;v[o+9]=c.x;v[o+10]=c.y;v[o+11]=c.z;v[o+12]=l.alpha;v[o+13]=l.visible?1:0}return JSON.stringify({layers:Object.fromEntries(Object.entries(layers).map(([id,l])=>[id,layerSnapshot(l)])),dynamicCount:dynamic.length,values:modules.map(m=>plain(m.value)),shared:Object.fromEntries(Object.entries(shared).filter(([k,v])=>typeof v==='number'&&Number.isFinite(v)).slice(0,64)),faults:modules.flatMap(m=>m.error?[{node:m.node,path:m.path,error:m.error}]:[])})}
`;

export class SceneModelScripts {
  private readonly bindings: Binding[]=[];
  private readonly rawLayers: Record<string, unknown>[];
  private runtime?: QuickJSRuntime;
  private context?: QuickJSContext;
  private size: readonly number[] = [];
  private captureClock = false;
  private dynamicBuffer?:QuickJSHandle;
  private deadline=0;
  private poses: Record<string,Record<string,unknown>>={};
  private dynamic: DynamicModelLayer[]=[];
  private faults: unknown[]=[];
  private sharedValues: Record<string,number>={};
  private elapsedMs=0;
  private fatal?:string;
  private frameTimes:number[]=[];
  private phaseTimes:Array<{vmMs:number;outputMs:number;validationMs:number}>=[];
  private usersJson='';
  private previousTime?:number;
  private pointerJson='';
  private pressed?:string;
  private hovered?:string;
  private inputDirty=false;
  hasProperty(property:RuntimeProperty<unknown>){ return this.bindings.some(binding=>binding.property===property); }
  get bindingCount(){return this.bindings.length;}
  constructor(objects: Record<string,unknown>[]) { if(objects.length>512)throw Error("Model script layer capacity exceeded"); this.rawLayers=objects; }
  register(node:string, paths:readonly string[], property:RuntimeProperty<unknown>) {
    if(property.kind!=="script"||!property.scriptRef)return;
    const path=paths.find(x=>x!=="position"&&x!=="rotation"&&x!=="opacity")??paths[0]!;
    if(this.bindings.some(b=>b.property===property))return {status:"mapped" as const,profile:"model-quickjs-wasm" as const,bindingId:`${node}:${path}`};
    this.bindings.push({node,path,source:property.scriptRef,initial:property.defaultValue,properties:property.scriptProperties??{},links:property.scriptPropertyLinks,property});
    property.scriptMapped=true;
    return {status:"mapped" as const,profile:"model-quickjs-wasm" as const,executionRuntime:"quickjs-wasm" as const,compileSource:"quickjs-module" as const,bindingId:`${node}:${path}`};
  }
  private run(source:string, budget=30) {
    this.deadline=performance.now()+budget;
    const result=this.context!.evalCode(source,"scene-model-script.js");
    if(result.error){const error=this.context!.dump(result.error);result.error.dispose();this.fatal = [error.message,error.stack].filter(Boolean).join("\n")||JSON.stringify(error);throw Error(`Model SceneScript: ${this.fatal}`)}
    const value=this.context!.dump(result.value);result.value.dispose();return value;
  }
  async initialize(size:readonly number[], users:Readonly<Record<string,unknown>>, wasmLocation?:string) {
    const module=await newQuickJSWASMModuleFromVariant(wasmLocation?newVariant(RELEASE_SYNC,{wasmLocation}):RELEASE_SYNC);
    this.runtime=module.newRuntime();this.runtime.setMemoryLimit(48*1024*1024);this.runtime.setMaxStackSize(512*1024);
    this.runtime.setInterruptHandler(()=>performance.now()>this.deadline);
    this.size = [...size];
    this.openContext(users);
  }

  /** A fresh guest realm resets module closures, shared state and dynamic layers. */
  rewind(users: Readonly<Record<string, unknown>>, epochMs: number) {
    if (!this.runtime) return;
    this.closeContext();
    this.poses = {};
    this.dynamic.length = 0;
    this.faults = [];
    this.sharedValues = {};
    this.fatal = undefined;
    this.previousTime = undefined;
    this.pointerJson = '';
    this.pressed = undefined;
    this.hovered = undefined;
    this.inputDirty = false;
    for (const binding of this.bindings) {
      if (binding.property?.kind === 'script') binding.property.defaultValue = binding.initial;
    }
    this.openContext(users, epochMs);
  }

  private openContext(users: Readonly<Record<string, unknown>>, epochMs?: number) {
    this.context = this.runtime!.newContext();
    this.run(PRELUDE, 100);
    this.captureClock = epochMs !== undefined;
    if (this.captureClock) this.run(CAPTURE_PRELUDE + "modelWallClock=" + encode(epochMs), 100);
    const size = this.size;
    this.dynamicBuffer=this.context.getProp(this.context.global,"__modelDynamicBuffer");
    this.run(`engine.canvasSize=new Vec2(${size[0]},${size[1]});engine.screenResolution=engine.canvasSize;`);
    for(const object of this.rawLayers){const id=String(object.id);const props:Record<string,unknown>={id,name:object.name,origin:[0,0,0],angles:[0,0,0],scale:[1,1,1],color:[1,1,1],alpha:1,visible:true,size:[1,1]};for(const key of Object.keys(props))if(object[key]!==undefined)props[key]=decodeRaw(object[key],key);if(Array.isArray(props.angles))props.angles=props.angles.map(x=>Number(x)*180/Math.PI);
      this.run(`layers[${encode(id)}]=Object.fromEntries(Object.entries(${encode(props)}).map(([k,v])=>[k,vector(v)]));`);
      // Nonvisual script hosts (including the original n-body solver) have no
      // drawable IR property; they still participate in the shared script realm.
      for(const[key,value]of Object.entries(object)){if(value&&typeof value==='object'&&'script'in value&&typeof value.script==='string'&&!this.bindings.some(b=>b.node===id&&b.source===value.script)){
        const raw=value as Record<string,unknown>;const properties:Record<string,unknown>={};for(const[k,v]of Object.entries(raw.scriptproperties??{})){properties[k]=decodeRaw(v,k);if(v&&typeof v==='object'&&'user'in v){const u=v.user;if(typeof u==='string'&&u in users)properties[k]=users[u];}}
        this.bindings.push({node:id,path:key,source:value.script,initial:decodeRaw(raw.value,key),properties});
      }}
    }
    if(this.bindings.length>256)throw Error('Model script binding capacity exceeded');
    if(this.bindings.some(b=>b.source.length>65536)||this.bindings.reduce((sum,b)=>sum+b.source.length,0)>2*1024*1024)throw Error('Model script source capacity exceeded');
    this.bindings.sort((a,b)=>this.rawLayers.findIndex(o=>String(o.id)===a.node)-this.rawLayers.findIndex(o=>String(o.id)===b.node));
    for(const binding of this.bindings){
      const ast=parse(binding.source,{ecmaVersion:'latest',sourceType:'module'}) as any;const replacements:{start:number;end:number;text:string}[]=[];const exports:string[]=[];
      for(const statement of ast.body){if(statement.type==='ImportDeclaration'){
        const name=statement.source.value;if(!['WEMath','WEColor'].includes(name))throw Error(`Unsupported model script import ${name}`);
        if(statement.specifiers.length!==1||statement.specifiers[0].type!=='ImportNamespaceSpecifier')throw Error('Unsupported model script import form');
        replacements.push({start:statement.start,end:statement.end,text:`const ${statement.specifiers[0].local.name}=__imports[${encode(name)}];`});
      }else if(statement.type==='ExportNamedDeclaration'&&statement.declaration){const d=statement.declaration;replacements.push({start:statement.start,end:d.start,text:''});if(d.type==='FunctionDeclaration')exports.push(d.id.name);else for(const item of d.declarations)exports.push(item.id.name);}}
      let source=binding.source;for(const r of replacements.sort((a,b)=>b.start-a.start))source=source.slice(0,r.start)+r.text+source.slice(r.end);
      let initial=binding.initial;if(binding.path==='angles'&&Array.isArray(initial))initial=initial.map(x=>Number(x)*180/Math.PI);
      const props=this.bindingProperties(binding,users);
      try { this.run(`(()=>{const thisLayer=layers[${encode(binding.node)}];const api=(()=>{${source}\nreturn {${exports.join(',')}}})();if(api.scriptProperties)assignProps(api.scriptProperties,${encode(props)});const m={...api,node:${encode(binding.node)},path:${encode(binding.path)},width:${Array.isArray(initial)?initial.length:0},value:vector(${encode(initial)??'null'})};modules.push(m);})()`,250); } catch(error) { this.run(`modules.push({node:${encode(binding.node)},path:${encode(binding.path)},width:${Array.isArray(initial)?initial.length:0},value:vector(${encode(initial)??'null'}),error:${encode(String(error))}})`); }
    }
    this.run(`for(const m of modules){try{if(m.init){const v=m.init(m.value);if(v!==undefined)m.value=m.width&&typeof v==='number'?new (m.width===2?Vec2:m.width===4?Vec4:Vec3)(v):v}if(m.applyUserProperties)m.applyUserProperties(${encode(users)})}catch(e){m.error=String(e)}}`,250);
    this.usersJson=encode(users);
  }
  private bindingProperties(binding:Binding,users:Readonly<Record<string,unknown>>) {
    const props={...binding.properties};for(const[k,u]of Object.entries(binding.links??{}))if(u in users)props[k]=users[u];
    const object=this.rawLayers.find(o=>String(o.id)===binding.node);
    const raw=binding.path.replace(/\[(\d+)\]/g,".$1").split(".").reduce<any>((value,key)=>value?.[key],object) as {scriptproperties?:Record<string,unknown>}|undefined;
    for(const[k,value]of Object.entries(raw?.scriptproperties??{}))props[k]=userValue(value,k,users);
    return props;
  }
  advance(time:number,delta:number,audio:unknown,pointer:unknown,users:Readonly<Record<string,unknown>>, date?: Date) {
    if(!this.context)return;
    const pointerJson=encode(pointer);
    if(!this.inputDirty&&this.previousTime===time&&this.usersJson===encode(users)&&this.pointerJson===pointerJson)return;
    this.inputDirty=false;
    if(this.previousTime===time)delta=0;
    this.previousTime=time;this.pointerJson=pointerJson;
    const start=performance.now();
    const updates:Record<string,Record<string,unknown>>={};for(const object of this.rawLayers)for(const[key,value]of Object.entries(object)){if(value&&typeof value==='object'&&'user'in value&&!('script'in value)){(updates[String(object.id)]??={})[key]=userValue(value,key,users)}}
    const nextUsers=encode(users), changed=nextUsers!==this.usersJson;this.usersJson=nextUsers;
    const clock = this.captureClock && date ? "modelWallClock=" + encode(date.getTime()) + ";" : "";
    const result=this.run(`${clock}engine.runtime=${time};engine.frametime=${delta};Object.assign(input,Object.fromEntries(Object.entries(${encode(pointer)}).map(([k,v])=>[k,vector(v)])));for(const[id,props]of Object.entries(${encode(updates)}))for(const[k,v]of Object.entries(props))layers[id][k]=vector(v);for(const[k,v]of Object.entries(${encode(audio)})){const target=engine.registerAudioBuffers(+k);for(const key of ['left','right','average'])target[key].splice(0,target[key].length,...v[key])}${changed?`modules.forEach((m,i)=>{if(m.scriptProperties)assignProps(m.scriptProperties,${encode(this.bindings.map(b=>this.bindingProperties(b,users)))}[i]);if(m.applyUserProperties)m.applyUserProperties(${nextUsers})});`:''}for(const m of modules){if(m.error)continue;try{if(m.update){const value=m.update(m.value);if(value!==undefined)m.value=m.width&&typeof value==='number'?new (m.width===2?Vec2:m.width===4?Vec4:Vec3)(value):value}if(m.path in layers[m.node])layers[m.node][m.path]=m.value}catch(e){m.error=String(e)}}snapshot()`,80);
    const executedAt=performance.now();
    if(typeof result!=='string'||result.length>3*1024*1024)throw Error('Model script output size exceeded');
    const state=JSON.parse(result);this.poses=state.layers;if(!Number.isInteger(state.dynamicCount)||state.dynamicCount<0||state.dynamicCount>2048)throw Error('Dynamic layer capacity exceeded');
    const buffer=this.context.getArrayBuffer(this.dynamicBuffer!);
    try {
      if(buffer.value.byteLength!==2048*14*4)throw Error('Dynamic layer buffer size changed');
      const data=new DataView(buffer.value.buffer,buffer.value.byteOffset,buffer.value.byteLength);
      // The authored pool has up to 1601 entries. Keep its host containers,
      // validate every binary scalar once, and avoid tens of thousands of
      // temporary arrays/pairs per frame. The guest solver and buffer layout
      // are unchanged; the renderer consumes these values synchronously.
      this.dynamic.length=state.dynamicCount;
      for(let i=0;i<state.dynamicCount;i++){
        const layer=this.dynamic[i]??(this.dynamic[i]={id:'dynamic-'+i,image:'models/ta.json',origin:[0,0,0],scale:[1,1,1],angles:[0,0,0],color:[1,1,1],alpha:1,visible:true});
        for(let j=0;j<14;j++){
          const value=data.getFloat32((i*14+j)*4,true);
          if(!Number.isFinite(value)||Math.abs(value)>1e12)throw Error('Invalid dynamic layer mutation');
          if(j<12)(j<3?layer.origin:j<6?layer.scale:j<9?layer.angles:layer.color)[j%3]=value;
          else if(j===12)layer.alpha=value;else layer.visible=Boolean(value);
        }
      }
    } finally {buffer.dispose();}
    const mappedAt=performance.now();
    this.faults=state.faults;this.sharedValues=state.shared;
    if(this.faults.length)throw Error(`Model script fault: ${JSON.stringify(this.faults[0])}`);
    // Dynamic entries above have fixed, host-owned keys/vector lengths and
    // all 14 scalars already passed the same finite/range validation.
    for(const pose of Object.values(this.poses))for(const [key,value] of Object.entries(pose))if(!safeOutput(value))throw Error(`Nonfinite or oversized model layer mutation ${pose.id}:${key} ${JSON.stringify(value)?.slice(0,120)}`);
    state.values.forEach((v:unknown,i:number)=>{const b=this.bindings[i];if(!b?.property||b.property.kind!=='script')return;if(!safeOutput(v))throw Error(`Invalid model script value ${b.node}:${b.path}`);if(b.path==='angles'&&Array.isArray(v))v=v.map(x=>Number(x)*Math.PI/180);if(v!==undefined)b.property.defaultValue=v;});
    this.elapsedMs=performance.now()-start;this.frameTimes.push(this.elapsedMs);if(this.frameTimes.length>120)this.frameTimes.shift();
    this.phaseTimes.push({vmMs:executedAt-start,outputMs:mappedAt-executedAt,validationMs:performance.now()-mappedAt});if(this.phaseTimes.length>120)this.phaseTimes.shift();
  }
  property<T>(node:string,key:string,fallback:T):T { const value=this.poses[node]?.[key];return (value===undefined?fallback:key==='angles'&&Array.isArray(value)?value.map(x=>Number(x)*Math.PI/180):value) as T; }
  get dynamicLayers(){return this.dynamic;}
  hasHandler(node:string,names:readonly string[]) {return this.bindings.some(b=>b.node===node&&names.some(name=>new RegExp(`export\\s+function\\s+${name}\\b`).test(b.source)));}
  private event(node:string|undefined,name:string,event:unknown={}) {
    if(!this.context||!node||!this.hasHandler(node,[name]))return false;
    this.run(`for(const m of modules)if(m.node===${encode(node)}&&typeof m[${encode(name)}]==='function')m[${encode(name)}](${encode(event)},m.value)`);
    this.inputDirty=true;return true;
  }
  input(node:string|undefined,name:string,event:unknown={}) {
    if(name==='cursorDown')this.pressed=node;
    if(name==='cursorUp'){const pressed=this.pressed;this.pressed=undefined;return this.event(pressed,name,event)}
    if(name==='cursorMove')return this.event(this.pressed??this.hovered,name,event);
    if(name==='hover') {if(node===this.hovered)return false;const previous=this.hovered;this.hovered=node;const left=this.event(previous,'cursorLeave',event);return this.event(node,'cursorEnter',event)||left;}
    return this.event(node,name,event);
  }
  registrations(inventory:SceneScriptInventory):SceneScriptCoreRegistration[] {
    return inventory.bindings.flatMap(item=>this.bindings.some(binding=>binding.node===item.nodeId&&fingerprintSceneScript(binding.source)===item.sourceFingerprint)?[{status:'mapped',profile:'model-quickjs-wasm',executionRuntime:'quickjs-wasm',compileSource:'quickjs-module',bindingId:item.id,compatibilityDomain:'wallpaper-standard'}]:[]);
  }
  health():SceneScriptRuntimeHealthReport {
    return {schemaVersion:1,status:this.faults.length||this.fatal?'degraded':'healthy',activeBindings:this.bindings.length,disabledBindings:0,isolatedHandlers:0,faultedBindings:this.faults.length,totalFaultEvents:this.faults.length,
      budgets:{activeBindings:{used:this.bindings.length,limit:256},opcodeCount:{used:0,limit:0},moduleStateKeys:{used:0,limit:0},sharedStateKeys:{used:0,limit:0},sceneQueryLayers:{used:this.rawLayers.length+this.dynamic.length,limit:this.rawLayers.length+2048}},
      capabilities:{audioHostBindings:this.bindings.filter(b=>b.source.includes('registerAudioBuffers')).length,sceneAudioActionBindings:0,writableLayerBindings:this.bindings.filter(b=>b.source.includes('thisLayer.')).length},
      recentFaults:this.faults.slice(-32).map((raw:any)=>({bindingId:`${raw.node}:${raw.path}`,nodeId:raw.node,targetProperty:raw.path,domain:'update',handler:'update',message:raw.error,occurrence:1,runtimeSeconds:0,disabled:false})),
    };
  }
  snapshot(){return {backend:'quickjs-wasm',fatal:this.fatal,framePhases:Object.fromEntries((['vmMs','outputMs','validationMs']as const).map(key=>[key,this.phaseTimes.reduce((sum,p)=>sum+p[key],0)/Math.max(1,this.phaseTimes.length)])),frameTiming:{meanMs:this.frameTimes.reduce((a,b)=>a+b,0)/Math.max(1,this.frameTimes.length),peakMs:Math.max(0,...this.frameTimes),samples:this.frameTimes.length},shared:this.sharedValues,bindings:this.bindings.length,faults:this.faults,frameMs:this.elapsedMs,dynamicLayers:this.dynamic.length,memoryBytes:this.runtime?.computeMemoryUsage().consume(v=>this.context!.dump(v))};}
  private closeContext() {
    this.dynamicBuffer?.dispose();
    this.dynamicBuffer = undefined;
    this.context?.dispose();
    this.context = undefined;
  }

  dispose() {
    for (const binding of this.bindings) if (binding.property?.kind === 'script') binding.property.scriptMapped = false;
    this.closeContext();
    this.runtime?.dispose();
    this.runtime = undefined;
  }
}
