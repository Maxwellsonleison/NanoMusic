import { useEffect, useRef } from "react";
import rainWindowUrl from "../assets/rainwindow.mp4";
import { useVisualActive } from "./useVisualActive";

type Props = { text: string; playing?: boolean };

export default function RainWindowTheme({ text, playing = false }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const active = useVisualActive();

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // Keep the visual track isolated from the player's audio graph. Setting
    // every mute control explicitly also protects against later volume updates.
    video.defaultMuted = true;
    video.muted = true;
    video.volume = 0;
    if (playing && active) void video.play().catch(() => undefined);
    else video.pause();
    return () => video.pause();
  }, [playing, active]);

  const resumeIfPlaying = () => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultMuted = true;
    video.muted = true;
    video.volume = 0;
    if (playing && active && video.paused) void video.play().catch(() => undefined);
  };

  return <div className="rain-window-theme">
    <video
      ref={videoRef}
      className="rain-window-video"
      src={rainWindowUrl}
      muted
      loop
      playsInline
      preload="auto"
      disablePictureInPicture
      controlsList="nodownload noplaybackrate noremoteplayback"
      aria-hidden="true"
      onCanPlay={resumeIfPlaying}
    />
    <span className="rain-window-tone" aria-hidden="true" />
    {text && <div key={text} className="rain-window-lyric" aria-live="polite" aria-atomic="true">{text}</div>}
  </div>;
}
