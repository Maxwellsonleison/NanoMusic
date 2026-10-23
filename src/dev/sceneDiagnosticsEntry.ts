export function installSceneDiagnostics() {
if (import.meta.env.DEV && import.meta.env.VITE_NANOMUSIC_FRAME_COMMIT_AUTORUN === "1") {
  queueMicrotask(async () => {
    let report: unknown;
    try {
      const { runSceneFrameCommitRegression } = await import("./sceneFrameCommitRegression.ts");
      const { runB3cSentinel } = await import("../lib/scene/b3cSentinel.ts");
      const temporal = [runSceneFrameCommitRegression(), runSceneFrameCommitRegression(true)];
      const sentinel = await runB3cSentinel();
      report = { status: sentinel.checks.every(check => check.pass) ? "passed" : "failed", temporal, sentinel };
    } catch (error) { report = { status: "failed", error: String(error) }; }
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("write_acceptance_artifact", { sceneId: "frame-commit", fileName: "report.json",
        contents: Array.from(new TextEncoder().encode(JSON.stringify(report, null, 2))) });
    } finally {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    }
  });
}
// B3a acceptance capture entry: from the dev console, call
// `__nanomusicRunAcceptance()` (all registered scenes) or
// `__nanomusicRunAcceptance(["D:/vsproject/NanoMusic/doc/2835498461"])`.
// Artifacts land in tests/.scene-acceptance/<scene-id>/.
type AcceptanceOptions = import("../lib/scene/acceptanceCapture.ts").AcceptanceOptions;

// Register this hook synchronously.  Previously it was installed only after
// the capture chunk finished loading, which made a fresh Tauri window race the
// first command pasted into DevTools and report a misleading ReferenceError.
const acceptanceCaptureModule = import("../lib/scene/acceptanceCapture.ts");
let acceptanceOverlay: HTMLDivElement | undefined;
let progressWrite = Promise.resolve();
const acceptanceProgress = (message: string) => {
  console.info(`[acceptance] ${message}`);
  if (!acceptanceOverlay) {
    acceptanceOverlay = document.createElement("div");
    acceptanceOverlay.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:9999;max-width:46vw;padding:10px 14px;border-radius:10px;background:rgba(7,9,18,.92);color:#f6f7ff;font:12px/1.6 monospace;white-space:pre-wrap;pointer-events:none;";
    document.body.appendChild(acceptanceOverlay);
  }
  acceptanceOverlay.textContent = `[验收捕获] ${message}`;
  if (import.meta.env.DEV && import.meta.env.VITE_NANOMUSIC_SCENE_ACCEPTANCE_AUTORUN) {
    const contents = Array.from(new TextEncoder().encode(JSON.stringify({ at: Date.now(), message })));
    progressWrite = progressWrite.then(async () => {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("write_acceptance_artifact", { sceneId: "_progress", fileName: "latest.json", contents });
    }).catch(error => console.error("[acceptance] progress journal failed", error));
  }
};
(window as unknown as Record<string, unknown>).__nanomusicRunAcceptance = (
  sceneDirectories?: string[],
  second?: AcceptanceOptions | null,
  third?: AcceptanceOptions,
) => {
  // Tolerate both (dirs, options) and the documented (dirs, undefined, options).
  const options = third ?? second ?? undefined;
  return acceptanceCaptureModule
    .then(({ runSceneAcceptanceCapture }) => runSceneAcceptanceCapture(sceneDirectories, acceptanceProgress, options))
    .then((results) => {
      acceptanceProgress(`完成 ${results.filter((result) => result.status === "captured").length}/${results.length} → tests/.scene-acceptance/`);
      return results;
    })
    .catch((error) => {
      acceptanceProgress(`失败：${error instanceof Error ? error.message : String(error)}`);
      throw error;
    });
};

