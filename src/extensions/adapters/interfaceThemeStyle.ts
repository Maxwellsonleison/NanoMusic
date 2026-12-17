import type { InterfaceTheme } from "../contracts/plugin.ts";
import type { CSSProperties } from "react";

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
