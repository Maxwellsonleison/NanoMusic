// Diagnostic functions belong to the Scene instance that published them.
// Do not leave a disposed runtime rooted through window after a scene switch.
export const SCENE_RUNTIME_DIAGNOSTIC_HOOKS = [
  "__nanomusicSetRenderBackend",
  "__nanomusicSetPuppetPlaybackMode",
  "__nanomusicGraphBackendStatus",
  "__nanomusicSceneFrameSnapshot",
  "__nanomusicSceneTrace",
  "__nanomusicRefreshModelProbes",
  "__nanomusicSetGraphPhysicalAliases",
  "__nanomusicCompareGraphAliases",
  "__nanomusicProfilePassCompletion",
  "__nanomusicProfilePassSensitivity",
  "__nanomusicSetMobileRenderOptimizations",
  "__nanomusicSetMobileTargetResidency",
  "__nanomusicBeginTargetWindow",
  "__nanomusicSetSceneUserProperties",
  "__nanomusicSetScenePointerForTest",
  "__nanomusicSetGraphPassProfiling",
  "__nanomusicSetGraphPassProbes",
  "__nanomusicDownloadGraphPassEvidence",
  "__nanomusicDownloadGraphCompositeEvidence",
  "__nanomusicDownloadGraphSceneTrace",
] as const;

export function captureSceneDiagnosticHooks(target: Record<string, unknown>) {
  const owned = SCENE_RUNTIME_DIAGNOSTIC_HOOKS.filter((name) =>
    Object.prototype.hasOwnProperty.call(target, name),
  ).map((name) => [name, target[name]] as const);
  return () => {
    for (const [name, callback] of owned) {
      // A newer Scene may have published its functions before old cleanup.
      if (target[name] === callback) delete target[name];
    }
  };
}
