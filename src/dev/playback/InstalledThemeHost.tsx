// Historical fixtures only. Authorization is resolved from the latest repository
// snapshot. Rendering a layer never creates native state or writes to storage.
import { Component, type ReactNode } from "react";
import { PlayerEffectLayer } from "../../extensions/host/PlayerEffectLayer";
import { PlayerLyricsLayer } from "../../extensions/host/PlayerLyricsLayer";
import { selectedEffect, selectedLyrics } from "../../extensions/manager/playbackSelection";
import { themeManager as manager } from "../../extensions/manager/themeManager";
import { lyricWindow } from "../../lib/playerLyrics";
import type { LyricLine } from "../../types";

export function InstalledEffect({ reducedMotion }: { reducedMotion: boolean }) {
  const effect = selectedEffect(manager);
  return effect && <PluginBoundary key={effect.key}>
    {fail => <PlayerEffectLayer definition={effect.definition} reducedMotion={reducedMotion}
      onReady={() => {}} onFailure={fail} />}
  </PluginBoundary>;
}

export function useInstalledLyrics(
  allowed: boolean, lines: readonly LyricLine[], active: number, reducedMotion: boolean,
) {
  const lyrics = allowed ? selectedLyrics(manager) : undefined;
  if (!lyrics) return null;
  const visible = lyricWindow(lines, active, lyrics.definition.contextLines);
  if (!visible) return null;
  return <PlayerLyricsLayer key={lyrics.key} definition={lyrics.definition} lines={visible} reducedMotion={reducedMotion} />;
}

class PluginBoundary extends Component<
  { children: (fail: () => void) => ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  fail = () => this.setState({ failed: true });
  render() {
    return this.state.failed ? null : this.props.children(this.fail);
  }
}
