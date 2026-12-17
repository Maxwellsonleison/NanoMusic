import type { CSSProperties } from "react";

const slots = ["play", "pause", "previous", "next", "progress", "volume"] as const;
export type ControlSlot = typeof slots[number];

type ControlColors = Readonly<{
  foreground?: string;
  background?: string;
  border?: string;
  accent?: string;
  track?: string;
  focus?: string;
  motion?: "none" | "fade" | "glow";
}>;

type Control = Readonly<{
  style: Readonly<CSSProperties & Record<string, string | number | undefined>>;
  motion: "none" | "fade" | "glow";
}>;

export type PlayerControls = Readonly<{
  accent?: string;
  controls: Readonly<Partial<Record<ControlSlot, Control>>>;
}>;

// Compile validated colors once. Only the host decides which properties can
// reach the existing buttons and sliders, including those in the mini player.
export function playerControls(input: Partial<Record<ControlSlot, ControlColors>>): PlayerControls {
  const controls: Partial<Record<ControlSlot, Control>> = {};
  let fallback: string | undefined;
  let accent: string | undefined;
  for (const [key, value] of Object.entries(input)) {
    const slot = slots.find(slot => slot === key);
    if (!slot || !value) continue;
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
    controls[slot] = { style, motion: value.motion ?? "none" };
    accent ??= value.accent;
    fallback ??= value.background ?? value.foreground ?? value.border ?? value.focus ?? value.track;
  }
  return { controls, accent: input.play?.accent ?? input.progress?.accent ?? accent ?? fallback };
}

export function controlAppearance(skin: PlayerControls | undefined, role: ControlSlot, reducedMotion: boolean) {
  const control = skin?.controls[role];
  if (!control) return {};
  return {
    style: control.style,
    "data-theme-control": role,
    "data-theme-motion": reducedMotion ? "none" : control.motion,
    "data-plugin-accent": control.style["--plugin-control-accent"] ? true : undefined,
    "data-plugin-track": control.style["--plugin-control-track"] ? true : undefined,
  };
}
