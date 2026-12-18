import type { PlayerEffect } from "../../../src/lib/playerEffects.ts";
import type { PlayerControls } from "../../../src/lib/playerControls.ts";
import type { ThemeFile, ThemeSettings } from "../../../src/extensions/contracts/package.ts";
export type { InspectedThemePackage, SettingValue, ThemeSettings } from "../../../src/extensions/contracts/package.ts";
import sharedLimits from "../../../src/extensions/contracts/limits.json" with { type: "json" };
import playbackLimits from "../playback-limits.json" with { type: "json" };
import type { ThemeMigrationV1 } from "./contracts/theme.generated.ts";
import type { ThemeManifestV2, ThemeLyricsV2 } from "../format2/contracts/theme.generated.ts";

export const THEME_LIMITS = { ...sharedLimits, ...playbackLimits };
export const THEME_CAPABILITIES = [
  "assets.read-own",
  "settings.own",
  "media.current",
  "lyrics.current",
  "audio.analysis",
  "artwork.current",
] as const;
export type ThemeCapability = (typeof THEME_CAPABILITIES)[number];
export type SettingField = ThemeManifestV2["settings"]["fields"][number];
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