import("../lib/scene/sentinelGraphCheck.ts").then(({ runSentinelGraphCheck }) => {
  (window as unknown as Record<string, unknown>).__nanomusicRunSentinel = () => runSentinelGraphCheck();
});

import("../lib/scene/b3cSentinel.ts").then(({ runB3cSentinel }) => {
  (window as unknown as Record<string, unknown>).__nanomusicRunB3cSentinel = () => runB3cSentinel();
});

import("../lib/scene/acceptanceCapture.ts").then(({ runLightingV1Probe }) => {
  (window as unknown as Record<string, unknown>).__nanomusicRunLightingV1Probe = (directory: string) => runLightingV1Probe(directory);
});

import("../lib/scene/sceneNativeMaterialWitness.ts").then(({
  clearNativeMaterialShaderWitnesses,
  readNativeMaterialShaderWitnesses,
  registerNativeMaterialShaderWitness,
}) => {
  const global = window as unknown as Record<string, unknown>;
  global.__nanomusicListNativeMaterialWitnesses = () => readNativeMaterialShaderWitnesses();
  global.__nanomusicRegisterNativeMaterialWitness = (value: unknown) => {
    const witnesses = registerNativeMaterialShaderWitness(value);
    console.info(`[scene] native material witness 已保存 (${witnesses.length}); 重新进入场景后生效。`);
    return witnesses;
  };
  global.__nanomusicClearNativeMaterialWitnesses = () => {
    clearNativeMaterialShaderWitnesses();
    console.info("[scene] native material witnesses 已清除；重新进入场景后生效。");
  };
});

// Local GPU validation can opt into a fully unattended Tauri capture. The
// launcher owns both the absolute output root and this JSON payload; normal
// development and production startup never enter the acceptance path.
const acceptanceAutorun = import.meta.env.DEV
  ? import.meta.env.VITE_NANOMUSIC_SCENE_ACCEPTANCE_AUTORUN
  : undefined;
if (acceptanceAutorun) {
  queueMicrotask(async () => {
    try {
      const request = JSON.parse(acceptanceAutorun) as { directories?: unknown; options?: unknown; assetRoots?: unknown };
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().show();
      await getCurrentWindow().setFocus();
      if (!Array.isArray(request.directories) || !request.directories.every((directory) => typeof directory === "string")) {
        throw new Error("VITE_NANOMUSIC_SCENE_ACCEPTANCE_AUTORUN.directories 必须是字符串数组");
      }
      if (request.assetRoots !== undefined) {
        if (!Array.isArray(request.assetRoots) || !request.assetRoots.every(root => typeof root === "string")) throw Error("Invalid diagnostic asset roots");
        const { addSceneAssetRoot } = await import("../lib/visualLibrary");
        for (const root of request.assetRoots) await addSceneAssetRoot(root);
      }
      const run = (window as unknown as Record<string, unknown>).__nanomusicRunAcceptance as (
        directories: string[],
        options?: AcceptanceOptions,
      ) => Promise<unknown>;
      await run(request.directories, request.options as AcceptanceOptions | undefined);
      document.documentElement.dataset.sceneAcceptanceAutorun = "complete";
    } catch (error) {
      document.documentElement.dataset.sceneAcceptanceAutorun = "failed";
      console.error("[acceptance] unattended capture failed", error);
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("write_acceptance_artifact", { sceneId: "_progress", fileName: "error.json",
        contents: Array.from(new TextEncoder().encode(JSON.stringify({ at: Date.now(), error: String(error) }))) });
    } finally {
      await progressWrite;
      // The launcher owns this dedicated dev window. Closing it after the
      // index has been flushed lets `tauri dev` tear down Vite cleanly instead
      // of leaving a stale process with an old autorun payload on port 5173.
      setTimeout(() => {
        import("@tauri-apps/api/window")
          .then(({ getCurrentWindow }) => getCurrentWindow().close())
          .catch((error) => console.error("[acceptance] failed to close unattended window", error));
      }, 250);
    }
  });
}

}
