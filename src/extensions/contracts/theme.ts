import limits from "./limits.json" with { type: "json" };
import type {
  ThemeManifestV1,
  ThemeVisualV1,
  ThemeSkinV1,
  ThemeLyricsV1,
  ThemeMigrationV1,
  ThemeManifestV2,
  ThemeControlSkinV2,
  ThemeEffectV2,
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
}>;
type ValidatedThemeBase = Readonly<{
  digest: string;
  files: ReadonlyMap<string, ThemeFile>;
  skins: ReadonlyMap<string, ThemeSkinV1>;
  visuals: ReadonlyMap<string, ThemeVisualV1>;
  lyrics: ReadonlyMap<string, ThemeLyricsV1>;
  migrations: readonly ThemeMigrationV1[];
  defaults: ThemeSettings;
  estimatedRenderBytes: number;
}>;
export type CoexistenceContributions = Readonly<{
  manifest: ThemeManifestV2;
  skins: ReadonlyMap<string, ThemeControlSkinV2>;
  effects: ReadonlyMap<string, ThemeEffectV2>;
  lyrics: ReadonlyMap<string, ThemeLyricsV2>;
}>;
export type ValidatedLegacyThemePackage = ValidatedThemeBase & Readonly<{
  formatVersion: 1;
  manifest: ThemeManifestV1;
  coexistence?: undefined;
}>;
export type ValidatedCoexistencePackage = ValidatedThemeBase & Readonly<{
  formatVersion: 2;
  manifest: ThemeManifestV2;
  coexistence: CoexistenceContributions;
}>;
export type ValidatedThemePackage = ValidatedLegacyThemePackage | ValidatedCoexistencePackage;
export type MediaSnapshotV1 = Readonly<{
  revision: number;
  trackToken: string | null;
  title: string;
  artist: string;
  album: string;
  playing: boolean;
  positionSeconds: number;
  durationSeconds: number | null;
  sampledAtMonotonicMs: number;
  artwork: string | null;
}>;
export type LyricsSnapshotV1 = Readonly<{
  trackToken: string | null;
  revision: number;
  lines: ReadonlyArray<Readonly<{ startSeconds: number; text: string }>>;
  activeIndex: number | null;
}>;
export type AudioAnalysisV1 = Readonly<{
  sequence: number;
  sampledAtMonotonicMs: number;
  active: boolean;
  bands: readonly number[];
  energy: number;
  bass: number;
  mid: number;
  treble: number;
  beat: number;
}>;
export type ThemeHostSnapshot = Readonly<{
  media: MediaSnapshotV1 | null;
  lyrics: LyricsSnapshotV1 | null;
  audio: AudioAnalysisV1;
}>;
