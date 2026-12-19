// Full-App QA only. Both arms use the same rendering code and an empty repository.
import { useSyncExternalStore } from "react";
import { PlayerEffectLayer } from "../extensions/host/PlayerEffectLayer";
import { PlayerLyricsLayer } from "../extensions/host/PlayerLyricsLayer";
import { selectedSkin } from "../extensions/manager/playbackSelection";
import { playerControls } from "../lib/playerControls";
import { lyricWindow } from "../lib/playerLyrics";
import type { LyricLine } from "../types";
import { effect, lyric } from "./hostLayerDefinitions";

type Role = "skin" | "effect" | "lyrics";
let active = new Set<Role>();
const listeners = new Set<() => void>();
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}
export function selectHostLayers(roles: readonly Role[]) {
  active = new Set(roles);
  for (const notify of listeners) notify();
}
function useActive(role: Role) {
  return useSyncExternalStore(subscribe, () => active.has(role));
}

const controls = playerControls({
  play: { foreground: "#FFFFFF", background: "#5B36A8", motion: "glow" },
  pause: { foreground: "#FFFFFF", background: "#5B36A8", motion: "fade" },
  previous: { foreground: "#FFFFFF", motion: "fade" },
  next: { foreground: "#FFFFFF", motion: "fade" },
  progress: { accent: "#C5B0FF", track: "#544966" },
  volume: { accent: "#C5B0FF", foreground: "#FFFFFF" },
});
const skin = { controls, accent: controls.accent };
export const usePlayerSkin: typeof selectedSkin = host => {
  const enabled = useActive("skin");
  return selectedSkin(host) ?? (enabled ? skin : undefined);
};

function InstalledEffect({ reducedMotion }: { reducedMotion: boolean }) {
  if (!useActive("effect")) return null;
  return <PlayerEffectLayer definition={effect} reducedMotion={reducedMotion}
    onReady={() => {}} onFailure={() => selectHostLayers([...active].filter(role => role !== "effect"))} />;
}
export const playbackHost = { InstalledEffect };

export function usePlaybackLyrics(
  allowed: boolean, lines: readonly LyricLine[], index: number, reducedMotion: boolean,
) {
  if (!useActive("lyrics") || !allowed) return null;
  const visible = lyricWindow(lines, index, lyric.contextLines);
  return visible && <PlayerLyricsLayer definition={lyric} lines={visible} reducedMotion={reducedMotion} />;
}
