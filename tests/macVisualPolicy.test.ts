import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { resolveMacVisualPolicy, setMacVisualPolicy, startVisualAnimation, visualPixelRatio, applyMacVisualPixelRatio, type AnimationClock } from "../src/lib/macVisualPolicy.ts";

const system = { visible: true, reduceMotion: false, lowPower: false, scaleFactor: 2 };
const options = { mode: "auto" as const, player: true, playing: true, reduceMotion: false, documentVisible: true };
afterEach(() => setMacVisualPolicy(undefined));

function fakeClock() {
  let time = 0, id = 0;
  const jobs = new Map<number, { due: number; run: () => void }>();
  const add = (run: () => void, delay: number) => { jobs.set(++id, { due: time + delay, run }); return id; };
  const clock: AnimationClock = { request: callback => add(() => callback(time), 1000/60), cancel: handle => { jobs.delete(handle); }, later: add, clear: handle => { jobs.delete(handle); }, now: () => time };
  return { clock, pending: () => jobs.size, run(milliseconds: number) {
    const end = time + milliseconds;
    for (;;) {
      const next = [...jobs].sort((a,b) => a[1].due - b[1].due)[0];
      if (!next || next[1].due > end) break;
      time = next[1].due; jobs.delete(next[0]); next[1].run();
    }
    time = end;
  } };
}

test("auto respects Retina and system Low Power Mode, quality is explicit", () => {
  assert.equal(resolveMacVisualPolicy(system, options).pixelRatio, 1.5);
  const low = resolveMacVisualPolicy({ ...system, lowPower:true }, options);
  assert.equal(low.fps,30); assert.equal(low.pixelRatio,1);
  assert.equal(resolveMacVisualPolicy({ ...system, lowPower:true }, { ...options, mode:"quality" }).pixelRatio,2);
});
test("system Reduce Motion takes precedence and does not rewrite the user's choice", () => {
  const policy = resolveMacVisualPolicy({ ...system, reduceMotion:true }, { ...options, mode:"quality" });
  assert.equal(policy.reducedMotion,true); assert.equal(policy.active,false);
  assert.equal(resolveMacVisualPolicy(system, { ...options, reduceMotion:true }).active,false);
  assert.equal(resolveMacVisualPolicy(system, options).active,true);
});
test("hidden, minimized/document hidden, and browse pages stop visuals but retain the audio clock budget", () => {
  for (const policy of [resolveMacVisualPolicy({...system, visible:false},options), resolveMacVisualPolicy(system,{...options,documentVisible:false}), resolveMacVisualPolicy(system,{...options,player:false})]) {
    assert.equal(policy.active,false); assert.equal(policy.analysisFps,1);
  }
  assert.equal(resolveMacVisualPolicy(system,{...options,playing:false}).fps,15);
});
test("invalid display scale is bounded", () => {
  assert.equal(resolveMacVisualPolicy({...system,scaleFactor:NaN},options).pixelRatio,1);
  assert.equal(resolveMacVisualPolicy({...system,scaleFactor:10},{...options,mode:"quality"}).pixelRatio,2);
});
test("non-Mac scheduling and pixel ratio retain original behavior", () => {
  const fake=fakeClock(); let count=0;
  const stop=startVisualAnimation(()=>count++,"visual",fake.clock);
  fake.run(1000); assert.ok(count>=59 && count<=60); assert.equal(visualPixelRatio(1.35),1.35);
  stop(); assert.equal(fake.pending(),0);
});

test("a local scene budget sleeps without reducing the audio-analysis budget or Windows frames", () => {
  const fake = fakeClock(); let visuals = 0, analysis = 0;
  setMacVisualPolicy(resolveMacVisualPolicy(system, options));
  const stop = startVisualAnimation(() => visuals++, "visual", fake.clock, () => 15);
  const stopAnalysis = startVisualAnimation(() => analysis++, "analysis", fake.clock);
  fake.run(1000); assert.ok(visuals <= 15); assert.ok(analysis >= 59);
  stop(); stopAnalysis(); assert.equal(fake.pending(), 0);
  setMacVisualPolicy(undefined); visuals = 0;
  const stopWindows = startVisualAnimation(() => visuals++, "visual", fake.clock, () => 15);
  fake.run(1000); assert.ok(visuals >= 59); stopWindows();
});
test("hidden visuals have zero wakeups and resume without duplicate loops", () => {
  const fake=fakeClock(); let count=0;
  const visible=resolveMacVisualPolicy(system,options);
  setMacVisualPolicy(visible);
  const stop=startVisualAnimation(()=>count++,"visual",fake.clock);
  fake.run(200); assert.ok(count>0);
  setMacVisualPolicy({...visible,active:false}); const saved=count;
  assert.equal(fake.pending(),0); fake.run(10000); assert.equal(count,saved);
  setMacVisualPolicy(visible); assert.equal(fake.pending(),1); fake.run(200); assert.ok(count>saved);
  stop(); assert.equal(fake.pending(),0);
});
test("energy mode sleeps between frames and stays below 30fps", () => {
  setMacVisualPolicy(resolveMacVisualPolicy(system,{...options,mode:"energy"}));
  const fake=fakeClock();let count=0;
  const stop=startVisualAnimation(()=>count++,"visual",fake.clock);
  fake.run(1000); assert.ok(count>=29 && count<=30, String(count)); stop();
});

