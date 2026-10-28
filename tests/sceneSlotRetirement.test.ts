import test from'node:test';import assert from'node:assert/strict';import{SceneRenderExecutor}from'../src/lib/scene/sceneRenderExecutor.ts';import type{RenderGraphIR}from'../src/lib/scene/sceneRenderGraph.ts';
function graph(fallback=false):RenderGraphIR{return {passes:[{id:'a',inputs:[],output:'a',supported:true},{id:'b',inputs:['a'],output:'b',supported:!fallback},{id:'c',inputs:['b'],output:'c',supported:true},{id:'d',inputs:['c'],output:'d',supported:true}],resources:[['a',0,1],['b',1,2],['c',2,3],['d',3,3]].map(([id,slot,lastUse])=>({id,kind:'temporary',width:8,height:8,allocation:{slot,firstUse:slot,lastUse}})),diagnostics:[]}as unknown as RenderGraphIR;}
function run(g:RenderGraphIR,early:boolean){const e=new SceneRenderExecutor();e.prepare(g);const events:string[]=[];const released=new Set<string>();e.executeResources({resolveExternal:()=>undefined,createTarget:r=>r.id,execute:({pass,inputs})=>{for(const i of inputs)assert(!released.has(i.handle),'do not reuse a live input');events.push('draw:'+pass.id)},disposeTarget:h=>{assert(!released.has(h),'exactly once');released.add(h);events.push('free:'+h)}},{releaseExpiredSlots:early});return events;}
test('Android retires completed slots before later work; desktop retains original frame-end release',()=>{assert.deepEqual(run(graph(),true),['draw:a','draw:b','free:a','draw:c','free:b','draw:d','free:c','free:d']);assert.deepEqual(run(graph(),false),['draw:a','draw:b','draw:c','draw:d','free:a','free:b','free:c','free:d']);});
test('unsupported identity chains extend borrowed-handle lifetime through the consumer',()=>{const r=run(graph(true),true);assert(r.indexOf('free:a')>r.indexOf('draw:c'));});
test('a future SSA producer sharing a slot prevents premature target retirement',()=>{const g=graph();g.resources[2].allocation!.slot=0;g.resources[2].allocation!.firstUse=2;const e=new SceneRenderExecutor();e.prepare(g);const released:string[]=[];e.executeResources({resolveExternal:()=>undefined,createTarget:r=>r.id,execute:({pass})=>{if(pass.id==='c')assert(!released.includes('a'))},disposeTarget:h=>released.push(h)},{releaseExpiredSlots:true});assert.equal(released.filter(h=>h==='a').length,1);});

test('materialized Android copies retire source backing after its real read without removing any draws',()=>{
 const g=graph();g.passes[1].kind='copy';g.passes[2].kind='copy';
 const e=new SceneRenderExecutor();e.prepare(g);const calls:string[]=[];
 e.executeResources({resolveExternal:()=>undefined,createTarget:r=>r.id,execute:({pass})=>calls.push('draw:'+pass.id),disposeTarget:h=>calls.push('free:'+h)}, {preciseMaterializedLifetimes:true});
 assert.deepEqual(calls,['draw:a','draw:b','free:a','draw:c','free:b','draw:d','free:c','free:d']);
});
test('actual borrowing extends a physical backing through a later consumer; abandoned target released once',()=>{
 const g=graph();const e=new SceneRenderExecutor();e.prepare(g);const freed=new Set<string>(),calls:string[]=[];
 e.executeResources({resolveExternal:()=>undefined,createTarget:r=>r.id,execute:({pass,inputs})=>{for(const i of inputs)assert(!freed.has(i.handle));calls.push(pass.id)},borrowedOutput:({pass,inputs})=>pass.id==='b'?inputs[0].handle:undefined,disposeTarget:h=>{assert(!freed.has(h));freed.add(h);calls.push('free:'+h)}},{preciseMaterializedLifetimes:true});
 assert.deepEqual(calls.slice(0,3),['a','b','c']);for(const h of['a','b']){assert(calls.indexOf('free:'+h)>calls.indexOf('c'));assert(calls.indexOf('free:'+h)<calls.indexOf('d'))}assert.equal(freed.size,4);
});
test('precise unsupported/hidden fallback retains actual input; future static slot owner can acquire fresh backing',()=>{
 for(const hidden of[false,true]){
  const g=graph(!hidden);if(hidden){g.passes[1].visibility={kind:'constant',value:false}as never;g.passes[1].fallbackInput='a'}
  g.resources[2].allocation!.slot=0;const e=new SceneRenderExecutor();e.prepare(g);const freed=new Set<string>();
  e.executeResources({resolveExternal:()=>undefined,createTarget:r=>r.id,execute:({inputs})=>inputs.forEach(i=>assert(!freed.has(i.handle))),disposeTarget:h=>{assert(!freed.has(h));freed.add(h)}},{preciseMaterializedLifetimes:true});assert.equal(freed.size,2);
 }
});
test('precise retirement keeps original slot reuse and its first physical descriptor',()=>{
 const g=graph();g.resources[2].allocation!.slot=0;g.resources[0].kind='temporary';g.resources[2].kind='scene-output';
 const e=new SceneRenderExecutor();e.prepare(g);const descriptors:{id:string;kind:string}[]=[],draws:string[]=[];
 e.executeResources({resolveExternal:()=>undefined,createTarget:r=>{descriptors.push({id:r.id,kind:r.kind});return r.id},execute:({pass,output})=>{if(pass.id==='c'){assert.equal(output?.resource.kind,'scene-output');assert.equal(output?.handle,'a')}draws.push(pass.id)},disposeTarget:()=>{}},{preciseMaterializedLifetimes:true});
 assert.equal(descriptors.some(r=>r.id==='c'),false);assert.deepEqual(draws,['a','b','c','d']);
});
