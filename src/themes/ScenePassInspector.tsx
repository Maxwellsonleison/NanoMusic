import { useState } from "react";
import type { RenderGraphIR } from "../lib/scene/sceneRenderGraph";
import type { SceneDiagnostic } from "../lib/scene/sceneIr";

type RuntimePassState = {
  executionPaths: { graphExecutor: number; legacyRuntime: number; isolated: number; preview: number };
  diagnostics: SceneDiagnostic[];
};

export default function ScenePassInspector({ graph, runtime }: { graph: RenderGraphIR; runtime?: RuntimePassState | null }) {
  const [open, setOpen] = useState(false);
  return <div className={`scene-script-inspector ${open ? "is-open" : ""}`}>
    <button className="scene-script-inspector-toggle" type="button" onClick={() => setOpen((value) => !value)}>
      {open ? "关闭 Pass 检查器" : `Pass Graph · ${graph.passes.length} passes`}
    </button>
    {open && <section className="scene-script-inspector-panel" aria-label="Material Pass Inspector">
      <header><div><strong>Material Pass Inspector</strong><small>RenderGraph schema {graph.schemaVersion}</small></div></header>
      <div className="scene-script-inspector-facts">
        <span>可见节点<strong>{graph.coverage.graphVisibleNodes}/{graph.coverage.visibleImageNodes}</strong></span>
        <span>面积覆盖<strong>{(graph.coverage.estimatedAreaCoverage * 100).toFixed(1)}%</strong></span>
        <span>隔离主图<strong>{graph.coverage.isolatedPrimaryLayers}</strong></span>
        <span>旁路效果<strong>{graph.coverage.bypassedOptionalEffects}</strong></span>
      </div>
      {runtime && <div className="scene-script-inspector-facts">
        <span>Graph<strong>{runtime.executionPaths.graphExecutor}</strong></span>
        <span>Legacy<strong>{runtime.executionPaths.legacyRuntime}</strong></span>
        <span>隔离<strong>{runtime.executionPaths.isolated}</strong></span>
        <span>预览<strong>{runtime.executionPaths.preview}</strong></span>
      </div>}
      {runtime?.diagnostics.length ? <div className="scene-script-inspector-section"><strong>运行时诊断</strong>{runtime.diagnostics.map((item) => <div className="scene-script-issue is-warning" key={`runtime-${item.code}-${item.message}`}><code>{item.code}</code><span>{item.message}</span></div>)}</div> : null}
      {graph.diagnostics.length > 0 && <div className="scene-script-inspector-section"><strong>图诊断</strong>{graph.diagnostics.map((item) => <div className="scene-script-issue is-warning" key={`${item.code}-${item.message}`}><code>{item.code}</code><span>{item.message}</span></div>)}</div>}
      <div className="scene-script-inspector-section"><strong>资源</strong>{graph.resources.map((resource) => <div className="scene-script-reason" key={resource.id}>
        <span>{resource.id} · {resource.kind} · {resource.width}×{resource.height} · {resource.format ?? "default"} · {resource.colorSpace}/{resource.alphaMode}</span>
        <b>{resource.logicalName ? `${resource.logicalName}@v${resource.version ?? 0} · ` : ""}{resource.allocation ? `slot ${resource.allocation.slot} [${resource.allocation.firstUse},${resource.allocation.lastUse}]` : "external"}</b>
      </div>)}</div>
      <div className="scene-script-inspector-section"><strong>Pass</strong>{graph.passes.map((pass) => <div className="scene-script-fault" key={pass.id}>
        <div><code>{pass.id} · {pass.kind}</code><span>{pass.supported ? "supported" : "isolated"} · {pass.blend} · {pass.colorSpace}/{pass.alphaMode}</span></div>
        <p>Material：{pass.sourceMaterialPath ?? "builtin"} · 输入：{pass.inputs.join(", ") || "—"} → 输出：{pass.output ?? "drop"}</p>
        <p>Target：{pass.target ?? "scene"} · Clear：{JSON.stringify(pass.clear ?? false)} · Feedback：{pass.feedback ?? "none"} · Sampler：{pass.samplers.map((sampler) => `${sampler.name}=${sampler.textureId}`).join(", ") || "—"}</p>
        <p>Effect：{pass.sourceEffectPath ?? "—"}{pass.effectPassIndex === undefined ? "" : `#${pass.effectPassIndex}`} · Command：{pass.command ?? "draw"} · Compose：{pass.compose ? "yes" : "no"}</p>
        <p>Bind：{pass.binds?.map((bind) => `${bind.index}:${bind.name}=${bind.resourceId ?? "?"}`).join(", ") || "—"} · Original：{pass.originalEffectInput ?? "—"}</p>
        <p>Combo：{(Array.isArray(pass.combos) ? pass.combos : Object.entries(pass.combos).map(([key, value]) => `${key}=${JSON.stringify(value)}`)).join(", ") || "—"} · Uniform：{Object.keys(pass.constants).join(", ") || "—"}</p>
      </div>)}</div>
    </section>}
  </div>;
}
