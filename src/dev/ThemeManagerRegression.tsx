// Development-only harness: real native Repository, production manager/UI/renderer.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { themeManager as manager } from "../extensions/manager/themeManager";
import ThemeManagerPanel from "../extensions/manager/ThemeManagerPanel";
import { InstalledThemeHost } from "../extensions/host/InstalledThemeHost";
import { themeSkinStyle } from "../extensions/adapters/DeclarativeTheme";
import * as preferences from "../lib/preferences";
import { coreVisual } from "../extensions/manager/selection";
import "../styles.css";
import "../extensionSettings.css";
function Harness() {
  const [, redraw] = useState(0),
    [open, setOpen] = useState(true),
    [ready, setReady] = useState(false);
  const analysisRef = useRef({
    source: "nanomusic-current-media" as const,
    sourceActive: true,
    frequency: new Uint8Array(1024).fill(128),
    timeDomain: new Uint8Array(1024).fill(128),
    energy: 0.5,
    bass: 0.5,
    mid: 0.5,
    treble: 0.5,
    beat: 0.5,
  });
  useEffect(() => manager.subscribe(() => redraw((v) => v + 1)), []);
  useEffect(() => {
    void manager.initialize();
  }, []);
  const s = manager.selection,
    visual = s && manager.available(s.effect),
    skin = s && manager.available(s.skin),
    lyrics = s && manager.available(s.lyrics);
  const frame = {
    analysisRef,
    lyrics: [{ time: 0, text: "Theme host lyric" }],
    lyricIndex: 0,
    text: "Theme host lyric",
    track: { title: "Test song", artist: "Test artist" },
    playing: true,
    position: 1,
    duration: 30,
    sceneAudioIntensity: "balanced" as const,
    macVideoPlayback: false,
  };
  return (
    <main
      className="player-shell"
      data-theme-skin={skin ? "active" : undefined}
      style={
        skin && s?.skin
          ? themeSkinStyle(
              skin.package.skins.get(s.skin.id),
              skin.version.settings,
            )
          : undefined
      }
    >
      <div
        data-core-visible={true}
        style={{
          position: "absolute",
          inset: 0,
          background: "#17223d",
          pointerEvents: "none",
        }}
      >
        Core visual
      </div>
      {visual && s && (
        <InstalledThemeHost
          reference={s.effect!}
          frame={frame}
          reducedMotion={false}
          onReady={setReady}
        />
      )}{" "}
      {lyrics && s?.lyrics && (
        <InstalledThemeHost
          reference={s.lyrics}
          frame={frame}
          reducedMotion={false}
        />
      )}{" "}
      {skin && s?.skin && (
        <InstalledThemeHost
          reference={s.skin}
          frame={frame}
          reducedMotion={false}
        />
      )}
      <button
        style={{ position: "relative", zIndex: 39 }}
        onClick={() => setOpen(true)}
      >
        Manage
      </button>
      {open && (
        <ThemeManagerPanel language="zh-CN" onClose={() => setOpen(false)} />
      )}
    </main>
  );
}
if (import.meta.env.DEV) {
  Object.assign(window, {
    __themeManagerTest: { manager, preferences, coreVisual },
  });
  createRoot(document.getElementById("root")!).render(<Harness />);
}
