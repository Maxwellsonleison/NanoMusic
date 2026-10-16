// Vite-only test page. Not imported by the product or its build entry.
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import LegacyVisualBaseline from "../../tests/extensions/fixtures/LegacyVisualBaseline";
import VisualThemeHost from "../extensions/host/VisualThemeHost";
import { createVisualRegistry } from "../extensions/registry/visualRegistry";
import { resolveVisualSelection } from "../extensions/registry/visualSelection";
import { isBuiltInThemeId } from "../extensions/registry/builtInThemes";
import { setMacVisualPolicy, resolveMacVisualPolicy } from "../lib/macVisualPolicy";
import type { AnalysisFrame, LyricLine, ThemeId } from "../types";
import type { ExternalVisualResource } from "../lib/visualLibrary";
import "../styles.css";

let regressionRoot: ReturnType<typeof createRoot> | undefined;

type Config = {
  theme: ThemeId; text: string; lyrics: LyricLine[]; lyricIndex: number; playing: boolean;
  reduceMotion: boolean; macReducedMotion: boolean; isMac: boolean; viewportVersion: number;
  external?: ExternalVisualResource;
};
const query = new URLSearchParams(location.search);
const requestedTheme = query.get("theme");
const initial: Config = {
  theme: isBuiltInThemeId(requestedTheme) ? requestedTheme : "spatial",
  text: "音乐与画面", lyrics: [{ time: 0, text: "音乐与画面" }, { time: 3, text: "跟随旋律" }], lyricIndex: 0,
  playing: false, reduceMotion: false, macReducedMotion: false, isMac: false, viewportVersion: 0,
};

function Regression() {
  const [config, setConfig] = useState(initial);
  const analysisRef = useRef<AnalysisFrame>({
    source: "nanomusic-current-media", sourceActive: true,
    frequency: Uint8Array.from({ length: 1024 }, (_, i) => Math.round(90 * Math.exp(-i / 300))),
    timeDomain: Uint8Array.from({ length: 1024 }, (_, i) => Math.round(128 + 60 * Math.sin(i * .04))),
    energy: .4, bass: .5, mid: .3, treble: .2, beat: .1,
  });
  (window as unknown as { __visualRegression: unknown }).__visualRegression = {
    unmount() { regressionRoot?.unmount(); setMacVisualPolicy(undefined); },
    update(next: Partial<Config>) {
      const value = { ...config, ...next };
      setMacVisualPolicy(value.isMac ? resolveMacVisualPolicy({ visible: true, reduceMotion: value.macReducedMotion, lowPower: false, scaleFactor: 1 }, { mode: "quality", player: true, playing: value.playing, reduceMotion: value.reduceMotion, documentVisible: true }) : undefined);
      flushSync(() => setConfig(value));
    },
  };
  const frame = { analysisRef, lyrics: config.lyrics, lyricIndex: config.lyricIndex, text: config.text, track: { title: "回归曲目", artist: "NanoMusic" }, playing: config.playing, position: 1, duration: 20, sceneAudioIntensity: "balanced" as const, macVideoPlayback: config.isMac };
  const registry = createVisualRegistry(config.external ? [config.external] : []);
  const selection = resolveVisualSelection(registry, { theme: config.theme, externalId: config.external?.id, reduceMotion: config.reduceMotion, macReducedMotion: config.isMac && (config.macReducedMotion || config.reduceMotion), viewportVersion: config.viewportVersion });
  return <main className="player-shell" style={{ width: "100vw", height: "100vh" }}>
    {query.get("mode") === "legacy"
      ? <LegacyVisualBaseline frame={frame} theme={config.theme} activeExternalVisual={config.external} reduceMotion={config.reduceMotion} macReducedMotion={config.isMac && (config.macReducedMotion || config.reduceMotion)} visualViewportVersion={config.viewportVersion} />
      : <VisualThemeHost selection={selection} frame={frame} />}
  </main>;
}

if (import.meta.env.DEV) {
  regressionRoot = createRoot(document.getElementById("root")!);
  regressionRoot.render(<Regression />);
}
