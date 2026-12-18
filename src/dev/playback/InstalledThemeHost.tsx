import { Component, useEffect, useRef, useState, type ReactNode } from "react";
import { PlayerEffectLayer } from "../../extensions/host/PlayerEffectLayer";
import { PlayerLyricsLayer } from "../../extensions/host/PlayerLyricsLayer";
import { selectedEffect, selectedLyrics } from "../../extensions/manager/playbackSelection";
import { themeManager as manager } from "../../extensions/manager/themeManager";
import { lyricWindow } from "../../lib/playerLyrics";
import type { LyricLine } from "../../types";

type SlotProps = { reducedMotion: boolean; onReady?: (ready: boolean) => void };
type Target = { key: string; packageId: string; digest: string };

// The native instance only tracks revocation, recovery and runtime health.
// A late response can close its own instance but never replace a newer one.
function usePlaybackSlot(
  slot: "effect" | "lyrics",
  target: Target | undefined,
  onReady?: SlotProps["onReady"],
) {
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const [active, setActive] = useState<{ key: string; instance: string; fail: () => void }>();
  const key = target?.key;
  const opened = active?.key === key ? active : undefined;
  useEffect(() => {
    readyRef.current?.(false);
    setActive(undefined);
    if (!target) return;
    let cancelled = false;
    let current: string | undefined;
    let healthy: ReturnType<typeof setTimeout> | undefined;
    const release = (failed = false) => {
      clearTimeout(healthy);
      const instance = current;
      if (!instance) return;
      current = undefined;
      const close = () => manager.mutate("close", { instance });
      // A committed failure already consumes this token. Only retry cleanup
      // when the report itself failed (for example, a revision conflict).
      const result = failed ? manager.mutate("playbackFailed", { instance }).catch(close) : close();
      void result.catch(() => undefined);
    };
    void manager.run(async () => {
      if (cancelled) return;
      // Bound the time this opening can occupy the management queue. Keep
      // observing the request after timeout to release a late native instance.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const expired = new Promise<void>(resolve => {
        timeout = setTimeout(() => { cancelled = true; resolve(); }, 5000);
      });
      const opening = manager.playback.openPlayback(target.packageId, target.digest, slot)
        .then(({ instance, needsHealth }) => {
          current = instance;
          if (cancelled) return release();
          if (needsHealth) {
            healthy = setTimeout(() => {
              void manager.mutate("healthy", { instance }).catch(() => undefined);
            }, 30000);
          }
          setActive({ key: target.key, instance, fail: () => release(true) });
        });
      try {
        await Promise.race([opening, expired]);
      } finally {
        clearTimeout(timeout);
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      readyRef.current?.(false);
      release();
    };
  }, [slot, key]);
  const failure = () => {
    if (!opened) return;
    readyRef.current?.(false);
    setActive(undefined);
    opened.fail();
  };
  return { opened, readyRef, failure };
}

export function InstalledEffect({ reducedMotion, onReady }: SlotProps) {
  const effect = selectedEffect(manager);
  const { opened, readyRef, failure } = usePlaybackSlot("effect", effect, onReady);
  if (!effect || !opened) return null;
  return (
    <PluginBoundary key={opened.instance} onFailure={failure}>
      <PlayerEffectLayer definition={effect.definition} reducedMotion={reducedMotion}
        onReady={() => readyRef.current?.(true)} onFailure={failure} />
    </PluginBoundary>
  );
}

// Return the actual layer so the player can switch presenters in one render.
// Until the native slot and the current line are both ready the host keeps ownership.
export function useInstalledLyrics(
  allowed: boolean, lines: readonly LyricLine[], active: number, reducedMotion: boolean,
) {
  const lyrics = allowed ? selectedLyrics(manager) : undefined;
  const { opened, failure } = usePlaybackSlot("lyrics", lyrics);
  if (!lyrics || !opened) return null;
  const visible = lyricWindow(lines, active, lyrics.definition.contextLines);
  if (!visible) return null;
  return (
    <PluginBoundary key={opened.instance} onFailure={failure}>
      <PlayerLyricsLayer definition={lyrics.definition} lines={visible} reducedMotion={reducedMotion} />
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
