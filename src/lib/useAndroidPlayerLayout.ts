import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Full-bleed native window; only interactive overlays avoid cutouts/gestures. */
export function useAndroidPlayerLayout(enabled: boolean, playingPage: boolean, lyricsPage: boolean) {
  const [landscape, setLandscape] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const orientation = window.screen.orientation;
    const viewport = window.matchMedia("(orientation: landscape)");
    const update = () => setLandscape(orientation?.type ? orientation.type.startsWith("landscape") : viewport.matches);
    update();
    orientation?.addEventListener("change", update);
    viewport.addEventListener("change", update);
    return () => {
      orientation?.removeEventListener("change", update);
      viewport.removeEventListener("change", update);
    };
  }, [enabled]);

  const orientationRequest = useRef(Promise.resolve());
  useEffect(() => {
    if (!enabled || !("__TAURI_INTERNALS__" in window)) return;
    let cancelled = false;
    orientationRequest.current = orientationRequest.current.then(async () => {
      if (!cancelled) await invoke("android_media", { request: { op: "setPlayerRotation", playingPage, lyricsPage } });
    }).catch(error => console.warn("[Android screen orientation]", error));
    return () => { cancelled = true; };
  }, [enabled, playingPage, lyricsPage]);
  useEffect(() => {
    if (!enabled || !("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    const update = () => void invoke<Record<string, number>>("android_media", { request: { op: "displayInsets" } }).then(insets => {
      if (disposed) return;
      for (const side of ["top", "right", "bottom", "left"]) {
        const value = insets[side];
        if (Number.isFinite(value)) document.documentElement.style.setProperty(`--mobile-safe-${side}`, `${Math.max(0, value)}px`);
      }
    }).catch(error => console.warn("[Android display insets]", error));
    update(); window.addEventListener("resize", update); document.addEventListener("visibilitychange", update);
    return () => { disposed = true; window.removeEventListener("resize", update); document.removeEventListener("visibilitychange", update); };
  }, [enabled]);
  return landscape;
}