test("rounded 15fps deadlines do not add a second display-frame wait", () => {
  setMacVisualPolicy(resolveMacVisualPolicy(system,{...options,playing:false}));
  let time = 0, frame: FrameRequestCallback | undefined, timer: (() => void) | undefined, count = 0;
  const clock: AnimationClock = {
    request: callback => { frame = callback; return 1; }, cancel: () => { frame = undefined; },
    later: callback => { timer = callback; return 2; }, clear: () => { timer = undefined; }, now: () => time,
  };
  const stop = startVisualAnimation(() => count++, "visual", clock);
  frame?.(0); assert.equal(count, 1);
  time = 50; timer?.();
  time = 66; frame?.(time); assert.equal(count, 2);
  time = 116; timer?.();
  time = 133; frame?.(time); assert.equal(count, 3);
  stop();
});
test("background audio position timer works without browser animation frames", () => {
  setMacVisualPolicy(resolveMacVisualPolicy({...system,visible:false},options));
  const fake=fakeClock(); fake.clock.request=()=>{throw Error("background must not request an animation frame");};
  let count=0; const stop=startVisualAnimation(()=>count++,"analysis",fake.clock);
  fake.run(3000); assert.equal(count,4);stop(); assert.equal(fake.pending(),0);
});
test("paused music keeps visible Mac wallpaper rendering within 15fps and stops it when hidden", () => {
  setMacVisualPolicy(resolveMacVisualPolicy(system,{...options,playing:false}));
  const fake=fakeClock(); let count=0;
  const stop=startVisualAnimation(()=>count++,"visual",fake.clock);
  fake.run(2000); assert.ok(count>=20 && count<=30, String(count));
  setMacVisualPolicy(resolveMacVisualPolicy({...system,visible:false},{...options,playing:false}));
  const retained=count; fake.run(2000); assert.equal(count,retained); assert.equal(fake.pending(),0);
  stop();
});

test("high refresh displays stay within the Mac 60fps budget", () => {
  setMacVisualPolicy(resolveMacVisualPolicy(system,options));
  let time=0, next:FrameRequestCallback|undefined, count=0;
  const clock:AnimationClock={request:callback=>{next=callback;return 1;},cancel:()=>{next=undefined;},later:()=>{throw Error("60fps should not add timer wakeups");},clear:()=>undefined,now:()=>time};
  const stop=startVisualAnimation(()=>count++,"visual",clock);
  for(let i=0;i<120;i++){time+=1000/120;const callback=next;next=undefined;callback?.(time);}
  assert.equal(count,60);stop();
});

test("Mac-only resize updates leave Windows renderer resolution untouched", () => {
  const ratios:number[]=[]; const renderer={setPixelRatio:(value:number)=>ratios.push(value)};
  applyMacVisualPixelRatio(renderer,1.35); assert.deepEqual(ratios,[]);
  setMacVisualPolicy(resolveMacVisualPolicy(system,options));
  applyMacVisualPixelRatio(renderer,1.35); assert.deepEqual(ratios,[1.5]);
});

test("Android Scene clock stays independent of music and generic visuals", () => {
  const fake=fakeClock();let scene=0,visual=0,analysis=0;
  setMacVisualPolicy({active:true,fps:15,sceneFps:60,pixelRatio:1.25,analysisFps:10,reducedMotion:false});
  const stops=[startVisualAnimation(()=>scene++,"scene",fake.clock),startVisualAnimation(()=>visual++,"visual",fake.clock),startVisualAnimation(()=>analysis++,"analysis",fake.clock)];
  fake.run(2000);
  assert.ok(scene>=119&&scene<=120,String(scene));assert.ok(visual>=29&&visual<=30,String(visual));assert.ok(analysis>=19&&analysis<=20,String(analysis));
  setMacVisualPolicy({active:false,fps:15,sceneFps:60,pixelRatio:1.25,analysisFps:10,reducedMotion:false});
  const retained=scene;fake.run(2000);assert.equal(scene,retained);
  stops.forEach(stop=>stop());assert.equal(fake.pending(),0);
});

test("Scene scheduling without Android override preserves desktop cadence and local limits", () => {
  const fake=fakeClock();let count=0;
  setMacVisualPolicy(resolveMacVisualPolicy(system,{...options,playing:false}));
  const stop=startVisualAnimation(()=>count++,"scene",fake.clock);fake.run(2000);
  assert.ok(count>=29&&count<=30,String(count));stop();
  setMacVisualPolicy({active:true,fps:30,sceneFps:60,pixelRatio:1.25,analysisFps:10,reducedMotion:false});
  count=0;const local=startVisualAnimation(()=>count++,"scene",fake.clock,()=>15);fake.run(2000);
  assert.ok(count>=29&&count<=30,String(count));local();
});

test("Android Scene fractional deadlines retain 60fps across 90/120Hz panels without catch-up draws", () => {
  for (const hz of [60,90,120]) {
    let time=0,next:FrameRequestCallback|undefined,count=0;
    const clock:AnimationClock={request:callback=>{next=callback;return 1},cancel:()=>{next=undefined},later:()=>{throw Error("60fps needs no timer")},clear:()=>undefined,now:()=>time};
    setMacVisualPolicy({active:true,fps:30,sceneFps:60,pixelRatio:1.25,analysisFps:10,reducedMotion:false});
    const stop=startVisualAnimation(()=>count++,"scene",clock);
    for(let frame=0;frame<hz*10;frame++){time=frame*1000/hz;const callback=next;next=undefined;callback?.(time)}
    assert.ok(count>=599&&count<=601,`${hz}Hz: ${count}`);
    const before=count;time+=1000;next?.(time);assert.equal(count,before+1,"a long missed deadline must not cause catch-up draws");
    stop();
  }
});
