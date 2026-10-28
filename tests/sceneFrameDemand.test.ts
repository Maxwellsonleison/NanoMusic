import test from "node:test";
import assert from "node:assert/strict";
import { buildSceneFrameDemand } from "../src/lib/scene/sceneFrameDemand.ts";
import { SceneRenderExecutor } from "../src/lib/scene/sceneRenderExecutor.ts";
import type { RenderGraphIR, RenderPassIR } from "../src/lib/scene/sceneRenderGraph.ts";

function fixture(referenced = false, history = false): RenderGraphIR {
  const pass = (id: string, inputs: string[], output: string, kind = "copy", extra = {}) => ({ id, inputs, output, kind, supported: true,
    samplers: [], combos: [], constants: {}, blend: "disabled", clear: false, diagnosticIds: [], ...extra }) as RenderPassIR;
  const passes = [pass("clear", [], "scene:0"), pass("hidden-work", [], "hidden-layer"),
    pass("hidden-final", ["hidden-layer", "scene:0"], "scene:1", "final-composite", { baseLayerInput: "hidden-layer", terminalLayerInput: "hidden-layer" }),
    pass("visible", ["scene:1", ...(referenced ? ["hidden-layer"] : [])], "scene:2", "final-composite")];
  return { passes, resources: passes.map(p => ({ id: p.output!, kind: p.output!.startsWith("scene:") ? "scene-output" : "temporary",
    width: 8, height: 8, colorSpace: "linear", alphaMode: "straight", producerPassId: p.id,
    ...(history && p.id === "hidden-work" ? { persistenceKey: "history" } : {}) })), diagnostics: [] } as unknown as RenderGraphIR;
}
test("hidden local work is pruned, preserving the original physical SceneColor copy", () => {
  const graph = fixture(), plan = buildSceneFrameDemand(graph, new Set(["hidden-final"]));
  assert.equal(plan.required.has("hidden-work"), false);
  assert.equal(plan.overrides.get("hidden-final")?.kind, "copy");
  assert.equal(plan.overrides.get("hidden-final")?.executionMode, "command");
  assert.deepEqual(plan.overrides.get("hidden-final")?.inputs, ["scene:0"]);
  const executor = new SceneRenderExecutor();executor.prepare(graph);
  const actual: string[] = [];
  const events=executor.executeResources({resolveExternal:()=>undefined,createTarget:r=>r.id,execute:({pass})=>{actual.push(pass.id)}},{frameDemand:plan});
  assert.deepEqual(actual,["clear","hidden-final","visible"]);
  assert(events.find(e=>e.passId==='hidden-work')?.demandPruned);
  assert.equal(events.find(e=>e.passId==='hidden-work')?.reason,'visibility-off');
  assert.equal(graph.passes[2]!.kind,'final-composite',"immutable authored graph is retained");
});
test("visible consumers and feedback retain hidden producer computation", () => {
  for (const graph of [fixture(true),fixture(false,true)]) assert(buildSceneFrameDemand(graph,new Set(['hidden-final'])).required.has('hidden-work'));
  const graph=fixture();graph.passes[3]!.samplers=[{name:'g_Texture0',textureId:'mask',resourceId:'hidden-layer',colorSpace:'linear',alphaMode:'straight'}];
  assert(buildSceneFrameDemand(graph,new Set(['hidden-final'])).required.has('hidden-work'));
});
test("a newly revealed layer reintroduces its full effect chain",()=>{
  const graph=fixture();assert(buildSceneFrameDemand(graph,new Set()).required.has('hidden-work'));
  const executor=new SceneRenderExecutor();executor.prepare(graph);const actual:string[]=[];
  executor.executeResources({resolveExternal:()=>undefined,createTarget:r=>r.id,execute:({pass})=>{actual.push(pass.id)}});
  assert.deepEqual(actual,graph.passes.map(p=>p.id),'no frame plan keeps desktop traversal unchanged');
});
