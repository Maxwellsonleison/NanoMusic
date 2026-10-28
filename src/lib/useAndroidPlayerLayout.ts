import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Full-bleed native window; only interactive overlays avoid cutouts/gestures. */
export function useAndroidPlayerLayout(enabled: boolean) {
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
}
