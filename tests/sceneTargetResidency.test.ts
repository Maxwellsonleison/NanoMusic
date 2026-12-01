import test from 'node:test';import assert from 'node:assert/strict';import * as THREE from 'three';
import{DEFAULT_TARGET_POOL_BYTES,mobileTargetKey,targetStorageSignature,windowsTargetPoolBudget}from'../src/lib/scene/sceneTargetResidency.ts';
test('storage and semantic contracts cannot alias across precision or alpha changes',()=>{
 const key=mobileTargetKey(32,16,THREE.HalfFloatType,'linear','straight');
 for(const args of [[16,32,THREE.HalfFloatType,'linear','straight'],[32,16,THREE.UnsignedByteType,'linear','straight'],[32,16,THREE.HalfFloatType,'data','straight'],[32,16,THREE.HalfFloatType,'linear','premultiplied']]as const)assert.notEqual(key,mobileTargetKey(...args));
});
test('mutated framebuffer or sampler specifications invalidate residency',()=>{
 const t=new THREE.WebGLRenderTarget(32,16);const initial=targetStorageSignature(t);t.texture.magFilter=THREE.NearestFilter;assert.notEqual(targetStorageSignature(t),initial);t.dispose();
 for(const mutate of [(x:THREE.WebGLRenderTarget)=>x.setSize(16,32),(x:THREE.WebGLRenderTarget)=>{x.samples=4},(x:THREE.WebGLRenderTarget)=>{x.texture.colorSpace=THREE.SRGBColorSpace},(x:THREE.WebGLRenderTarget)=>{x.scissorTest=true},(x:THREE.WebGLRenderTarget)=>{x.depthBuffer=false},(x:THREE.WebGLRenderTarget)=>{x.texture.generateMipmaps=true}]){const t=new THREE.WebGLRenderTarget(32,16),before=targetStorageSignature(t);mutate(t);assert.notEqual(targetStorageSignature(t),before);t.dispose();}
});
import{ResourceGraphBackend}from'../src/lib/scene/sceneGraphBackend.ts';
import{createGraphRenderTarget,graphTargetBytes}from'../src/lib/scene/sceneColorBoundary.ts';
test('combined admission remains within 256 MiB, protects next-frame consumers and expires unused targets',()=>{
 const targets=Array.from({length:4},()=>createGraphRenderTarget(4000,4000,THREE.HalfFloatType));
 const records=new WeakMap(targets.map(t=>[t,{key:mobileTargetKey(t.width,t.height,t.texture.type,'linear','straight'),signature:targetStorageSignature(t),lastAcquiredFrame:1}]));
 const backend={host:{mobileResourcePool:true},mobileTargetResidencyEnabled:true,mobileTargetRecords:records,initializedTargets:new WeakSet(targets),poolFrame:2,targetDisposals:0,poolEvictions:0,poolAdmissionRejects:0,poolDescriptorRejects:0,pooledBytes:0,peakPooledBytes:0,targetPool:new Map(),pooledTargetOrder:new Set<THREE.WebGLRenderTarget>()};
 const release=(ResourceGraphBackend.prototype as unknown as{releaseTarget(this:typeof backend,t:THREE.WebGLRenderTarget):void}).releaseTarget;
 release.call(backend,targets[0]);release.call(backend,targets[1]);release.call(backend,targets[2]);
 assert.equal(backend.poolAdmissionRejects,1);assert.equal(backend.poolEvictions,0);assert(backend.pooledBytes<=256*1048576);
 backend.poolFrame=3;release.call(backend,targets[3]);assert.equal(backend.poolEvictions,1);assert.equal(backend.pooledBytes,2*graphTargetBytes(targets[0]));assert(backend.pooledBytes<=256*1048576);targets.forEach(t=>t.dispose());
});
test('an altered sampler cannot re-enter the full-contract mobile pool',()=>{
 const t=createGraphRenderTarget(32,16,THREE.HalfFloatType),record={key:'exact',signature:targetStorageSignature(t),lastAcquiredFrame:1};t.texture.wrapS=THREE.RepeatWrapping;
 const b={host:{mobileResourcePool:true},mobileTargetResidencyEnabled:true,mobileTargetRecords:new WeakMap([[t,record]]),targetDisposals:0,poolDescriptorRejects:0};
 (ResourceGraphBackend.prototype as unknown as{releaseTarget(this:typeof b,t:THREE.WebGLRenderTarget):void}).releaseTarget.call(b,t);assert.equal(b.poolDescriptorRejects,1);assert.equal(b.targetDisposals,1);
});

