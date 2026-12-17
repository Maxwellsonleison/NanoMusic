// Development-only harness: real native Repository, production manager/UI/renderer.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { themeManager as manager } from "../extensions/manager/themeManager";
import ThemeManagerPanel from "../extensions/manager/ThemeManagerPanel";
import { InstalledEffect, useInstalledLyrics } from "../extensions/host/InstalledThemeHost";
import { selectedSkin } from "../extensions/manager/playbackSelection";
import "../styles.css";
import "../extensionSettings.css";
function Harness() {
  const [, redraw] = useState(0),
    [open, setOpen] = useState(true);
  useEffect(() => manager.subscribe(() => redraw((v) => v + 1)), []);
  useEffect(() => {
    void manager.initialize();
  }, []);
  const skin = selectedSkin(manager);
  const lyrics = useInstalledLyrics(true, [{ time: 0, text: "Theme host lyric" }], 0, false);
  return (
    <main
      className="player-shell"
      data-theme-skin={skin ? "active" : undefined}
      style={{ color: skin?.accent }}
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
      <InstalledEffect reducedMotion={false} />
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
    __themeManagerTest: { manager },
  });
  createRoot(document.getElementById("root")!).render(<Harness />);
}
