// Sequential acceptance against the installed physical Android WebView.
// No local browser, simulated renderer, or injected playback data is used.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { withAndroidWebview, adb, delay, capture } from "./android-test-support.mjs";
import { visualRegressionExitCode } from "./android-visual-status.mjs";

const args = process.argv.slice(2);
const option = (key, fallback) => args.find(arg => arg.startsWith(`--${key}=`))?.split("=").slice(1).join("=") ?? fallback;
const output = resolve(option("output", "tests/.android-layout-scenes/regression"));
const kinds = option("kinds", "scene").split(",");
const selectedIds = option("ids", "").split(",").filter(Boolean);
const limit = Number(option("limit", "10000"));
const start = Number(option("start", "0"));
const modelAcceptance = args.includes("--models");
const settleMs = Number(option("settle-ms", modelAcceptance ? "13000" : "1800"));
const requestedProperties = JSON.parse(option("properties", "{}"));
const rotations = option("orientations", "").split(",").filter(Boolean);
const originalRotation = rotations.length ? adb(["shell", "wm", "user-rotation"]).toString().trim().split(/\s+/) : [];
mkdirSync(join(output, "screenshots"), { recursive: true });
const reportPath = join(output, "results.json");
let report = args.includes("--resume") && existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : { startedAt: new Date().toISOString(), entries: [] };
const installedApk = adb(["shell", "pm", "path", "com.nanomusic.player"]).toString().trim().split("\n")[0].replace(/^package:/, "");
const apkSha256 = adb(["exec-out", "sha256sum", installedApk]).toString().split(/\s+/)[0];
if (report.apkSha256 && report.apkSha256 !== apkSha256) throw Error("Installed APK changed; use a new output directory for fresh acceptance");
report.apkSha256 = apkSha256;
report.originalRotation = originalRotation;
const save = () => writeFileSync(reportPath, JSON.stringify(report, null, 2));
const baseline = await withAndroidWebview(async ({ evaluate }) => evaluate(`(async()=>({resources:await window.__TAURI_INTERNALS__.invoke('list_visual_resources'),playing:await window.__TAURI_INTERNALS__.invoke('android_media',{request:{op:'playback',action:'state'}})}))()`));
report.manifest = baseline.resources.filter(r => kinds.includes(r.kind) && (!selectedIds.length || selectedIds.includes(r.id))).sort((a, b) => a.projectDirectory.localeCompare(b.projectDirectory));
report.device = adb(["devices", "-l"]).toString();
report.kinds = kinds; report.initialPlaying = baseline.playing.playing;
save();

async function recover() {
  // Stop only this test application's processes; never clear data or caches.
  adb(["shell", "am", "force-stop", "com.nanomusic.player"]);
  adb(["shell", "am", "start", "-W", "-n", "com.nanomusic.player/.MainActivity"]);
  await delay(2500);
}

