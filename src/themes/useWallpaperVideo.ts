import { useEffect, type RefObject } from "react";
import { useVisualActive } from "./useVisualActive";

/** The visible wallpaper owns its decoder clock independently of the music transport. */
export function useWallpaperVideo(ref: RefObject<HTMLVideoElement | null>, source?: string, instanceKey?: string | number) {
  const active = useVisualActive();
  useEffect(() => {
    const video = ref.current;
    if (!video || !source) return;
    video.defaultMuted = true;
    video.muted = true;
    video.volume = 0;
    const sync = () => {
      if (!active || document.hidden) video.pause();
      else if (video.paused) void video.play().catch(() => undefined);
    };
    video.addEventListener("canplay", sync);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      document.removeEventListener("visibilitychange", sync);
      video.removeEventListener("canplay", sync);
      video.pause();
      if (!video.isConnected) { video.removeAttribute("src"); video.load(); }
    };
  }, [ref, active, source, instanceKey]);
}
