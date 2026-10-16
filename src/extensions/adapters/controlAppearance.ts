import type { CSSProperties } from "react";
import type { ThemeControlSkinV2 } from "../contracts/theme.generated.ts";
export type ControlSlot = keyof ThemeControlSkinV2["controls"];
// Only existing host elements receive these properties. No layout/hit-test keys.
export function controlAppearance(
  skin: ThemeControlSkinV2 | undefined,
  role: ControlSlot,
  reducedMotion: boolean,
) {
  const value = skin?.controls[role];
  if (!value) return {};
  const style: CSSProperties & Record<string, string | number | undefined> = {};
  if (value.foreground) style.color = value.foreground;
  if (value.background) style.backgroundColor = value.background;
  if (value.border) style.borderColor = value.border;
  if (value.accent) {
    style["--plugin-control-accent"] = value.accent;
    style.accentColor = value.accent;
  }
  if (value.track) style["--plugin-control-track"] = value.track;
  if (value.focus) style["--plugin-control-focus"] = value.focus;
  return {
    style,
    "data-theme-control": role,
    "data-theme-motion": reducedMotion ? "none" : (value.motion ?? "none"),
    "data-plugin-accent": value.accent ? true : undefined,
    "data-plugin-track": value.track ? true : undefined,
  };
}
