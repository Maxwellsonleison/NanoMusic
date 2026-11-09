// Frozen P0 baseline from App.tsx before P1 extraction; test/development only.
// Deliberately does not read registry metadata or use the new host.
import { useMemo } from "react";
import type { VisualAdapterFrame } from "../../../src/extensions/contracts/visuals";
import type { ExternalVisualResource } from "../../../src/lib/visualLibrary";
import type { ThemeId } from "../../../src/types";
import MacReducedMotionTheme from "../../../src/themes/MacReducedMotionTheme";
import SpatialLyricsTheme from "../../../src/themes/SpatialLyricsTheme";
import OceanGridTheme from "../../../src/themes/OceanGridTheme";
import WaveTheme from "../../../src/themes/WaveTheme";
import ParticlesTheme from "../../../src/themes/ParticlesTheme";
import SpectrumRingTheme from "../../../src/themes/SpectrumRingTheme";
import TunnelGridTheme from "../../../src/themes/TunnelGridTheme";
import MatrixEarthTheme from "../../../src/themes/MatrixEarthTheme";
import RainWindowTheme from "../../../src/themes/RainWindowTheme";
import ExternalVisualTheme from "../../../src/themes/ExternalVisualTheme";

export default function LegacyVisualBaseline({ frame, theme, activeExternalVisual, reduceMotion, macReducedMotion, visualViewportVersion = 0 }: {
  frame: VisualAdapterFrame; theme: ThemeId; activeExternalVisual?: ExternalVisualResource;
  reduceMotion: boolean; macReducedMotion: boolean; visualViewportVersion?: number;
}) {
  const { analysisRef, lyrics, lyricIndex, text: currentLyric, track, playing, sceneAudioIntensity, position, duration, coverUrl, macVideoPlayback: isMac } = frame;
  const effectiveTheme = reduceMotion ? "wave" : theme;
  const showTheme = () => {
    if (isMac && macReducedMotion) return <MacReducedMotionTheme text={currentLyric} title={track.title} />;
    if (!reduceMotion && activeExternalVisual) return <ExternalVisualTheme resource={activeExternalVisual} macVideoPlayback={isMac} analysisRef={analysisRef} text={currentLyric} playing={playing} sceneAudioIntensity={sceneAudioIntensity} track={track} position={position} duration={duration} lyrics={lyrics} coverUrl={coverUrl} />;
    if (effectiveTheme === "spatial") return <SpatialLyricsTheme analysisRef={analysisRef} lyrics={lyrics} lyricIndex={lyricIndex} />;
    if (effectiveTheme === "ocean") return <OceanGridTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "wave") return <WaveTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "particles") return <ParticlesTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "spectrum") return <SpectrumRingTheme analysisRef={analysisRef} text={currentLyric} />;
    if (effectiveTheme === "tunnel") return <TunnelGridTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "earth") return <MatrixEarthTheme analysisRef={analysisRef} lyrics={lyrics} lyricIndex={lyricIndex} playing={playing} />;
    return <RainWindowTheme text={currentLyric} playing={playing} />;
  };

  return <><section className="visual-layer" key={activeExternalVisual ? "external" : `builtin-${visualViewportVersion}`}>{showTheme()}</section>{!macReducedMotion && !activeExternalVisual && effectiveTheme !== "spatial" && effectiveTheme !== "spectrum" && effectiveTheme !== "earth" && effectiveTheme !== "rain" && <LyricGather key={currentLyric} text={currentLyric} />}</>;
}

function LyricGather({ text }: { text: string }) {
  const characters = useMemo(() => [...text].map((character, index) => {
    if (character === " ") return { character, index, space: true, tx: 0, ty: 0, rotation: 0 };
    const angle = Math.random() * Math.PI * 2;
    const distance = 120 + Math.random() * 180;
    return { character, index, space: false, tx: Math.cos(angle) * distance, ty: Math.sin(angle) * distance, rotation: (Math.random() - 0.5) * 90 };
  }), [text]);
  if (!text) return null;
  return <div className="lyric-overlay lyric-gather" aria-live="polite">{characters.map((item) => item.space ? <span key={item.index}> </span> : <span key={item.index} className="lyric-char" style={{ "--tx": `${item.tx}px`, "--ty": `${item.ty}px`, "--rot": `${item.rotation}deg`, animationDelay: `${item.index * 0.03}s` } as React.CSSProperties}>{item.character}</span>)}</div>;
}
