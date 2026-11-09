import { useEffect, useLayoutEffect, useState } from "react";
import { resolveMobileVisualPolicy } from "./mobileVisualPolicy";
import { setMacVisualPolicy } from "./macVisualPolicy";

/** Reuses the shared renderer scheduler; desktop callers keep their existing policy. */
export function useMobileVisualBudget(enabled: boolean, player: boolean, playing: boolean, reduceMotion: boolean) {
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    if (!enabled) return;
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [enabled]);
  useLayoutEffect(() => {
    if (!enabled) return;
    setMacVisualPolicy(resolveMobileVisualPolicy({ player, visible, playing, reduceMotion, pixelRatio: window.devicePixelRatio }));
  }, [enabled, player, visible, playing, reduceMotion]);
  useEffect(() => () => { if (enabled) setMacVisualPolicy(undefined); }, [enabled]);
  return enabled && player && visible && !reduceMotion;
}
