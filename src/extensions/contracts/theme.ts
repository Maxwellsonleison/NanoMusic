import type { PlayerEffect } from "../../lib/playerEffects.ts";
import type { PlayerControls } from "../../lib/playerControls.ts";
import type { PluginManifest } from "./plugin.ts";
import limits from "./limits.json" with { type: "json" };
import type {
  ThemeManifestV1,
  ThemeVisualV1,
  ThemeSkinV1,
  ThemeLyricsV1,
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
export type SettingField = ThemeManifestV1["settings"]["fields"][number];
export type VisualLayer = ThemeVisualV1["layers"][number];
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
}>;
type PackageMetadata = Readonly<{
  digest: string;
  files: ReadonlyMap<string, ThemeFile>;
  migrations: readonly ThemeMigrationV1[];
  defaults: ThemeSettings;
  estimatedRenderBytes: number;
}>;

export type PlaybackPackage = PackageMetadata & Readonly<{
  manifest: ThemeManifestV2;
  coexistence: Readonly<{
    manifest: ThemeManifestV2;
    skins: ReadonlyMap<string, PlayerControls>;
    effects: ReadonlyMap<string, PlayerEffect>;
    lyrics: ReadonlyMap<string, ThemeLyricsV2>;
  }>;
}>;

export type InspectedLegacyTheme = PackageMetadata & Readonly<{
  manifest: ThemeManifestV1;
  coexistence?: undefined;
  skins: ReadonlyMap<string, ThemeSkinV1>;
  visuals: ReadonlyMap<string, ThemeVisualV1>;
  lyrics: ReadonlyMap<string, ThemeLyricsV1>;
}>;

export type ValidatedThemePackage = PlaybackPackage | InspectedLegacyTheme;
