// Read-only performance capture from the installed physical Android WebView.
// Start real native music and select the intended Scene before running this.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { withAndroidWebview, adb, delay } from './android-test-support.mjs';

const option = (key, fallback) => process.argv.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3) ?? fallback;
const output = resolve(option('output', 'tests/.android-audio-perf/capture'));
const duration = Number(option('duration-ms', '20000'));
if (!Number.isFinite(duration) || duration < 5000 || duration > 120000) throw Error('Use a 5–120 second capture');
const expectedScene = option('expect-scene', '');
const expectedApk = option('expect-apk', '');
if (existsSync(join(output, 'samples.json'))) throw Error('Choose a fresh output directory to preserve the previous capture');
mkdirSync(output, { recursive: true });
const installedApk = adb(['shell', 'pm', 'path', 'com.nanomusic.player']).toString().trim().split('\n')[0].replace('package:', '');
const apkSha256 = adb(['exec-out', 'sha256sum', installedApk]).toString().split(/\s+/)[0];
if (expectedApk && expectedApk !== apkSha256) throw Error('Installed APK does not match expected build');
const percentile = (values, fraction) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] : null;
};
const distribution = values => ({ samples: values.filter(Number.isFinite).length, medianMs: percentile(values, .5),
  p95Ms: percentile(values, .95), maxMs: values.some(Number.isFinite) ? Math.max(...values.filter(Number.isFinite)) : null });
const countReasons = (commands, field) => commands.reduce((counts, command) => {
  const key = command[field] ?? 'missing'; counts[key] = (counts[key] ?? 0) + 1; return counts;
}, {});

