import test from "node:test";
import assert from "node:assert/strict";
import { applyNativeAnalysis, clearNativeAnalysis, type NativePcmFrame } from "../src/lib/nativeAnalysis.ts";
import type { AnalysisFrame } from "../src/types.ts";

const target = (): AnalysisFrame => ({source:"none",sourceActive:false,frequency:new Uint8Array(1024),timeDomain:new Uint8Array(1024),energy:0,bass:0,mid:0,treble:0,beat:0});
const frame = (): NativePcmFrame => ({available:true,reason:"pcm",frequency:Array(1024).fill(0),timeDomain:Array(1024).fill(128),sampleRate:48000,fftSize:2048,presentationMs:1000,offsetMs:0,ageMs:10,sequence:1,generation:1,rms:.1});
test("native bridge publishes only valid current-player PCM and preserves silence on pause", () => {
  const result=target(), pcm=frame(); pcm.frequency[4]=255;
  applyNativeAnalysis(result,{playing:true,mediaId:"real-import",analysis:pcm});
  assert.equal(result.sourceActive,true); assert.equal(result.backend,"media3"); assert.ok(result.bass>0); assert.equal(result.energy,.4);
  applyNativeAnalysis(result,{playing:false,mediaId:"real-import",analysis:pcm});
  assert.equal(result.sourceActive,false); assert.equal(result.energy,0); assert.ok(result.frequency.every(x=>x===0)); assert.ok(result.timeDomain.every(x=>x===128));
});
test("stale, misaligned, missing and malformed frames cannot masquerade as live audio", () => {
  for(const pcm of [{...frame(),ageMs:1001},{...frame(),offsetMs:251},{...frame(),frequency:[]},{...frame(),available:false}]){
    const result=target(); applyNativeAnalysis(result,{playing:true,mediaId:"real-import",analysis:pcm}); assert.equal(result.sourceActive,false);
  }
  const result=target(); clearNativeAnalysis(result); assert.equal(result.source,"none");
});
