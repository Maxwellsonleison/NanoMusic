// Requires the real 30-second, 48 kHz, 440 Hz M1 Tone imported through SAF.
// Runs against one authorized physical phone; missing fixtures fail explicitly.
import {withAndroidWebview,delay} from './android-test-support.mjs';import{writeFileSync,mkdirSync}from'node:fs';
mkdirSync('tests/.android-m3',{recursive:true});import assert from'node:assert/strict';
await withAndroidWebview(async({evaluate,touch,adb,capture})=>{
const state=(args={})=>evaluate(`window.__TAURI_INTERNALS__.invoke('android_media',{request:${JSON.stringify({op:'playback',action:'state',includeAnalysis:true,...args})}})`);
if(await evaluate(`!!document.querySelector('button[aria-label="主页"]')`))await touch('button[aria-label="主页"]');else await touch('button','主页');await touch('button','M1 Tone');await touch('.mini-player');await state({action:'seek',positionMs:3000});await delay(1400);
const frames=[];for(let i=0;i<12;i++){frames.push(await state());await delay(100)}
writeFileSync('tests/.android-m3/pcm-final-samples.json',JSON.stringify(frames,null,2));
const good=frames.filter(s=>s.analysis.available);assert(good.length>5);const peaks=good.map(s=>s.analysis.frequency.indexOf(Math.max(...s.analysis.frequency)));assert(peaks.every(p=>Math.abs(p-19)<=1));
await state({action:'pause'});await delay(400);const paused=await state();assert.equal(paused.analysis.available,false);assert.equal(paused.playing,false);
const gen=good.at(-1).analysis.generation;await state({action:'seek',positionMs:15000});await state({action:'play'});await delay(1600);const sought=await state();assert(sought.analysis.available);assert(sought.analysis.generation>gen);assert(sought.analysis.presentationMs>14000);
const compact=await state({includeAnalysis:false,knownQueueRevision:sought.queueRevision});assert.equal(compact.queue,undefined);
adb(['shell','input','keyevent','KEYCODE_HOME']);await delay(1200);const hidden1=await state({includeAnalysis:false});await delay(1700);const hidden2=await state({includeAnalysis:false});assert(hidden2.playing);assert.equal(hidden2.analysisStats.demandActive,false);assert.equal(hidden2.analysisStats.windows,hidden1.analysisStats.windows);assert.equal(hidden2.analysisStats.fftRuns,hidden1.analysisStats.fftRuns);assert(hidden2.positionMs>hidden1.positionMs);
adb(['shell','am','start','-n','com.nanomusic.player/.MainActivity']);await delay(1500);const resumed=await state();assert(resumed.playing);capture('tests/.android-m3/analysis-resumed.png');await state({action:'pause'});
const result={status:'PASS',goodFrames:good.length,peaks,offsetMs:good.map(s=>s.analysis.offsetMs),rms:good.map(s=>s.analysis.rms),paused,sought,compact,hidden1,hidden2,resumed};writeFileSync('tests/.android-m3/pcm-verification.json',JSON.stringify(result,null,2));console.log({status:result.status,goodFrames:good.length,peaks,hiddenWindows:[hidden1.analysisStats.windows,hidden2.analysisStats.windows]});});
