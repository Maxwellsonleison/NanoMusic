import test from 'node:test';
import assert from 'node:assert/strict';
import { pairCanonicalCaptureTargets } from '../src/lib/scene/sceneCaptureTargets.ts';
import { SceneRenderExecutor, validateRenderTargetAliases } from '../src/lib/scene/sceneRenderExecutor.ts';
import { parseSceneIr } from '../src/lib/scene/sceneIr.ts';
import { compileRenderGraph } from '../src/lib/scene/sceneRenderGraph.ts';
import type { RenderGraphIR, RenderPassIR, RenderResourceIR } from '../src/lib/scene/sceneRenderGraph';
const pass=(id:string,kind:RenderPassIR['kind'],inputs:string[],output:string):RenderPassIR=>({id,kind,nodeId:'capture',inputs,output,samplers:[],combos:[],constants:{},blend:'normal',clear:false,supported:true,diagnosticIds:[]});
function graph():RenderGraphIR {
 const resource=(id:string,kind:RenderResourceIR['kind'],slot:number,firstUse:number,lastUse:number):RenderResourceIR=>({id,kind,width:kind==='scene-output'?32:64,height:kind==='scene-output'?18:48,format:'rgba16f',colorSpace:'linear',alphaMode:'straight',allocation:{slot,firstUse,lastUse}});
 return {schemaVersion:2,diagnostics:[],coverage:{} as RenderGraphIR['coverage'],resources:[resource('scene','scene-output',0,0,4),resource('capture','temporary',1,0,2),resource('copy','temporary',2,1,2),resource('tint','temporary',3,2,3),resource('opacity','temporary',1,3,4),resource('present','scene-output',4,4,4)],passes:[pass('capture','scene-capture',['scene'],'capture'),pass('copy','copy',['capture'],'copy'),pass('tint','tint',['copy'],'tint'),pass('opacity','opacity',['tint'],'opacity'),pass('final','final-composite',['opacity','scene'],'present')]};
}
const apply=(g:RenderGraphIR)=>{const map=new Map(g.resources.map(r=>[r.id,r]));const count=pairCanonicalCaptureTargets(g.passes,map);g.resources=[...map.values()];return count};
test('original four capture commands reuse the original two exact-descriptor attachments',()=>{
 const g=graph(),original=structuredClone(g);assert.deepEqual(validateRenderTargetAliases(g),[]);assert.equal(apply(g),1);assert.deepEqual(g.passes,original.passes);
 const x=g.resources.slice(1,5),slots=x.map(r=>r.allocation!.slot);assert.equal(new Set(slots).size,2);assert.equal(slots[0],slots[2]);assert.equal(slots[1],slots[3]);assert.notEqual(slots[0],slots[1]);assert.deepEqual(slots,[2,1,2,1]);
 assert.deepEqual(x.map(r=>[r.allocation!.firstUse,r.allocation!.lastUse]),[[0,1],[1,2],[2,3],[3,4]]);assert.deepEqual(validateRenderTargetAliases(g),[]);
 assert.deepEqual(g.resources.map(({allocation,...r})=>r),original.resources.map(({allocation,...r})=>r));
});
test('resource executor preserves every draw/storage boundary and never samples its write attachment',()=>{
 function execute(g:RenderGraphIR){const executor=new SceneRenderExecutor();executor.prepare(g);let next=0;const values=new Map<number,string>(),disposed=new Set<number>(),draws:unknown[]=[];let terminal='';
 const events=executor.executeResources({resolveExternal:()=>undefined,createTarget:r=>{const h=++next;values.set(h,r.id==='scene'?'actual current SceneColor':'uninitialized');return h},execute:({pass:p,inputs,output})=>{assert(output);assert(!disposed.has(output.handle));assert(inputs.every(i=>!disposed.has(i.handle)&&i.handle!==output.handle));const v=inputs[0]&&values.get(inputs[0].handle);values.set(output.handle,p.kind+'('+v+')');draws.push([p.id,v]);if(p.id==='final')terminal=values.get(output.handle)!},disposeTarget:h=>{assert(!disposed.has(h));disposed.add(h)}},{preciseMaterializedLifetimes:true,releaseExpiredSlots:true});return{draws,terminal,created:next,events}}
 const original=graph(),paired=structuredClone(original);apply(paired);const a=execute(original),b=execute(paired);assert.deepEqual(b.draws,a.draws);assert.equal(b.terminal,a.terminal);assert.equal(b.created,a.created-1);assert(b.events.every(e=>e.executed));
});
test('all escaping intermediate edges, including fallback/virtual samplers, forbid pairing',()=>{
 for(const edge of [ {inputs:['copy']},{inputs:[],fallbackInput:'copy'},{inputs:[],originalEffectInput:'copy'},{inputs:[],terminalLayerInput:'copy'},{inputs:[],baseLayerInput:'copy'},{inputs:[],sceneColorInput:'copy'},{inputs:[],samplers:[{name:'g_Texture1',textureId:'virtual',resourceId:'copy',colorSpace:'linear',alphaMode:'straight'}]},{inputs:[],binds:[{index:1,resourceId:'copy'}]}]){
  const g=graph();g.passes.push({...pass('observer','water-flow',[],'unused'),...edge} as RenderPassIR);const before=structuredClone(g.resources);assert.equal(apply(g),0);assert.deepEqual(g.resources,before);
 }
});
test('preserves SceneColor scaling domains, heterogeneous slots, histories and noncanonical paths',()=>{
 const changes:Array<(g:RenderGraphIR)=>void>=[
  g=>{g.resources[0]!.width=64;g.resources[0]!.height=48},
  g=>{g.resources.push({...g.resources[1]!,id:'later-same-slot',width:65})},
  g=>{g.resources[2]!.alphaMode='premultiplied'},g=>{g.resources[2]!.colorSpace='srgb'},g=>{g.resources[2]!.format='rgba8888'},g=>{g.resources[2]!.persistenceKey='history'},
  g=>{g.passes[1]!.executionMode='command'},g=>{g.passes[2]!.visibility={kind:'constant',value:true} as never},g=>{g.passes[2]!.feedback='ping-pong'},g=>{g.passes[2]!.physicalAlias=true},g=>{g.passes[2]!.supported=false},
  g=>{g.passes[0]!.inputs=[]},g=>{g.resources[0]!.kind='external-texture'},g=>{g.passes.push(pass('model','model-layer',[],'unused'))},g=>{g.passes.push(pass('puppet','puppet-raster',[],'unused'))},
 ];for(const change of changes){const g=graph();change(g);const before=structuredClone(g.resources);assert.equal(apply(g),0);assert.deepEqual(g.resources,before)}
});
test('terminal lifetime includes late bound/sampler readers without sharing another prefix slots',()=>{
 const g=graph();g.passes.push({...pass('late','water-flow',[],'unused'),binds:[{index:0,resourceId:'opacity'}]});assert.equal(apply(g),1);assert.equal(g.resources.find(r=>r.id==='opacity')!.allocation!.lastUse,5);assert.deepEqual(validateRenderTargetAliases(g),[]);
});
test('real compiler defaults and Mac logical aliases stay unchanged; Android opt-in preserves all passes/specs',()=>{
 const manifest={assets:[],dependencies:{materials:[],nodes:[{id:'composite',model:{kind:'scene-composite',source:'builtin',solidLayer:false,fullscreen:false,passthrough:true,autosize:false,noPadding:false},materials:[],shaders:[],effects:[],compatibility:'fully-supported'}]}} as never;
 const ir=parseSceneIr({general:{orthogonalprojection:{width:320,height:180}},objects:[{id:'composite',image:'models/util/composelayer.json',size:'160 90',origin:'160 90 0'}]},manifest);
 const original=compileRenderGraph(ir,manifest),disabled=compileRenderGraph(ir,manifest,{captureTargetPairs:false}),paired=compileRenderGraph(ir,manifest,{captureTargetPairs:true});assert.deepEqual(disabled,original);assert.deepEqual(paired.passes,original.passes);assert.deepEqual(paired.resources.map(({allocation,...r})=>r),original.resources.map(({allocation,...r})=>r));assert.deepEqual(validateRenderTargetAliases(paired),[]);
 const resources=paired.resources.filter(r=>r.producerPassId&&['scene-capture','copy','tint','opacity'].includes(paired.passes.find(p=>p.id===r.producerPassId)!.kind)&&r.kind==='temporary');assert.equal(resources.length,4);assert.equal(new Set(resources.map(r=>r.allocation!.slot)).size,2);
 assert.deepEqual(compileRenderGraph(ir,manifest,{logicalLayerAliases:true,captureTargetPairs:true}),compileRenderGraph(ir,manifest,{logicalLayerAliases:true}));
});

test('shared slots retain later reuse and reject newly overlapping readers',()=>{
 const safe=graph();safe.resources.push({...safe.resources[2]!,id:'later',allocation:{slot:2,firstUse:5,lastUse:6}});
 assert.equal(apply(safe),1);assert.deepEqual(safe.resources.at(-1)!.allocation,{slot:2,firstUse:5,lastUse:6});assert.deepEqual(validateRenderTargetAliases(safe),[]);
 for(const interval of [[0,0],[3,3]]){const g=graph();g.resources.push({...g.resources[2]!,id:'overlap',allocation:{slot:2,firstUse:interval[0]!,lastUse:interval[1]!}});const before=structuredClone(g.resources);assert.equal(apply(g),0);assert.deepEqual(g.resources,before)}
 const g=graph();g.resources[4]!.allocation!.slot=4;assert.equal(apply(g),0);
});
