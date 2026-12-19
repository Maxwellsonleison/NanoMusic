import type { PlayerControls } from "../../lib/playerControls.ts";
import type { InterfaceTheme } from "../contracts/plugin.ts";
import type { ThemeRef, PluginSelectionV2 } from "./selection.ts";

type Host = {
  readonly selection: PluginSelectionV2;
  availableInterfaceTheme(ref: ThemeRef): { theme: InterfaceTheme; digest: string } | undefined;
};
type Skin = Readonly<{
  accent?: string;
  controls?: PlayerControls;
  theme?: InterfaceTheme;
  digest?: string;
}>;

export function resolveSkin(host: Host, ref: ThemeRef | null): Skin | undefined {
  if (ref?.kind !== "skin") return;
  const ui = host.availableInterfaceTheme(ref);
  if (ui) return { ...ui, accent: ui.theme.palette.accent };
}

export function selectedSkin(host: Host) {
  const { enabled, skin } = host.selection;
  return enabled.skin ? resolveSkin(host, skin) : undefined;
}
