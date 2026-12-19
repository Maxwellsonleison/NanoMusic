import type { RefObject } from "react";
import type { AnalysisFrame, LyricLine, SceneAudioIntensity } from "../../types";
import type { ExternalVisualResource } from "../../lib/visualLibrary";
import type { BuiltInThemeId, BuiltInThemeDefinition } from "../registry/builtInThemes.ts";

// P1 internal contracts. No third-party loader or executable SDK is exposed.
export type ContributionRef = Readonly<{
  packageId: string;
  kind: "visual";
  id: string;
}>;

export type LegacyVisualId = BuiltInThemeId | `external:${string}`;
export type LegacyVisualMode = LegacyVisualId | "auto";
export type VisualPreview = Readonly<{ poster: string; video?: string }>;

type VisualDescriptorBase = Readonly<{
  id: string;
  ref: ContributionRef;
  legacyId: LegacyVisualId;
  detail: string;
  lyricMode: "host" | "integrated";
  preview?: VisualPreview;
  thumbnailClass: string;
  // Describes current adapter inputs, not a grant of third-party permissions.
  inputs: readonly ("audio.analysis" | "lyrics.current" | "media.current" | "artwork.current")[];
}>;

export type BuiltInVisualDescriptor = VisualDescriptorBase & Readonly<{
  source: "builtin";
  builtinId: BuiltInThemeId;
  labelKey: BuiltInThemeDefinition["labelKey"];
}>;
export type ExternalVisualDescriptor = VisualDescriptorBase & Readonly<{
  source: "external";
  resource: ExternalVisualResource;
}>;
export type VisualDescriptor = BuiltInVisualDescriptor | ExternalVisualDescriptor;

export type VisualChoice = Readonly<{
  id: string;
  label: string;
  detail: string;
  thumbnailClass: string;
  preview?: VisualPreview;
}>;

// Private adapter frame: existing component props remain unchanged during P1.
// This is deliberately not the serializable public API planned for P2.
export type VisualAdapterFrame = Readonly<{
  analysisRef: RefObject<AnalysisFrame>;
  lyrics: LyricLine[];
  lyricIndex: number;
  lyricOffset?: number;
  lyricClock?: { time: number; running: boolean };
  text: string;
  track: { title: string; artist: string; album?: string };
  trackId?: string;
  playing: boolean;
  position: number;
  duration: number;
  sceneAudioIntensity: SceneAudioIntensity;
  coverUrl?: string;
  macVideoPlayback: boolean;
  independentWallpaperPlayback?: boolean;
  onPointerActivity?: () => void;
}>;