await withAndroidWebview(async ({ evaluate }) => {
  const initial = await evaluate(`({scene:document.querySelector('.external-visual-theme')?.dataset.resourceId,
    state:document.querySelector('.external-visual-theme')?.dataset.visualState,
    native:window.__nanomusicNativePlaybackStats?.()})`);
  if (initial.state !== 'ready' || expectedScene && initial.scene !== expectedScene) throw Error('Expected Scene must already be ready');
  if (!initial.native?.recent?.at(-1)?.playing) throw Error('Play actual native audio before profiling');
  await evaluate(`(() => {
    if (window.__nmNativePerf) throw Error('A capture is already running');
    const native=window.__nanomusicNativePlaybackStats();
    const p={start:performance.now(),last:native.sequence,commands:[],frames:[],longTasks:[],
      scene:${JSON.stringify(initial.scene)},graphStart:window.__nanomusicGraphBackendStatus?.(),modelStart:window.__nanomusicSceneTrace?.(true)};
    try { p.observer=new PerformanceObserver(list=>p.longTasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration}))));
      p.observer.observe({type:'longtask',buffered:false}); } catch {}
    let previous=p.start;
    p.timer=setInterval(()=>{const now=performance.now(),n=window.__nanomusicNativePlaybackStats(),f=window.__nanomusicSceneFrameSnapshot?.();
      const fresh=n.recent.filter(c=>c.sequence>p.last);if(fresh.length){p.commands.push(...fresh);p.last=fresh.at(-1).sequence;}
      p.frames.push({at:now,lagMs:now-previous-100,source:n.source,active:n.sourceActive,nativeEnergy:n.energy,
        energy:f?.audio.energy,elapsed:f?.runtimeSeconds,presentation:n.presentationMs});previous=now;},100);
    window.__nmNativePerf=p;
  })()`);
  let raw;
  try {
    await delay(duration);
    raw = await evaluate(`(() => {const p=window.__nmNativePerf;clearInterval(p.timer);p.observer?.disconnect();
      const n=window.__nanomusicNativePlaybackStats();p.commands.push(...n.recent.filter(c=>c.sequence>p.last));
      const result={start:p.start,end:performance.now(),scene:p.scene,commands:p.commands,frames:p.frames,longTasks:p.longTasks,
        graphStart:p.graphStart,graphEnd:window.__nanomusicGraphBackendStatus?.(),modelStart:p.modelStart,modelEnd:window.__nanomusicSceneTrace?.(true),
        endScene:document.querySelector('.external-visual-theme')?.dataset.resourceId,endState:document.querySelector('.external-visual-theme')?.dataset.visualState};
      delete window.__nmNativePerf;return result;})()`);
  } finally {
    await evaluate(`(()=>{const p=window.__nmNativePerf;if(p){clearInterval(p.timer);p.observer?.disconnect();delete window.__nmNativePerf;}})()`);
  }
  raw.apkSha256 = apkSha256;
  const commands = raw.commands.filter(c => c.action === 'state' && c.playing);
  const timed = commands.filter(c => c.bridgeTiming);
  const stages = Object.fromEntries(Object.entries({
    nativeTotal: t => t.resolveMs - t.enteredMs,
    controllerDispatch: t => (t.controllerEnteredMs ?? t.mainEnteredMs) - t.enteredMs,
    toService: t => t.serviceStartedMs - t.sentMs,
    serviceWork: t => t.serviceFinishedMs - t.serviceStartedMs,
    responseQueue: t => t.responseEnteredMs - t.serviceFinishedMs,
  }).map(([name, stage]) => [name, distribution(timed.map(c => stage(c.bridgeTiming)))]));
  const seconds = (raw.end - raw.start) / 1000;
  const frameDelta = raw.modelEnd?.stageTiming?.totalFrames - raw.modelStart?.stageTiming?.totalFrames;
  const recentWork = raw.modelEnd?.stageTiming?.recent?.filter(f => f.at >= raw.start && f.at <= raw.end) ?? [];
  const health = {
    ready: raw.endState === 'ready' && raw.endScene === raw.scene,
    modelsHealthy: !raw.modelEnd?.models?.failures?.length && !raw.modelEnd?.modelScripts?.fatal && !raw.modelEnd?.modelScripts?.faults?.length,
    fullGraph: raw.graphEnd?.criticalOutputCoverage?.coverage === 1 && !raw.graphEnd?.effectFailures?.length,
    bridgeWithinFreshnessGuard: commands.length > 0 && !commands.some(c => c.reason === 'bridge-delay'),
    sourceActiveFraction: raw.frames.filter(f => f.active).length / Math.max(1, raw.frames.length),
  };
  const summary = {
    capturedAt: new Date().toISOString(), apkSha256, scene: raw.scene, seconds, resolution: raw.graphEnd?.resolution,
    note: 'Submitted complete frames/s is not a hardware presentation counter. GPU timer queries may be unsupported. No readPixels during the capture.',
    health, commandCount: commands.length, rtt: distribution(commands.map(c => c.rttMs)),
    reasons: countReasons(commands, 'reason'), rawReasons: countReasons(commands, 'rawReason'), stages,
    otherBridge: distribution(timed.map(c => c.rttMs - (c.bridgeTiming.resolveMs - c.bridgeTiming.enteredMs))),
    fft: distribution(commands.map(c => c.analysisStats?.fftMs)),
    pcmOffer: (() => { const first=commands.find(c=>c.analysisStats)?.analysisStats, last=commands.findLast(c=>c.analysisStats)?.analysisStats;
      if(!first||!last)return null;const calls=last.offerCalls-first.offerCalls;
      return {calls,meanMs:calls?(last.offerTotalMs-first.offerTotalMs)/calls:null,missedDemandBytes:last.missedDemandBytes-first.missedDemandBytes,
        note:'Demand misses concern analysis copies; this is not an audible audio-output drop counter.'}; })(),
    submittedCompleteFrames: Number.isFinite(frameDelta) ? frameDelta : null,
    submittedFramesPerSecond: Number.isFinite(frameDelta) ? frameDelta / seconds : null,
    frameWork: distribution(recentWork.map(f=>f.totalMs)), frameWorkRecentSamples: recentWork.length,
    gpuPacing: raw.modelEnd?.stageTiming?.gpuPacing, pacing: raw.graphEnd?.framePacing,
    script: raw.modelEnd?.modelScripts?.frameTiming, scriptPhases: raw.modelEnd?.modelScripts?.framePhases,
    ownedRenderTargets: raw.graphEnd?.gpuMemory?.ownedRenderTargets,
    longTasks: {count:raw.longTasks.length,totalMs:raw.longTasks.reduce((sum,t)=>sum+t.duration,0),maxMs:Math.max(0,...raw.longTasks.map(t=>t.duration))},
  };
  writeFileSync(join(output, 'samples.json'), JSON.stringify(raw, null, 2));
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (!health.ready || !health.modelsHealthy || !health.fullGraph || !health.bridgeWithinFreshnessGuard) process.exitCode = 1;
}, { timeoutMs: 60000 });
