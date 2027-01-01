import type { InterfaceTheme } from "../extensions/contracts/plugin";
import type { SceneRenderScale } from "./scene/sceneResolution";
import type { MacVideoSummary } from "./macVideoCompatibility";
import type { Props } from "../BrowseViews";
import type { ExternalVisualKind } from "./visualLibrary";
import type { MacRenderMode, MacSystemVisualState, MacVisualPolicy } from "./macVisualPolicy";
export type MacSettingsSnapshot = Pick<Props, "visualMode" | "wallpaperEngineEnabled" | "reduceMotion" | "sceneAudioIntensity" | "metadataOnline" | "artistImageOnline" | "lastFmApiKey" | "fanartApiKey" | "hideDelay" | "sleepTimerMinutes" | "language" | "libraryFolders" | "libraryStatus" | "visualLibraries" | "externalVisuals" | "externalVisualKinds" | "visualLibraryStatus" | "externalDisclaimerAccepted"> & { themeAccent?: string; interfaceTheme?: InterfaceTheme; macVideoCompatibilityEnabled: boolean; macVideoCompatibilitySummary: MacVideoSummary; macRenderMode: MacRenderMode; macSceneRenderScale: SceneRenderScale; macVisualSystem: MacSystemVisualState; macVisualPolicy?: MacVisualPolicy };
export type MacPreferenceKey = "visualMode" | "wallpaperEngineEnabled" | "reduceMotion" | "sceneAudioIntensity" | "metadataOnline" | "artistImageOnline" | "lastFmApiKey" | "fanartApiKey" | "hideDelay" | "sleepTimerMinutes" | "language" | "externalDisclaimerAccepted" | "macRenderMode" | "macSceneRenderScale" | "macVideoCompatibilityEnabled";
export type MacSettingsCommand =
  | { action: "open-extension-page"; page: "themes" | "plugins" }
  | { action: "preference"; key: MacPreferenceKey; value: string | boolean | number | null }
  | { action: "import-paths"; paths: string[] }
  | { action: "sync-library" }
  | { action: "remove-library"; path: string }
  | { action: "reload-visuals" }
  | { action: "sync-visuals"; kinds: ExternalVisualKind[] }
  | { action: "remove-visuals"; path: string };
