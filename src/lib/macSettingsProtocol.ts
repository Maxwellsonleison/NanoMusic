import type { MacVideoSummary } from "./macVideoCompatibility";
import type { Props } from "../BrowseViews";
import type { ExternalVisualKind } from "./visualLibrary";
import type { MacRenderMode, MacSystemVisualState, MacVisualPolicy } from "./macVisualPolicy";
export type MacSettingsSnapshot = Pick<Props, "visualMode" | "reduceMotion" | "sceneAudioIntensity" | "artistImageOnline" | "lastFmApiKey" | "fanartApiKey" | "hideDelay" | "sleepTimerMinutes" | "language" | "libraryFolders" | "libraryStatus" | "visualLibraries" | "externalVisuals" | "externalVisualKinds" | "visualLibraryStatus" | "externalDisclaimerAccepted"> & { macVideoCompatibilityEnabled: boolean; macVideoCompatibilitySummary: MacVideoSummary; macRenderMode: MacRenderMode; macVisualSystem: MacSystemVisualState; macVisualPolicy?: MacVisualPolicy };
export type MacPreferenceKey = "visualMode" | "reduceMotion" | "sceneAudioIntensity" | "artistImageOnline" | "lastFmApiKey" | "fanartApiKey" | "hideDelay" | "sleepTimerMinutes" | "language" | "externalDisclaimerAccepted" | "macRenderMode" | "macVideoCompatibilityEnabled";
export type MacSettingsCommand =
  | { action: "preference"; key: MacPreferenceKey; value: string | boolean | number | null }
  | { action: "import-paths"; paths: string[] }
  | { action: "sync-library" }
  | { action: "remove-library"; path: string }
  | { action: "reload-visuals" }
  | { action: "sync-visuals"; kinds: ExternalVisualKind[] }
  | { action: "remove-visuals"; path: string };
