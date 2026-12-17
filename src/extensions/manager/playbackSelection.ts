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

// Effects use a native instance for revocation, health and fault isolation.
// The renderer only receives the prevalidated display parameters.
export function selectedEffect(host: Pick<ThemeManager, "selection" | "available" | "snapshot">) {
  const { enabled, effect } = host.selection;
  if (!enabled.effect || effect?.kind !== "effect") return;
  const active = host.available(effect);
  const definition = active?.package.coexistence?.effects.get(effect.id);
  if (!active || !definition) return;
  const key = playbackSessionKey(host.snapshot, effect, active.version);
  if (!key) return;
  return { key, packageId: active.entry.id, digest: active.version.digest, definition };
}
