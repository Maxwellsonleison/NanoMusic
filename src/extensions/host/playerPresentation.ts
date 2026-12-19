import type { ComponentType, ReactNode } from "react";
import type { LyricLine } from "../../types";
export { selectedSkin as usePlayerSkin } from "../manager/playbackSelection";

// Only the isolated host acceptance build replaces this presentation binding.
export const playbackHost: { InstalledEffect: ComponentType<{ reducedMotion: boolean }> } | undefined = undefined;
export const usePlaybackLyrics: (
  allowed: boolean, lines: readonly LyricLine[], active: number, reducedMotion: boolean,
) => ReactNode = () => null;