try { for (const [index, resource] of report.manifest.entries()) {
  if (index < start || index >= start + limit) continue;
  if (args.includes("--resume") && report.entries.some(e => e.id === resource.id)) continue;
  const began = Date.now();
  const entry = { index, id: resource.id, title: resource.title, kind: resource.kind, projectDirectory: resource.projectDirectory, startedAt: new Date().toISOString() };
  try {
    await withAndroidWebview(async ({ evaluate, touch, call, pid }) => {
      entry.pid = pid;
      if (rotations.length) { adb(["shell", "wm", "user-rotation", "lock", rotations[0]]); await delay(600); }
      const point = await evaluate("({x:innerWidth/2,y:innerHeight*.2})");
      await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await delay(150);
      if (await evaluate(`!!document.querySelector('.top-actions button[aria-label="主页"]')`)) {
        await touch('.top-actions button[aria-label="主页"]'); await delay(900);
      }
      for (let attempt = 0; attempt < 5 && !await evaluate("!!document.querySelector('.setting-row select')"); attempt++) {
        await touch('.nav-button', '设置'); await delay(600);
      }
      await evaluate(`(()=>{const s=document.querySelector('.setting-row select');if(![...s.options].some(o=>o.value===${JSON.stringify(`external:${resource.id}`)}))throw Error('Resource not offered by settings');s.value=${JSON.stringify(`external:${resource.id}`)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
      if (Object.keys(requestedProperties).length) {
        await touch("button", "主题与插件");
        for (let i=0; i<100 && !await evaluate("!!document.querySelector('.scene-project-properties')"); i++) await delay(200);
        if (!await evaluate("document.querySelector('.scene-project-properties')?.open")) await touch(".scene-project-properties summary");
        const prepared = await evaluate(`window.__TAURI_INTERNALS__.invoke('prepare_scene_wallpaper',{wallpaperDirectory:${JSON.stringify(resource.projectDirectory)}})`);
        entry.propertyChanges = [];
        for (const [name, value] of Object.entries(requestedProperties)) {
          const definition = prepared.projectProperties[name]; if (!definition) throw Error(`Unknown authored Scene property ${name}`);
          const label = String(definition.text ?? name).replace(/<br\s*\/?\s*>/gi," ").replace(/<[^>]*>/g,"").replace(/\s+/g," ").trim();
          const change = await evaluate(`(()=>{const label=[...document.querySelectorAll('.scene-project-properties label')].find(e=>e.querySelector('strong')?.innerText.replace(/\\s+/g,' ').trim()===${JSON.stringify(label)});if(!label)throw Error('Authored property control missing');document.querySelectorAll('[data-model-test-target]').forEach(e=>delete e.dataset.modelTestTarget);label.dataset.modelTestTarget='true';const e=label.querySelector('input,select');const before=e.type==='checkbox'?e.checked:e.value;return{before,checkbox:e.type==='checkbox'}})()`);
          if (change.checkbox) { if (change.before !== value) await touch("[data-model-test-target]"); }
          else await evaluate(`(()=>{const e=document.querySelector('[data-model-test-target] select');if(![...e.options].some(o=>o.value===${JSON.stringify(String(value))}))throw Error('Scene property option not offered');e.value=${JSON.stringify(String(value))};e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
          entry.propertyChanges.push({name,before:change.before,value});
        }
        await delay(300);
      }
      if (!(await evaluate(`!!document.querySelector('.mini-player')`))) throw Error("Import/play a music track before visual regression");
      await touch(".mini-player");
      await evaluate(`window.__TAURI_INTERNALS__.invoke('android_media',{request:{op:'playback',action:'pause'}})`);
      const read = () => evaluate(`(()=>{const host=document.querySelector('.external-visual-theme');const v=host?.querySelector('video');const quality=v?.getVideoPlaybackQuality?.();const graph=${resource.kind === "scene" ? "window.__nanomusicGraphBackendStatus?.()" : "undefined"};const trace=${resource.kind === "scene" ? (modelAcceptance ? "window.__nanomusicSceneTrace?.()" : "window.__nanomusicSceneTrace?.(true)") : "undefined"};return {id:host?.dataset.resourceId,state:host?.dataset.visualState,error:host?.dataset.visualError,limitation:host?.dataset.visualLimitation,sceneReady:!!host?.querySelector('.static-scene-host.is-ready'),canvas:[...host?.querySelectorAll('canvas')??[]].map(c=>({width:c.width,height:c.height})),video:v?{ready:v.readyState,time:v.currentTime,duration:v.duration,presentedFrames:quality?quality.totalVideoFrames-quality.droppedVideoFrames:undefined,paused:v.paused,width:v.videoWidth,height:v.videoHeight,error:v.error?.message??null}:undefined,iframe:host?.querySelector('iframe')?.src,graph:graph?{activeBackend:graph.activeBackend,unimplementedKinds:graph.unimplementedKinds,effectFailures:graph.effectFailures,coverage:graph.criticalOutputCoverage,gpuMemory:graph.gpuMemory,frameTiming:graph.frameTiming,framePacing:graph.framePacing}:undefined,trace:trace?{elapsedSeconds:trace.elapsedSeconds,frameCount:trace.frameCount,lifecycle:trace.lifecycle,models:trace.models,modelScripts:trace.modelScripts}:undefined}})()`);
      let state;
      while (Date.now() - began < 155000) {
        state = await read();
        if (state.id === resource.id && ["ready", "limited", "failed"].includes(state.state)) break;
        await delay(500);
      }
      entry.first = state;
      if (state?.id !== resource.id) throw Error("Selected resource did not become active");
      await delay(settleMs);
      if (modelAcceptance) { entry.motionStart = await read(); await evaluate("window.__nanomusicRefreshModelProbes()"); await delay(700); }
      entry.last = await read();
      const last = entry.last;
      if (last.state === "failed") entry.status = "FAIL";
      else if (!["ready", "limited"].includes(last.state)) entry.status = "TIMEOUT";
      else if (resource.kind === "video") entry.status = last.video?.ready >= 2 && last.video.width > 0 && !last.video.error && !last.video.paused && last.video.presentedFrames > state.video.presentedFrames ? "PASS" : "FAIL";
      else if (resource.kind === "scene") entry.status = !last.sceneReady || last.graph?.gpuMemory?.contextLost
        || !(last.trace?.elapsedSeconds > state.trace?.elapsedSeconds + .05)
        || !(last.trace?.frameCount > state.trace?.frameCount) ? "FAIL"
        : last.limitation || last.graph?.effectFailures?.length || last.graph?.coverage?.executionFailure || last.graph?.coverage?.fallback || last.graph?.unimplementedKinds?.length ? "RENDERED_WITH_LIMITATIONS" : "PASS";
      else entry.status = last.iframe ? "LOADED_REQUIRES_VISUAL_REVIEW" : "FAIL";
      if (modelAcceptance) {
        const models = last.trace?.models;
        const visible = models?.nodes.filter(node => node.visible && node.worldMatrix.some((v,i)=>i<12 && v!==0));
        const failures = !models?.loaded || models.failures.length || last.trace?.modelScripts?.faults.length || last.trace?.modelScripts?.fatal || !visible?.length
          || visible.some(node => node.worldMatrix.some(v=>typeof v!=="number" || !Number.isFinite(v)) || !(models.probes[node.id]?.lit>0 && models.probes[node.id]?.covered>0));
        entry.modelAcceptance = { visible: visible?.map(n=>n.id), failures: Boolean(failures), moved: models?.nodes.filter(node => {const before=entry.motionStart?.trace?.models?.nodes.find(n=>n.id===node.id);return before && before.worldMatrix.some((v,i)=>Math.abs(v-node.worldMatrix[i])>1e-7)}).map(n=>n.id) };
        if (failures || !entry.modelAcceptance.moved.some(id=>entry.modelAcceptance.visible?.includes(id))) entry.status = "FAIL_MODEL_PIXELS";
      }
      entry.screenshot = join(output, "screenshots", `${String(index).padStart(3, "0")}-${resource.kind}-${resource.id}.png`);
      capture(entry.screenshot);
      if (rotations.length) {
        entry.orientations = [{ rotation: rotations[0], state: entry.last, screenshot: entry.screenshot }];
        for (const rotation of rotations.slice(1)) {
          adb(["shell", "wm", "user-rotation", "lock", rotation]); await delay(1200);
          if (modelAcceptance) { await evaluate("window.__nanomusicRefreshModelProbes()"); await delay(700); }
          const resized = await read();
          if (modelAcceptance && resized.trace?.models?.nodes.some(n=>n.visible && n.worldMatrix.some((v,i)=>i<12&&v!==0) && !(resized.trace.models.probes[n.id]?.lit>0 && resized.trace.models.probes[n.id]?.covered>0))) entry.status="FAIL_MODEL_PIXELS";
          const shot = join(output, "screenshots", `${String(index).padStart(3, "0")}-${resource.kind}-${resource.id}-rotation-${rotation}.png`);
          capture(shot); entry.orientations.push({ rotation, state: resized, screenshot: shot });
          if (!["ready", "limited"].includes(resized.state) || resized.graph?.gpuMemory?.contextLost
            || (resource.kind === "scene" && !(resized.trace?.frameCount > entry.last.trace?.frameCount))
            || (resource.kind === "video" && (resized.video?.paused || resized.video?.error || !(resized.video?.presentedFrames > entry.last.video?.presentedFrames)))) entry.status = "FAIL";
          else if (entry.status === "PASS" && (resized.limitation || resized.graph?.effectFailures?.length || resized.graph?.coverage?.executionFailure || resized.graph?.coverage?.fallback)) entry.status = "RENDERED_WITH_LIMITATIONS";
        }
      }
      if (entry.status !== "PASS") writeFileSync(join(output, `${index}-${resource.id}-logcat.txt`), adb(["logcat", "-d", "--pid", pid, "-t", "300", "-v", "threadtime"]));
    }, { timeoutMs: 60000 });
  } catch (error) {
    entry.status = "ERROR"; entry.error = String(error);
    try { capture(join(output, `${index}-${resource.id}-error.png`)); } catch { /* Device errors remain explicit below. */ }
  }
  entry.elapsedMs = Date.now() - began;
  report.entries.push(entry); report.updatedAt = new Date().toISOString(); save();
  console.log(`${index + 1}/${report.manifest.length} ${entry.kind} ${entry.id} ${entry.status} ${entry.elapsedMs}ms`);
  if (["ERROR", "TIMEOUT", "FAIL"].includes(entry.status)) {
    try { await recover(); } catch (error) { report.blocked = String(error); save(); throw error; }
  }
} } finally { if (originalRotation.length) adb(["shell", "wm", "user-rotation", ...originalRotation]); }
report.finishedAt = new Date().toISOString();
report.summary = report.entries.reduce((counts, entry) => ({ ...counts, [entry.status]: (counts[entry.status] || 0) + 1 }), {});
report.complete = report.entries.length === report.manifest.length;
const exitCode = visualRegressionExitCode(report);
report.acceptance = exitCode === 0 ? "PASS" : exitCode === 2 ? "PARTIAL_REQUIRES_REVIEW_OR_COMPLETION" : "FAIL";
save(); console.log(JSON.stringify({ complete: report.complete, ...report.summary }));
process.exitCode = exitCode;
