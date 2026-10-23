import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { DeclarativeLyrics } from "../adapters/DeclarativeTheme";
import { AdditiveEffect } from "../adapters/AdditiveEffect";
import type { ThemeHostSnapshot } from "../contracts/theme";
import { themeManager as manager } from "../manager/themeManager";
import type { ThemeSession } from "../runtime/themeSession";
import type { VisualAdapterFrame } from "../contracts/visuals";
import { pluginInstanceKey, type ThemeRef } from "../manager/selection";
import { startVisualAnimation } from "./visualScheduling";
import { PluginSnapshotPublisher } from "../runtime/hostSnapshot";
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
  const key = pluginInstanceKey(reference, available, manager.snapshot.runtime?.packageGenerations);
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
    const publisher = new PluginSnapshotPublisher();
    let last = -Infinity;
    let publishedLyrics: ThemeHostSnapshot["lyrics"] | undefined;
    return startVisualAnimation((now) => {
      if (now - last < 1000 / 30) return;
      last = now;
      try {
        opened.session.publish(publisher.read(frameRef.current, now, {
          media: opened.session.has("media.current"),
          lyrics: opened.session.has("lyrics.current"),
          audio: opened.session.has("audio.analysis"),
        }));
        const value = opened.session.readFrame();
        // Host active-index lyrics do not render media/audio on every tick.
        if (publishedLyrics !== value.lyrics) {
          publishedLyrics = value.lyrics;
          setSnapshot(value);
          readyRef.current?.(true);
        }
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
    <PluginBoundary key={opened.instance} onFailure={failure}>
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
