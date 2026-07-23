import { useMemo, useState } from "react";
import type { SceneScriptCoverageReport, SceneScriptRuntimeHealthReport } from "../lib/scene/sceneScriptCore";
import { assessSceneScriptRcBaseline, createSceneScriptInspectorSnapshot } from "../lib/scene/sceneScriptInspectorModel";

type Props = {
  source: string;
  coverage: SceneScriptCoverageReport;
  health: SceneScriptRuntimeHealthReport;
};

function countLabel(used: number, limit: number) {
  return `${used.toLocaleString()} / ${limit.toLocaleString()}`;
}

export default function SceneScriptInspector({ source, coverage, health }: Props) {
  const [open, setOpen] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const baseline = useMemo(() => assessSceneScriptRcBaseline(coverage, health), [coverage, health]);
  const deferredReasons = Object.entries(coverage.deferredReasons).sort((left, right) => right[1] - left[1]);
  const budgets = Object.entries(health.budgets) as [string, { used: number; limit: number }][];

  const copySnapshot = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(createSceneScriptInspectorSnapshot(source, coverage, health), null, 2));
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  return <div className={`scene-script-inspector ${open ? "is-open" : ""}`}>
    <button className="scene-script-inspector-toggle" type="button" onClick={() => setOpen((value) => !value)}>
      {open ? "关闭脚本检查器" : `SceneScript · ${health.status}`}
    </button>
    {open && <section className="scene-script-inspector-panel" aria-label="SceneScript Inspector">
      <header>
        <div><strong>SceneScript Inspector</strong><small title={source}>{source}</small></div>
        <span className={`scene-script-baseline is-${baseline.status}`}>RC {baseline.status}</span>
      </header>

      <div className="scene-script-inspector-facts">
        <span>Inventory<strong>{coverage.inventoryBindings}</strong></span>
        <span>Mapped<strong>{coverage.mappedBindings}</strong></span>
        <span>Opcode VM<strong>{coverage.opcodeVmBindings}</strong></span>
        <span>Legacy<strong>{coverage.legacyRuntimeBindings}</strong></span>
        <span>Deferred<strong>{coverage.deferredBindings}</strong></span>
        <span>Rejected<strong>{coverage.rejectedBindings}</strong></span>
        <span>Generic AST<strong>{coverage.genericAstBindings}</strong></span>
        <span>Fast compiler<strong>{coverage.profileFastCompilerBindings}</strong></span>
      </div>

      <div className="scene-script-inspector-section">
        <strong>运行时健康</strong>
        <div className="scene-script-health-row">
          <span className={`scene-script-health is-${health.status}`}>{health.status}</span>
          <span>{health.activeBindings} 活跃</span>
          <span>{health.disabledBindings} 禁用</span>
          <span>{health.isolatedHandlers} 隔离</span>
          <span>{health.totalFaultEvents} 故障</span>
        </div>
      </div>

      <div className="scene-script-inspector-section">
        <strong>预算</strong>
        <div className="scene-script-budget-grid">
          {budgets.map(([name, budget]) => <div key={name}><span>{name}</span><code>{countLabel(budget.used, budget.limit)}</code></div>)}
        </div>
      </div>

      <div className="scene-script-inspector-section">
        <strong>Host 能力</strong>
        <div className="scene-script-health-row">
          <span>音频 {health.capabilities.audioHostBindings}</span>
          <span>场景音效 {health.capabilities.sceneAudioActionBindings}</span>
          <span>可写图层 {health.capabilities.writableLayerBindings}</span>
          <span>标准 {coverage.wallpaperStandardMapped}</span>
          <span>NanoMusic {coverage.nanoMusicExtensionMapped}</span>
        </div>
      </div>

      <div className="scene-script-inspector-section">
        <strong>RC 基线</strong>
        {baseline.issues.length > 0 ? baseline.issues.map((issue) => <div className={`scene-script-issue is-${issue.severity}`} key={issue.code}>
          <code>{issue.code}</code><span>{issue.message}</span>
        </div>) : <small>通过：零 Legacy Runtime，运行时无故障或隔离。</small>}
      </div>

      {deferredReasons.length > 0 && <div className="scene-script-inspector-section">
        <strong>延后原因</strong>
        {deferredReasons.map(([reason, count]) => <div className="scene-script-reason" key={reason}><span>{reason}</span><b>{count}</b></div>)}
      </div>}

      <div className="scene-script-inspector-section">
        <strong>最近故障（最多 32 条）</strong>
        {health.recentFaults.length > 0 ? [...health.recentFaults].reverse().map((fault, index) => <div className="scene-script-fault" key={`${fault.bindingId}-${fault.domain}-${fault.handler ?? ""}-${index}`}>
          <div><code>{fault.nodeId} · {fault.targetProperty}</code><span>{fault.domain}{fault.handler ? `/${fault.handler}` : ""} · #{fault.occurrence}{fault.disabled ? " · disabled" : ""}</span></div>
          <p>{fault.message}</p>
        </div>) : <small>无运行期故障。</small>}
      </div>

      <footer>
        <button type="button" onClick={() => void copySnapshot()}>复制 RC 快照</button>
        <small>{copyState === "copied" ? "已复制" : copyState === "failed" ? "剪贴板不可用" : "coverage schema 1 · health schema 1"}</small>
      </footer>
    </section>}
  </div>;
}
