import { useRef } from "react";
import rainWindowUrl from "../assets/rainwindow.mp4";
import { useWallpaperVideo } from "./useWallpaperVideo";

type Props = { text: string; playing?: boolean };

export default function RainWindowTheme({ text }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  useWallpaperVideo(videoRef, rainWindowUrl);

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
    />
    <span className="rain-window-tone" aria-hidden="true" />
    {text && <div key={text} className="rain-window-lyric" aria-live="polite" aria-atomic="true">{text}</div>}
  </div>;
}
