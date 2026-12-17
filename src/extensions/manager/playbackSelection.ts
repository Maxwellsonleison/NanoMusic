import { resolveThemeValue } from "../package/validate.ts";
import type { ThemeLyricsV2 } from "../contracts/theme.generated.ts";
import type { ThemeSettings } from "../contracts/theme.ts";
import { playbackSessionKey } from "./pluginSnapshot.ts";
import type { PlayerControls } from "../../lib/playerControls.ts";
import type { InterfaceTheme } from "../contracts/plugin.ts";
import type { ThemeRef } from "./selection.ts";
import type { ThemeManager } from "./themeManager.ts";

type Host = Pick<ThemeManager, "selection" | "available" | "availableInterfaceTheme">;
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
  const controls = host.available(ref)?.package.coexistence?.skins.get(ref.id);
  if (controls) return { controls, accent: controls.accent };
}

export function selectedSkin(host: Host) {
  const { enabled, skin } = host.selection;
  return enabled.skin ? resolveSkin(host, skin) : undefined;
}

type PlaybackHost = Pick<ThemeManager, "selection" | "available" | "snapshot">;

function selectedSlot(host: PlaybackHost, slot: "effect" | "lyrics") {
  const selection = host.selection;
  const ref = selection[slot];
  if (!selection.enabled[slot] || ref?.kind !== slot) return;
  const active = host.available(ref);
  if (!active) return;
  const key = playbackSessionKey(host.snapshot, ref, active.version);
  if (!key) return;
  return {
    active, id: ref.id,
    instance: { key, packageId: ref.packageId, digest: active.version.digest },
  };
}

export function selectedEffect(host: PlaybackHost) {
  const selected = selectedSlot(host, "effect");
  if (!selected) return;
  const definition = selected.active.package.coexistence?.effects.get(selected.id);
  if (definition) return { ...selected.instance, definition };
}

export function lyricAppearance({ template, style }: ThemeLyricsV2, settings: ThemeSettings) {
  return Object.freeze({
    bottom: template === "bottom-v1",
    font: style.fontFamily ?? "system",
    size: resolveThemeValue<number>(style.fontSize ?? 36, settings),
    weight: style.fontWeight ?? 600,
    lineHeight: resolveThemeValue<number>(style.lineHeight ?? 1.4, settings),
    color: resolveThemeValue<string>(style.color ?? "#ffffff", settings),
    contextColor: resolveThemeValue<string>(style.contextColor ?? "#b9b9c9", settings),
    contextLines: style.contextLines ?? 1,
    transition: style.transition ?? "fade",
  });
}

export function selectedLyrics(host: PlaybackHost) {
  const selected = selectedSlot(host, "lyrics");
  if (!selected) return;
  const lyric = selected.active.package.coexistence?.lyrics.get(selected.id);
  if (lyric) return { ...selected.instance, definition: lyricAppearance(lyric, selected.active.settings) };
}
