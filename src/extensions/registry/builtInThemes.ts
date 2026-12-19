// Pure metadata: no React, media imports, Tauri or renderer initialization.
export const BUILT_IN_THEMES = [
  { id: "spatial", labelKey: "theme.spatial", detail: "Three.js", lyricMode: "integrated", inputs: ["audio.analysis", "lyrics.current"] },
  { id: "ocean", labelKey: "theme.ocean", detail: "Canvas", lyricMode: "host", inputs: ["audio.analysis", "media.current"] },
  { id: "wave", labelKey: "theme.wave", detail: "Canvas", lyricMode: "host", inputs: ["audio.analysis", "media.current"] },
  { id: "particles", labelKey: "theme.particles", detail: "Canvas", lyricMode: "host", inputs: ["audio.analysis", "media.current"] },
  { id: "spectrum", labelKey: "theme.spectrum", detail: "Canvas", lyricMode: "integrated", inputs: ["audio.analysis", "lyrics.current"] },
  { id: "tunnel", labelKey: "theme.tunnel", detail: "Three.js", lyricMode: "host", inputs: ["audio.analysis", "media.current"] },
  { id: "earth", labelKey: "theme.earth", detail: "Three.js", lyricMode: "integrated", inputs: ["audio.analysis", "lyrics.current", "media.current"] },
  { id: "rain", labelKey: "theme.rain", detail: "Video", lyricMode: "integrated", inputs: ["lyrics.current", "media.current"] },
  { id: "prism", labelKey: "theme.prism", detail: "Canvas", lyricMode: "integrated", inputs: ["audio.analysis", "lyrics.current", "media.current", "artwork.current"] },
] as const;

export type BuiltInThemeDefinition = typeof BUILT_IN_THEMES[number];
export type BuiltInThemeId = BuiltInThemeDefinition["id"];

export function isBuiltInThemeId(value: unknown): value is BuiltInThemeId {
  return typeof value === "string" && BUILT_IN_THEMES.some(theme => theme.id === value);
}
