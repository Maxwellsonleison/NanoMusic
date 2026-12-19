export { selectedSkin as usePlayerSkin } from "../manager/playbackSelection";

export const playbackHost = __NANOMUSIC_PLAYBACK_TOOLS__ ? await import("../../dev/playback/InstalledThemeHost") : undefined;
export const usePlaybackLyrics = playbackHost?.useInstalledLyrics ?? (() => null);
