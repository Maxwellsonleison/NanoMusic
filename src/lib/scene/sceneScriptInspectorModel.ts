import type { SceneScriptCoverageReport, SceneScriptRuntimeHealthReport } from "./sceneScriptCore";

export type SceneScriptRcBaselineIssue = {
  severity: "attention" | "blocked";
  code: string;
  message: string;
};

export type SceneScriptRcBaselineAssessment = {
  schemaVersion: 1;
  status: "pass" | "attention" | "blocked";
  issues: SceneScriptRcBaselineIssue[];
};

export type SceneScriptInspectorSnapshot = {
  schemaVersion: 1;
  capturedAt: string;
  source: string;
  coverage: SceneScriptCoverageReport;
  health: SceneScriptRuntimeHealthReport;
  rcBaseline: SceneScriptRcBaselineAssessment;
};

export function assessSceneScriptRcBaseline(
  coverage: SceneScriptCoverageReport,
  health: SceneScriptRuntimeHealthReport,
): SceneScriptRcBaselineAssessment {
  const issues: SceneScriptRcBaselineIssue[] = [];
  const add = (severity: SceneScriptRcBaselineIssue["severity"], code: string, message: string) => issues.push({ severity, code, message });

  if (coverage.legacyRuntimeBindings > 0) {
    add("blocked", "LegacyRuntimePresent", `${coverage.legacyRuntimeBindings} 个绑定仍依赖 Legacy Runtime。`);
  }
  if (coverage.mappedBindings !== coverage.opcodeVmBindings + coverage.legacyRuntimeBindings) {
    add("blocked", "MappedRuntimeMismatch", "已映射绑定与执行运行时计数不一致。`mapped` 必须可追溯到明确运行时。");
  }
  if (coverage.inventoryBindings > 0 && coverage.mappedBindings === 0) {
    add("blocked", "NoMappedBindings", "场景声明了脚本，但没有绑定进入兼容运行时。");
  }
  if (health.status === "isolated") {
    add("blocked", "RuntimeIsolation", `${health.disabledBindings} 个绑定禁用，${health.isolatedHandlers} 个处理器隔离。`);
  } else if (health.status === "degraded") {
    add("attention", "RuntimeDegraded", `运行期已记录 ${health.totalFaultEvents} 次可恢复故障。`);
  }
  if (coverage.rejectedBindings > 0) {
    add("attention", "RejectedBindings", `${coverage.rejectedBindings} 个绑定被安全策略拒绝。`);
  }
  if (coverage.deferredBindings > 0) {
    add("attention", "DeferredBindings", `${coverage.deferredBindings} 个绑定延后，其中 ${coverage.unreachedBindings} 个未进入有界运行时。`);
  }
  if (health.activeBindings !== coverage.mappedBindings) {
    add("attention", "ActiveBindingMismatch", `覆盖报告映射 ${coverage.mappedBindings} 个绑定，运行时当前持有 ${health.activeBindings} 个。`);
  }

  return {
    schemaVersion: 1,
    status: issues.some((issue) => issue.severity === "blocked") ? "blocked" : issues.length > 0 ? "attention" : "pass",
    issues,
  };
}

export function createSceneScriptInspectorSnapshot(
  source: string,
  coverage: SceneScriptCoverageReport,
  health: SceneScriptRuntimeHealthReport,
  capturedAt = new Date(),
): SceneScriptInspectorSnapshot {
  return {
    schemaVersion: 1,
    capturedAt: capturedAt.toISOString(),
    source,
    coverage,
    health,
    rcBaseline: assessSceneScriptRcBaseline(coverage, health),
  };
}
