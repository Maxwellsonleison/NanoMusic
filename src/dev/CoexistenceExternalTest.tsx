// Explicit Vite-only external adapter fixture. Native web/Scene calls are simulated;
// package validation, repository transactions and plugin sessions use real Rust.
import { useRef, useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { themeManager as manager } from "../extensions/manager/themeManager";
import { emptyPluginSelection } from "../extensions/manager/selection";
import ThemeManagerPanel from "../extensions/manager/ThemeManagerPanel";
import VisualThemeHost from "../extensions/host/VisualThemeHost";
import { InstalledThemeHost } from "../extensions/host/InstalledThemeHost";
import { controlAppearance } from "../extensions/adapters/controlAppearance";
import { createVisualRegistry } from "../extensions/registry/visualRegistry";
import { resolveVisualSelection } from "../extensions/registry/visualSelection";
import { visualSchedulerDiagnostics } from "../lib/macVisualPolicy";
import type { ExternalVisualResource } from "../lib/visualLibrary";
import type { AnalysisFrame } from "../types";
import "../styles.css";
import "../extensionSettings.css";
if (!import.meta.env.DEV) throw Error("External test entry disabled");
const testWindow = window as unknown as {
  __coexistenceTransport: (r: Record<string, unknown>) => Promise<unknown>;
  __coexistenceExternal: unknown;
};
(
  manager as unknown as { transport: typeof testWindow.__coexistenceTransport }
).transport = testWindow.__coexistenceTransport;
await manager.request("snapshot");
manager.ready = true;
function Fixture() {
  const [kind, setKind] = useState<"video" | "web" | "scene" | "host">("video"),
    [, revision] = useState(0);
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
  const [lyricReady, setLyricReady] = useState(false);
  const [panel, setPanel] = useState(false);
  const resource: ExternalVisualResource = {
    id: `fixture-${kind}`,
    kind: kind === "host" ? "video" : kind,
    libraryRoot: "/fixtures",
    projectDirectory: `/fixtures/${kind}`,
    entryPath: "/src/assets/rainwindow.mp4",
    title: `Fixture ${kind}`,
    supportsAudio: kind !== "video",
    webUrl: "/tests/extensions/fixtures/visual-web.html",
  };
  const frame = {
    analysisRef,
    lyrics: [
      { time: 0, text: "宿主歌词" },
      { time: 100, text: "宿主偏移后的当前行" },
    ],
    lyricIndex: 1,
    text: "宿主歌词",
    track: { title: "自有测试", artist: "NanoMusic" },
    playing: true,
    position: 1,
    duration: 180,
    sceneAudioIntensity: "balanced" as const,
    macVideoPlayback: false,
  };
  const selection = resolveVisualSelection(createVisualRegistry([resource]), {
    theme: "wave",
    externalId: kind === "host" ? undefined : resource.id,
    reduceMotion: false,
    macReducedMotion: false,
    viewportVersion: 0,
  });
  const desired = manager.selection,
    skin = desired.enabled.skin && manager.available(desired.skin),
    effect = desired.enabled.effect && manager.available(desired.effect),
    lyrics = desired.enabled.lyrics && manager.available(desired.lyrics);
  const allowed =
    !selection.staticLyrics && selection.visual.lyricMode !== "integrated";
  testWindow.__coexistenceExternal = {
    manager,
    emptyPluginSelection,
    visualSchedulerDiagnostics,
    kind,
    setPanel,
    setKind: (v: typeof kind) => flushSync(() => setKind(v)),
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
          standaloneLyrics: selection.standaloneLyrics && !lyricReady,
        }}
        frame={frame}
      />
      {effect && desired.effect && (
        <InstalledThemeHost
          reference={desired.effect}
          frame={frame}
          reducedMotion={false}
        />
      )}
      {lyrics && desired.lyrics && allowed && (
        <InstalledThemeHost
          reference={desired.lyrics}
          onReady={setLyricReady}
          frame={frame}
          reducedMotion={false}
        />
      )}
      <div style={{ position: "absolute", left: 40, bottom: 40, zIndex: 20 }}>
        <button
          id="fixture-control"
          {...controlAppearance(
            skin
              ? skin.package.coexistence?.skins.get(desired.skin!.id)
              : undefined,
            "play",
            false,
          )}
        >
          Host control
        </button>
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Fixture />);
