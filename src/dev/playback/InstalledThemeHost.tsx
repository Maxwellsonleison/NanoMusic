import { observePlayback } from "./observePlayback";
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
    const stop = observePlayback(
      manager,
      () => manager.playback.openPlayback(target.packageId, target.digest, slot),
      (instance, fail) => setActive({ key: target.key, instance, fail }),
    );
    return () => {
      readyRef.current?.(false);
      stop();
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
