export type ActivateResult = true;
export type DeactivateReason = "complete";
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | {
      [k: string]: JsonValue;
    };
/**
 * @minItems 0
 * @maxItems 50
 */
export type LyricsSearchResult = LyricCandidate[];
export type AudioLocator =
  | null
  | boolean
  | number
  | string
  | AudioLocator[]
  | {
      [k: string]: AudioLocator;
    };
export type QualityId = string;
export type AudioFormat = "m4a" | "mp3" | "flac" | "ogg" | "opus";

export interface PluginSourceDtos {
  ActivateInput?: ActivateInput;
  ActivateResult?: ActivateResult;
  DeactivateReason?: DeactivateReason;
  LyricsSearchInput?: LyricsSearchInput;
  LyricsSearchResult?: LyricsSearchResult;
  LyricsFetchInput?: LyricsFetchInput;
  LyricsFetchResult?: LyricsFetchResult;
  DownloadResolveInput?: DownloadResolveInput;
  DownloadResolveResult?: DownloadResolveResult;
  DownloadPrepareInput?: DownloadPrepareInput;
  DownloadRefreshInput?: DownloadRefreshInput;
  DownloadStreamPlan?: DownloadStreamPlan;
}
export interface ActivateInput {
  protocol: 1;
  settings: SettingsSnapshot;
}
export interface SettingsSnapshot {
  [k: string]: boolean | number | string;
}
export interface LyricsSearchInput {
  sourceId: string;
  title: string;
  artist: string;
  album: string;
}
export interface LyricCandidate {
  title: string;
  artist?: string;
  album?: string;
  durationMs?: number | null;
  sourceData: JsonValue;
}
export interface LyricsFetchInput {
  sourceId: string;
  sourceDataVersion: number;
  sourceData: JsonValue;
}
export interface LyricsFetchResult {
  format: "lrc";
  content: string;
}
export interface DownloadResolveInput {
  sourceId: string;
  input: string;
  cursor: string | null;
}
export interface DownloadResolveResult {
  /**
   * @minItems 0
   * @maxItems 50
   */
  items: AudioCandidate[];
  nextCursor?: string | null;
}
export interface AudioCandidate {
  mediaId: string;
  title: string;
  artist?: string;
  sourceData: AudioLocator;
  /**
   * @minItems 1
   * @maxItems 8
   */
  qualities: AudioQuality[];
}
export interface AudioQuality {
  id: QualityId;
  label: string;
  format: AudioFormat;
}
export interface DownloadPrepareInput {
  sourceId: string;
  sourceDataVersion: number;
  sourceData: AudioLocator;
  mediaId: string;
  qualityId: QualityId;
  format: AudioFormat;
  reason: null;
}
export interface DownloadRefreshInput {
  sourceId: string;
  sourceDataVersion: number;
  sourceData: AudioLocator;
  mediaId: string;
  qualityId: QualityId;
  format: AudioFormat;
  reason: "URL_EXPIRED";
}
export interface DownloadStreamPlan {
  mediaId: string;
  qualityId: QualityId;
  format: AudioFormat;
  streamKey: string;
  url: string;
}
