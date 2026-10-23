import type { SceneRenderScale } from "./scene/sceneResolution.ts";
import { useEffect, useLayoutEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { resolveMacVisualPolicy, setMacVisualPolicy, type MacRenderMode, type MacSystemVisualState } from "./macVisualPolicy";

export function useMacVisualPerformance(enabled: boolean, player: boolean, playing: boolean, reduceMotion: boolean, mode: MacRenderMode, sceneRenderScale: SceneRenderScale = 0) {
  const [system, setSystem] = useState<MacSystemVisualState>({ visible: true, reduceMotion: false, lowPower: false, scaleFactor: typeof window === "undefined" ? 1 : window.devicePixelRatio || 1 });
  const [documentVisible, setDocumentVisible] = useState(!document.hidden);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    let received = false;
    void (async () => {
      stop = await listen<MacSystemVisualState>("nanomusic://visual-system-state", event => { received = true; if (!disposed) setSystem(event.payload); });
      if (disposed) { stop(); return; }
      const initial = await invoke<MacSystemVisualState>("macos_visual_system_state");
      if (!disposed && !received) setSystem(initial);
    })().catch(error => console.warn("macOS visual state unavailable", error));
    const onVisibility = () => setDocumentVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => { disposed = true; stop?.(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [enabled]);
  const result = enabled ? resolveMacVisualPolicy(system, { player, playing, reduceMotion, mode, documentVisible, sceneRenderScale }) : undefined;
  useLayoutEffect(() => {
    if (!enabled) return;
    setMacVisualPolicy(resolveMacVisualPolicy(system, { player, playing, reduceMotion, mode, documentVisible, sceneRenderScale }));
  }, [enabled, system, player, playing, reduceMotion, mode, documentVisible, sceneRenderScale]);
  useEffect(() => () => { if (enabled) setMacVisualPolicy(undefined); }, [enabled]);
  return { policy: result, system };
}
