import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { DeclarativeLyrics } from "../adapters/DeclarativeTheme";
import { PlayerEffectLayer } from "./PlayerEffectLayer";
import { selectedEffect } from "../manager/playbackSelection";
import type { ThemeHostSnapshot } from "../contracts/theme";
import { playbackSessionKey, themeManager as manager } from "../manager/themeManager";
import type { ThemeSession } from "../runtime/themeSession";
import type { VisualAdapterFrame } from "../contracts/visuals";
import type { ThemeRef } from "../manager/selection";
import { startVisualAnimation } from "./visualScheduling";

type PlaybackInstance = { instance: string; session?: ThemeSession };
type SlotProps = { reducedMotion: boolean; onReady?: (ready: boolean) => void };

function release(value: PlaybackInstance) {
  if (value.session) void value.session.dispose();
  else void manager.mutate("close", { instance: value.instance }).catch(() => undefined);
}

function usePlaybackSlot(
  key: string | null,
  open: (() => Promise<PlaybackInstance>) | undefined,
  onReady: SlotProps["onReady"],
) {
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const [active, setActive] = useState<{ key: string; value: PlaybackInstance; release: () => void }>();
  const [rotation, setRotation] = useState(0);
  const opened = active?.key === key ? active.value : undefined;
  useEffect(() => {
    let cancelled = false;
    let current: PlaybackInstance | undefined;
    const close = () => {
      if (current) release(current);
      current = undefined;
    };
    readyRef.current?.(false);
    setActive(undefined);
    if (!key || !open) return;
    void open()
      .then((value) => {
        current = value;
        if (cancelled) {
          close();
          return;
        }
        setActive({ key, value, release: close });
      })
      .catch(() => { if (!cancelled) readyRef.current?.(false); });
    const timer = setTimeout(() => setRotation((v) => v + 1), 9 * 60 * 1000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      readyRef.current?.(false);
      close();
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
  const failure = () => {
    if (!opened) return;
    readyRef.current?.(false);
    setActive(undefined);
    void manager.failure(opened.instance).catch(() => undefined);
    active?.release();
  };
  return { opened, readyRef, failure };
}

export function InstalledEffect({ reducedMotion, onReady }: SlotProps) {
  const effect = selectedEffect(manager);
  const { opened, readyRef, failure } = usePlaybackSlot(
    effect?.key ?? null,
    effect && (() => manager.run(async () => {
      const { instance } = await manager.beginLegacy(effect.packageId, effect.digest, false, "effect");
      return { instance };
    })),
    onReady,
  );
  if (!effect || !opened) return null;
  return (
    <PluginBoundary key={effect.key} onFailure={failure}>
      <PlayerEffectLayer definition={effect.definition} reducedMotion={reducedMotion}
        onReady={() => readyRef.current?.(true)} onFailure={failure} />
    </PluginBoundary>
  );
}

// Only the lyrics slot needs access to the player frame and a legacy JS session.
export function InstalledThemeHost({ reference, frame, reducedMotion, onReady }: SlotProps & {
  reference: ThemeRef;
  frame: VisualAdapterFrame;
}) {
  const available = reference.kind === "lyrics" ? manager.available(reference) : undefined;
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const [published, setPublished] = useState<{ instance: string; frame: ThemeHostSnapshot }>();
  const key = playbackSessionKey(manager.snapshot, reference, available?.version);
  const { opened, readyRef, failure } = usePlaybackSlot(
    key,
    available && (() => manager.open(available.entry.id, available.version.digest, "lyrics")),
    onReady,
  );
  // A replacement session must publish its own first frame before taking over.
  const snapshot = published && published.instance === opened?.instance ? published.frame : undefined;
  const session = opened?.session;
  useEffect(() => {
    if (!opened || !session) return;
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
        session.publish({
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
        setPublished({ instance: opened.instance, frame: session.readFrame() });
        readyRef.current?.(true);
      } catch {
        /* expiry is renewed by the host, never changes playback */
      }
    });
  }, [opened, session]);
  const lyric = available?.package.coexistence?.lyrics.get(reference.id);
  if (!session || !lyric) return null;
  return (
    <PluginBoundary key={key} onFailure={failure}>
      {snapshot && (
        <div
          className={`plugin-lyrics-region ${lyric.template === "bottom-v1" ? "is-bottom" : "is-centered"}`}
          data-plugin-lyrics
          aria-live="polite"
        >
          <DeclarativeLyrics
            useHostActiveIndex
            definition={{ ...lyric, formatVersion: 1 }}
            settings={session.settings}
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
