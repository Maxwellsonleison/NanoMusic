import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { DeclarativeLyrics } from "../adapters/DeclarativeTheme";
import { AdditiveEffect } from "../adapters/AdditiveEffect";
import type { ThemeHostSnapshot } from "../contracts/theme";
import { themeManager as manager } from "../manager/themeManager";
import type { ThemeSession } from "../runtime/themeSession";
import type { VisualAdapterFrame } from "../contracts/visuals";
import type { ThemeRef } from "../manager/selection";
import { startVisualAnimation } from "./visualScheduling";
// The only conversion from private player state to the public, bounded DTOs.
export function InstalledThemeHost({
  reference,
  frame,
  reducedMotion,
  onReady,
}: {
  reference: ThemeRef;
  frame: VisualAdapterFrame;
  reducedMotion: boolean;
  onReady?: (ready: boolean) => void;
}) {
  const available = manager.available(reference),
    frameRef = useRef(frame);
  frameRef.current = frame;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const [opened, setOpened] = useState<{
    session: ThemeSession;
    instance: string;
  }>();
  const [rotation, setRotation] = useState(0);
  const [snapshot, setSnapshot] = useState<ThemeHostSnapshot>();
  const key = available
    ? JSON.stringify([
        manager.snapshot.state.generation,
        available.version.digest,
        available.version.settings,
        available.version.grants,

        reference.kind,
        reference.id,
      ])
    : "";
  useEffect(() => {
    let cancelled = false;
    let current: typeof opened;
    readyRef.current?.(false);
    setOpened(undefined);
    if (!available) return;
    void manager
      .open(available.entry.id, available.version.digest)
      .then((value) => {
        current = value;
        if (cancelled) {
          void value.session.dispose();
          return;
        }
        setOpened(value);
      })
      .catch(() => readyRef.current?.(false));
    const timer = setTimeout(() => setRotation((v) => v + 1), 9 * 60 * 1000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      readyRef.current?.(false);
      if (current) void current.session.dispose();
    };
  }, [key, rotation]);
  useEffect(() => {
    if (!opened) return;
    const healthy = setTimeout(() => {
      void manager
        .mutate("healthy", { instance: opened.instance })
        .catch(() => undefined);
    }, 30000);
    return () => clearTimeout(healthy);
  }, [opened]);
  useEffect(() => {
    if (!opened) return;
    if (reference.kind !== "lyrics") return;
    let sequence = 0;
    let last = -Infinity;
    const tokens = new Map<string, string>();
    return startVisualAnimation((now) => {
      if (now - last < 1000 / 30) return;
      last = now;
      const f = frameRef.current;
      const trackKey = JSON.stringify(f.track);
      if (!tokens.has(trackKey)) {
        tokens.clear();
        tokens.set(trackKey, crypto.randomUUID());
      }
      const trackToken = tokens.get(trackKey)!;
      const a = f.analysisRef.current;
      try {
        opened.session.publish({
          media: {
            revision: Math.floor(f.position * 4),
            trackToken,
            title: f.track.title,
            artist: f.track.artist,
            album: "",
            playing: f.playing,
            positionSeconds: f.position,
            durationSeconds: f.duration || null,
            sampledAtMonotonicMs: now,
            artwork: null,
          },
          lyrics: {
            trackToken,
            revision: 0,
            lines: f.lyrics.map((l) => ({
              startSeconds: l.time,
              text: l.text,
            })),
            activeIndex: f.lyricIndex,
          },
          audio: {
            sequence: ++sequence,
            sampledAtMonotonicMs: now,
            active: a.sourceActive,
            bands: Array.from(
              { length: 64 },
              (_, i) =>
                (a.frequency[Math.floor((i * a.frequency.length) / 64)] ?? 0) /
                255,
            ),
            energy: a.energy,
            bass: a.bass,
            mid: a.mid,
            treble: a.treble,
            beat: a.beat,
          },
        });
        setSnapshot(opened.session.readFrame());
        readyRef.current?.(true);
      } catch {
        /* expiry is renewed by the host, never changes playback */
      }
    });
  }, [opened]);
  if (
    !opened ||
    !available?.package.coexistence ||
    reference.kind === "skin" ||
    reference.kind === "visual"
  )
    return null;
  const failure = () => {
    readyRef.current?.(false);
    setOpened(undefined);
    void manager.failure(opened.instance).catch(() => undefined);
    void opened.session.dispose();
  };
  const effect =
    reference.kind === "effect"
      ? available.package.coexistence.effects.get(reference.id)
      : undefined;
  const lyric =
    reference.kind === "lyrics"
      ? available.package.coexistence.lyrics.get(reference.id)
      : undefined;
  return (
    <PluginBoundary key={key} onFailure={failure}>
      {effect && (
        <AdditiveEffect
          definition={effect}
          reducedMotion={reducedMotion}
          onReady={() => readyRef.current?.(true)}
          onFailure={failure}
        />
      )}
      {lyric && snapshot && (
        <div
          className={`plugin-lyrics-region ${lyric.template === "bottom-v1" ? "is-bottom" : "is-centered"}`}
          data-plugin-lyrics
          aria-live="polite"
        >
          <DeclarativeLyrics
            useHostActiveIndex
            definition={{ ...lyric, formatVersion: 1 }}
            settings={opened.session.settings}
            snapshot={snapshot}
            reducedMotion={reducedMotion}
          />
        </div>
      )}
    </PluginBoundary>
  );
}
class PluginBoundary extends Component<
  { children: ReactNode; onFailure: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onFailure();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}
