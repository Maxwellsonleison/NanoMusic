// Reproduce diagnostics from completed independent packaged controls. No gates.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { parseHeapSummary, parseWebKitAllocatorSummary } from "./theme-memory-analysis.mjs";
import { analyzeInspectorSnapshot } from "./theme-live-heap-analysis.mjs";
const input = process.argv[process.argv.indexOf("--input") + 1];
if (!path.isAbsolute(input ?? "")) throw Error("--input ABSOLUTE_COMPLETED_RUN required");
const read = async (name) => JSON.parse(await readFile(path.join(input, name), "utf8"));
const data = await read("background-control/result.json");
const validity = await read("evaluation.json");
if (validity.status !== "valid bounded diagnostic control") throw Error("Incomplete control");
const monitor = await read("coalition-process-samples.json"), host = await read("host-process-samples.json");
const phases = data.phases.filter((p) => p.endedAt);
const stats = (rows) => rows.length ? {
  count:rows.length, firstAt:rows[0].at, lastAt:rows.at(-1).at,
  firstMiB:rows[0].rssKiB / 1024, lastMiB:rows.at(-1).rssKiB / 1024,
  minMiB:Math.min(...rows.map(r => r.rssKiB)) / 1024,
  maxMiB:Math.max(...rows.map(r => r.rssKiB)) / 1024,
  growthMiB:(rows.at(-1).rssKiB - rows[0].rssKiB) / 1024,
} : null;
const attributable = (kind, phase) => monitor.samples.flatMap(s => s.processes
  .filter(p => p.kind === kind && s.at >= phase.at && s.at < phase.endedAt &&
    p.verifiedAt <= s.at && s.at - p.verifiedAt <= 35000 && p.rssKiB > 0)
  .map(p => ({...p,at:s.at})));
const summary = {
  version:1, arm:data.arm, validity, naturalStartedAt:data.naturalStartedAt,
  naturalEndedAt:data.naturalEndedAt, production:data.runtime,
  diagnosticsOnly:true, thresholdsChanged:false,
  phases:[], snapshots:[], windows:"pending", p5Started:false,
  limitations:[
    "Three bounded one-minute active/recovery cycles and three-minute final recovery; not a new 30-minute coexistence run or worst legal load test",
    "Native leaks/heap/vmmap pause and touch the process; identical schedule across arms, not uninstrumented performance",
    "RSS residency, native allocator bytes, cache object counts and Inspector accounted bytes are different measurements",
    "Absent native context type rows are reported as zero only with a complete parsed heap; type roots do not prove a sole JS owner",
  ],
};
for (const phase of phases) {
  const entry = {name:phase.name, at:phase.at, endedAt:phase.endedAt, elapsedMs:phase.elapsedMs, rss:{}};
  for (const kind of ["host","renderer","gpu"]) {
    const rows = kind === "host" ? host.filter(s => s.phase === phase.name && s.phaseStable && s.phaseAt === phase.at && s.phaseAfterAt === phase.at && s.at >= phase.at && s.at < phase.endedAt && s.rssKiB > 0) : attributable(kind,phase);
    if (new Set(rows.map(r => r.pid)).size !== 1) throw Error("Mixed/missing PID " + phase.name + kind);
    entry.rss[kind] = stats(rows);
  }
  const raw = await readFile(path.join(input,"observations",phase.name,"heap.txt"),"utf8");
  const vmmap = await readFile(path.join(input,"observations",phase.name,"vmmap.txt"),"utf8");
  const native = await read("observations/"+phase.name+"/result.json");
  entry.native = {
    at:native.startedAt, endedAt:native.endedAt,
    attributionBefore:native.attributionBefore, attributionAfter:native.attributionAfter,
    heap:parseHeapSummary(raw), webKitAllocator:parseWebKitAllocatorSummary(vmmap),
    webGL2Contexts:[...raw.matchAll(/^\s*(\d+)\s+\d+\s+[\d.]+\s+WebCore::WebGL2RenderingContext\s+C\+\+(?=\s|$)/gm)].reduce((n,r)=>n+Number(r[1]),0),
    nativeLeaks:native.nativeLeaks,
  };
  if (!(native.startedAt >= phase.at && native.endedAt < phase.endedAt)) throw Error("Native observation crossed a phase");
  const points=data.samples.filter(s=>s.phase===phase.name);
  entry.checkpoints=points.length;
  entry.connectedCanvasIds=points.map(s=>s.weak.filter(w=>w.type==="canvas"&&w.connected).map(w=>w.id));
  entry.backgroundCanvasContinuous=entry.connectedCanvasIds.length>0 && entry.connectedCanvasIds[0].length>0 && entry.connectedCanvasIds.every(ids=>JSON.stringify(ids)===JSON.stringify(entry.connectedCanvasIds[0]));
  if(!entry.backgroundCanvasContinuous) throw Error("Background canvas changed within phase " + phase.name);
  entry.lastWeak=points.at(-1).weak;
  entry.hooks=points.map(s=>s.hooks);
  summary.phases.push(entry);
}
summary.overallNaturalRSS=Object.fromEntries(["host","renderer","gpu"].map(kind=>{
  const rows=phases.flatMap(p=>kind==="host" ? host.filter(s=>s.phase===p.name && s.phaseStable && s.phaseAt===p.at && s.phaseAfterAt===p.at && s.at>=p.at && s.at<p.endedAt && s.rssKiB>0) : attributable(kind,p)).sort((a,b)=>a.at-b.at);
  return [kind,stats(rows)];
}));
const provenance=await read("class-provenance.json");
const names=provenance.flatMap(p=>[p.className,...(p.rendererDefinition?[p.rendererDefinition.className]:[])]);
for(const filename of process.argv.slice(process.argv.indexOf("--snapshots")+1).filter(f=>f.endsWith(".json")||f.endsWith(".json.gz"))) {
  if(!process.argv.includes("--snapshots")) break;
  const file=await readFile(path.join(input,filename));
  const raw=filename.endsWith(".gz")?gunzipSync(file):file;const heap=JSON.parse(raw);
  summary.snapshots.push({filename,sha256:createHash("sha256").update(raw).digest("hex"),
    analysis:analyzeInspectorSnapshot(heap),
    productClasses:Object.fromEntries(names.map(name=>[name,analyzeInspectorSnapshot(heap,name).selectedClasses[name]])),
    largeWebGLNodes:Array.from({length:heap.nodes.length/4},(_,i)=>heap.nodes.slice(i*4,i*4+4))
      .filter(n=>heap.nodeClassNames[n[2]]==="WebGL2RenderingContext"&&n[1]>1024)
      .map(n=>({snapshotNodeId:n[0],accountedBytes:n[1]})),
  });
}
const outputIndex=process.argv.indexOf("--output-name");
const outputName=outputIndex<0?"diagnostic-analysis.json":process.argv[outputIndex+1];
if(!outputName||path.basename(outputName)!==outputName)throw Error("Output must be a new filename within input");
await writeFile(path.join(input,outputName),JSON.stringify(summary,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({arm:summary.arm,rss:summary.overallNaturalRSS,nativeGL:summary.phases.map(p=>p.native.webGL2Contexts),snapshots:summary.snapshots.map(s=>({name:s.filename,largeGL:s.largeWebGLNodes.length,classes:s.productClasses}))},null,2));
