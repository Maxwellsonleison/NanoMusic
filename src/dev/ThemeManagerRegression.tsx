// Development-only harness: real native Repository, production manager/UI/renderer.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { themeManager as manager } from "../extensions/manager/themeManager";
import ThemeManagerPanel from "../extensions/manager/ThemeManagerPanel";
import { InstalledEffect, useInstalledLyrics } from "../extensions/host/InstalledThemeHost";
import { themeSkinStyle } from "../extensions/adapters/DeclarativeTheme";
import * as preferences from "../lib/preferences";
import { coreVisual } from "../extensions/manager/selection";
import "../styles.css";
import "../extensionSettings.css";
function Harness() {
  const [, redraw] = useState(0),
    [open, setOpen] = useState(true),
    [ready, setReady] = useState(false);
  useEffect(() => manager.subscribe(() => redraw((v) => v + 1)), []);
  useEffect(() => {
    void manager.initialize();
  }, []);
  const s = manager.selection;
  const skin = manager.available(s.skin);
  const lyrics = useInstalledLyrics(true, [{ time: 0, text: "Theme host lyric" }], 0, false);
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
      <InstalledEffect reducedMotion={false} onReady={setReady} />
      {lyrics}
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
