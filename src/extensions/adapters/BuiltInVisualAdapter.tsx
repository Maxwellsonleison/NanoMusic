import type { ReactNode } from "react";
import SpatialLyricsTheme from "../../themes/SpatialLyricsTheme";
import OceanGridTheme from "../../themes/OceanGridTheme";
import WaveTheme from "../../themes/WaveTheme";
import ParticlesTheme from "../../themes/ParticlesTheme";
import SpectrumRingTheme from "../../themes/SpectrumRingTheme";
import TunnelGridTheme from "../../themes/TunnelGridTheme";
import MatrixEarthTheme from "../../themes/MatrixEarthTheme";
import RainWindowTheme from "../../themes/RainWindowTheme";
import PrismLyricsTheme from "../../themes/PrismLyricsTheme";
import type { VisualAdapterFrame } from "../contracts/visuals";
import type { BuiltInThemeId } from "../registry/builtInThemes";

// Trusted, compiled adapters only. No manifest can register a renderer here.
const renderers: Record<BuiltInThemeId, (frame: VisualAdapterFrame) => ReactNode> = {
  spatial: frame => <SpatialLyricsTheme analysisRef={frame.analysisRef} lyrics={frame.lyrics} lyricIndex={frame.lyricIndex} />,
  ocean: frame => <OceanGridTheme analysisRef={frame.analysisRef} playing={frame.playing} />,
  wave: frame => <WaveTheme analysisRef={frame.analysisRef} playing={frame.playing} />,
  particles: frame => <ParticlesTheme analysisRef={frame.analysisRef} />,
  spectrum: frame => <SpectrumRingTheme analysisRef={frame.analysisRef} text={frame.text} />,
  tunnel: frame => <TunnelGridTheme analysisRef={frame.analysisRef} playing={frame.playing} />,
  earth: frame => <MatrixEarthTheme analysisRef={frame.analysisRef} lyrics={frame.lyrics} lyricIndex={frame.lyricIndex} playing={frame.playing} />,
  rain: frame => <RainWindowTheme text={frame.text} />,
  prism: frame => <PrismLyricsTheme analysisRef={frame.analysisRef} lyrics={frame.lyrics} lyricIndex={frame.lyricIndex}
    trackId={frame.trackId} artist={frame.track.artist} duration={frame.duration} coverUrl={frame.coverUrl}
    title={frame.track.title} time={frame.lyricClock?.time ?? frame.position + (frame.lyricOffset ?? 0)}
    running={frame.lyricClock?.running ?? frame.playing} />,
};

export default function BuiltInVisualAdapter({ id, frame }: { id: BuiltInThemeId; frame: VisualAdapterFrame }) {
  return renderers[id](frame);
}
