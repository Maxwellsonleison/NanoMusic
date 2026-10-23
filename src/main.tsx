import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import MacSettingsWindow from "./MacSettingsWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./styles.css";
import "./macos.css";

const settingsWindow = "__TAURI_INTERNALS__" in window && getCurrentWindow().label === "mac-settings";
createRoot(document.getElementById("root")!).render(
  <StrictMode>{settingsWindow ? <MacSettingsWindow /> : <App />}</StrictMode>,
);

// The capture harness is absent from normal release builds. It remains
// available in development and explicitly opted-in support builds.
if (import.meta.env.DEV || import.meta.env.VITE_NANOMUSIC_SCENE_DIAGNOSTICS === "1") {
  void import("./dev/sceneDiagnosticsEntry").then(({ installSceneDiagnostics }) => installSceneDiagnostics());
}
