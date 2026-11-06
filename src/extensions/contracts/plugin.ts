import type {
  AudioSourceContribution, InterfaceThemeContribution, LyricsSourceContribution, PluginManifestV3,
} from "./plugin3.generated.ts";
import type {
  ActivateInput, ActivateResult, DeactivateReason, DownloadPrepareInput, DownloadRefreshInput, DownloadResolveInput,
  DownloadResolveResult, DownloadStreamPlan, LyricsFetchInput, LyricsFetchResult,
  LyricsSearchInput, LyricsSearchResult, SettingsSnapshot,
} from "./pluginApi2.generated.ts";

export type * from "./plugin3.generated.ts";
export type * from "./pluginApi2.generated.ts";

export type PluginManifest = Readonly<PluginManifestV3>;
export type InterfaceTheme = Readonly<InterfaceThemeContribution>;
export type LyricsSource = Readonly<LyricsSourceContribution>;
export type AudioSource = Readonly<AudioSourceContribution>;

export type PluginSettingsPreview = Readonly<{
  values: Readonly<SettingsSnapshot>;
  conflicts: readonly string[];
  removed: readonly string[];
}>;

export type SourceContext = Readonly<{
  settings: Readonly<SettingsSnapshot>;
  network?: Readonly<{
    get(url: string): Promise<string>;
    redirect?(url: string): Promise<string>;
  }>;
}>;
type Handler<Input, Result> = (input: Readonly<Input>, context: SourceContext) => Result | Promise<Result>;
type LyricsHandlers = {
  "lyrics.search": Handler<LyricsSearchInput, LyricsSearchResult>;
  "lyrics.fetch": Handler<LyricsFetchInput, LyricsFetchResult>;
};
type AudioHandlers = {
  "download.resolve": Handler<DownloadResolveInput, DownloadResolveResult>;
  "download.prepare": Handler<DownloadPrepareInput, DownloadStreamPlan>;
  "download.refresh": Handler<DownloadRefreshInput, DownloadStreamPlan>;
};

export type SourceHandlers = {
  activate(input: Readonly<ActivateInput>): ActivateResult | Promise<ActivateResult>;
  deactivate?(reason: DeactivateReason): unknown;
} & (
  | (LyricsHandlers & Partial<AudioHandlers>)
  | (AudioHandlers & Partial<LyricsHandlers>)
);
