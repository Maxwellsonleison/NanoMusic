import type { InterfaceTheme } from "../contracts/plugin.ts";
import type { CSSProperties } from "react";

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
