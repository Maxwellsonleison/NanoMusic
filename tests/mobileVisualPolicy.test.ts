import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveMobileVisualPolicy } from "../src/lib/mobileVisualPolicy.ts";
const base={player:true,visible:true,playing:true,reduceMotion:false,pixelRatio:3};
test("Android wallpaper remains continuous when native music pauses without changing resolution or analysis",()=>{
  const playing=resolveMobileVisualPolicy(base),paused=resolveMobileVisualPolicy({...base,playing:false});
  assert.equal(playing.sceneFps,60);assert.equal(paused.sceneFps,60);
  assert.equal(playing.fps,30);assert.equal(paused.fps,15);
  assert.equal(playing.pixelRatio,1.25);assert.equal(paused.pixelRatio,1.25);
  assert.equal(playing.analysisFps,10);assert.equal(paused.analysisFps,10);
});
test("Android Reduce Motion and background/browse policies retain their limits",()=>{
  assert.equal(resolveMobileVisualPolicy({...base,reduceMotion:true}).sceneFps,5);
  assert.equal(resolveMobileVisualPolicy({...base,reduceMotion:true}).pixelRatio,1);
  assert.equal(resolveMobileVisualPolicy({...base,visible:false}).active,false);
  assert.equal(resolveMobileVisualPolicy({...base,player:false}).active,false);
});
