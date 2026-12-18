import type { PlayerEffect } from "../../lib/playerEffects.ts";
import type { PlayerControls } from "../../lib/playerControls.ts";
import type { PluginManifest } from "./plugin.ts";
import limits from "./limits.json" with { type: "json" };
import type {
  ThemeMigrationV1,
  ThemeManifestV2,
  ThemeLyricsV2,
} from "./theme.generated.ts";
export { limits as THEME_LIMITS };
export const THEME_CAPABILITIES = [
  "assets.read-own",
  "settings.own",
  "media.current",
  "lyrics.current",
  "audio.analysis",
  "artwork.current",
] as const;
export type ThemeCapability = (typeof THEME_CAPABILITIES)[number];
export type SettingValue = boolean | number | string;
export type ThemeSettings = Readonly<Record<string, SettingValue>>;
export type SettingField = ThemeManifestV2["settings"]["fields"][number];
export type ThemeFile = Readonly<{
  path: string;
  size: number;
  mime: string;
  hash: string;
  text?: string;
  width?: number;
  height?: number;
  fps?: number;
}>;
export type InspectedThemePackage = Readonly<{
  digest: string;
  files: readonly ThemeFile[];
  plugin?: PluginManifest;
  archivedFormat?: 1 | 2;
}>;
export type PackageMetadata = Readonly<{
  digest: string;
  files: ReadonlyMap<string, ThemeFile>;
  migrations: readonly ThemeMigrationV1[];
  defaults: ThemeSettings;
  estimatedRenderBytes: number;
}>;

export type PlaybackPackage = PackageMetadata & Readonly<{
  manifest: ThemeManifestV2;
  skins: ReadonlyMap<string, PlayerControls>;
  effects: ReadonlyMap<string, PlayerEffect>;
  lyrics: ReadonlyMap<string, ThemeLyricsV2>;
}>;
