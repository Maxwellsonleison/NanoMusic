import type { InterfaceTheme } from "../contracts/plugin.ts";
import type { CSSProperties } from "react";
import type { ThemeControlSkinV2 } from "../contracts/theme.generated.ts";
export type ControlSlot = keyof ThemeControlSkinV2["controls"];
export type InterfaceAppearance = "dark" | "light";

export function hexLuminance(hex: string | undefined): number | undefined {
  if (!hex) return undefined;
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return undefined;
  const value = match[1];
  const channel = (offset: number) => {
    const n = Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

export function interfaceThemeAppearance(theme: InterfaceTheme | undefined): InterfaceAppearance | undefined {
  if (!theme) return undefined;
  const lum = hexLuminance(theme.palette.base);
  if (lum === undefined) return "dark";
  return lum >= 0.5 ? "light" : "dark";
}

export function interfaceThemeAccent(skin: ThemeControlSkinV2 | undefined) {
  const controls = Object.values(skin?.controls ?? {});
  const accent = skin?.controls.play?.accent ?? skin?.controls.progress?.accent
    ?? controls.find(control => control.accent)?.accent;
  const fallback = controls.map(control => control.background ?? control.foreground ?? control.border ?? control.focus ?? control.track).find(Boolean);
  return (accent ?? fallback)?.slice(0, 7);
}
export function interfaceThemeStyle(accent: string | undefined, theme?: InterfaceTheme, background?: string): CSSProperties | undefined {
  if (!accent) return undefined;
  if (!theme) return { "--interface-theme-accent": accent } as CSSProperties;
  const shade = "color-mix(in srgb, var(--interface-base) 84%, transparent)";
  return {
    "--interface-theme-accent": accent,
    "--interface-base": theme.palette.base,
    "--interface-chrome": theme.palette.chrome,
    "--interface-panel": theme.palette.panel,
    "--interface-font": theme.font === "serif" ? "Georgia, serif" : undefined,
    "--interface-title-size": theme.textSize === "large" ? "1.18em" : undefined,
    "--interface-card-radius": theme.radius === "soft" ? "20px" : undefined,
    "--interface-card-spacing": theme.spacing === "roomy" ? "20px" : undefined,
    "--interface-background": background ? `linear-gradient(${shade}, ${shade}), url("${background}")` : undefined,
  } as CSSProperties;
}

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
