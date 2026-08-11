import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

// B3a acceptance capture entry: from the dev console, call
// `__nanomusicRunAcceptance()` (all registered scenes) or
// `__nanomusicRunAcceptance(["D:/vsproject/NanoMusic/doc/2835498461"])`.
// Artifacts land in tests/.scene-acceptance/<scene-id>/.
type AcceptanceOptions = import("./lib/scene/acceptanceCapture.ts").AcceptanceOptions;

// Register this hook synchronously.  Previously it was installed only after
// the capture chunk finished loading, which made a fresh Tauri window race the
// first command pasted into DevTools and report a misleading ReferenceError.
const acceptanceCaptureModule = import("./lib/scene/acceptanceCapture.ts");
let acceptanceOverlay: HTMLDivElement | undefined;
const acceptanceProgress = (message: string) => {
  console.info(`[acceptance] ${message}`);
  if (!acceptanceOverlay) {
    acceptanceOverlay = document.createElement("div");
    acceptanceOverlay.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:9999;max-width:46vw;padding:10px 14px;border-radius:10px;background:rgba(7,9,18,.92);color:#f6f7ff;font:12px/1.6 monospace;white-space:pre-wrap;pointer-events:none;";
    document.body.appendChild(acceptanceOverlay);
  }
  acceptanceOverlay.textContent = `[验收捕获] ${message}`;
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

import("./lib/scene/sentinelGraphCheck.ts").then(({ runSentinelGraphCheck }) => {
  (window as unknown as Record<string, unknown>).__nanomusicRunSentinel = () => runSentinelGraphCheck();
});

import("./lib/scene/b3cSentinel.ts").then(({ runB3cSentinel }) => {
  (window as unknown as Record<string, unknown>).__nanomusicRunB3cSentinel = () => runB3cSentinel();
});

import("./lib/scene/acceptanceCapture.ts").then(({ runLightingV1Probe }) => {
  (window as unknown as Record<string, unknown>).__nanomusicRunLightingV1Probe = (directory: string) => runLightingV1Probe(directory);
});

import("./lib/scene/sceneNativeMaterialWitness.ts").then(({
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

createRoot(document.getElementById("root")!).render(
  <StrictMode><App /></StrictMode>,
);
