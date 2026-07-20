import { useEffect, useMemo, useRef } from "react";
import type { RefObject } from "react";
import type { ExternalVisualResource } from "../lib/visualLibrary";
import { visualFileUrl } from "../lib/visualLibrary";
import type { AnalysisFrame } from "../types";

type Props = {
  resource: ExternalVisualResource;
  analysisRef: RefObject<AnalysisFrame>;
  text: string;
  playing: boolean;
  track: { title: string; artist: string };
  position: number;
  duration: number;
  coverUrl?: string;
};

function stereoSpectrum(frame: AnalysisFrame) {
  const result = new Array<number>(128).fill(0);
  const source = frame.frequency;
  const usable = Math.max(1, Math.min(source.length, 512));
  for (let band = 0; band < 64; band += 1) {
    const start = Math.floor((band / 64) ** 1.7 * usable);
    const end = Math.max(start + 1, Math.floor(((band + 1) / 64) ** 1.7 * usable));
    let peak = 0;
    for (let index = start; index < Math.min(end, usable); index += 1) peak = Math.max(peak, source[index] ?? 0);
    const value = Math.min(1, peak / 255);
    result[band] = value;
    result[band + 64] = value;
  }
  return result;
}

export default function ExternalVisualTheme({ resource, analysisRef, text, playing, track, position, duration, coverUrl }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const mediaUrl = useMemo(() => resource.kind === "video" ? visualFileUrl(resource.entryPath) : undefined, [resource.entryPath, resource.kind]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.defaultMuted = true;
    video.muted = true;
    video.volume = 0;
    if (playing) void video.play().catch(() => undefined);
    else video.pause();
  }, [playing, mediaUrl]);

  useEffect(() => {
    if (resource.kind !== "web") return;
    let frameId = 0;
    let lastSent = 0;
    const send = (now: number) => {
      if (now - lastSent >= 33) {
        lastSent = now;
        iframeRef.current?.contentWindow?.postMessage({ __nanoVisual: true, type: "audio", value: stereoSpectrum(analysisRef.current) }, "*");
      }
      frameId = requestAnimationFrame(send);
    };
    frameId = requestAnimationFrame(send);
    return () => cancelAnimationFrame(frameId);
  }, [analysisRef, resource.id, resource.kind]);

  useEffect(() => {
    if (resource.kind !== "web") return;
    iframeRef.current?.contentWindow?.postMessage({
      __nanoVisual: true,
      type: "media",
      playing,
      properties: { title: track.title, artist: track.artist, albumTitle: "", genre: "", contentType: "music" },
      timeline: { position, duration },
      thumbnail: coverUrl,
    }, "*");
  }, [coverUrl, duration, playing, position, resource.id, resource.kind, track.artist, track.title]);

  return <div className="external-visual-theme">
    {resource.kind === "video"
      ? <video ref={videoRef} className="external-visual-media" src={mediaUrl} muted loop playsInline preload="auto" aria-hidden="true" />
      : <iframe ref={iframeRef} className="external-visual-media" src={resource.webUrl} sandbox="allow-scripts" referrerPolicy="no-referrer" title={resource.title} />}
    <div className="external-visual-shade" />
    <div key={text} className="external-visual-lyric" aria-live="polite">{text}</div>
  </div>;
}