function largeIdleFixture(enabled=true,eligible=true,residency=true){
 const small=[...Array.from({length:2},()=>createGraphRenderTarget(4096,2048,THREE.HalfFloatType)),...Array.from({length:2},()=>createGraphRenderTarget(2048,2048,THREE.HalfFloatType)),...Array.from({length:3},()=>createGraphRenderTarget(2048,1024,THREE.HalfFloatType))];
 const large=[createGraphRenderTarget(4500,3840,THREE.HalfFloatType),createGraphRenderTarget(4500,3840,THREE.HalfFloatType)];const targets=[...small,...large];
 const b={host:{mobileResourcePool:true},mobilePoolReuseEnabled:true,mobileTargetResidencyEnabled:residency,mobileLargeIdleEnabled:enabled,mobileLargeIdleEligible:eligible,
  mobileTargetRecords:new WeakMap(targets.map(t=>[t,{key:mobileTargetKey(t.width,t.height,t.texture.type,'linear','straight'),signature:targetStorageSignature(t),lastAcquiredFrame:2,capture:true}])),initializedTargets:new WeakSet(targets),poolFrame:2,targetDisposals:0,poolEvictions:0,poolAdmissionRejects:0,poolDescriptorRejects:0,largeIdleAdmissions:0,recentSmallEvictions:0,pooledBytes:0,peakPooledBytes:0,targetPool:new Map<string,THREE.WebGLRenderTarget[]>(),pooledTargetOrder:new Set<THREE.WebGLRenderTarget>()};
 const release=(t:THREE.WebGLRenderTarget)=>(ResourceGraphBackend.prototype as unknown as{releaseTarget(this:typeof b,t:THREE.WebGLRenderTarget):void}).releaseTarget.call(b,t);
 for(const t of small)release(t);return{b,small,large,targets,release,cleanup:()=>targets.forEach(t=>t.dispose())};
}
test('one initialized oversized idle attachment replaces only idle small entries inside the original budget',()=>{
 const f=largeIdleFixture();try{assert.equal(f.b.pooledBytes,240*1048576);f.release(f.large[0]!);assert(f.b.pooledTargetOrder.has(f.large[0]!));assert.equal(f.b.poolEvictions,2);assert.equal(f.b.recentSmallEvictions,2);assert.equal(f.b.largeIdleAdmissions,1);assert(f.b.pooledBytes<=256*1048576);assert(f.b.peakPooledBytes<=256*1048576);
 const first=f.b.pooledBytes;f.release(f.large[1]!);assert.equal(f.b.pooledBytes,first);assert(f.b.pooledTargetOrder.has(f.large[0]!));assert(!f.b.pooledTargetOrder.has(f.large[1]!));assert.equal(f.b.poolEvictions,2);assert.equal(f.b.poolAdmissionRejects,1);
 }finally{f.cleanup()}
});
test('disabled control, model/Puppet exclusion and legacy namespaces retain the original recent-target policy',()=>{
 for(const configure of [(b:ReturnType<typeof largeIdleFixture>['b'])=>{b.mobileLargeIdleEnabled=false},(b:ReturnType<typeof largeIdleFixture>['b'])=>{b.mobileLargeIdleEligible=false},(b:ReturnType<typeof largeIdleFixture>['b'])=>{b.mobilePoolReuseEnabled=false}]){
  const f=largeIdleFixture();try{configure(f.b);f.release(f.large[0]!);assert.equal(f.b.poolEvictions,0);assert.equal(f.b.largeIdleAdmissions,0);assert(!f.b.pooledTargetOrder.has(f.large[0]!));assert.equal(f.b.pooledBytes,240*1048576)}finally{f.cleanup()}
 }
});
test('uninitialized, altered descriptor and over-budget targets cannot displace current idle contents',()=>{
 for(const mode of ['uninitialized','mutated','over-budget']){const f=largeIdleFixture();try{const t=f.large[0]!;if(mode==='uninitialized')f.b.initializedTargets.delete(t);if(mode==='mutated')t.texture.minFilter=THREE.NearestFilter;if(mode==='over-budget')t.setSize(8192,8192);f.release(t);assert.equal(f.b.poolEvictions,0);assert.equal(f.b.largeIdleAdmissions,0);assert.equal(f.b.pooledBytes,240*1048576);assert(!f.b.pooledTargetOrder.has(t))}finally{f.cleanup()}}
});
test('ineligible recent large entries expire normally after an intervening frame; live owners never enter eviction set',()=>{
 const f=largeIdleFixture();try{f.release(f.large[0]!);const live=createGraphRenderTarget(1024,1024,THREE.HalfFloatType);let liveDisposals=0;live.addEventListener('dispose',()=>liveDisposals++);try{
  f.b.poolFrame=4;f.release(f.large[1]!);assert(!f.b.pooledTargetOrder.has(f.large[0]!));assert(f.b.pooledTargetOrder.has(f.large[1]!));assert(f.b.pooledBytes<=256*1048576);assert.equal(liveDisposals,0);
 }finally{live.dispose()}}finally{f.cleanup()}
});

