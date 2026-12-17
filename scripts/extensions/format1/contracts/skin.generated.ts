export type Color = string;
export type LocalId = string;

export interface ThemeSkinV1 {
  formatVersion: 1;
  tokens: {
    "surface.base"?: Color | SettingRef;
    "surface.raised"?: Color | SettingRef;
    "text.primary"?: Color | SettingRef;
    "text.secondary"?: Color | SettingRef;
    "accent.primary"?: Color | SettingRef;
    "border.subtle"?: Color | SettingRef;
    "radius.scale"?: number | SettingRef;
    "spacing.scale"?: "compact" | "normal" | "relaxed";
    "font.family"?: "system" | "sans" | "serif" | "mono";
    "font.scale"?: number | SettingRef;
  };
}
export interface SettingRef {
  setting: LocalId;
}
