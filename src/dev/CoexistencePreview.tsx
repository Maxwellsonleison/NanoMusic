import { useEffect, useState } from "react";
import { AdditiveEffect } from "../extensions/adapters/AdditiveEffect";
import { DeclarativeLyrics } from "../extensions/adapters/DeclarativeTheme";
import { controlAppearance } from "../extensions/adapters/controlAppearance";
import type { ThemeSession } from "../extensions/runtime/themeSession";
import type { ThemeHostSnapshot } from "../extensions/contracts/theme";
import "../styles.css";
// Explicit developer preview. The checker/renderer is shared; this fixed preview
// backdrop is not evidence of the complete product's background compatibility.
export function CoexistencePreview({ session }: { session: ThemeSession }) {
  const pkg = session.package.coexistence!;
  const [skin, setSkin] = useState(
    pkg.manifest.contributions.skins?.[0]?.id ?? "",
  );
  const [effect, setEffect] = useState(
    pkg.manifest.contributions.effects?.[0]?.id ?? "",
  );
  const [lyric, setLyric] = useState(
    pkg.manifest.contributions.lyrics?.[0]?.id ?? "",
  );
  const [enabled, setEnabled] = useState({
    skin: true,
    effect: true,
    lyrics: true,
  });
  const [playing, setPlaying] = useState(true),
    [volume, setVolume] = useState(0.5);
  const [snapshot, setSnapshot] = useState<ThemeHostSnapshot>(() =>
    session.readFrame(),
  );
  useEffect(() => {
    let position = 0;
    const timer = setInterval(() => {
      if (playing) position += 0.1;
      session.publish({
        media: {
          revision: 0,
          trackToken: "preview",
          title: "Preview",
          artist: "NanoMusic",
          album: "",
          playing,
          positionSeconds: position,
          durationSeconds: 180,
          sampledAtMonotonicMs: performance.now(),
          artwork: null,
        },
        lyrics: {
          trackToken: "preview",
          revision: 0,
          lines: [{ startSeconds: 0, text: "Host synchronized lyrics" }],
          activeIndex: 0,
        },
        audio: {
          sequence: Math.floor(position * 10),
          sampledAtMonotonicMs: performance.now(),
          active: false,
          bands: Array(64).fill(0),
          energy: 0,
          bass: 0,
          mid: 0,
          treble: 0,
          beat: 0,
        },
      });
      setSnapshot(session.readFrame());
    }, 100);
    return () => clearInterval(timer);
  }, [session, playing]);
  useEffect(() => {
    const close = () => {
      void session.dispose();
    };
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, [session]);
  const controlSkin = enabled.skin ? pkg.skins.get(skin) : undefined;
  const definition = enabled.effect ? pkg.effects.get(effect) : undefined;
  const lyrics =
    enabled.lyrics && session.has("lyrics.current")
      ? pkg.lyrics.get(lyric)
      : undefined;
  return (
    <main style={{ height: "100vh", position: "relative", color: "white" }}>
      <div
        data-preview-original
        style={{
          position: "absolute",
          inset: 0,
          background: "linear-gradient(120deg,#112438,#28192f)",
        }}
      />
      {definition && (
        <AdditiveEffect
          definition={definition}
          reducedMotion={false}
          onReady={() => undefined}
          onFailure={() => setEnabled((v) => ({ ...v, effect: false }))}
        />
      )}
      {lyrics && (
        <div className="plugin-lyrics-region is-centered" data-plugin-lyrics>
          <DeclarativeLyrics
            useHostActiveIndex
            definition={{ ...lyrics, formatVersion: 1 }}
            settings={session.settings}
            snapshot={snapshot}
          />
        </div>
      )}
      <section style={{ position: "relative", zIndex: 4, padding: 24 }}>
        <h1>Format 2 coexistence preview</h1>
        {(["skin", "effect", "lyrics"] as const).map((kind) => (
          <label key={kind}>
            {kind}
            <input
              aria-label={`${kind} enabled`}
              type="checkbox"
              checked={enabled[kind]}
              onChange={(e) =>
                setEnabled((v) => ({ ...v, [kind]: e.target.checked }))
              }
            />
            <select
              aria-label={kind}
              value={{ skin, effect, lyrics: lyric }[kind]}
              onChange={(e) =>
                ({ skin: setSkin, effect: setEffect, lyrics: setLyric })[kind](
                  e.target.value,
                )
              }
            >
              <option value="">Host default / none</option>
              {(
                {
                  skin: pkg.manifest.contributions.skins,
                  effect: pkg.manifest.contributions.effects,
                  lyrics: pkg.manifest.contributions.lyrics,
                }[kind] ?? []
              ).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.id}
                </option>
              ))}
            </select>
          </label>
        ))}
        <p>
          Background selection and playback are host-owned. This preview uses a
          fixed backdrop.
        </p>
        <button
          {...controlAppearance(controlSkin, "previous", false)}
          aria-label="Previous"
        >
          Previous
        </button>
        <button
          {...controlAppearance(controlSkin, playing ? "pause" : "play", false)}
          aria-label={playing ? "Pause" : "Play"}
          onClick={() => setPlaying((v) => !v)}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button
          {...controlAppearance(controlSkin, "next", false)}
          aria-label="Next"
        >
          Next
        </button>
        <input
          {...controlAppearance(controlSkin, "progress", false)}
          aria-label="Progress"
          type="range"
          min="0"
          max="180"
          defaultValue="10"
        />
        <input
          {...controlAppearance(controlSkin, "volume", false)}
          aria-label="Volume"
          type="range"
          min="0"
          max="1"
          step=".01"
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
        />
      </section>
    </main>
  );
}
