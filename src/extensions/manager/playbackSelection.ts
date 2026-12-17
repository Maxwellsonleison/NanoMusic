import type { PlayerEffect } from "../../lib/playerEffects.ts";
import type { PlayerLyrics } from "../../lib/playerLyrics.ts";
import type { PlayerControls } from "../../lib/playerControls.ts";
import type { InterfaceTheme } from "../contracts/plugin.ts";
import type { ThemeRef, PluginSelectionV2 } from "./selection.ts";

type Target<T> = Readonly<{ key: string; packageId: string; digest: string; definition: T }>;
export type PlaybackContribution =
  | { kind: "skin"; controls: PlayerControls }
  | { kind: "effect"; target: Target<PlayerEffect> }
  | { kind: "lyrics"; target: Target<PlayerLyrics> };

type PlaybackHost = {
  readonly selection: PluginSelectionV2;
  available(ref: ThemeRef): PlaybackContribution | undefined;
};
type Host = PlaybackHost & {
  availableInterfaceTheme(ref: ThemeRef): { theme: InterfaceTheme; digest: string } | undefined;
};
type Skin = Readonly<{
  accent?: string;
  controls?: PlayerControls;
  theme?: InterfaceTheme;
  digest?: string;
}>;

// The saved skin slot can refer to an interface theme or to player controls.
// Never expose the validated package, session, or asset handles to the player.
export function resolveSkin(host: Host, ref: ThemeRef | null): Skin | undefined {
  if (ref?.kind !== "skin") return;
  const ui = host.availableInterfaceTheme(ref);
  if (ui) return { ...ui, accent: ui.theme.palette.accent };
  const skin = host.available(ref);
  if (skin?.kind === "skin") return { controls: skin.controls, accent: skin.controls.accent };
}

export function selectedSkin(host: Host) {
  const { enabled, skin } = host.selection;
  return enabled.skin ? resolveSkin(host, skin) : undefined;
}

function selectedSlot(host: PlaybackHost, slot: "effect" | "lyrics") {
  const selection = host.selection;
  const ref = selection[slot];
  if (selection.enabled[slot] && ref?.kind === slot) return host.available(ref);
}

export function selectedEffect(host: PlaybackHost) {
  const selected = selectedSlot(host, "effect");
  if (selected?.kind === "effect") return selected.target;
}

export function selectedLyrics(host: PlaybackHost) {
  const selected = selectedSlot(host, "lyrics");
  if (selected?.kind === "lyrics") return selected.target;
}