test('legacy dimension-only pool retains its original eviction behavior',()=>{const f=largeIdleFixture(true,true,false);try{f.release(f.large[0]!);assert.equal(f.b.poolEvictions,2);assert.equal(f.b.largeIdleAdmissions,0);assert(f.b.pooledTargetOrder.has(f.large[0]!));assert(f.b.pooledBytes<=256*1048576)}finally{f.cleanup()}});

test('image and effect leases cannot displace recent small targets merely because they are large',()=>{
 const f=largeIdleFixture();try{f.b.mobileTargetRecords.get(f.large[0]!)!.capture=false;f.release(f.large[0]!);assert.equal(f.b.poolEvictions,0);assert.equal(f.b.largeIdleAdmissions,0);assert.equal(f.b.pooledBytes,240*1048576)}finally{f.cleanup()}
});
test('every pooled acquire refreshes capture origin, so image/effect reuse cannot inherit capture priority',()=>{
 const t=createGraphRenderTarget(4500,3840,THREE.HalfFloatType),key=mobileTargetKey(t.width,t.height,t.texture.type,'linear','straight'),record={key,signature:targetStorageSignature(t),lastAcquiredFrame:1,capture:true};
 const b={host:{mobileResourcePool:true},mobileTargetResidencyEnabled:true,targetPool:new Map([[key,[t]]]),pooledTargetOrder:new Set([t]),pooledBytes:graphTargetBytes(t),mobileTargetRecords:new WeakMap([[t,record]]),targetReuses:0,poolFrame:2,passById:new Map([['effect',{kind:'wpe-shader'}],['capture',{kind:'scene-capture'}]]),targetDimensions:()=>[t.width,t.height],targetType:()=>THREE.HalfFloatType};
 const acquire=(ResourceGraphBackend.prototype as unknown as{acquireTarget(this:typeof b,r:unknown):THREE.WebGLRenderTarget}).acquireTarget;try{
  const r={id:'test',kind:'temporary',width:t.width,height:t.height,colorSpace:'linear',alphaMode:'straight',producerPassId:'effect'};assert.equal(acquire.call(b,r),t);assert.equal(record.capture,false);
  b.targetPool.set(key,[t]);b.pooledTargetOrder.add(t);b.pooledBytes=graphTargetBytes(t);assert.equal(acquire.call(b,{...r,producerPassId:'capture'}),t);assert.equal(record.capture,true);assert.equal(b.targetReuses,2);
 }finally{t.dispose()}
});

test("Windows retains a bounded working set on the adapter backing the WebGL context", () => {
  const GiB = 1024 ** 3;
  const adapters = [{ name: "Integrated GPU", availableBytes: GiB }, { name: "Discrete GPU", availableBytes: 12 * GiB }];
  assert.equal(windowsTargetPoolBudget("ANGLE (Discrete GPU, D3D11)", adapters), 2 * GiB);
  assert.equal(windowsTargetPoolBudget("ANGLE (integrated gpu)", adapters), DEFAULT_TARGET_POOL_BYTES);
  assert.equal(windowsTargetPoolBudget("SwiftShader", adapters), DEFAULT_TARGET_POOL_BYTES);
  assert.equal(windowsTargetPoolBudget("", undefined), DEFAULT_TARGET_POOL_BYTES);
  assert.equal(windowsTargetPoolBudget("Discrete GPU", [...adapters, { name: "Discrete GPU", availableBytes: 3 * GiB }]), 0.75 * GiB);
});
