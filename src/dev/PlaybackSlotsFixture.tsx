// Fixture for delayed native acknowledgements and format 2 overlay lifetimes.
import { selectedSkin } from "../extensions/manager/playbackSelection";
import { useRef, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { themeManager as manager } from "../extensions/manager/themeManager";
import { emptyPluginSelection } from "../extensions/manager/selection";
import ThemeManagerPanel from "../extensions/manager/ThemeManagerPanel";
import VisualThemeHost from "../extensions/host/VisualThemeHost";
import { InstalledEffect, useInstalledLyrics } from "./playback/InstalledThemeHost";
import { controlAppearance } from "../lib/playerControls";
import { createVisualRegistry } from "../extensions/registry/visualRegistry";
import { resolveVisualSelection } from "../extensions/registry/visualSelection";
import { visualSchedulerDiagnostics } from "../lib/macVisualPolicy";
import type { AnalysisFrame } from "../types";
import "../styles.css";
import "../extensionSettings.css";
if (!import.meta.env.DEV) throw Error("Playback fixture disabled");
const testWindow = window as unknown as {
  __coexistenceTransport: (r: Record<string, unknown>) => Promise<unknown>;
  __coexistenceApp: unknown;
};
(
  manager as unknown as { transport: typeof testWindow.__coexistenceTransport }
).transport = testWindow.__coexistenceTransport;
await manager.request("snapshot");
manager.ready = true;
function Fixture() {
  const [, revision] = useState(0);
  useEffect(() => manager.subscribe(() => revision((v) => v + 1)), []);
  const analysisRef = useRef<AnalysisFrame>({
    source: "nanomusic-current-media",
    sourceActive: true,
    frequency: new Uint8Array(1024),
    timeDomain: new Uint8Array(1024).fill(128),
    energy: 0.2,
    bass: 0.2,
    mid: 0.2,
    treble: 0.2,
    beat: 0,
  });
  const [lyricIndex, setLyricIndex] = useState(1);
  const [effectReduced, setEffectReduced] = useState(false);
  const [panel, setPanel] = useState(false);
  const frame = {
    analysisRef,
    lyrics: [
      { time: 0, text: "宿主歌词" },
      { time: 100, text: "宿主偏移后的当前行" },
    ],
    lyricIndex,
    text: "宿主歌词",
    track: { title: "自有测试", artist: "NanoMusic" },
    playing: true,
    position: 1,
    duration: 180,
    sceneAudioIntensity: "balanced" as const,
    macVideoPlayback: false,
  };
  const selection = resolveVisualSelection(createVisualRegistry([]), {
    theme: "wave",
    reduceMotion: false,
    macReducedMotion: false,
    viewportVersion: 0,
  });
  const skin = selectedSkin(manager)?.controls;
  const allowed =
    !selection.staticLyrics && selection.visual.lyricMode !== "integrated";
  const lyrics = useInstalledLyrics(allowed, frame.lyrics, lyricIndex, effectReduced);
  testWindow.__coexistenceApp = {
    setLyricIndex: (index: number) => flushSync(() => setLyricIndex(index)),
    manager,
    emptyPluginSelection,
    visualSchedulerDiagnostics,
    setPanel,
    setEffectReduced: (value: boolean) => flushSync(() => setEffectReduced(value)),
  };
  return (
    <main className="player-shell" style={{ width: "100vw", height: "100vh" }}>
      {panel && (
        <ThemeManagerPanel
          language="zh-CN"
          onClose={() => setPanel(false)}
          lyricsBlocked={!allowed}
        />
      )}
      <VisualThemeHost
        selection={{
          ...selection,
          standaloneLyrics: selection.standaloneLyrics && !lyrics,
        }}
        frame={frame}
      />
      <InstalledEffect reducedMotion={effectReduced} />
      {lyrics}
      <div style={{ position: "absolute", left: 40, bottom: 40, zIndex: 20 }}>
        <button
          id="fixture-control"
          {...controlAppearance(skin, "play", false)}
        >
          Host control
        </button>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
