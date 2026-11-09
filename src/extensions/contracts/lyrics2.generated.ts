export type Color = string;
export type LocalId = string;

export interface ThemeLyricsV2 {
  formatVersion: 2;
  template: "centered-v1" | "bottom-v1";
  style: LyricStyle;
}
export interface LyricStyle {
  color?: Color | SettingRef;
  contextColor?: Color | SettingRef;
  fontSize?: number | SettingRef;
  fontFamily?: "system" | "sans" | "serif" | "mono";
  fontWeight?: 400 | 500 | 600 | 700;
  lineHeight?: number | SettingRef;
  contextLines?: number;
  transition?: "none" | "fade" | "slide";
}
export interface SettingRef {
  setting: LocalId;
}
