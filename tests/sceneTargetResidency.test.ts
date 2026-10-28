import test from 'node:test';import assert from 'node:assert/strict';import * as THREE from 'three';
import{mobileTargetKey,targetStorageSignature}from'../src/lib/scene/sceneTargetResidency.ts';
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
