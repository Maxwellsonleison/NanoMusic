import { useInterfaceImage } from "./extensions/manager/useInterfaceImage";
import EffectPicker from "./EffectPicker";
import { runtimePlatform } from "./lib/platform";
import { playerPresentation } from "./lib/playerPresentation";
import BrowseOverlay from "./BrowseOverlay";
import { useAndroidPlayerLayout } from "./lib/useAndroidPlayerLayout";
import { platformMediaAccess } from "./lib/platformMedia";
import { platformPlaybackAdapter, type NativePlaybackState } from "./lib/platformPlayback";
import { applyNativeAnalysis, clearNativeAnalysis } from "./lib/nativeAnalysis";
import { useMobileVisualBudget } from "./lib/useMobileVisualBudget";
import { normalizeSceneRenderScale, type SceneRenderScale } from "./lib/scene/sceneResolution";
import { themeManager } from "./extensions/manager/themeManager";
import ThemeSettingsPage from "./ThemeSettingsPage";
import ThemeManagerPanel from "./extensions/manager/ThemeManagerPanel";
import { hasEnabledDownloadPlugin } from "./extensions/builtin/internalPlugins";
import { SCENE_DIAGNOSTICS_ENABLED } from "./lib/scene/sceneDiagnostics";
import SceneProjectSettings from "./themes/SceneProjectSettings";
import { controlAppearance, interfaceThemeAccent, interfaceThemeAppearance, interfaceThemeStyle } from "./extensions/adapters/controlAppearance";
import { InstalledThemeHost } from "./extensions/host/InstalledThemeHost";
import { openMacExternalFiles, takeMacExternalOpens, relocateMacExternalFile, MAC_AUDIO_EXTENSIONS, type MacExternalOpenResult } from "./lib/macExternalFiles";
import { useMacVideoCompatibility } from "./lib/useMacVideoCompatibility";
import type { MacSettingsCommand, MacSettingsSnapshot } from "./lib/macSettingsProtocol";
import { useMacVisualPerformance } from "./lib/useMacVisualPerformance";
import { startVisualAnimation, type MacRenderMode } from "./lib/macVisualPolicy";
import { macAudioDuration } from "./lib/macAudioDuration";
import { normalizeMacLyrics } from "./lib/macLyrics";
import { MacPerformanceSettings, MacSceneRenderSettings, MacVideoCompatibilitySettings } from "./MacSystemSettings";
import { open as openNativeDialog } from "@tauri-apps/plugin-dialog";
import { importMacMediaPaths, syncMacMediaLibrary } from "./lib/macosLibrary";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, emitTo, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { AnnualPlayback, type AnnualPlayer, type PlaybackSnapshot } from "./lib/annualPlayback";
import BrowseViews from "./BrowseViews";
import MacBrowseViews from "./MacBrowseViews";
import AppUpdateBanner from "./AppUpdateBanner";
import { checkAppUpdate, readAutoCheckUpdates, readDismissedUpdateVersion, readLastUpdateCheckAt, STARTUP_CHECK_INTERVAL_MS, type UpdateCheckResult } from "./lib/appUpdater";
import NowPlayingIcon from "./NowPlayingIcon";
import PlayerIcon from "./PlayerIcon";
import { scheduleAnnualArchives } from "./lib/annualArchive";
import { drainListeningWrites, finishDesktopPlayback } from "./lib/desktopLibrary";
import { ListeningTracker } from "./lib/listeningTracker";
import { platformOwnsListeningHistory, startPlatformListeningSync } from "./lib/platformListening";
import { syncSystemMediaSession } from "./lib/systemMediaSession";
import VisualThemeHost from "./extensions/host/VisualThemeHost";
import { createVisualRegistry, findVisual, visualChoices as createVisualChoices } from "./extensions/registry/visualRegistry";
import { resolveVisualSelection, restoreLegacyVisualPreferences } from "./extensions/registry/visualSelection";
import type { LegacyVisualMode } from "./extensions/contracts/visuals";
import { builtInEffectPreviews } from "./lib/builtInEffectPreviews";
import LyricMatchDialog from "./LyricMatchDialog";
import type { AppPage, LocalTrack, PlaylistCover, SmartCollectionCover } from "./BrowseViews";
import { getDemoLyrics, lyricIndexAt, parseLrc } from "./lib/lyrics";
import { readPreference, writePreference } from "./lib/preferences";
import { chooseDesktopAudio, isTauriRuntime } from "./lib/nativeDialog";
import { getLocale, useTranslation, type SupportedLanguage } from "./i18n";
import { chooseAndScanDesktopDirectory, choosePlaylistCover, createDesktopPlaylist, deleteDesktopPlaylist, desktopMediaUrl, enrichDesktopArtistImage, enrichDesktopTrackMetadata, getDailyRecommendations, getDesktopPlaylistTracks, isDesktopTrackAccessible, listDesktopLibrary, listDesktopLibraryFolders, listDesktopPlaylists, loadDesktopTrackLyrics, persistDesktopFavorite, recordDesktopPlayback, recordDesktopListeningSegment, removeDesktopLibraryFolder, removeUnavailableDesktopTrack, replaceDesktopPlaylistTracks, revealDesktopTrack, setDesktopTrackCover, syncDesktopLibrary, updateDesktopPlaylist } from "./lib/desktopLibrary";
import type { DesktopLibraryFolder, DesktopLibraryTrack, DesktopPlaylist } from "./lib/desktopLibrary";
import { ALL_EXTERNAL_VISUAL_KINDS, chooseAndScanVisualDirectory, listExternalVisualResources, listVisualLibraries, normalizeExternalVisualKinds, removeVisualLibrary, syncVisualLibraries, visualFileUrl } from "./lib/visualLibrary";
import type { ExternalVisualKind, ExternalVisualResource, VisualLibraryFolder } from "./lib/visualLibrary";
import type { AnalysisFrame, LyricLine, SceneAudioIntensity, ThemeId } from "./types";

const createFrame = (): AnalysisFrame => ({
  source: "none",
  sourceActive: false,
  frequency: new Uint8Array(1024),
  timeDomain: new Uint8Array(1024),
  energy: 0,
  bass: 0,
  mid: 0,
  treble: 0,
  beat: 0,
});

type LoopMode = "order" | "all" | "single" | "shuffle";
type VisualMode = LegacyVisualMode;
type DesktopPlatform = {
  platform: string;
  version: string;
  major: number;
  minor: number;
  build: number;
  revision: number;
  isWindows: boolean;
  traySupported: boolean;
};

const interactiveWindowTargets = "button, a, input, select, textarea, label, summary, [role='button'], [role='slider'], [contenteditable='true'], [data-no-window-drag]";

function detectDesktopPlatform(): DesktopPlatform | undefined {
  if (!isTauriRuntime()) return undefined;
  const platform = runtimePlatform();
  const isWindows = platform === "windows";
  const isMac = platform === "macos";
  return {
    platform: platform === "other" ? "desktop" : platform,
    version: isWindows ? "Windows" : isMac ? "macOS" : platform,
    major: 0,
    minor: 0,
    build: 0,
    revision: 0,
    isWindows,
    traySupported: isWindows,
  };
}

function readableTime(value: number) {
  if (!Number.isFinite(value)) return "00:00";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}

function fileNameToMeta(name: string, unknownArtist: string) {
  const plain = name.replace(/\.[^.]+$/, "");
  const parts = plain.split(/\s+-\s+/);
  return parts.length > 1
    ? { artist: parts[0], title: parts.slice(1).join(" - ") }
    : { artist: unknownArtist, title: plain };
}

function operationError(error: unknown, fallback: string) {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  return detail && detail !== "undefined" ? `${fallback}：${detail}` : fallback;
}

function stableArtistTieBreak(artist: string, dayKey: number) {
  let value = dayKey | 0;
  for (const character of artist) value = Math.imul(value ^ character.charCodeAt(0), 16777619);
  return value >>> 0;
}

function recommendedArtists(library: LocalTrack[], unknownArtist: string) {
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const dayKey = Math.floor(Date.now() / 86_400_000);
  const buckets = new Map<string, { trackCount: number; favorites: number; playCount: number; recentPlays: number; latest: number }>();
  for (const track of library) {
    const artist = track.artist.trim();
    if (!artist || artist === unknownArtist) continue;
    const bucket = buckets.get(artist) ?? { trackCount: 0, favorites: 0, playCount: 0, recentPlays: 0, latest: 0 };
    bucket.trackCount += 1;
    bucket.favorites += track.favorite ? 1 : 0;
    bucket.playCount += track.playCount ?? 0;
    const playedAt = track.lastPlayedMs ?? 0;
    if (playedAt >= weekAgo) bucket.recentPlays += Math.max(1, track.playCount ?? 0);
    bucket.latest = Math.max(bucket.latest, playedAt);
    buckets.set(artist, bucket);
  }
  return [...buckets.entries()].sort(([leftArtist, left], [rightArtist, right]) => {
    const leftScore = left.recentPlays * 12 + left.favorites * 8 + left.playCount * 2 + left.trackCount;
    const rightScore = right.recentPlays * 12 + right.favorites * 8 + right.playCount * 2 + right.trackCount;
    return rightScore - leftScore || right.latest - left.latest || right.trackCount - left.trackCount || stableArtistTieBreak(leftArtist, dayKey) - stableArtistTieBreak(rightArtist, dayKey);
  }).slice(0, 6).map(([artist]) => artist);
}

export default function App() {
  const presentation = useMemo(() => playerPresentation(), []);
  const platformMedia = useMemo(platformMediaAccess, []);
  const platformPlayback = useMemo(platformPlaybackAdapter, []);
  const [nativePlaybackState, setNativePlaybackState] = useState<NativePlaybackState>();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const macAudioDurationRef = useRef(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const listeningTrackerRef = useRef<ListeningTracker | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const demoStartedRef = useRef(performance.now());
  const analysisRef = useRef<AnalysisFrame>(createFrame());
  const audioInputRef = useRef<HTMLInputElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const cursorHideTimerRef = useRef<number | null>(null);
  const overlayHoverRef = useRef(false);
  const controlsRef = useRef<HTMLElement | null>(null);
  const effectsOpenRef = useRef(false);
  const playerPopoverRef = useRef<HTMLDivElement | null>(null);
  const playerPopoverOpenRef = useRef(false);
  const moveTrackRef = useRef<(direction: -1 | 1, naturalEnd?: boolean) => void>(() => undefined);
  const togglePlayRef = useRef<() => void>(() => undefined);
  const lyricRequestRef = useRef(0);
  const annualPlayer = useRef<AnnualPlayer>(null);
  const annualPlayback = useMemo(() => new AnnualPlayback(() => annualPlayer.current!, platformPlayback ? 36 : 16), [platformPlayback]);
  const playbackRequestRef = useRef(0);
  const metadataEnrichmentTimerRef = useRef<number | null>(null);
  const pageTransitionTimerRef = useRef<number | null>(null);
  const visualRefreshTimerRef = useRef<number | null>(null);
  const queueListRef = useRef<HTMLDivElement | null>(null);
  const activeQueueItemRef = useRef<HTMLButtonElement | null>(null);
  const activeMediaTrackRef = useRef<LocalTrack | undefined>(undefined);
  const activeMediaElementRef = useRef<HTMLMediaElement | undefined>(undefined);
  const handledUnavailableTrackIdsRef = useRef(new Set<string>());
  const mediaErrorHandlerRef = useRef<(media: HTMLMediaElement) => void>(() => undefined);
  const macDropHandlerRef = useRef<(paths: string[]) => Promise<void>>(async () => undefined);
  const externalOpenHandlerRef = useRef<(paths: string[]) => Promise<void>>(async () => undefined);
  const externalOpenChainRef = useRef<Promise<void>>(Promise.resolve());
  const [desktopLibraryReady, setDesktopLibraryReady] = useState(false);
  const macImportChainRef = useRef<Promise<void>>(Promise.resolve());
  const [macDropActive, setMacDropActive] = useState(false);
  const [macImporting, setMacImporting] = useState(false);
  const [macImportFeedback, setMacImportFeedback] = useState("");
  useEffect(() => {
    if (!macImportFeedback) return;
    const timer = window.setTimeout(() => setMacImportFeedback(""), 10000);
    return () => window.clearTimeout(timer);
  }, [macImportFeedback]);
  const macSettingsHandlerRef = useRef<(command: MacSettingsCommand) => Promise<void>>(async () => undefined);
  const macSettingsSnapshotRef = useRef<MacSettingsSnapshot | undefined>(undefined);
  const systemMediaHandlerRef = useRef<(action: string, position: number) => void>(() => undefined);
  const menuActionsRef = useRef<(action: string) => void>(() => undefined);

  const [, setThemeRevision] = useState(0);
  const [installedEffectReady, setInstalledEffectReady] = useState<string | null>(null);
  const [installedLyricsReady, setInstalledLyricsReady] = useState<string | null>(null);
  useEffect(() => themeManager.subscribe(() => setThemeRevision(v => v + 1)), []);
  useEffect(() => { void themeManager.initialize(); }, []);
  const themeSnapshot = themeManager.snapshot;
  const desiredTheme = themeManager.selection;
  const installedEffect = desiredTheme.enabled.effect && themeManager.available(desiredTheme.effect);
  const installedSkin = desiredTheme.enabled.skin && themeManager.available(desiredTheme.skin);
  const installedLyrics = desiredTheme.enabled.lyrics && themeManager.available(desiredTheme.lyrics);
  const [theme, setTheme] = useState<ThemeId>("spatial");
  const [visualMode, setVisualMode] = useState<VisualMode>("spatial");
  const [wallpaperEngineEnabled, setWallpaperEngineEnabled] = useState(false);
  const [language, setLanguage] = useState<SupportedLanguage>("zh-CN");
  const [preferencesReady, setPreferencesReady] = useState(false);

  const { t } = useTranslation(language);

  const [lyrics, setLyrics] = useState<LyricLine[]>(getDemoLyrics(language));
  const [lyricState, setLyricState] = useState<"ready" | "loading" | "missing">("ready");
  const [showMissingLyricNotice, setShowMissingLyricNotice] = useState(false);
  const [lyricMatchOpen, setLyricMatchOpen] = useState(false);
  const [lyricOffset, setLyricOffset] = useState(0);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const macPlaybackPathRef = useRef<string | undefined>(undefined);
  const [playing, setPlaying] = useState(false);
  const [hasAudio, setHasAudio] = useState(false);
  const [track, setTrack] = useState({ title: t("player.demoTitle"), artist: t("player.demoArtist") });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [notice, setNotice] = useState(t("player.noAudioNotice"));
  const [operationFailure, setOperationFailure] = useState<string>();
  useEffect(() => {
    if (!platformPlayback) return;
    const snapshot = () => ({ ...platformPlayback.diagnostics(), source: analysisRef.current.source,
      sourceActive: analysisRef.current.sourceActive, energy: analysisRef.current.energy,
      presentationMs: analysisRef.current.presentationMs });
    const diagnostics = window as unknown as Record<string, unknown>;
    diagnostics.__nanomusicNativePlaybackStats = snapshot;
    const unsubscribe = platformPlayback.subscribe(state => {
      applyNativeAnalysis(analysisRef.current, state);
      setNativePlaybackState(state);
    }, error => { clearNativeAnalysis(analysisRef.current); setOperationFailure(String(error)); });
    return () => {
      unsubscribe();
      if (diagnostics.__nanomusicNativePlaybackStats === snapshot) delete diagnostics.__nanomusicNativePlaybackStats;
    };
  }, [platformPlayback]);
  const [page, setPage] = useState<AppPage>("home");
  const androidLandscape = useAndroidPlayerLayout(presentation.android, page === "player", lyricMatchOpen);
  const [macSearchRequest, setMacSearchRequest] = useState(0);
  const [desktopPlatform, setDesktopPlatform] = useState<DesktopPlatform | undefined>(detectDesktopPlatform);
  const [fullscreenActive, setFullscreenActive] = useState(false);
  const [cursorHidden, setCursorHidden] = useState(false);
  const [playerTransition, setPlayerTransition] = useState<"idle" | "minimizing" | "restoring">("idle");
  const [visualViewportVersion, setVisualViewportVersion] = useState(0);
  const [library, setLibrary] = useState<LocalTrack[]>([]);
  const [libraryFolders, setLibraryFolders] = useState<DesktopLibraryFolder[]>([]);
  const [playlists, setPlaylists] = useState<DesktopPlaylist[]>([]);
  const [activePlaylist, setActivePlaylist] = useState<DesktopPlaylist>();
  const [activePlaylistTrackIds, setActivePlaylistTrackIds] = useState<string[]>([]);
  const [activeSmartCollection, setActiveSmartCollection] = useState<{ title: string; description: string; kind: "favorites" | "daily" | "recent" | "artist"; artist?: string; trackIds?: string[] }>();
  const [smartCollectionCovers, setSmartCollectionCovers] = useState<SmartCollectionCover>({});
  const [playlistCovers, setPlaylistCovers] = useState<PlaylistCover>({});
  const [homeHeroCoverIds, setHomeHeroCoverIds] = useState<string[]>([]);
  const [artistAvatarUrls, setArtistAvatarUrls] = useState<Record<string, string>>({});
  const [artistImageOnline, setArtistImageOnline] = useState(true);
  const [lastFmApiKey, setLastFmApiKey] = useState("");
  const [fanartApiKey, setFanartApiKey] = useState("");
  const [libraryStatus, setLibraryStatus] = useState("");
  const [visualLibraries, setVisualLibraries] = useState<VisualLibraryFolder[]>([]);
  const [indexedExternalVisuals, setExternalVisuals] = useState<ExternalVisualResource[]>([]);
  const [externalVisualKinds, setExternalVisualKinds] = useState<ExternalVisualKind[]>([...ALL_EXTERNAL_VISUAL_KINDS]);
  const [visualResourcesReady, setVisualResourcesReady] = useState(false);
  const [visualLibraryStatus, setVisualLibraryStatus] = useState("");
  useEffect(() => {
    const progress = (event: Event) => {
      const data = (event as CustomEvent<{ bytes: number; files: number }>).detail;
      setVisualLibraryStatus(t("settings.resourceImportProgress", { mb: Math.round(data.bytes / 1024 / 1024), count: data.files }));
    };
    window.addEventListener("nanomusic:resource-import-progress", progress);
    return () => window.removeEventListener("nanomusic:resource-import-progress", progress);
  }, [t]);
  const [externalDisclaimerAccepted, setExternalDisclaimerAccepted] = useState(false);
  const [activeExternalVisualId, setActiveExternalVisualId] = useState<string>();
  const [activeTrackId, setActiveTrackId] = useState<string>();
  const [reduceMotion, setReduceMotion] = useState(false);
  const mobileAnalysisActive = useMobileVisualBudget(Boolean(platformPlayback), page === "player" || playerTransition === "minimizing", playing, reduceMotion);
  useEffect(() => {
    platformPlayback?.setAnalysisEnabled(mobileAnalysisActive);
    if (platformPlayback && !mobileAnalysisActive) clearNativeAnalysis(analysisRef.current);
  }, [platformPlayback, mobileAnalysisActive]);
  const [sceneAudioIntensity, setSceneAudioIntensity] = useState<SceneAudioIntensity>("balanced");
  const [hideDelay, setHideDelay] = useState<number | null>(3000);
  const [queue, setQueue] = useState<string[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  useEffect(() => {
    if (androidLandscape) setQueueOpen(false);
  }, [androidLandscape]);
  const [queueCanLocate, setQueueCanLocate] = useState(false);
  const [effectsOpen, setEffectsOpen] = useState(false);
  effectsOpenRef.current = effectsOpen;
  const [moreOpen, setMoreOpen] = useState(false);
  const [playerPopover, setPlayerPopover] = useState<"volume" | "offset" | null>(null);
  playerPopoverOpenRef.current = playerPopover !== null;
  const [loopMode, setLoopMode] = useState<LoopMode>("all");
  const listeningMode = useRef(loopMode);
  listeningMode.current = loopMode;
  const [volume, setVolume] = useState(0.72);
  const [muted, setMuted] = useState(false);
  const [macRenderMode, setMacRenderMode] = useState<MacRenderMode>("auto");
  const [macRenderPreferenceReady, setMacRenderPreferenceReady] = useState(false);
  const [macSceneRenderScale, setMacSceneRenderScale] = useState<SceneRenderScale>(0);
  const [macSceneResolutionPreferenceReady, setMacSceneResolutionPreferenceReady] = useState(false);
  const [macVideoCompatibilityEnabled, setMacVideoCompatibilityEnabled] = useState(false);
  const [macVideoPreferenceReady, setMacVideoPreferenceReady] = useState(false);
  const isMac = desktopPlatform?.platform === "macos";
  macAudioDurationRef.current = isMac;
  const macPerformance = useMacVisualPerformance(isMac, page === "player" || playerTransition === "minimizing", playing, reduceMotion, macRenderMode, macSceneRenderScale);
  useEffect(() => {
    if (!isMac) return;
    let disposed = false;
    void readPreference<MacRenderMode>("macRenderMode").then(saved => {
      if (!disposed && (saved === "auto" || saved === "quality" || saved === "energy")) setMacRenderMode(saved);
    }).catch(() => undefined).finally(() => { if (!disposed) setMacRenderPreferenceReady(true); });
    return () => { disposed = true; };
  }, [isMac]);
  useEffect(() => {
    if (isMac && macRenderPreferenceReady) void writePreference("macRenderMode", macRenderMode);
  }, [isMac, macRenderPreferenceReady, macRenderMode]);

  useEffect(() => {
    if (!isMac) return;
    let disposed = false;
    void Promise.all([readPreference<unknown>("macSceneRenderScale"), readPreference<boolean>("macSceneHighResolution")]).then(([saved, legacy]) => {
      if (!disposed) setMacSceneRenderScale(normalizeSceneRenderScale(saved, legacy === true));
    }).catch(() => undefined).finally(() => { if (!disposed) setMacSceneResolutionPreferenceReady(true); });
    return () => { disposed = true; };
  }, [isMac]);
  useEffect(() => {
    if (isMac && macSceneResolutionPreferenceReady) void writePreference("macSceneRenderScale", macSceneRenderScale);
  }, [isMac, macSceneResolutionPreferenceReady, macSceneRenderScale]);

  useEffect(() => {
    if (!isMac) return;
    let disposed = false;
    void readPreference<boolean>("macVideoCompatibilityEnabled").then(saved => {
      if (!disposed) setMacVideoCompatibilityEnabled(saved === true);
    }).catch(() => undefined).finally(() => { if (!disposed) setMacVideoPreferenceReady(true); });
    return () => { disposed = true; };
  }, [isMac]);
  useEffect(() => {
    if (isMac && macVideoPreferenceReady) void writePreference("macVideoCompatibilityEnabled", macVideoCompatibilityEnabled);
  }, [isMac, macVideoPreferenceReady, macVideoCompatibilityEnabled]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void invoke<DesktopPlatform>("desktop_platform").then(setDesktopPlatform).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (desktopPlatform?.platform !== "macos" || !preferencesReady) return;
    void emit("nanomusic://menu-language", language).catch(() => undefined);
  }, [desktopPlatform, language, preferencesReady]);

  const tracksById = useMemo(() => new Map(library.map((item) => [item.id, item])), [library]);
  const activePlaylistTracks = useMemo(() => activePlaylistTrackIds.flatMap((id) => {
    const track = tracksById.get(id);
    return track ? [track] : [];
  }), [activePlaylistTrackIds, tracksById]);
  const activeSmartCollectionTracks = useMemo(() => {
    if (!activeSmartCollection) return [];
    if (activeSmartCollection.kind === "favorites") return library.filter((track) => track.favorite);
    if (activeSmartCollection.kind === "recent") {
      const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      return library.filter((track) => (track.lastPlayedMs ?? 0) >= weekAgo).sort((left, right) => (right.lastPlayedMs ?? 0) - (left.lastPlayedMs ?? 0) || (right.playCount ?? 0) - (left.playCount ?? 0));
    }
    if (activeSmartCollection.kind === "artist") return library.filter((track) => track.artist === activeSmartCollection.artist);
    return (activeSmartCollection.trackIds ?? []).flatMap((id) => {
      const track = tracksById.get(id);
      return track ? [track] : [];
    });
  }, [activeSmartCollection, library, tracksById]);
  const activeSmartCollectionCoverUrl = activeSmartCollection
    ? activeSmartCollection.kind === "artist"
      ? (artistAvatarUrls[activeSmartCollection.artist ?? activeSmartCollection.title]
        ?? activeSmartCollectionTracks.find((track) => track.coverUrl)?.coverUrl)
      : (smartCollectionCovers[activeSmartCollection.kind]
        ?? activeSmartCollectionTracks.find((track) => track.coverUrl)?.coverUrl)
    : undefined;
  const activeSmartCollectionView = activeSmartCollection
    ? { ...activeSmartCollection, tracks: activeSmartCollectionTracks, coverUrl: activeSmartCollectionCoverUrl }
    : undefined;
  const [sleepTimerMinutes, setSleepTimerMinutes] = useState(0);

  const filteredExternalVisuals = useMemo(() => {
    const allowed = new Set(externalVisualKinds);
    return indexedExternalVisuals.filter((resource) => allowed.has(resource.kind));
  }, [externalVisualKinds, indexedExternalVisuals]);
  const macVideoCompatibility = useMacVideoCompatibility(filteredExternalVisuals, isMac, wallpaperEngineEnabled && macVideoCompatibilityEnabled, macVideoPreferenceReady);
  const externalVisuals = wallpaperEngineEnabled ? macVideoCompatibility.visuals : [];
  const visualRegistry = useMemo(() => createVisualRegistry(externalVisuals, {
    previews: builtInEffectPreviews, fileUrl: visualFileUrl,
  }), [externalVisuals]);
  const visualChoices = createVisualChoices(visualRegistry, t);
  const artistRecommendations = useMemo(() => recommendedArtists(library, t("track.unknownArtist")), [library, t]);
  const effectiveTheme: ThemeId = !wallpaperEngineEnabled && visualMode.startsWith("external:") ? "spatial" : theme;
  const activeVisualChoiceId = findVisual(visualRegistry, wallpaperEngineEnabled && activeExternalVisualId ? `external:${activeExternalVisualId}` : effectiveTheme)?.id ?? findVisual(visualRegistry, "spatial")!.id;

  const activeIsVideo = library.find((item) => item.id === activeTrackId)?.mediaKind === "video";
  const activeMediaElement = () => activeIsVideo ? videoRef.current : audioRef.current;

  const ensureAudioGraph = useCallback(() => {
    if (platformPlayback) return;
    const audio = audioRef.current;
    if (!audio) return;
    if (!audioContextRef.current) {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.82;
      const source = context.createMediaElementSource(audio);
      source.connect(analyser);
      analyser.connect(context.destination);
      audioContextRef.current = context;
      analyserRef.current = analyser;
      sourceRef.current = source;
      analysisRef.current = {
        source: "nanomusic-current-media",
        sourceActive: false,
        frequency: new Uint8Array(analyser.frequencyBinCount),
        timeDomain: new Uint8Array(analyser.frequencyBinCount),
        energy: 0,
        bass: 0,
        mid: 0,
        treble: 0,
        beat: 0,
      };
    }
    void audioContextRef.current.resume();
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (playing && hideDelay) {
      hideTimerRef.current = window.setTimeout(() => {
        if (!overlayHoverRef.current && !effectsOpenRef.current && !playerPopoverOpenRef.current && !controlsRef.current?.querySelector(":focus-visible")) setControlsVisible(false);
      }, hideDelay);
    }
  }, [hideDelay, playing]);

  useEffect(() => {
    setPlayerPopover(null);
  }, [page, activeTrackId, activeIsVideo]);

  useEffect(() => {
    if (page !== "player" || activeIsVideo) setEffectsOpen(false);
  }, [page, activeIsVideo]);

  useEffect(() => {
    if (!playerPopover) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !playerPopoverRef.current?.contains(event.target)) {
        setPlayerPopover(null);
        revealControls();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      playerPopoverRef.current?.querySelector<HTMLButtonElement>("[aria-expanded]")?.focus({ preventScroll: true });
      setPlayerPopover(null);
      revealControls();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape, true);
    };
  }, [playerPopover, revealControls]);

  const restartFullscreenCursorTimer = useCallback(() => {
    setCursorHidden(false);
    if (cursorHideTimerRef.current) window.clearTimeout(cursorHideTimerRef.current);
    if (!fullscreenActive || page !== "player") return;
    cursorHideTimerRef.current = window.setTimeout(() => {
      setCursorHidden(true);
      cursorHideTimerRef.current = null;
    }, 3000);
  }, [fullscreenActive, page]);

  useEffect(() => {
    if (desktopPlatform?.platform === "macos") {
      const appWindow = getCurrentWindow();
      let disposed = false;
      let stopListening: (() => void) | undefined;
      const syncNativeFullscreen = () => {
        void appWindow.isFullscreen().then((fullscreen) => {
          if (!disposed) setFullscreenActive(fullscreen && page === "player");
        }).catch(() => undefined);
      };
      syncNativeFullscreen();
      void appWindow.onResized(syncNativeFullscreen).then((unlisten) => {
        if (disposed) unlisten();
        else stopListening = unlisten;
      }).catch(() => undefined);
      return () => { disposed = true; stopListening?.(); };
    }
    const syncFullscreenState = () => setFullscreenActive(Boolean(document.fullscreenElement) && page === "player");
    syncFullscreenState();
    document.addEventListener("fullscreenchange", syncFullscreenState);
    return () => document.removeEventListener("fullscreenchange", syncFullscreenState);
  }, [desktopPlatform, page]);

  useEffect(() => {
    restartFullscreenCursorTimer();
    return () => {
      if (cursorHideTimerRef.current) window.clearTimeout(cursorHideTimerRef.current);
    };
  }, [restartFullscreenCursorTimer]);

  const revealPointerActivity = useCallback(() => {
    revealControls();
    restartFullscreenCursorTimer();
  }, [restartFullscreenCursorTimer, revealControls]);

  useEffect(() => {
    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "metadata";
    audio.volume = volume;
    audioRef.current = audio;
    const onPlay = () => { setPlaying(true); setNotice(t("player.playingNotice")); };
    const onPause = () => setPlaying(false);
    const onMetadata = () => {
      setDuration(macAudioDurationRef.current ? macAudioDuration(audio.duration, activeMediaTrackRef.current) : audio.duration || 0);
    };
    const onEnded = () => moveTrackRef.current(1, true);
    const onError = () => mediaErrorHandlerRef.current(audio);
    const onSeeking = () => setPosition(audio.currentTime);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("loadedmetadata", onMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    audio.addEventListener("seeking", onSeeking);
    audio.addEventListener("seeked", onSeeking);
    return () => {
      if (metadataEnrichmentTimerRef.current) window.clearTimeout(metadataEnrichmentTimerRef.current);
      audio.pause();
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("loadedmetadata", onMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.removeEventListener("seeking", onSeeking);
      audio.removeEventListener("seeked", onSeeking);
      audioContextRef.current?.close();
      videoRef.current?.pause();
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    return scheduleAnnualArchives(platformOwnsListeningHistory(), () => {
      listeningTrackerRef.current?.flush();
      return drainListeningWrites();
    });
  }, []);

  useEffect(() => {
    if (platformOwnsListeningHistory()) return;
    const tracker = new ListeningTracker(
      (path, startMs, endMs, sessionId) => { if (isTauriRuntime()) void recordDesktopListeningSegment(path, startMs, endMs, sessionId); },
      (path, session) => {
        if (isTauriRuntime()) void recordDesktopPlayback(path, session).then(() => window.dispatchEvent(new Event("nanomusic:listening-updated"))).catch(() => undefined);
        const playedAt = Date.now();
        setLibrary(items => items.map(item => item.nativePath === path ? { ...item, playCount: (item.playCount ?? 0) + 1, lastPlayedMs: playedAt } : item));
      },
      Date.now,
      (id, end, reason) => { if (isTauriRuntime()) void finishDesktopPlayback(id, end, reason); },
    );
    listeningTrackerRef.current = tracker;
    const cleanups: Array<() => void> = [];
    for (const media of [audioRef.current, videoRef.current]) {
      if (!media) continue;
      const resume = () => {
        if (activeMediaElementRef.current === media && !media.paused && !media.seeking && media.readyState >= 3) tracker.resume(listeningMode.current, media.duration);
      };
      const stop = () => { if (activeMediaElementRef.current === media) tracker.stop(); };
      for (const event of ["playing", "seeked"]) media.addEventListener(event, resume);
      for (const event of ["pause", "ended", "waiting", "seeking", "error", "emptied"]) media.addEventListener(event, stop);
      cleanups.push(() => {
        for (const event of ["playing", "seeked"]) media.removeEventListener(event, resume);
        for (const event of ["pause", "ended", "waiting", "seeking", "error", "emptied"]) media.removeEventListener(event, stop);
      });
    }
    const timer = window.setInterval(() => tracker.flush(), 5000);
    const flush = () => tracker.flush();
    document.addEventListener("visibilitychange", flush);
    const close = () => tracker.end("closed");
    window.addEventListener("pagehide", close);
    return () => {
      tracker.end("closed"); cleanups.forEach(cleanup => cleanup()); window.clearInterval(timer);
      document.removeEventListener("visibilitychange", flush); window.removeEventListener("pagehide", close);
      listeningTrackerRef.current = null;
    };
  }, []);

  useEffect(() => startPlatformListeningSync((updates) => {
    const byPath = new Map(updates.map(item => [item.path, item]));
    setLibrary(current => {
      let modified = false;
      const next = current.map(item => {
        const update = item.nativePath ? byPath.get(item.nativePath) : undefined;
        if (!update || item.playCount === update.playCount && item.lastPlayedMs === (update.lastPlayedMs ?? undefined)) return item;
        modified = true;
        return { ...item, playCount: update.playCount, lastPlayedMs: update.lastPlayedMs ?? undefined };
      });
      return modified ? next : current;
    });
  }, message => setOperationFailure(message), language,
  messages => setOperationFailure(current => current && messages.includes(current) ? undefined : current)), [language]);

  // Report fades never write the user's volume or mute preferences.
  const applyVolume = useCallback(async (gain: number) => {
    const effective = volume * gain;
    for (const media of [audioRef.current, videoRef.current]) {
      if (!media) continue;
      media.volume = effective;
      media.muted = muted;
    }
    if (platformPlayback && preferencesReady) await platformPlayback.command(gain === 1 ? "volume" : "fadeVolume", { volume: muted ? 0 : effective });
  }, [muted, volume, preferencesReady, platformPlayback]);
  useEffect(() => {
    void applyVolume(annualPlayback.gain).catch(error => setOperationFailure(String(error)));
  }, [annualPlayback, applyVolume]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, select, textarea")) return;
      // Native Command shortcuts (e.g. Cmd+M) must not also trigger plain M/T.
      if (desktopPlatform?.platform === "macos" && (event.metaKey || event.ctrlKey || event.altKey)) return;
      if (event.key.toLowerCase() === "m") {
        setMuted((value) => !value);
        revealControls();
      }
      if (event.key.toLowerCase() === "t" && page === "player" && !activeIsVideo) {
        setPlayerPopover(null);
        setQueueOpen(false);
        setMoreOpen(false);
        setEffectsOpen((value) => !value);
        revealControls();
      }

    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [activeIsVideo, desktopPlatform, page, revealControls]);

  useEffect(() => {
    if (platformPlayback || !playing || !sleepTimerMinutes) return;
    const timer = window.setTimeout(() => {
      audioRef.current?.pause();
      setSleepTimerMinutes(0);
      setNotice(t("notice.timerEnded"));
    }, sleepTimerMinutes * 60_000);
    return () => window.clearTimeout(timer);
  }, [playing, sleepTimerMinutes, platformPlayback]);

  // A delayed automatic lookup can arrive after a manual edit or a play.
  const mergeEnrichment = (original: LocalTrack, updated: LocalTrack) => {
    setLibrary(items => items.map(item => item.id !== updated.id ? item : {
      ...item,
      title: item.title === original.title ? updated.title : item.title,
      artist: item.artist === original.artist ? updated.artist : item.artist,
      album: item.album === original.album ? updated.album : item.album,
      coverUrl: item.coverUrl === original.coverUrl ? updated.coverUrl : item.coverUrl,
      duration: item.duration || updated.duration,
    }));
  };

  const toLocalTrack = (item: DesktopLibraryTrack): LocalTrack => ({
      id: item.path,
      nativePath: item.path,
      title: item.title,
      artist: item.artist,
      album: item.album,
      url: desktopMediaUrl(item.path),
      coverUrl: item.coverPath ? desktopMediaUrl(item.coverPath) : undefined,
      favorite: item.favorite,
      duration: item.durationMs ? item.durationMs / 1000 : undefined,
      progressMs: item.progressMs,
      lyricPath: item.lyricPath,
      playCount: item.playCount,
      lastPlayedMs: item.lastPlayedMs,
      addedAtMs: item.addedAtMs,
      favoriteAtMs: item.favoriteAtMs,
      qualityLabel: item.qualityLabel,
      mediaKind: item.mediaKind,
      externalOpenedAtMs: item.externalOpenedAtMs,
      available: item.available,
  });

  useEffect(() => {
    const refreshCover = (event: Event) => {
      const saved = (event as CustomEvent<DesktopLibraryTrack>).detail;
      if (!saved) return;
      const next = toLocalTrack(saved);
      setLibrary((items) => items.map((item) => item.id === next.id ? next : item));
    };
    window.addEventListener("nanomusic:track-cover-updated", refreshCover);
    const refreshImports = () => {
      void listDesktopLibrary().then(records => applyDesktopLibrary(records)).catch(() => undefined);
    };
    window.addEventListener("nanomusic:audio-imported", refreshImports);
    return () => {
      window.removeEventListener("nanomusic:track-cover-updated", refreshCover);
      window.removeEventListener("nanomusic:audio-imported", refreshImports);
    };
  }, []);

  const applyDesktopLibrary = (records: Awaited<ReturnType<typeof listDesktopLibrary>>) => {
    const items: LocalTrack[] = records.map(toLocalTrack);
    const activeTrack = activeMediaTrackRef.current;
    const activeMedia = activeMediaElementRef.current;
    // A file can be deleted after the media element has buffered it. Keep that
    // active track alive until the user changes tracks or playback needs it again.
    const nextLibrary = activeTrack && activeMedia && !activeMedia.paused && !items.some((item) => item.id === activeTrack.id)
      ? [activeTrack, ...items]
      : items;
    setLibrary(nextLibrary);
    setQueue((currentQueue) => {
      // A library refresh must not replace the user's active source queue
      // (playlist, smart collection, search result, or full library). It only
      // removes entries that no longer exist after a scan or folder removal.
      const availableIds = new Set(nextLibrary.map((item) => item.id));
      const retainedQueue = currentQueue.filter((id) => availableIds.has(id));
      return retainedQueue.length ? retainedQueue : nextLibrary.map((item) => item.id);
    });
    return nextLibrary;
  };

  useEffect(() => {
    const state = nativePlaybackState;
    if (!state || !platformPlayback) return;
    const selected = library.find(track => track.id === state.mediaId);
    if (selected) {
      const changed = activeMediaTrackRef.current?.id !== selected.id;
      if (changed) {
        listeningTrackerRef.current?.select(selected.nativePath);
        activeMediaTrackRef.current = selected;
        setActiveTrackId(selected.id);
        setTrack({ title: selected.title, artist: selected.artist });
        setLyrics([]); setLyricState("loading");
        void loadMatchedLyrics(selected, ++lyricRequestRef.current);
      }
      setHasAudio(true);
      setDuration(state.durationMs / 1000);
      setPosition(state.positionMs / 1000);
      setQueue(current => current.join("\n") === state.queue.join("\n") ? current : state.queue);
      if (state.playing) listeningTrackerRef.current?.resume();
      else listeningTrackerRef.current?.stop();
    } else if (!state.mediaId) {
      setHasAudio(false); setActiveTrackId(undefined); setPosition(0); setDuration(0);
      listeningTrackerRef.current?.stop();
    }
    setPlaying(state.playing);
    setLoopMode(state.shuffle ? "shuffle" : state.repeatMode === 1 ? "single" : state.repeatMode === 2 ? "all" : "order");
    setSleepTimerMinutes(Math.ceil(state.sleepRemainingMs / 60000));
    if (state.error) { setNotice(state.error); setOperationFailure(state.error); }
  }, [nativePlaybackState, library, platformPlayback]);

  const changeSleepTimer = (minutes: number) => {
    setSleepTimerMinutes(minutes);
    if (platformPlayback) void platformPlayback.command("sleep", { milliseconds: Math.round(minutes * 60000) }).catch(error => setOperationFailure(String(error)));
  };

  useEffect(() => {
    if (!isTauriRuntime() || !library.length) { setSmartCollectionCovers({}); return; }
    let cancelled = false;
    const enrich = async () => {
      const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const collections: Array<[keyof SmartCollectionCover, LocalTrack[]]> = [
        ["favorites", library.filter((item) => item.favorite)],
        ["recent", library.filter((item) => (item.lastPlayedMs ?? 0) >= weekAgo).sort((left, right) => (right.lastPlayedMs ?? 0) - (left.lastPlayedMs ?? 0) || (right.playCount ?? 0) - (left.playCount ?? 0))],
      ];
      if (library.length > 10) {
        try { collections.push(["daily", (await getDailyRecommendations()).map(toLocalTrack)]); } catch { /* Keep the card empty when recommendations are temporarily unavailable. */ }
      }
      const next: SmartCollectionCover = {};
      for (const [key, tracks] of collections) {
        const localCover = tracks.find((item) => item.coverUrl)?.coverUrl;
        if (localCover) { next[key] = localCover; continue; }
        const candidate = tracks.find((item) => item.nativePath && !item.coverUrl && item.artist !== t("track.unknownArtist"));
        if (!candidate?.nativePath) continue;
        try {
          const enriched = await enrichDesktopTrackMetadata(candidate.nativePath);
          if (cancelled || !enriched) continue;
          const updated = toLocalTrack(enriched);
          if (updated.coverUrl) next[key] = updated.coverUrl;
          mergeEnrichment(candidate, updated);
        } catch { /* No verified cover means an intentionally empty card. */ }
      }
      if (!cancelled) setSmartCollectionCovers(next);
    };
    void enrich();
    return () => { cancelled = true; };
  }, [library]);

  useEffect(() => {
    if (!isTauriRuntime() || !playlists.length) { setPlaylistCovers({}); return; }
    let cancelled = false;
    const resolvePlaylistCovers = async () => {
      const next: PlaylistCover = {};
      // The database query preserves playlist membership order, so the first
      // verified album cover always matches the first eligible track in a playlist.
      for (const playlist of playlists) {
        if (playlist.coverPath || !playlist.trackCount) continue;
        try {
          const tracks = (await getDesktopPlaylistTracks(playlist.id)).map(toLocalTrack);
          const localCover = tracks.find((item) => item.coverUrl)?.coverUrl;
          if (localCover) {
            next[playlist.id] = localCover;
            if (!cancelled) setPlaylistCovers((current) => ({ ...current, [playlist.id]: localCover }));
            continue;
          }
          // A single cached metadata lookup is the online fallback. No result
          // deliberately leaves the playlist cover blank rather than inventing one.
          const candidate = tracks.find((item) => item.nativePath && !item.coverUrl && item.artist !== t("track.unknownArtist"));
          if (!candidate?.nativePath) continue;
          const enriched = await enrichDesktopTrackMetadata(candidate.nativePath);
          if (cancelled || !enriched) continue;
          const updated = toLocalTrack(enriched);
          mergeEnrichment(candidate, updated);
          if (!updated.coverUrl) continue;
          next[playlist.id] = updated.coverUrl;
          setPlaylistCovers((current) => ({ ...current, [playlist.id]: updated.coverUrl }));
        } catch {
          // A cover query must never block opening the home page.
        }
      }
      if (!cancelled) setPlaylistCovers(next);
    };
    void resolvePlaylistCovers();
    return () => { cancelled = true; };
  }, [playlists]);

  useEffect(() => {
    if (!preferencesReady || library.length < 50) return;
    const seenCovers = new Set<string>();
    const eligible = library.filter((track) => {
      if (!track.coverUrl || seenCovers.has(track.coverUrl)) return false;
      seenCovers.add(track.coverUrl);
      return true;
    });
    if (eligible.length < 3) return;
    // Scale the visual density with the user's actual collection: 100 unique
    // covers becomes a 50-cover wall, while small libraries remain legible.
    const targetCount = Math.min(50, Math.max(3, Math.ceil(eligible.length / 2)));
    const stillAvailable = homeHeroCoverIds.filter((id) => eligible.some((track) => track.id === id));
    if (stillAvailable.length === targetCount) return;
    const shuffled = [...eligible];
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swapIndex = Math.floor(Math.random() * (index + 1));
      [shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
    }
    const next = shuffled.slice(0, targetCount).map((track) => track.id);
    setHomeHeroCoverIds(next);
  }, [homeHeroCoverIds, library, preferencesReady]);

  useEffect(() => {
    if (!isTauriRuntime() || !artistImageOnline || !library.length) return;
    let cancelled = false;
    const discoveredArtists = [...new Set(library.map((track) => track.artist.trim()).filter((artist) => artist && artist !== t("track.unknownArtist")))];
    // Put the visible recommendations first, then quietly continue through the
    // rest of the library. The Rust cache prevents successful lookups from
    // touching the network again and cools failed lookups down for seven days.
    const artists = [...artistRecommendations, ...discoveredArtists.filter((artist) => !artistRecommendations.includes(artist))];
    const enrich = async () => {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 550));
      for (const artist of artists) {
        if (cancelled) break;
        try {
          const profile = await enrichDesktopArtistImage(artist, lastFmApiKey, fanartApiKey);
          if (cancelled) break;
          const imagePath = profile.imagePath;
          if (imagePath) setArtistAvatarUrls((current) => ({ ...current, [artist]: desktopMediaUrl(imagePath) }));
        } catch { /* A failed lookup intentionally leaves the artist avatar empty. */ }
        // Do not flood a provider when a large library is opened. MusicBrainz
        // additionally enforces its own 1.1 s backend throttle before Fanart.
        await new Promise<void>((resolve) => window.setTimeout(resolve, 240));
      }
    };
    void enrich();
    return () => { cancelled = true; };
  }, [artistImageOnline, artistRecommendations, fanartApiKey, lastFmApiKey]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void Promise.all([listDesktopLibrary(), listDesktopLibraryFolders(), listDesktopPlaylists(), listVisualLibraries(), listExternalVisualResources()]).then(([records, folders, savedPlaylists, savedVisualLibraries, savedExternalVisuals]) => {
      const items = applyDesktopLibrary(records);
      setLibraryFolders(folders);
      setPlaylists(savedPlaylists);
      setVisualLibraries(savedVisualLibraries);
      setExternalVisuals(savedExternalVisuals);
      setVisualResourcesReady(true);
      if (items.length) setNotice(t("notice.libraryRestored", { count: items.length }));
    }).catch(() => setNotice(t("notice.libraryReadFailed"))).finally(() => setDesktopLibraryReady(true));
  }, []);

  useEffect(() => {
    let disposed = false;
    const restore = async () => {
      try {
        const [savedTheme, savedVisualMode, savedWallpaperEngineEnabled, savedReduceMotion, savedSceneAudioIntensity, savedHideDelay, savedLoopMode, savedExternalDisclaimer, savedHomeHeroCoverIds, savedArtistImageOnline, savedLastFmApiKey, savedFanartApiKey, savedLanguage, savedVolume, savedMuted, savedExternalVisualKinds] = await Promise.all([
          readPreference<ThemeId>("theme"), readPreference<VisualMode>("visualMode"), readPreference<boolean>("wallpaperEngineEnabled"), readPreference<boolean>("reduceMotion"), readPreference<SceneAudioIntensity>("sceneAudioIntensity"), readPreference<number | null>("hideDelay"), readPreference<LoopMode>("loopMode"), readPreference<boolean>("externalDisclaimerAccepted"), readPreference<string[]>("homeHeroCoverIds"), readPreference<boolean>("artistImageOnline"), readPreference<string>("lastFmApiKey"), readPreference<string>("fanartApiKey"), readPreference<SupportedLanguage>("language"), readPreference<number>("volume"), readPreference<boolean>("muted"), readPreference<ExternalVisualKind[]>("externalVisualKinds"),
        ]);
        if (disposed) return;
        const restored = restoreLegacyVisualPreferences(savedTheme, savedVisualMode);
        setTheme(restored.theme);
        setVisualMode(restored.mode);
        if (typeof savedWallpaperEngineEnabled === "boolean") setWallpaperEngineEnabled(savedWallpaperEngineEnabled);
        if (typeof savedReduceMotion === "boolean") setReduceMotion(savedReduceMotion);
        if (savedSceneAudioIntensity && ["off", "subtle", "balanced", "strong"].includes(savedSceneAudioIntensity)) setSceneAudioIntensity(savedSceneAudioIntensity);
        if (savedHideDelay === null || typeof savedHideDelay === "number") setHideDelay(savedHideDelay);
        if (savedLoopMode) setLoopMode(savedLoopMode);
        if (savedExternalDisclaimer === true) setExternalDisclaimerAccepted(true);
        if (Array.isArray(savedHomeHeroCoverIds)) setHomeHeroCoverIds(savedHomeHeroCoverIds.filter((id): id is string => typeof id === "string"));
        if (typeof savedArtistImageOnline === "boolean") setArtistImageOnline(savedArtistImageOnline);
        if (typeof savedLastFmApiKey === "string") setLastFmApiKey(savedLastFmApiKey);
        if (typeof savedFanartApiKey === "string") setFanartApiKey(savedFanartApiKey);
        if (typeof savedVolume === "number" && Number.isFinite(savedVolume) && savedVolume >= 0 && savedVolume <= 1) setVolume(savedVolume);
        if (typeof savedMuted === "boolean") setMuted(savedMuted);
        if (Array.isArray(savedExternalVisualKinds)) setExternalVisualKinds(normalizeExternalVisualKinds(savedExternalVisualKinds));
        if (savedLanguage === "zh-CN" || savedLanguage === "en") {
          setLanguage(savedLanguage);
          setLyrics(getDemoLyrics(savedLanguage));
        }
      } catch {
        setNotice(t("notice.storageUnavailable"));
      } finally {
        if (!disposed) setPreferencesReady(true);
      }
    };
    void restore();
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!wallpaperEngineEnabled) {
      setActiveExternalVisualId(undefined);
      return;
    }
    if (!visualMode.startsWith("external:")) return;
    const resourceId = visualMode.slice(9);
    if (externalVisuals.some((resource) => resource.id === resourceId)) setActiveExternalVisualId(resourceId);
    else if (preferencesReady && visualResourcesReady && macVideoCompatibility.inspectionReady) {
      setActiveExternalVisualId(undefined);
      setTheme("spatial");
    }
  }, [wallpaperEngineEnabled, externalVisuals, preferencesReady, visualMode, visualResourcesReady, macVideoCompatibility.inspectionReady]);

  useEffect(() => {
    if (!preferencesReady) return;
    void Promise.all([
      writePreference("theme", theme),
      writePreference("visualMode", visualMode),
      writePreference("wallpaperEngineEnabled", wallpaperEngineEnabled),
      writePreference("reduceMotion", reduceMotion),
      writePreference("sceneAudioIntensity", sceneAudioIntensity),
      writePreference("hideDelay", hideDelay),
      writePreference("loopMode", loopMode),
      writePreference("homeHeroCoverIds", homeHeroCoverIds),
      writePreference("artistImageOnline", artistImageOnline),
      writePreference("lastFmApiKey", lastFmApiKey),
      writePreference("fanartApiKey", fanartApiKey),
      writePreference("language", language),
      writePreference("volume", volume),
      writePreference("muted", muted),
      writePreference("externalVisualKinds", externalVisualKinds),
    ]);
  }, [artistImageOnline, externalVisualKinds, fanartApiKey, hideDelay, homeHeroCoverIds, language, lastFmApiKey, loopMode, muted, preferencesReady, reduceMotion, sceneAudioIntensity, theme, visualMode, volume, wallpaperEngineEnabled]);

  useEffect(() => {
    if (platformPlayback) return;
    let lastUiUpdate = 0;
    const tick = (now: number) => {
      const analyser = analyserRef.current;
      const currentAudio = audioRef.current;
      const sourceActive = Boolean(analyser && currentAudio && hasAudio && !activeIsVideo && !currentAudio.paused && !currentAudio.ended);
      analysisRef.current.source = analyser ? "nanomusic-current-media" : "none";
      analysisRef.current.sourceActive = sourceActive;
      if (analyser && sourceActive) {
        analyser.getByteFrequencyData(analysisRef.current.frequency);
        analyser.getByteTimeDomainData(analysisRef.current.timeDomain);
        analyser.getByteTimeDomainData(analysisRef.current.timeDomain);
        const averageBand = (start: number, end: number) => {
          let total = 0;
          const last = Math.min(analysisRef.current.frequency.length, end);
          for (let index = start; index < last; index += 1) total += analysisRef.current.frequency[index] ?? 0;
          return last > start ? total / (last - start) / 255 : 0;
        };
        const bassRaw = averageBand(1, 10);
        const midRaw = averageBand(10, 46);
        const trebleRaw = averageBand(46, 112);
        const frame = analysisRef.current;
        const transient = Math.max(0, bassRaw - frame.bass * 0.88);
        frame.bass += (bassRaw - frame.bass) * 0.22;
        frame.mid += (midRaw - frame.mid) * 0.16;
        frame.treble += (trebleRaw - frame.treble) * 0.12;
        frame.energy += (((bassRaw * 0.56) + (midRaw * 0.3) + (trebleRaw * 0.14)) - frame.energy) * 0.15;
        frame.beat = Math.max(frame.beat * 0.83, Math.min(1, transient * 3.8));
      } else {
        analysisRef.current.frequency.fill(0);
        analysisRef.current.timeDomain.fill(128);
        analysisRef.current.energy *= 0.92;
        analysisRef.current.bass *= 0.88;
        analysisRef.current.mid *= 0.9;
        analysisRef.current.treble *= 0.92;
        analysisRef.current.beat *= 0.78;
      }
      if (now - lastUiUpdate > 100) {
        lastUiUpdate = now;
        const audio = activeMediaElement();
        setPosition(audio && hasAudio ? audio.currentTime : (now - demoStartedRef.current) / 1000);
      }
    };
    return startVisualAnimation(tick, "analysis");
  }, [activeIsVideo, hasAudio, platformPlayback]);

  useEffect(() => {
    document.documentElement.lang = getLocale(language);
  }, [language]);

  useEffect(() => {
    if (!hasAudio) setLyrics(getDemoLyrics(language));
  }, [language]);

  useEffect(() => {
    if (!hasAudio || lyricState !== "missing") {
      setShowMissingLyricNotice(false);
      return;
    }
    setShowMissingLyricNotice(true);
    const timer = window.setTimeout(() => setShowMissingLyricNotice(false), 10_000);
    return () => window.clearTimeout(timer);
  }, [activeTrackId, hasAudio, lyricState]);

  useEffect(() => {
    if (!playing) {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      setControlsVisible(true);
      return;
    }
    revealControls();
  }, [playing, revealControls]);

  const addAudioSource = (url: string, name: string, nativePath?: string) => {
    if (!audioRef.current) return;
    const lyricRequest = ++lyricRequestRef.current;
    listeningTrackerRef.current?.select(nativePath);
    audioRef.current.pause();
    const meta = fileNameToMeta(name, t("track.unknownArtist"));
    const localTrack: LocalTrack = { id: crypto.randomUUID(), ...meta, url, nativePath, favorite: false };
    activeMediaTrackRef.current = localTrack;
    activeMediaElementRef.current = audioRef.current;
    audioRef.current.src = url;
    audioRef.current.load();
    setLibrary((items) => {
      const next = [...items, localTrack];
      setQueue(next.map((item) => item.id));
      return next;
    });
    setActiveTrackId(localTrack.id);
    setTrack(meta);
    setHasAudio(true);
    setPosition(0);
    setLyrics([]);
    setLyricOffset(0);
    setLyricState(nativePath && isTauriRuntime() ? "loading" : "missing");
    setNotice(t("player.audioLoaded"));
    setPage("player");
    if (nativePath && isTauriRuntime()) void loadMatchedLyrics(localTrack, lyricRequest);
    revealControls();
  };

  const loadAudio = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    objectUrlsRef.current.push(url);
    addAudioSource(url, file.name);
    event.target.value = "";
  };

  const importPlatformMusic = async () => {
    if (!platformMedia) return;
    try {
      setLibraryStatus(language === "en" ? "Choose audio documents…" : "请选择音频文件…");
      const result = await platformMedia.importMusic();
      if (result.cancelled) { setLibraryStatus(""); return; }
      applyDesktopLibrary(result.tracks ?? []);
      setLibraryFolders(await listDesktopLibraryFolders());
      const message = language === "en" ? `Imported ${result.importedCount ?? 0} audio files` : `已导入 ${result.importedCount ?? 0} 个音频文件`;
      setLibraryStatus(message); setNotice(message); setPage("list");
      if (result.errors?.length) setOperationFailure(result.errors.join("\n"));
    } catch (error) {
      const message = operationError(error, language === "en" ? "Import failed" : "导入失败");
      setLibraryStatus(message); setOperationFailure(message);
    }
  };

  const importPlatformLyrics = async () => {
    const selected = activeMediaTrackRef.current;
    if (!platformMedia || !selected?.nativePath) return;
    try {
      const result = await platformMedia.importLyrics(selected.nativePath);
      if (result.cancelled) return;
      if (result.errors?.length) throw new Error(result.errors.join("\n"));
      if (result.tracks) applyDesktopLibrary(result.tracks);
      await loadMatchedLyrics(selected, ++lyricRequestRef.current);
    } catch (error) { setOperationFailure(operationError(error, language === "en" ? "Lyric import failed" : "歌词导入失败")); }
  };

  const chooseAudio = async () => {
    if (platformMedia) { await importPlatformMusic(); return; }
    if (!isTauriRuntime()) {
      audioInputRef.current?.click();
      return;
    }
    try {
      const selected = await chooseDesktopAudio(t("dialog.chooseAudio"), t("library.audioFilter"));
      if (selected) {
        if (isMac) await externalOpenHandlerRef.current([selected.path]);
        else addAudioSource(selected.url, selected.name, selected.path);
      }
    } catch (error) {
      const message = operationError(error, t("dialog.chooseAudioFailed"));
      setNotice(message);
      setOperationFailure(message);
    }
  };

  const importMusic = async () => {
    if (platformMedia) { await importPlatformMusic(); return; }
    if (!isTauriRuntime()) {
      await chooseAudio();
      return;
    }
    if (desktopPlatform?.platform === "macos") {
      try {
        const selected = await openNativeDialog({ multiple: false, directory: true, title: t("dialog.chooseMusicDirectory") });
        if (selected && !Array.isArray(selected)) {
          macImportChainRef.current = macImportChainRef.current.then(() => macDropHandlerRef.current([selected])).catch(() => undefined);
          await macImportChainRef.current;
        }
      } catch (error) { setNotice(operationError(error, t("library.scanFailed"))); }
      return;
    }
    try {
      setLibraryStatus(t("library.scanning"));
      const records = await chooseAndScanDesktopDirectory(t("dialog.chooseMusicDirectory"));
      if (!records) { setLibraryStatus(t("library.noFolderSelected")); return; }
      applyDesktopLibrary(records);
      setLibraryFolders(await listDesktopLibraryFolders());
      setPage("list");
      setNotice(t("library.indexed", { count: records.length }));
      setLibraryStatus(t("library.scanComplete", { count: records.length }));
    } catch (error) {
      const message = operationError(error, t("library.scanFailed"));
      setNotice(message);
      setLibraryStatus(message);
      setOperationFailure(message);
    }
  };

  const importMacPaths = async (paths: string[]) => {
    if (desktopPlatform?.platform !== "macos" || !paths.length) return;
    const text = (zh: string, en: string) => language === "en" ? en : zh;
    setMacImporting(true); setMacImportFeedback("");
    try {
      const result = await importMacMediaPaths(paths);
      applyDesktopLibrary(result.tracks);
      setLibraryFolders(await listDesktopLibraryFolders());
      const message = text(`已导入 ${result.importedCount} 首歌曲`, `Imported ${result.importedCount} songs`) + (result.skippedPaths.length ? text(`，跳过 ${result.skippedPaths.length} 个不支持或不可读取的路径`, `; skipped ${result.skippedPaths.length} unsupported or unreadable paths`) : "");
      setLibraryStatus(message); setNotice(message); setMacImportFeedback(message);
      if (page !== "player" && result.importedCount) setPage("list");
    } catch (error) {
      const message = operationError(error, text("拖入导入失败", "Import failed"));
      setLibraryStatus(message); setNotice(message); setMacImportFeedback(message);
    } finally { setMacImporting(false); }
  };
  const importMacFiles = async () => {
    if (desktopPlatform?.platform !== "macos") return;
    try {
      const selected = await openNativeDialog({ multiple: true, directory: false, title: language === "en" ? "Add Music Files" : "添加音乐文件", filters: [{ name: t("library.audioFilter"), extensions: ["mp3", "m4a", "aac", "flac", "wav", "ogg", "opus", "ape", "wv", "mp4", "m4v", "mkv", "webm", "mov", "avi"] }] });
      if (selected) {
        const paths = Array.isArray(selected) ? selected : [selected];
        macImportChainRef.current = macImportChainRef.current.then(() => macDropHandlerRef.current(paths));
        await macImportChainRef.current;
      }
    } catch (error) { setNotice(operationError(error, language === "en" ? "Import failed" : "导入失败")); }
  };
  useEffect(() => { macDropHandlerRef.current = importMacPaths; });
  useEffect(() => {
    if (desktopPlatform?.platform !== "macos") return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWebviewWindow().onDragDropEvent(event => {
      if (event.payload.type === "enter" || event.payload.type === "over") setMacDropActive(true);
      else if (event.payload.type === "leave") setMacDropActive(false);
      else if (event.payload.type === "drop") {
        setMacDropActive(false);
        const paths = event.payload.paths;
        macImportChainRef.current = macImportChainRef.current.then(() => macDropHandlerRef.current(paths)).catch(() => undefined);
      }
    }).then(stop => { if (disposed) stop(); else unlisten = stop; }).catch(() => undefined);
    return () => { disposed = true; unlisten?.(); };
  }, [desktopPlatform?.platform]);

  const syncLibrary = async (quiet = false) => {
    if (!isTauriRuntime()) return;
    try {
      if (!quiet) setLibraryStatus(t("library.syncScanning"));
      const [records, folders] = await Promise.all([desktopPlatform?.platform === "macos" ? syncMacMediaLibrary() : syncDesktopLibrary(), listDesktopLibraryFolders()]);
      applyDesktopLibrary(records);
      setLibraryFolders(folders);
      if (!quiet) setNotice(t("library.indexed", { count: records.length }));
      if (!quiet) setLibraryStatus(t("library.scanComplete", { count: records.length }));
    } catch (error) {
      if (quiet) return;
      const message = operationError(error, t("library.syncFailed"));
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const initial = window.setTimeout(() => { void syncLibrary(true); }, 3000);
    let syncDebounce: number | undefined;
    const onLibrarySyncRequested = () => {
      window.clearTimeout(syncDebounce);
      syncDebounce = window.setTimeout(() => {
        void syncLibrary(true);
      }, 1200);
    };
    window.addEventListener("nanomusic:library-sync-requested", onLibrarySyncRequested);
    return () => {
      window.clearTimeout(initial);
      window.clearTimeout(syncDebounce);
      window.removeEventListener("nanomusic:library-sync-requested", onLibrarySyncRequested);
    };
  }, [desktopPlatform?.platform]);

  const removeLibraryFolder = async (directory: string) => {
    if (!isTauriRuntime()) return;
    try {
      setLibraryStatus(t("library.removing"));
      const records = await removeDesktopLibraryFolder(directory);
      applyDesktopLibrary(records);
      setLibraryFolders(await listDesktopLibraryFolders());
      setNotice(t("library.removed"));
      setLibraryStatus(t("library.scanComplete", { count: records.length }));
    } catch (error) {
      const message = operationError(error, t("library.removeFailed"));
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  const createPlaylist = async (title: string, description: string, coverSourcePath: string | undefined, trackIds: string[]) => {
    if (!isTauriRuntime()) { setNotice(t("playlist.desktopOnly")); return; }
    try {
      const trackPaths = trackIds.map((id) => library.find((track) => track.id === id)?.nativePath).filter((path): path is string => Boolean(path));
      const saved = await createDesktopPlaylist(title, description, coverSourcePath, trackPaths);
      setPlaylists(saved);
      setNotice(t("playlist.created", { title: title.trim() }));
    } catch (error) {
      setOperationFailure(operationError(error, t("playlist.createFailed")));
      throw error;
    }
  };

  const updatePlaylist = async (playlistId: number, title: string, description: string, coverSourcePath?: string) => {
    if (!isTauriRuntime()) return;
    try {
      const saved = await updateDesktopPlaylist(playlistId, title, description, coverSourcePath);
      const updated = saved.find((item) => item.id === playlistId);
      setPlaylists(saved);
      if (updated) setActivePlaylist(updated);
      setNotice(t("playlist.updated", { title: title.trim() }));
    } catch (error) {
      const message = operationError(error, t("playlist.updateFailed"));
      setNotice(message);
      throw error;
    }
  };

  const updatePlaylistTracks = async (playlistId: number, trackIds: string[]) => {
    if (!isTauriRuntime()) return;
    try {
      const trackPaths = trackIds.map((id) => library.find((track) => track.id === id)?.nativePath).filter((path): path is string => Boolean(path));
      const saved = await replaceDesktopPlaylistTracks(playlistId, trackPaths);
      const records = await getDesktopPlaylistTracks(playlistId);
      setPlaylists(saved);
      setActivePlaylist(saved.find((item) => item.id === playlistId));
      setActivePlaylistTrackIds(records.map((item) => item.path));
      setNotice(t("playlist.tracksUpdated", { count: records.length }));
    } catch (error) {
      const message = operationError(error, t("playlist.tracksUpdateFailed"));
      setNotice(message);
      throw error;
    }
  };

  const removePlaylist = async (playlistId: number) => {
    if (!isTauriRuntime()) return;
    try {
      const saved = await deleteDesktopPlaylist(playlistId);
      setPlaylists(saved);
      setActivePlaylist(undefined);
      setActivePlaylistTrackIds([]);
      setPage("home");
      setNotice(t("playlist.deleted"));
    } catch (error) {
      const message = operationError(error, t("playlist.deleteFailed"));
      setNotice(message);
      throw error;
    }
  };

  const openPlaylist = async (playlistId: number) => {
    const playlist = playlists.find((item) => item.id === playlistId);
    if (!playlist || !isTauriRuntime()) return;
    try {
      const records = await getDesktopPlaylistTracks(playlistId);
      setActivePlaylist(playlist);
      setActivePlaylistTrackIds(records.map((item) => item.path));
      setPage("playlist");
    } catch (error) { setNotice(operationError(error, t("playlist.openFailed"))); }
  };

  const openSmartCollection = async (kind: "favorites" | "daily" | "recent") => {
    let title = "";
    let description = "";
    if (kind === "favorites") {
      title = t("smart.favorites");
      description = t("smart.favoritesDesc");
    } else if (kind === "recent") {
      title = t("smart.recent");
      description = t("smart.recentDesc");
    } else {
      title = t("smart.daily");
      description = t("smart.dailyDesc");
      const trackIds = isTauriRuntime() ? (await getDailyRecommendations()).map((item) => item.path) : [];
      setActiveSmartCollection({ title, description, kind, trackIds });
      setPage("smart");
      return;
    }
    setActiveSmartCollection({ title, description, kind });
    setPage("smart");
  };

  const openArtistCollection = (artist: string) => {
    setActiveSmartCollection({ title: artist, description: t("artist.collectionDesc", { artist }), kind: "artist", artist });
    setPage("smart");
  };

  const loadMatchedLyrics = async (selected: LocalTrack, request: number) => {
    if (!selected.nativePath || !isTauriRuntime()) return;
    try {
      const source = await loadDesktopTrackLyrics(selected.nativePath);
      const parsed = source ? (isMac ? normalizeMacLyrics(parseLrc(source)) : parseLrc(source)) : [];
      if (request !== lyricRequestRef.current) return;
      if (parsed.length) {
        setLyrics(parsed);
        setLyricOffset(0);
        setLyricState("ready");
        setNotice(t("lyrics.matched", { count: parsed.length }));
      } else {
        setLyrics([]);
        setLyricState("missing");
        setNotice(t("lyrics.missing"));
      }
    } catch {
      if (request !== lyricRequestRef.current) return;
      setLyrics([]);
      setLyricState("missing");
      setNotice(t("lyrics.readFailed"));
    }
  };

  const onVideoPlay = () => { setPlaying(true); setNotice(t("player.videoPlayingNotice")); };
  const onVideoPause = () => setPlaying(false);
  const onVideoMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    setDuration(video.duration || 0);
  };
  const onVideoSeeking = () => setPosition(videoRef.current?.currentTime ?? 0);
  const onVideoEnded = () => moveTrackRef.current(1, true);

  const startTrack = async (selected: LocalTrack, recoverOnUnavailable = false, sourceQueue = queueTracks,
    report?: { preview: boolean; state: PlaybackSnapshot; valid: () => boolean }, source = "queue") => {
    if (!report) annualPlayback.discard();
    if (platformPlayback) {
      if (!selected.nativePath) return false;
      const tracks = sourceQueue.some(track => track.id === selected.id) ? sourceQueue : [selected];
      try {
        audioRef.current?.pause(); videoRef.current?.pause();
        const items = tracks.map(track => ({ path: track.nativePath!, title: track.title, artist: track.artist, album: track.album, source }));
        const index = tracks.findIndex(track => track.id === selected.id);
        if (report) {
          const action = report.preview ? "preview" : report.state.playing ? "restorePlaying" : "restorePaused";
          await platformPlayback.command(action, { tracks: items, index, positionMs: Math.round(report.state.position * 1000) });
        } else await platformPlayback.load(items, index);
        return true;
      } catch (error) { setOperationFailure(String(error)); return false; }
    }
    const isVideo = selected.mediaKind === "video";
    const audio = audioRef.current;
    const video = videoRef.current;
    const media = isVideo ? video : audio;
    if (!media) return false;
    const playbackRequest = ++playbackRequestRef.current;
    const lyricRequest = ++lyricRequestRef.current;
    handledUnavailableTrackIdsRef.current.delete(selected.id);
    if (selected.nativePath && isTauriRuntime()) {
      const accessible = await isDesktopTrackAccessible(selected.nativePath).catch(() => false);
      if (playbackRequest !== playbackRequestRef.current || (report && !report.valid())) return false;
      if (!accessible) {
        if (!report) removeUnavailableTrack(selected, recoverOnUnavailable, recoverOnUnavailable || Boolean(selected.externalOpenedAtMs));
        return false;
      }
    }
    let playbackUrl = selected.url;
    let preparedPath: string | undefined;
    if (isMac && !isVideo && /\.ogg$/i.test(selected.nativePath ?? "")) {
      setNotice(t("notice.macOggPreparing"));
      try {
        preparedPath = await invoke<string>("prepare_macos_ogg_playback", { path: selected.nativePath, protectedPath: macPlaybackPathRef.current ?? null });
        if (playbackRequest !== playbackRequestRef.current || (report && !report.valid())) return false;
        playbackUrl = desktopMediaUrl(preparedPath);
      } catch (error) {
        if (playbackRequest === playbackRequestRef.current) setNotice(t("notice.macOggPrepareFailed", { error: String(error) }));
        return false;
      }
    }
    if (report) listeningTrackerRef.current?.setPreview(report.preview);
    else listeningTrackerRef.current?.select(selected.nativePath, false, source);
    // Pause the old source before changing the identity used by media events.
    audio?.pause(); video?.pause();
    macPlaybackPathRef.current = preparedPath;
    activeMediaTrackRef.current = selected;
    activeMediaElementRef.current = media;
    if (!report && visualMode === "auto" && activeTrackId && activeTrackId !== selected.id && !isVideo) {
      const candidates = visualRegistry.map(v => ({ref:v.ref,id:v.id}));
      const pool = candidates.filter(v => v.id !== activeVisualChoiceId);
      const chosen = pool[Math.floor(Math.random() * pool.length)];
      const next = chosen && findVisual(visualRegistry, chosen.id);
      if (next?.source === "external") setActiveExternalVisualId(next.resource.id);
      else if (next?.source === "builtin") { setActiveExternalVisualId(undefined); setTheme(next.builtinId); }
    }
    if (isVideo) audio?.pause(); else video?.pause();
    setLyrics([]);
    setLyricOffset(0);
    setLyricState(isVideo ? "missing" : selected.nativePath ? "loading" : "missing");
    media.src = playbackUrl;
    media.load();
    setTrack({ title: selected.title, artist: selected.artist });
    setActiveTrackId(selected.id);
    setHasAudio(true);
    const offset = report?.state.position ?? 0;
    setPosition(offset);
    if (offset > 0) {
      const seek = () => {
        if (playbackRequest === playbackRequestRef.current) media.currentTime = offset;
      };
      if (media.readyState >= 1) seek();
      else media.addEventListener("loadedmetadata", seek, { once: true });
    }
    if (isVideo) setNotice(t("player.videoLoading")); else void loadMatchedLyrics(selected, lyricRequest);
    if (metadataEnrichmentTimerRef.current) window.clearTimeout(metadataEnrichmentTimerRef.current);
    if (!report?.preview && selected.nativePath && (!selected.coverUrl || !selected.album) && isTauriRuntime()) {
      // Do not compete with first-frame media decode and window interactions.
      metadataEnrichmentTimerRef.current = window.setTimeout(() => {
        if (playbackRequest !== playbackRequestRef.current) return;
        void enrichDesktopTrackMetadata(selected.nativePath!).then((enriched) => {
          if (!enriched) return;
          mergeEnrichment(selected, toLocalTrack(enriched));
        }).catch(() => undefined);
      }, 800);
    }
    if (report && !report.state.playing) {
      // WebKit can discard the previous source's queued pause event on load().
      setPlaying(false);
      return true;
    }
    if (!isVideo) ensureAudioGraph();
    try {
      await media.play();
    } catch {
      if (playbackRequest !== playbackRequestRef.current || (report && !report.valid())) return false;
      if (report) {
        setPlaying(false);
        return false;
      }
      if (media.error) mediaErrorHandlerRef.current(media);
      else setNotice(isVideo ? t("player.videoSelected") : t("player.audioSelected"));
    }
    return playbackRequest === playbackRequestRef.current;
  };

  const playTrack = (selected: LocalTrack, sourceTracks = library, source: string = page) => {
    const nextQueue = sourceTracks.some((item) => item.id === selected.id) ? sourceTracks : [...sourceTracks, selected];
    void startTrack(selected, false, nextQueue, undefined, source).then((started) => {
      if (started) setQueue(nextQueue.map((item) => item.id));
    });
  };

  const applyExternalOpenResult = (result: MacExternalOpenResult) => {
    const remap = (id: string) => result.relocatedPaths[id] ?? id;
    if (Object.keys(result.relocatedPaths).length) {
      setQueue(ids => ids.map(remap));
      setActivePlaylistTrackIds(ids => ids.map(remap));
      const current = activeMediaTrackRef.current;
      if (current && result.relocatedPaths[current.id]) {
        const moved = result.tracks.find(track => track.path === remap(current.id));
        if (moved) { listeningTrackerRef.current?.relocate(current.nativePath ?? current.id, moved.path); activeMediaTrackRef.current = toLocalTrack(moved); setActiveTrackId(moved.path); setTrack({ title: moved.title, artist: moved.artist }); }
      }
    }
    return applyDesktopLibrary(result.tracks);
  };
  const openExternalPaths = async (paths: string[]) => {
    const result = await openMacExternalFiles(paths);
    const items = applyExternalOpenResult(result);
    const source = result.openedPaths.flatMap(path => { const item = items.find(item => item.id === path); return item ? [item] : []; });
    if (!source.length) throw new Error(language === "en" ? "No readable music file was found. Check the path and format." : "没有找到可读取的音乐文件，请检查路径和格式。");
    if (!hasAudio && page === "home") setPage("external");
    setQueue(source.map(item => item.id));
    await startTrack(source[0], false, source, undefined, "external");
    if (result.skippedPaths.length) setNotice(language === "en" ? `Skipped ${result.skippedPaths.length} unsupported or unavailable files.` : `已跳过 ${result.skippedPaths.length} 个不支持或不可读取的文件。`);
  };
  useEffect(() => { externalOpenHandlerRef.current = openExternalPaths; });
  useEffect(() => {
    if (!isMac || !preferencesReady || !desktopLibraryReady) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    const drain = () => {
      externalOpenChainRef.current = externalOpenChainRef.current.then(async () => {
        if (disposed) return;
        const batches = await takeMacExternalOpens();
        for (const paths of batches) {
          try { await externalOpenHandlerRef.current(paths); } catch (error) { setNotice(String(error)); }
        }
      }).catch(error => setNotice(String(error)));
    };
    void listen("nanomusic://open-local-media", drain).then(unlisten => {
      if (disposed) unlisten(); else { stop = unlisten; drain(); }
    }).catch(error => setNotice(String(error)));
    return () => { disposed = true; stop?.(); };
  }, [isMac, preferencesReady, desktopLibraryReady]);
  const externalFileActions = isMac ? {
    onOpen: openExternalPaths,
    onChoose: async () => {
      const paths = await openNativeDialog({ multiple: true, directory: false, title: language === "en" ? "Open music files" : "打开音乐文件", filters: [{ name: t("library.audioFilter"), extensions: MAC_AUDIO_EXTENSIONS }] });
      if (paths) await openExternalPaths(Array.isArray(paths) ? paths : [paths]);
    },
    onRefresh: async () => {
      const tracks = await syncMacMediaLibrary();
      applyDesktopLibrary(tracks);
      for (const track of tracks) if (track.available) handledUnavailableTrackIdsRef.current.delete(track.path);
    },
    onRelocate: async (selected: LocalTrack) => {
      if (!selected.nativePath) return;
      const path = await openNativeDialog({ multiple: false, directory: false, title: language === "en" ? "Locate the original music file" : "选择原歌曲的新位置", filters: [{ name: t("library.audioFilter"), extensions: MAC_AUDIO_EXTENSIONS }] });
      if (typeof path !== "string") return;
      const result = await relocateMacExternalFile(selected.nativePath, path);
      applyExternalOpenResult(result);
      handledUnavailableTrackIdsRef.current.delete(selected.id);
      for (const relocated of Object.values(result.relocatedPaths)) handledUnavailableTrackIdsRef.current.delete(relocated);
    },
    onRemove: async (selected: LocalTrack) => {
      if (!selected.nativePath) return;
      if (activeMediaTrackRef.current?.id === selected.id) {
        ++playbackRequestRef.current;
        ++lyricRequestRef.current;
        listeningTrackerRef.current?.end("removed");
        listeningTrackerRef.current?.select(undefined);
        activeMediaElementRef.current?.pause();
      }
      const saved = await removeUnavailableDesktopTrack(selected.nativePath);
      setPlaylists(saved);
      if (activeMediaTrackRef.current?.id === selected.id) { activeMediaElementRef.current?.pause(); setHasAudio(false); setActiveTrackId(undefined); activeMediaTrackRef.current = undefined; }
      setLibrary(items => items.filter(item => item.id !== selected.id));
      setQueue(ids => ids.filter(id => id !== selected.id));
      setActivePlaylistTrackIds(ids => ids.filter(id => id !== selected.id));
    },
  } : undefined;

  const toggleFavorite = (id: string) => {
    setLibrary((items) => items.map((item) => {
      if (item.id !== id) return item;
      const favorite = !item.favorite;
      const next = { ...item, favorite, favoriteAtMs: favorite ? Date.now() : undefined };
      if (next.nativePath && isTauriRuntime()) void persistDesktopFavorite(next.nativePath, next.favorite);
      return next;
    }));
  };

  const togglePlay = async () => {
    if (platformPlayback) {
      try { await platformPlayback.toggle(); } catch (error) { setOperationFailure(String(error)); }
      revealControls(); return;
    }
    const audio = activeMediaElement();
    if (!audio || !hasAudio) {
      setNotice(t("player.selectFileFirst"));
      revealControls();
      return;
    }
    if (!activeIsVideo) ensureAudioGraph();
    if (audio.paused) {
      try { await audio.play(); } catch { setNotice(t("player.browserBlocked")); }
    } else {
      audio.pause();
    }
  };
  togglePlayRef.current = () => { void togglePlay(); };

  const seek = (event: MouseEvent<HTMLDivElement>) => {
    if (platformPlayback && duration) {
      const bounds = event.currentTarget.getBoundingClientRect();
      void platformPlayback.seek(Math.max(0, Math.min(duration, (event.clientX - bounds.left) / bounds.width * duration)) * 1000).catch(error => setOperationFailure(String(error)));
      revealControls(); return;
    }
    const audio = activeMediaElement();
    if (!audio || !hasAudio || !duration) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    audio.currentTime = Math.max(0, Math.min(duration, ((event.clientX - bounds.left) / bounds.width) * duration));
    setPosition(audio.currentTime);
    revealControls();
  };

  const queueTracks = queue.map((id) => library.find((item) => item.id === id)).filter((item): item is LocalTrack => Boolean(item));

  annualPlayer.current = {
    snapshot: () => {
      const media = activeMediaElementRef.current;
      const native = platformPlayback?.state;
      if (native) {
        const tracks = new Map(library.map(item => [item.id, item]));
        return {
          track: native.mediaId ? tracks.get(native.mediaId) : undefined,
          queue: native.queue.map(id => tracks.get(id)).filter((item): item is LocalTrack => !!item),
          position: native.positionMs / 1000, playing: native.playWhenReady,
        };
      }
      return {
        track: hasAudio ? activeMediaTrackRef.current : undefined, queue: queueTracks, position: media?.currentTime ?? 0,
        playing: !!media && !media.paused, counted: listeningTrackerRef.current?.counted,
      };
    },
    gain: applyVolume,
    pause: async () => {
      if (platformPlayback) await platformPlayback.command("pause");
      else activeMediaElementRef.current?.pause();
    },
    resume: async () => {
      if (platformPlayback) await platformPlayback.command("play");
      else { ensureAudioGraph(); await activeMediaElementRef.current?.play(); }
    },
    load: async (state, preview, valid) => {
      if (!state.track) return false;
      const started = await startTrack(state.track, false, state.queue, { state, preview, valid });
      if (!platformPlayback && started && valid()) setQueue(state.queue.map(item => item.id));
      return started;
    },
    clear: async previous => {
      if (platformPlayback) await platformPlayback.command("clear");
      ++playbackRequestRef.current;
      ++lyricRequestRef.current;
      listeningTrackerRef.current?.select();
      const media = activeMediaElementRef.current;
      media?.pause();
      media?.removeAttribute("src");
      media?.load();
      activeMediaElementRef.current = undefined;
      activeMediaTrackRef.current = undefined;
      setTrack({ title: t("player.demoTitle"), artist: t("player.demoArtist") });
      setLyrics(getDemoLyrics(language));
      setLyricState("missing");
      setActiveTrackId(undefined);
      setHasAudio(false);
      setPlaying(false);
      setDuration(0);
      setPosition(0);
      setQueue(previous.map(item => item.id));
    },
    failed: error => setOperationFailure(String(error)),
  };

  useEffect(() => {
    if (!queueOpen) { setQueueCanLocate(false); return; }
    const list = queueListRef.current;
    if (!list) return;
    const updateOverflow = () => setQueueCanLocate(list.scrollHeight > list.clientHeight + 1);
    updateOverflow();
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(list);
    return () => observer.disconnect();
  }, [queueOpen, queueTracks.length]);

  const locateCurrentQueueTrack = () => {
    const list = queueListRef.current;
    const item = activeQueueItemRef.current;
    if (!list || !item) return;
    const listBounds = list.getBoundingClientRect();
    const itemBounds = item.getBoundingClientRect();
    const targetTop = list.scrollTop + itemBounds.top - listBounds.top - (list.clientHeight - itemBounds.height) / 2;
    list.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
  };

  const revealTrack = (selected: LocalTrack) => {
    if (!selected.nativePath || !isTauriRuntime()) { setNotice("此歌曲没有可定位的本地文件"); return; }
    void revealDesktopTrack(selected.nativePath).catch((error) => setNotice(operationError(error, "无法打开文件位置")));
  };

  const updateTrackCover = async (selected: LocalTrack) => {
    if (!selected.nativePath || !isTauriRuntime()) { setNotice("此歌曲不支持更新本地封面"); return; }
    try {
      const source = presentation.android ? await pickAndroidCover() : await choosePlaylistCover("选择歌曲封面", t("library.imageFilter"));
      if (!source) return;
      const updated = await setDesktopTrackCover(selected.nativePath, source);
      if (!updated) throw new Error("歌曲不在媒体库中");
      const next = toLocalTrack(updated);
      setLibrary((items) => items.map((item) => item.id === next.id ? next : item));
      setNotice("歌曲封面已更新");
    } catch (error) { setOperationFailure(operationError(error, "更新封面失败")); }
  };

  const removeLibraryTrack = (selected: LocalTrack) => {
    setLibrary((items) => items.filter((item) => item.id !== selected.id));
    setQueue((items) => items.filter((id) => id !== selected.id));
    setActivePlaylistTrackIds((items) => items.filter((id) => id !== selected.id));
    if (selected.id === activeTrackId) {
      listeningTrackerRef.current?.end("removed");
      if (platformPlayback) void platformPlayback.command("clear").catch(error => setOperationFailure(String(error)));
      activeMediaElement()?.pause();
      setActiveTrackId(undefined);
      setHasAudio(false);
    }
    if (selected.nativePath && isTauriRuntime()) void removeUnavailableDesktopTrack(selected.nativePath).then(setPlaylists).catch((error) => setNotice(operationError(error, "从音乐库移除失败")));
    setNotice(`已从音乐库移除：${selected.title}`);
  };

  const removeUnavailableTrack = (failedTrack: LocalTrack, recoverPlayback: boolean, clearPlaybackWhenExhausted: boolean) => {
    if (handledUnavailableTrackIdsRef.current.has(failedTrack.id)) return;
    handledUnavailableTrackIdsRef.current.add(failedTrack.id);
    ++playbackRequestRef.current;

    const currentIndex = queueTracks.findIndex((item) => item.id === failedTrack.id);
    const nextTrack = currentIndex >= 0 ? queueTracks.slice(currentIndex + 1).find((item) => !handledUnavailableTrackIdsRef.current.has(item.id)) : undefined;
    const previousTrack = currentIndex >= 0 ? [...queueTracks.slice(0, currentIndex)].reverse().find((item) => !handledUnavailableTrackIdsRef.current.has(item.id)) : undefined;
    const recoveryTrack = recoverPlayback ? nextTrack ?? previousTrack : undefined;

    setQueue((items) => items.filter((id) => id !== failedTrack.id));
    if (failedTrack.externalOpenedAtMs) {
      setLibrary(items => items.map(item => item.id === failedTrack.id ? { ...item, available: false } : item));
      setNotice(language === "en" ? `Unavailable: ${failedTrack.title}. Relink it in Opened files.` : `文件暂不可用：${failedTrack.title}，可在「外部打开」中重新定位。`);
    } else {
      setLibrary(items => items.filter(item => item.id !== failedTrack.id));
      setNotice(t("notice.mediaUnavailable", { title: failedTrack.title }));
      if (failedTrack.nativePath && isTauriRuntime()) void removeUnavailableDesktopTrack(failedTrack.nativePath).then(setPlaylists).catch(() => undefined);
    }

    if (recoveryTrack) {
      void startTrack(recoveryTrack, true);
      return;
    }

    if (!clearPlaybackWhenExhausted) return;
    const media = activeMediaElementRef.current;
    media?.pause();
    media?.removeAttribute("src");
    media?.load();
    activeMediaTrackRef.current = undefined;
    activeMediaElementRef.current = undefined;
    setActiveTrackId(undefined);
    setHasAudio(false);
    setDuration(0);
    setPosition(0);
  };

  const handleUnavailableMedia = (media: HTMLMediaElement) => {
    const failedTrack = activeMediaTrackRef.current;
    if (annualPlayback.active || !failedTrack || media !== activeMediaElementRef.current) return;
    listeningTrackerRef.current?.end("error");
    // A codec error or an aborted WebView load must not delete an imported
    // document's library record while its app-private copy is still readable.
    if (platformMedia && media.error?.code === 1) return;
    if ((failedTrack.externalOpenedAtMs || platformMedia) && failedTrack.nativePath) {
      void isDesktopTrackAccessible(failedTrack.nativePath).then(accessible => {
        if (activeMediaTrackRef.current?.id !== failedTrack.id || activeMediaElementRef.current !== media) return;
        if (!accessible) removeUnavailableTrack(failedTrack, true, true);
        else { media.pause(); setPlaying(false); setNotice(language === "en" ? `Cannot decode or play ${failedTrack.title}; its file record has been kept.` : `无法解码或播放「${failedTrack.title}」，文件记录已保留。`); }
      }).catch(() => removeUnavailableTrack(failedTrack, true, true));
    } else removeUnavailableTrack(failedTrack, true, true);
  };

  mediaErrorHandlerRef.current = handleUnavailableMedia;

  const moveTrack = (direction: -1 | 1, naturalEnd = false) => {
    if (platformPlayback) {
      void platformPlayback.command(direction > 0 ? "next" : "previous").catch(error => setOperationFailure(String(error)));
      return;
    }
    const audio = activeMediaElement();
    if (!audio || !activeTrackId || !queueTracks.length) return;
    const currentIndex = queueTracks.findIndex((item) => item.id === activeTrackId);
    if (currentIndex < 0) return;
    if (direction === -1 && !naturalEnd && audio.currentTime > 3) {
      audio.currentTime = 0;
      setPosition(0);
      return;
    }
    if (annualPlayback.active) {
      if (!annualPlayback.canAdvance) return;
      const next = naturalEnd && loopMode === "single" ? currentIndex : (currentIndex + direction + queueTracks.length) % queueTracks.length;
      void annualPlayback.cue([...queueTracks.slice(next), ...queueTracks.slice(0, next)]);
      return;
    }
    if (naturalEnd) listeningTrackerRef.current?.end("ended");
    if (naturalEnd && loopMode === "single") {
      void startTrack(queueTracks[currentIndex], true, queueTracks, undefined, "repeat");
      return;
    }
    let nextIndex = currentIndex + direction;
    if (loopMode === "shuffle" && queueTracks.length > 1) {
      do { nextIndex = Math.floor(Math.random() * queueTracks.length); } while (nextIndex === currentIndex);
    }
    if (nextIndex < 0 || nextIndex >= queueTracks.length) {
      if (loopMode === "all" || loopMode === "shuffle") nextIndex = nextIndex < 0 ? queueTracks.length - 1 : 0;
      else {
        const currentTrack = queueTracks[currentIndex];
        if (currentTrack.nativePath && isTauriRuntime()) {
          void isDesktopTrackAccessible(currentTrack.nativePath)
            .then((accessible) => {
              if (activeMediaTrackRef.current?.id !== currentTrack.id) return;
              if (!accessible) removeUnavailableTrack(currentTrack, true, true);
              else {
                audio.pause();
                setNotice(naturalEnd ? t("notice.queueFinished") : t("notice.queueBoundary"));
              }
            })
            .catch(() => removeUnavailableTrack(currentTrack, true, true));
        } else {
          audio.pause();
          setNotice(naturalEnd ? t("notice.queueFinished") : t("notice.queueBoundary"));
        }
        return;
      }
    }
    void startTrack(queueTracks[nextIndex], true, queueTracks, undefined, loopMode === "shuffle" ? "shuffle" : naturalEnd ? "auto" : "queue");
  };

  useEffect(() => { moveTrackRef.current = moveTrack; });

  useEffect(() => {
    menuActionsRef.current = (action) => {
      const openBrowse = async (destination: "settings" | "list") => {
        await navigateToPage(destination);
        if (destination === "list") setMacSearchRequest(value => value + 1);
      };
      if (action === "select-all") {
        const active = document.activeElement;
        if (active?.closest(".mac-track-table")) window.dispatchEvent(new Event("nanomusic:select-all-tracks"));
        else if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) active.select();
        else document.execCommand("selectAll");
      }
      if (action === "settings") {
        void openBrowse("settings");
      }
      if (action === "check-updates") {
        void openBrowse("settings").then(() => {
          window.setTimeout(() => window.dispatchEvent(new Event("nanomusic:trigger-update-check")), 180);
        });
      }
      if (action === "search") void openBrowse("list");
      if (action === "open-audio") void chooseAudio();
      if (action === "import-files") void importMacFiles();
      if (action === "import-music") void importMusic();
    };
  });

  const [availableUpdate, setAvailableUpdate] = useState<UpdateCheckResult>();

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        const enabled = await readAutoCheckUpdates();
        if (!enabled || cancelled) return;
        const lastCheck = await readLastUpdateCheckAt();
        if (lastCheck && Date.now() - lastCheck < STARTUP_CHECK_INTERVAL_MS) return;
        const result = await checkAppUpdate();
        if (cancelled || result?.status !== "available" || !result.latestVersion) return;
        const dismissed = await readDismissedUpdateVersion();
        if (dismissed === result.latestVersion) return;
        setAvailableUpdate(result);
      })().catch(() => undefined);
    }, 4500);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let stopListening: (() => void) | undefined;
    void listen<string>("nanomusic://menu-control", ({ payload }) => {
      menuActionsRef.current(payload);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stopListening = unlisten;
    }).catch(() => undefined);
    return () => { disposed = true; stopListening?.(); };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let stopListening: (() => void) | undefined;
    void listen<string>("nanomusic://tray-control", ({ payload }) => {
      if (payload === "toggle-play") togglePlayRef.current();
      if (payload === "previous") moveTrackRef.current(-1, false);
      if (payload === "next") moveTrackRef.current(1, false);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stopListening = unlisten;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      stopListening?.();
    };
  }, []);

  // Activate playback before declaring system commands. WKWebView can accept
  // JS handlers before its OS listener exists, losing those early capabilities.
  // Republish on playback/track changes, after metadata and state are current.
  useEffect(() => {
    if (platformPlayback || !("mediaSession" in navigator)) return;
    const activeTrack = library.find((item) => item.id === activeTrackId);
    const metadata = hasAudio && typeof MediaMetadata !== "undefined"
      ? new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: activeTrack?.album,
        artwork: activeTrack?.coverUrl ? [{ src: activeTrack.coverUrl }] : undefined,
      })
      : null;
    return syncSystemMediaSession(navigator.mediaSession, {
      metadata, playbackState: hasAudio ? (playing ? "playing" : "paused") : "none",
    }, () => systemMediaHandlerRef.current);
  }, [activeTrackId, hasAudio, library, playing, track, platformPlayback]);

  const currentTime = hasAudio ? position + lyricOffset : position % (getDemoLyrics(language).length * 3.8);
  const activeTrack = library.find((item) => item.id === activeTrackId);
  const canMatchLyrics = lyricState === "missing" && !activeIsVideo && Boolean(activeTrack?.nativePath) && isTauriRuntime();
  const lyricIndex = lyricIndexAt(lyrics, currentTime);
  const showInlineLyricMatch = canMatchLyrics && hasAudio && !activeIsVideo;
  const showInlinePlatformLyrics = presentation.inlineLyricActions && Boolean(platformMedia) && hasAudio && !activeIsVideo;
  const hasInlineNoticeAction = showInlineLyricMatch || showInlinePlatformLyrics;
  const isGenericPlaybackNotice = !notice || notice === t("player.playingNotice") || notice === t("player.audioLoaded") || notice === t("player.audioSelected");
  const noticeText = (showInlineLyricMatch || (presentation.inlineLyricActions && hasAudio && !activeIsVideo)) && lyricState === "missing" && isGenericPlaybackNotice
    ? t("lyrics.missing")
    : notice;
  const noticeSeparator = noticeText && hasInlineNoticeAction
    ? (noticeText === t("lyrics.missing") ? (language === "en" ? ", " : "，") : " · ")
    : "";

  const currentLyric = lyrics[lyricIndex]?.text ?? (hasAudio ? lyricState === "loading" ? t("player.lyricLoading") : lyricState === "missing" && showMissingLyricNotice && !presentation.inlineLyricActions ? t("player.lyricMissing") : "" : "");
  const progress = duration ? Math.min(position / duration, 1) : 0;
  const visualSelection = resolveVisualSelection(visualRegistry, {
    theme: effectiveTheme,
    externalId: wallpaperEngineEnabled ? activeExternalVisualId : undefined, reduceMotion,
    macReducedMotion: Boolean(isMac && macPerformance.policy?.reducedMotion),
    viewportVersion: visualViewportVersion,
  });

  const themeFrame = {
    analysisRef, lyrics, lyricIndex, lyricOffset, text: currentLyric,
    lyricClock: { time: currentTime, running: playing || !hasAudio },
    track: { ...track, album: activeTrack?.album }, trackId: activeTrackId,
    playing, position, duration, sceneAudioIntensity, coverUrl: activeTrack?.coverUrl,
    macVideoPlayback: desktopPlatform?.platform === "macos",
    independentWallpaperPlayback: presentation.independentWallpaperPlayback,
    onPointerActivity: revealPointerActivity,
  };
  const themeReducedMotion = reduceMotion || Boolean(isMac && macPerformance.policy?.reducedMotion);
  const controlSkin = installedSkin ? installedSkin.package.coexistence?.skins.get(desiredTheme.skin!.id) : undefined;
  const interfacePlugin = desiredTheme.enabled.skin ? themeManager.availableInterfaceTheme(desiredTheme.skin) : undefined;
  const interfaceTheme = interfacePlugin?.theme;
  const interfaceAppearance = interfaceThemeAppearance(interfaceTheme);
  const interfaceBackground = useInterfaceImage(
    interfaceTheme?.background ? desiredTheme.skin?.packageId : undefined,
    interfacePlugin?.digest,
    interfaceTheme?.id,
  );
  const themeAccent = interfaceTheme?.palette.accent ?? interfaceThemeAccent(controlSkin);
  const control = (slot: import("./extensions/adapters/controlAppearance").ControlSlot) => controlAppearance(controlSkin,slot,themeReducedMotion);
  const effectRunKey=installedEffect ? JSON.stringify([desiredTheme.effect,installedEffect.version.digest,installedEffect.version.grants,installedEffect.version.settings,themeSnapshot.state.generation]) : null;
  const lyricsRunKey=installedLyrics ? JSON.stringify([desiredTheme.lyrics,installedLyrics.version.digest,installedLyrics.version.grants,installedLyrics.version.settings,themeSnapshot.state.generation]) : null;
  const pluginLyricsAllowed = !visualSelection.staticLyrics && visualSelection.visual.lyricMode !== "integrated";
  const effectiveThemeKey = JSON.stringify({skin:(installedSkin || interfacePlugin) ? desiredTheme.skin : null,effect:installedEffect && installedEffectReady===effectRunKey ? desiredTheme.effect : null,lyrics:installedLyrics && pluginLyricsAllowed && installedLyricsReady===lyricsRunKey ? desiredTheme.lyrics : null,safeMode:themeSnapshot.state.safeMode});
  useEffect(() => { if (!isTauriRuntime() || themeSnapshot.readOnly) return; void themeManager.mutate("effective",{value:JSON.parse(effectiveThemeKey)}).catch(() => undefined); }, [effectiveThemeKey]);
  const switchTheme = (nextTheme: ThemeId) => {
    const item = findVisual(visualRegistry, nextTheme);
    setActiveExternalVisualId(undefined);
    setTheme(nextTheme);
    setVisualMode(nextTheme);
    setReduceMotion(false);
    setNotice(t("notice.switchedEffect", { name: item?.source === "builtin" ? t(item.labelKey) : t("theme.spatial") }));
  };

  const switchVisualChoice = (nextVisual: string) => {
    const visual = findVisual(visualRegistry, nextVisual);
    if (!visual) return;
    if (visual.source === "builtin") { switchTheme(visual.builtinId); return; }
    setActiveExternalVisualId(visual.resource.id);
    setVisualMode(visual.legacyId);
    setReduceMotion(false);
    setNotice(t("notice.switchedEffect", { name: visual.resource.title }));
  };

  const switchVisualMode = (nextMode: VisualMode) => {
    if (nextMode === "auto") {
      setVisualMode("auto");
      setNotice(t("notice.autoVisualEnabled"));
      return;
    }
    switchVisualChoice(nextMode);
  };

  const applyExternalVisualKinds = (kinds: readonly ExternalVisualKind[]) => {
    const normalized = normalizeExternalVisualKinds(kinds);
    setExternalVisualKinds(normalized);
    const active = indexedExternalVisuals.find((resource) => resource.id === activeExternalVisualId);
    if (active && !normalized.includes(active.kind)) switchTheme("spatial");
    return normalized;
  };

  const addVisualLibrary = async (kinds: ExternalVisualKind[] = externalVisualKinds) => {
    try {
      const normalized = normalizeExternalVisualKinds(kinds);
      const resources = await chooseAndScanVisualDirectory(t("dialog.chooseVisualDirectory"), normalized);
      if (!resources) return;
      applyExternalVisualKinds(normalized);
      const libraries = await listVisualLibraries();
      setExternalVisuals(resources);
      setVisualLibraries(libraries);
      setVisualLibraryStatus(t("visual.scanComplete", { count: resources.length }));
    } catch (error) { setVisualLibraryStatus(operationError(error, t("visual.scanFailed"))); }
  };

  const refreshVisualLibraries = async (kinds: ExternalVisualKind[] = externalVisualKinds) => {
    const normalized = applyExternalVisualKinds(kinds);
    setVisualLibraryStatus(t("visual.scanning"));
    try {
      const resources = await syncVisualLibraries(normalized);
      const libraries = await listVisualLibraries();
      setExternalVisuals(resources);
      setVisualLibraries(libraries);
      setVisualLibraryStatus(t("visual.scanComplete", { count: resources.length }));
    } catch (error) { setVisualLibraryStatus(operationError(error, t("visual.updateFailed"))); }
  };

  const deleteVisualLibrary = async (directory: string) => {
    try {
      const resources = await removeVisualLibrary(directory);
      setExternalVisuals(resources);
      setVisualLibraries(await listVisualLibraries());
      if (activeExternalVisualId && !resources.some((item) => item.id === activeExternalVisualId)) switchTheme("spatial");
      setVisualLibraryStatus(t("visual.removed"));
    } catch (error) { setVisualLibraryStatus(operationError(error, t("visual.removeFailed"))); }
  };

  const toggleFullscreen = async () => {
    try {
      if (desktopPlatform?.platform === "macos") {
        const appWindow = getCurrentWindow();
        await appWindow.setFullscreen(!(await appWindow.isFullscreen()));
        return;
      }
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setNotice(t("player.fullscreenUnsupported"));
    }
  };

  const minimizePlayerTo = (destination: Exclude<AppPage, "player">) => {
    if (playerTransition === "minimizing") return;
    setQueueOpen(false);
    setMoreOpen(false);
    setEffectsOpen(false);
    setPlayerTransition("minimizing");
    setPage(destination);
    if (pageTransitionTimerRef.current) window.clearTimeout(pageTransitionTimerRef.current);
    pageTransitionTimerRef.current = window.setTimeout(() => {
      setPlayerTransition("idle");
      pageTransitionTimerRef.current = null;
    }, 280);
  };

  const navigateToPage = async (destination: AppPage) => {
    if (page !== "player" || destination === "player") {
      setPage(destination);
      return;
    }
    if (isMac && fullscreenActive) {
      try { await getCurrentWindow().setFullscreen(false); } catch { /* Keep navigation available. */ }
    }
    minimizePlayerTo(destination);
  };

  useEffect(() => {
    if (!presentation.android) return;
    const back = (event: Event) => {
      if (event.defaultPrevented) return;
      if (lyricMatchOpen) setLyricMatchOpen(false);
      else if (effectsOpen) { setEffectsOpen(false); revealControls(); }
      else if (playerPopover) setPlayerPopover(null);
      else if (page !== "home") void navigateToPage("home");
      else return;
      event.preventDefault();
    };
    window.addEventListener("nanomusic:android-back", back);
    return () => window.removeEventListener("nanomusic:android-back", back);
  });

  const pickAndroidCover = async () => {
    const result = await invoke<{ path?: string }>("android_media", { request: { op: "pickCoverImage" } });
    return result.path;
  };

  const pickPlaylistCover = async () => {
    try {
      if (presentation.android) return await pickAndroidCover();
      return await choosePlaylistCover(t("dialog.choosePlaylistCover"), t("library.imageFilter"));
    } catch (error) {
      setOperationFailure(operationError(error, t("playlist.cover")));
      throw error;
    }
  };

  const restorePlayerFromDock = () => {
    if (playerTransition === "restoring") return;
    setPage("player");
    setPlayerTransition("restoring");
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      setPlayerTransition("idle");
      if (visualRefreshTimerRef.current) window.clearTimeout(visualRefreshTimerRef.current);
      visualRefreshTimerRef.current = window.setTimeout(() => {
        setVisualViewportVersion((version) => version + 1);
        visualRefreshTimerRef.current = null;
      }, 300);
    }));
  };

  const continueListening = (selected: LocalTrack) => {
    if (selected.id === activeTrackId && hasAudio) {
      if (activeMediaElement()?.paused) void togglePlay();
    } else {
      playTrack(selected);
    }
    restorePlayerFromDock();
  };

  useEffect(() => () => {
    if (pageTransitionTimerRef.current) window.clearTimeout(pageTransitionTimerRef.current);
    if (visualRefreshTimerRef.current) window.clearTimeout(visualRefreshTimerRef.current);
  }, []);

  const handleWindowDragStart = (event: MouseEvent<HTMLElement>) => {
    if ((!desktopPlatform?.isWindows && !isMac) || event.button !== 0 || fullscreenActive) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest(interactiveWindowTargets)) return;
    if (isMac && (page !== "player" || !target.closest(".player-drag-region, .topbar"))) return;
    if (window.getSelection()?.toString()) return;
    void getCurrentWindow().startDragging().catch(() => undefined);
  };

  const macQueueIndex = queueTracks.findIndex(item => item.id === activeTrackId);
  const macCanPrevious = hasAudio && macQueueIndex >= 0 && (macQueueIndex > 0 || queueTracks.length > 1 && (loopMode === "all" || loopMode === "shuffle") || position > 3);
  const macCanNext = hasAudio && macQueueIndex >= 0 && (macQueueIndex < queueTracks.length - 1 || queueTracks.length > 1 && (loopMode === "all" || loopMode === "shuffle"));
  useEffect(() => {
    if (desktopPlatform?.platform !== "macos") return;
    void emit("nanomusic://playback-state", { hasAudio, canPrevious: macCanPrevious, canNext: macCanNext }).catch(() => undefined);
  }, [desktopPlatform?.platform, hasAudio, macCanPrevious, macCanNext]);

  const macSettingsSnapshot: MacSettingsSnapshot = { themeAccent, interfaceTheme, visualMode, wallpaperEngineEnabled, reduceMotion, sceneAudioIntensity, artistImageOnline, lastFmApiKey, fanartApiKey, hideDelay, sleepTimerMinutes, language, libraryFolders, libraryStatus: macImporting ? t("library.scanning") : libraryStatus, visualLibraries, externalVisuals, externalVisualKinds, visualLibraryStatus, externalDisclaimerAccepted, macRenderMode, macSceneRenderScale, macVideoCompatibilityEnabled, macVideoCompatibilitySummary: macVideoCompatibility.summary, macVisualSystem: macPerformance.system, macVisualPolicy: macPerformance.policy };
  useEffect(() => {
    macSettingsSnapshotRef.current = preferencesReady ? macSettingsSnapshot : undefined;
    macSettingsHandlerRef.current = async command => {
      if (command.action === "open-extension-page") {
        if (command.page !== "themes" && command.page !== "plugins") return;
        await navigateToPage(command.page);
        await getCurrentWindow().show();
        await getCurrentWindow().setFocus();
        return;
      }
      if (command.action === "preference") {
        const value = command.value;
        switch (command.key) {
          case "visualMode": if (typeof value === "string") switchVisualMode(value as VisualMode); break;
          case "wallpaperEngineEnabled": if (typeof value === "boolean") setWallpaperEngineEnabled(value); break;
          case "reduceMotion": if (typeof value === "boolean") setReduceMotion(value); break;
          case "macVideoCompatibilityEnabled": if (typeof value === "boolean") setMacVideoCompatibilityEnabled(value); break;
          case "macSceneRenderScale": if (value === 0 || value === 2 || value === 3 || value === 4) setMacSceneRenderScale(value); break;
          case "macRenderMode": if (value === "auto" || value === "quality" || value === "energy") setMacRenderMode(value); break;
          case "sceneAudioIntensity": if (["off", "subtle", "balanced", "strong"].includes(String(value))) setSceneAudioIntensity(value as SceneAudioIntensity); break;
          case "artistImageOnline": if (typeof value === "boolean") setArtistImageOnline(value); break;
          case "lastFmApiKey": if (typeof value === "string") setLastFmApiKey(value); break;
          case "fanartApiKey": if (typeof value === "string") setFanartApiKey(value); break;
          case "hideDelay": if (value === null || [3000,6000].includes(Number(value))) setHideDelay(value as number | null); break;
          case "sleepTimerMinutes": if ([0,15,30,45,60].includes(Number(value))) setSleepTimerMinutes(Number(value)); break;
          case "language": if (value === "en" || value === "zh-CN") setLanguage(value); break;
          case "externalDisclaimerAccepted": if (value === true) { setExternalDisclaimerAccepted(true); await writePreference("externalDisclaimerAccepted",true); } break;
        }
      } else if (command.action === "import-paths") {
        macImportChainRef.current = macImportChainRef.current.then(() => macDropHandlerRef.current(command.paths));
        await macImportChainRef.current;
      } else if (command.action === "sync-library") await syncLibrary();
      else if (command.action === "remove-library") await removeLibraryFolder(command.path);
      else if (command.action === "sync-visuals") await refreshVisualLibraries(command.kinds);
      else if (command.action === "remove-visuals") await deleteVisualLibrary(command.path);
      else if (command.action === "reload-visuals") {
        const [resources, folders] = await Promise.all([listExternalVisualResources(),listVisualLibraries()]);
        setExternalVisuals(resources); setVisualLibraries(folders);
      }
    };
    systemMediaHandlerRef.current = (action, requestedPosition) => {
      const media = activeMediaElement();
      if (!hasAudio || !media) return;
      if (action === "toggle" || action === "play" && media.paused || action === "pause" && !media.paused) void togglePlay();
      else if (action === "next") moveTrack(1,false);
      else if (action === "previous") moveTrack(-1,false);
      else if (action === "stop") { media.pause(); media.currentTime=0; setPosition(0); }
      else if (action === "seek" && Number.isFinite(requestedPosition) && duration > 0) {
        media.currentTime = Math.max(0,Math.min(duration,requestedPosition)); setPosition(media.currentTime);
      }
    };
  });
  useEffect(() => {
    if (desktopPlatform?.platform !== "macos") return;
    let disposed = false;
    const stops: (() => void)[] = [];
    const add = (stop: () => void) => { if (disposed) stop(); else stops.push(stop); };
    void (async () => {
      add(await listen("nanomusic://settings-request", () => { const state = macSettingsSnapshotRef.current; if (state) void emitTo("mac-settings","nanomusic://settings-state",state); }));
      add(await listen<MacSettingsCommand>("nanomusic://settings-command", event => { void macSettingsHandlerRef.current(event.payload).catch(error => { void emitTo("mac-settings","nanomusic://settings-error",String(error)); if(macSettingsSnapshotRef.current) void emitTo("mac-settings","nanomusic://settings-state",macSettingsSnapshotRef.current); }); }));
      add(await listen<{action:string;position:number}>("nanomusic://media-command", event => systemMediaHandlerRef.current(event.payload.action,event.payload.position)));
    })().catch(error => setNotice(String(error)));
    return () => { disposed = true; stops.forEach(stop => stop()); };
  }, [desktopPlatform?.platform]);
  useEffect(() => {
    if (desktopPlatform?.platform === "macos" && preferencesReady) void emitTo("mac-settings","nanomusic://settings-state",macSettingsSnapshot).catch(() => undefined);
  }, [themeAccent, interfaceTheme, desktopPlatform?.platform, preferencesReady, visualMode, wallpaperEngineEnabled, reduceMotion, sceneAudioIntensity, artistImageOnline, lastFmApiKey, fanartApiKey, hideDelay, sleepTimerMinutes, language, libraryFolders, libraryStatus, macImporting, visualLibraries, externalVisuals, externalVisualKinds, visualLibraryStatus, externalDisclaimerAccepted, macRenderMode, macSceneRenderScale, macVideoCompatibilityEnabled, macVideoCompatibility.summary, macPerformance.system.visible, macPerformance.system.reduceMotion, macPerformance.system.lowPower, macPerformance.system.scaleFactor, macPerformance.policy?.active, macPerformance.policy?.fps, macPerformance.policy?.pixelRatio, macPerformance.policy?.reducedMotion]);
  const macMediaSecond = Math.floor(position);
  useEffect(() => {
    if (desktopPlatform?.platform !== "macos" || "mediaSession" in navigator) return;
    let coverPath: string | undefined;
    if (activeTrack?.coverUrl) {
      try { const url = new URL(activeTrack.coverUrl); if (url.protocol === "asset:" || url.hostname === "asset.localhost") coverPath = decodeURIComponent(url.pathname); } catch { /* A non-local cover is omitted. */ }
    }
    void invoke("update_macos_now_playing", { state: { hasAudio, playing, title:track.title, artist:track.artist, album:activeTrack?.album ?? "", duration, position, coverPath, video:Boolean(activeIsVideo), canPrevious:macCanPrevious, canNext:macCanNext, queueIndex:Math.max(0,macQueueIndex), queueCount:queueTracks.length } }).catch(error => console.error("macOS Now Playing:",error));
  }, [desktopPlatform?.platform, hasAudio, playing, activeTrackId, track.title, track.artist, activeTrack?.album, activeTrack?.coverUrl, duration, macMediaSecond, activeIsVideo, macCanPrevious, macCanNext, macQueueIndex, queueTracks.length]);

  const macTrackActions = desktopPlatform?.platform === "macos" ? {
    playlists,
    onImportFiles: importMacFiles,
    onTogglePlay: () => { void togglePlay(); },
    onQueue: (tracks: LocalTrack[], next: boolean) => {
      setQueue(current => {
        const selectedIds = new Set(tracks.map(track => track.id));
        const retained = current.filter(id => !selectedIds.has(id) || id === activeTrackId);
        const additions = tracks.filter(track => track.id !== activeTrackId).map(track => track.id);
        const index = retained.indexOf(activeTrackId ?? "");
        return next ? [...retained.slice(0, index + 1), ...additions, ...retained.slice(index + 1)] : [...retained, ...additions];
      });
      setNotice(language === "en" ? `Added ${tracks.length} songs to queue` : `已将 ${tracks.length} 首歌曲加入队列`);
    },
    onSetFavorites: async (tracks: LocalTrack[], favorite: boolean) => {
      for (const track of tracks) if (track.nativePath) await persistDesktopFavorite(track.nativePath, favorite);
      const ids = new Set(tracks.map(track => track.id));
      setLibrary(current => current.map(track => ids.has(track.id) ? { ...track, favorite, favoriteAtMs: favorite ? track.favoriteAtMs ?? Date.now() : undefined } : track));
    },
    onAddToPlaylist: async (playlistId: number, tracks: LocalTrack[]) => {
      const existing = await getDesktopPlaylistTracks(playlistId);
      const paths = [...new Set([...existing.map(track => track.path), ...tracks.flatMap(track => track.nativePath ? [track.nativePath] : [])])];
      setPlaylists(await replaceDesktopPlaylistTracks(playlistId, paths));
      if (activePlaylist?.id === playlistId) setActivePlaylistTrackIds(paths);
      setNotice(language === "en" ? "Added to playlist" : "已添加到歌单");
    },
    onRemoveLibrary: async (tracks: LocalTrack[]) => {
      for (const track of tracks) {
        if (track.nativePath) setPlaylists(await removeUnavailableDesktopTrack(track.nativePath));
        const id = track.id;
        setLibrary(current => current.filter(item => item.id !== id));
        setQueue(current => current.filter(item => item !== id));
        setActivePlaylistTrackIds(current => current.filter(item => item !== id));
        if (id === activeTrackId) { activeMediaElement()?.pause(); setActiveTrackId(undefined); setHasAudio(false); }
      }
      setNotice(language === "en" ? "Removed from library; original files preserved" : "已从音乐库移除，原始文件保留");
    },
  } : undefined;

  const BrowseComponent = desktopPlatform?.platform === "macos" ? MacBrowseViews : BrowseViews;

  const shellClassName = [
    "player-shell",
    presentation.android ? "is-android" : "",
    androidLandscape ? "is-android-landscape" : "",
    desktopPlatform?.isWindows ? "is-windows" : "",
    desktopPlatform?.platform === "macos" ? "is-macos" : "",
    isMac && macPerformance.policy?.reducedMotion ? "mac-motion-reduced" : "",
    isMac && !macPerformance.policy?.active ? "mac-visual-suspended" : "",
    desktopPlatform?.platform === "macos" && fullscreenActive ? "is-native-fullscreen" : "",
    desktopPlatform?.isWindows && desktopPlatform.build >= 22_000 ? "is-windows-11" : "",
    page === "player" || playerTransition === "minimizing" ? "is-player-page" : "is-browse-page",
    fullscreenActive && cursorHidden ? "is-cursor-hidden" : "",
  ].filter(Boolean).join(" ");

  const closeQueue = () => { setQueueOpen(false); revealControls(); };
  const toggleEffectPicker = () => { setPlayerPopover(null); setQueueOpen(false); setMoreOpen(false); setEffectsOpen((open) => !open); };
  const queueDrawer = queueOpen && !androidLandscape ? (
    <aside role={presentation.android ? "dialog" : undefined} aria-modal={presentation.android || undefined} className="queue-drawer" aria-label={t("controls.queue")}>
      <header><span>{t("controls.queue")}</span><button onClick={closeQueue} aria-label={t("controls.closeQueue")}><PlayerIcon name="close" /></button></header>
      <p>{t("list.songsCount", { count: queueTracks.length })} · {t(`loopMode.${loopMode}`)}</p>
      <div className="queue-list" ref={queueListRef}>{queueTracks.map((item, index) => <button ref={item.id === activeTrackId ? activeQueueItemRef : undefined} key={item.id} className={item.id === activeTrackId ? "queue-item active" : "queue-item"} onClick={() => { void startTrack(item); setQueueOpen(false); }}><span className={item.id === activeTrackId && playing ? "now-playing" : undefined}>{item.id === activeTrackId && playing ? <NowPlayingIcon /> : index + 1}</span><span><strong>{item.title}</strong><small>{item.artist}</small></span></button>)}</div>
      {queueCanLocate && activeTrackId && <button className="queue-locate-button" onClick={locateCurrentQueueTrack} aria-label={t("list.locateCurrent")} title={t("list.locateCurrent")}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /></svg></button>}
      {!queueTracks.length && <div className="queue-empty">{t("queue.empty")}</div>}
    </aside>
  ) : null;

  return (
    <main className={shellClassName} style={interfaceThemeStyle(themeAccent, interfaceTheme, interfaceBackground)} data-interface-font={interfaceTheme?.font} data-interface-text={interfaceTheme?.textSize} data-interface-radius={interfaceTheme?.radius} data-interface-spacing={interfaceTheme?.spacing} data-interface-appearance={interfaceAppearance} data-interface-theme={themeAccent ? true : undefined} data-plugin-controls-active={controlSkin ? true : undefined} data-platform={desktopPlatform?.platform} data-windows-version={desktopPlatform?.version} onContextMenu={(event) => event.preventDefault()} onMouseDown={handleWindowDragStart} onPointerMove={revealPointerActivity} onPointerDown={revealPointerActivity}>
      {desktopPlatform?.isWindows && <WindowControls platform={desktopPlatform} language={language} />}
      <video ref={videoRef} className={(page === "player" || playerTransition === "minimizing") && activeIsVideo ? `video-player ${playerTransition === "idle" ? "" : `is-${playerTransition}`}` : "video-player is-hidden"} preload="metadata" playsInline onPlay={onVideoPlay} onPause={onVideoPause} onError={() => { if (videoRef.current) mediaErrorHandlerRef.current(videoRef.current); }} onLoadedMetadata={onVideoMetadata} onEnded={onVideoEnded} onSeeking={onVideoSeeking} onSeeked={onVideoSeeking} />
      {(page === "player" || playerTransition === "minimizing") && <section className={`player-page-layer ${playerTransition === "idle" ? "" : `is-${playerTransition}`}`}>
        {isMac && !fullscreenActive && <div className="player-drag-region" aria-hidden="true" />}
        {!activeIsVideo && <><div className="ambient ambient-one" /><div className="ambient ambient-two" /><VisualThemeHost selection={{...visualSelection,standaloneLyrics:visualSelection.standaloneLyrics && !(installedLyrics && pluginLyricsAllowed && installedLyricsReady===lyricsRunKey)}} frame={themeFrame}/></>}
        {installedEffect && desiredTheme.effect && <InstalledThemeHost reference={desiredTheme.effect} frame={themeFrame} reducedMotion={themeReducedMotion} onReady={ready=>setInstalledEffectReady(current=>ready?effectRunKey:current===effectRunKey?null:current)}/>}
        {installedLyrics && desiredTheme.lyrics && pluginLyricsAllowed && <InstalledThemeHost reference={desiredTheme.lyrics} frame={themeFrame} reducedMotion={themeReducedMotion} onReady={ready=>setInstalledLyricsReady(current=>ready?lyricsRunKey:current===lyricsRunKey?null:current)}/>}


        <header className={`topbar ${controlsVisible ? "" : "is-hidden"}${effectsOpen ? " has-effect-picker" : ""}`}>
          <div className="track-meta">
            <h1>{track.title}</h1>
            <p>{track.artist}</p>
          </div>
          <div className="top-actions">
            <button className="outline-button icon-only" onClick={() => minimizePlayerTo("home")} aria-label={t("nav.home")} title={t("nav.home")}><PlayerIcon name="home" /></button>
            {!androidLandscape && <button className="outline-button icon-only" onClick={() => { setEffectsOpen(false); setQueueOpen((open) => !open); }} aria-label={t("controls.queue")} aria-expanded={queueOpen} title={`${t("controls.queue")} (${queueTracks.length})`}><PlayerIcon name="queue" /></button>}
            {androidLandscape && !activeIsVideo && <button className="outline-button icon-only" onClick={toggleEffectPicker} aria-label={t("controls.effectSwitcher")} aria-expanded={effectsOpen} aria-controls="effect-picker" title={t("controls.effectSwitcher")}><PlayerIcon name="effects" /></button>}
            {presentation.moreMenu && <div className="more-wrap"><button className="outline-button icon-only" onClick={() => setMoreOpen((open) => !open)} aria-label={t("controls.moreOptions")} aria-expanded={moreOpen} title={t("controls.moreOptions")}><PlayerIcon name="more" /></button>{moreOpen && <div className="more-menu"><button onClick={() => { void navigateToPage("settings"); }}>{t("nav.settings")}</button><button onClick={() => { setReduceMotion((value) => !value); setMoreOpen(false); }}>{t("controls.reduceMotion")}：{reduceMotion ? t("controls.reduceMotionOn") : t("controls.reduceMotionOff")}</button></div>}</div>}
            {presentation.topLyricActions && platformMedia && hasAudio && <button className="outline-button" onClick={() => { void importPlatformLyrics(); }}>{language === "en" ? "Import lyrics" : "导入歌词"}</button>}
            {presentation.fullscreenButton && <button className="outline-button icon-only" onClick={() => { void toggleFullscreen(); }} aria-label={t("controls.fullscreen")} title={t("controls.fullscreen")}><PlayerIcon name="fullscreen" /></button>}
          </div>
        </header>



        {queueDrawer && (presentation.android
          ? <BrowseOverlay onClose={closeQueue}>
              <div className="queue-backdrop" aria-hidden="true" onClick={closeQueue} />
              {queueDrawer}
            </BrowseOverlay>
          : queueDrawer)}

        <div className={`notice ${presentation.inlineLyricActions ? "mobile-lyric-notice " : ""}${controlsVisible ? "" : "is-hidden"}`} onPointerEnter={hasInlineNoticeAction ? () => { overlayHoverRef.current = true; revealControls(); } : undefined} onPointerLeave={hasInlineNoticeAction ? () => { overlayHoverRef.current = false; revealControls(); } : undefined} onFocusCapture={hasInlineNoticeAction ? revealControls : undefined} onBlurCapture={hasInlineNoticeAction ? revealControls : undefined}>
          {hasInlineNoticeAction ? <>
            {noticeText && <span>{noticeText}{noticeSeparator}</span>}
            {showInlineLyricMatch && <button type="button" className="lyric-inline-action lyric-match-button" onClick={() => setLyricMatchOpen(true)}>{t("lyrics.match.title")}</button>}
            {showInlinePlatformLyrics && <button type="button" className="lyric-inline-action" onClick={() => { void importPlatformLyrics(); }}>{language === "en" ? "Import lyrics" : "导入歌词"}</button>}
          </> : noticeText}
        </div>
        <section ref={controlsRef} inert={effectsOpen || undefined} className={`controls ${controlsVisible ? "" : "is-hidden"}`} aria-label={t("controls.playback")} onPointerEnter={() => { overlayHoverRef.current = true; revealControls(); }} onPointerLeave={() => { overlayHoverRef.current = false; revealControls(); }} onFocusCapture={revealControls} onBlurCapture={revealControls}>
          <button {...control("previous")} className="player-control-button" title={t("controls.previous")} aria-label={t("controls.previous")} onClick={() => moveTrack(-1)} disabled={library.length < 2}><PlayerIcon name="previous" /></button>
          <button {...control(playing ? "pause" : "play")} className="play-button" onClick={togglePlay} aria-label={playing ? t("controls.pause") : t("controls.play")}><PlayerIcon name={playing ? "pause" : "play"} /></button>
          <button {...control("next")} className="player-control-button" title={t("controls.next")} aria-label={t("controls.next")} onClick={() => moveTrack(1)} disabled={library.length < 2}><PlayerIcon name="next" /></button>
          <div {...control("progress")} className="progress-wrap" role="slider" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={position} onClick={seek}>
            <div className="progress-track"><div className="progress-fill" style={{ width: `${progress * 100}%` }} /><div className="progress-thumb" style={{ left: `${progress * 100}%` }} /></div>
          </div>
          {!activeIsVideo && <div className="player-control-popover lyric-offset-control" ref={playerPopover === "offset" ? playerPopoverRef : undefined}>
            <button className="player-control-button" onClick={() => setPlayerPopover((open) => open === "offset" ? null : "offset")} aria-expanded={playerPopover === "offset"} aria-controls="lyric-offset-popover" aria-label={t("controls.lyricOffset", { value: `${lyricOffset > 0 ? "+" : ""}${lyricOffset.toFixed(1)}` })} title={t("controls.lyricOffset", { value: `${lyricOffset > 0 ? "+" : ""}${lyricOffset.toFixed(1)}` })}><PlayerIcon name="offset" /></button>
            {playerPopover === "offset" && <div id="lyric-offset-popover" className="player-popover lyric-offset-popover" role="group" aria-label={t("controls.lyricOffset", { value: lyricOffset.toFixed(1) })}>
              <button className="player-control-button" aria-label={t("controls.offsetMinus")} title={t("controls.offsetMinus")} onClick={() => { setLyricOffset((value) => Number((value - 0.5).toFixed(1))); revealControls(); }}><PlayerIcon name="minus" /></button>
              <output aria-live="polite">{lyricOffset > 0 ? "+" : ""}{lyricOffset.toFixed(1)}s</output>
              <button className="player-control-button" aria-label={t("controls.offsetPlus")} title={t("controls.offsetPlus")} onClick={() => { setLyricOffset((value) => Number((value + 0.5).toFixed(1))); revealControls(); }}><PlayerIcon name="plus" /></button>
            </div>}
          </div>}
          <button className="player-control-button loop-control" onClick={() => { const order: LoopMode[] = ["order", "all", "single", "shuffle"]; const next = order[(order.indexOf(loopMode) + 1) % order.length]; setLoopMode(next); if (platformPlayback) void platformPlayback.command("repeat", { repeatMode: next }).catch(error => setOperationFailure(String(error))); setNotice(t("notice.switchedLoopMode", { name: t(`loopMode.${next}`) })); }} aria-label={`${t("controls.switch")}：${t(`loopMode.${loopMode}`)}`} title={t(`loopMode.${loopMode}`)}><PlayerIcon name={loopMode} /></button>
          {!androidLandscape && !activeIsVideo && <button className={`player-control-button effect-control ${effectsOpen ? "is-active" : ""}`} onClick={toggleEffectPicker} aria-label={t("controls.effectSwitcher")} aria-expanded={effectsOpen} aria-controls="effect-picker" title={t("controls.effectSwitcher")}><PlayerIcon name="effects" /></button>}
          <div className="player-control-popover volume-control" ref={playerPopover === "volume" ? playerPopoverRef : undefined} onWheel={(event) => { const next = Math.max(0, Math.min(1, volume + (event.deltaY < 0 ? .05 : -.05))); setVolume(next); setMuted(next === 0); revealControls(); }}>
            <button {...control("volume")} className="player-control-button" onClick={() => setPlayerPopover((open) => open === "volume" ? null : "volume")} aria-label={t("controls.volume")} title={`${t("controls.volume")} ${Math.round((muted ? 0 : volume) * 100)}%`} aria-expanded={playerPopover === "volume"} aria-controls="volume-popover"><PlayerIcon name={muted || volume === 0 ? "muted" : "volume"} /></button>
            {playerPopover === "volume" && <div id="volume-popover" className="player-popover volume-popover" role="group" aria-label={t("controls.volume")}>
              <button className="player-control-button" onClick={() => setMuted((value) => !value)} aria-label={muted ? t("controls.unmute") : t("controls.mute")} title={muted ? t("controls.unmute") : t("controls.mute")}><PlayerIcon name={muted || volume === 0 ? "muted" : "volume"} /></button>
              <input {...control("volume")} aria-label={t("controls.volume")} aria-valuetext={`${Math.round((muted ? 0 : volume) * 100)}%`} type="range" min="0" max="1" step="0.01" value={muted ? 0 : volume} onChange={(event) => { const next = Number(event.target.value); setVolume(next); setMuted(next === 0); revealControls(); }} />
              <output>{Math.round((muted ? 0 : volume) * 100)}%</output>
            </div>}
          </div>
          {sleepTimerMinutes > 0 && <button className="timer-chip" onClick={() => changeSleepTimer(0)} title={t("controls.timerTitle")}>{t("controls.timer", { minutes: sleepTimerMinutes })}</button>}
          <span className="time-box">{readableTime(position)} / {readableTime(duration)}</span>
        </section>
        {!activeIsVideo && <EffectPicker open={effectsOpen} themes={visualChoices} theme={activeVisualChoiceId} reduceMotion={reduceMotion || Boolean(isMac && macPerformance.policy?.reducedMotion)} previewsActive={!isMac || Boolean(macPerformance.policy?.active)} language={language} onSelect={switchVisualChoice} onClose={() => { setEffectsOpen(false); revealControls(); }} />}
      </section>}
      {lyricMatchOpen && activeTrack && <LyricMatchDialog key={activeTrack.id} track={activeTrack} language={language} onClose={() => setLyricMatchOpen(false)} onSaved={(matchedLyrics) => { if (activeMediaTrackRef.current?.id !== activeTrack.id) return; setLyrics(isMac ? normalizeMacLyrics(matchedLyrics) : matchedLyrics); setLyricOffset(0); setLyricState("ready"); setNotice(t("lyrics.match.saved", { count: matchedLyrics.length })); }} />}
      {desktopPlatform?.platform === "macos" && macDropActive && <div className="mac-drop-overlay" role="status"><strong>{language === "en" ? "Drop to import Music" : "松开以导入音乐"}</strong><span>{language === "en" ? "Audio / video files or music folders · Original files stay in place" : "支持音频、视频文件和音乐文件夹 · 原始文件保留在原位"}</span></div>}
      {desktopPlatform?.platform === "macos" && macImporting && <div className="mac-import-progress" role="status">{language === "en" ? "Importing Music…" : "正在导入音乐…"}</div>}
      {desktopPlatform?.platform === "macos" && macImportFeedback && <div className="mac-import-result" role="status"><span>{macImportFeedback}</span><button onClick={() => setMacImportFeedback("")} aria-label={language === "en" ? "Dismiss import status" : "关闭导入提示"}>×</button></div>}
      {page !== "player" && <>
        <BrowseComponent annualPlayback={annualPlayback} themeSettings={<ThemeSettingsPage language={language} onManagePlugins={() => { void navigateToPage("plugins"); }} />}
          pluginSettings={<section className="settings-page plugin-settings-page"><ThemeManagerPanel language={language} lyricsBlocked={!pluginLyricsAllowed} embedded /></section>}
          showDownloader={hasEnabledDownloadPlugin(themeSnapshot)}
          sceneProjectSettings={SCENE_DIAGNOSTICS_ENABLED && <SceneProjectSettings embedded language={language} resource={visualSelection.visual.source === "external" ? visualSelection.visual.resource : undefined} />}
          externalFileActions={externalFileActions} macPerformanceSettings={isMac ? <MacPerformanceSettings snapshot={macSettingsSnapshot} onChange={setMacRenderMode} /> : undefined} macSceneSettings={isMac ? <MacSceneRenderSettings embedded snapshot={macSettingsSnapshot} onChange={setMacSceneRenderScale} /> : undefined} macVideoSettings={isMac ? <MacVideoCompatibilitySettings embedded snapshot={macSettingsSnapshot} onChange={setMacVideoCompatibilityEnabled} /> : undefined} macTrackActions={macTrackActions} macSearchRequest={macSearchRequest} page={page} library={library} playlists={playlists} activePlaylist={activePlaylist} activePlaylistTracks={activePlaylistTracks} activeSmartCollection={activeSmartCollectionView} smartCollectionCovers={smartCollectionCovers} playlistCovers={playlistCovers} homeHeroCoverUrls={homeHeroCoverIds.flatMap((id) => { const coverUrl = library.find((track) => track.id === id)?.coverUrl; return coverUrl ? [coverUrl] : []; })} artistAvatarUrls={artistAvatarUrls} recommendedArtists={artistRecommendations} currentTrackId={activeTrackId} playing={playing} visualMode={visualMode} wallpaperEngineEnabled={wallpaperEngineEnabled} reduceMotion={reduceMotion} sceneAudioIntensity={sceneAudioIntensity} artistImageOnline={artistImageOnline} lastFmApiKey={lastFmApiKey} fanartApiKey={fanartApiKey} hideDelay={hideDelay} sleepTimerMinutes={sleepTimerMinutes} language={language} libraryFolders={libraryFolders} libraryStatus={libraryStatus} visualLibraries={visualLibraries} externalVisuals={externalVisuals} externalVisualKinds={externalVisualKinds} visualLibraryStatus={visualLibraryStatus} externalDisclaimerAccepted={externalDisclaimerAccepted} onNavigate={destination => { void navigateToPage(destination); }} onOpenPlaylist={(playlistId) => { void openPlaylist(playlistId); }} onOpenSmartCollection={(kind) => { void openSmartCollection(kind); }} onOpenStats={() => setPage("stats")} onOpenArtist={openArtistCollection} onImport={() => { void importMusic(); }} onContinueListening={continueListening} onPlayTrack={(selected, sourceTracks, origin) => { void playTrack(selected, sourceTracks ?? library, origin ?? page); }} onPlayPlaylistTrack={(selected, sourceTracks) => { void playTrack(selected, sourceTracks ?? activePlaylistTracks, "playlist"); }} onPlaySmartTrack={(selected, sourceTracks) => { void playTrack(selected, sourceTracks ?? activeSmartCollectionTracks, activeSmartCollection?.kind ?? "smart"); }} onToggleFavorite={toggleFavorite} onRevealTrack={revealTrack} onUpdateTrackCover={(track) => { void updateTrackCover(track); }} onRemoveLibraryTrack={removeLibraryTrack} onCreatePlaylist={(title, description, cover, trackIds) => createPlaylist(title, description, cover, trackIds)} onUpdatePlaylist={updatePlaylist} onUpdatePlaylistTracks={updatePlaylistTracks} onDeletePlaylist={removePlaylist} onChoosePlaylistCover={pickPlaylistCover} onVisualMode={(mode) => switchVisualMode(mode as VisualMode)} onWallpaperEngineEnabled={setWallpaperEngineEnabled} onReduceMotion={setReduceMotion} onSceneAudioIntensity={setSceneAudioIntensity} onArtistImageOnline={setArtistImageOnline} onLastFmApiKey={setLastFmApiKey} onFanartApiKey={setFanartApiKey} onHideDelay={setHideDelay} onSleepTimer={changeSleepTimer} onLanguage={setLanguage} onAddLibraryFolder={() => { void importMusic(); }} onSyncLibrary={() => { void syncLibrary(); }} onRemoveLibraryFolder={(directory) => { void removeLibraryFolder(directory); }} onAddVisualLibrary={(kinds) => { void addVisualLibrary(kinds); }} onSyncVisualLibraries={(kinds) => { void refreshVisualLibraries(kinds); }} onRemoveVisualLibrary={(directory) => { void deleteVisualLibrary(directory); }} onAcceptExternalDisclaimer={() => { setExternalDisclaimerAccepted(true); void writePreference("externalDisclaimerAccepted", true); }} />
        {hasAudio && <div className="mini-player" role="button" tabIndex={0} onClick={restorePlayerFromDock} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); restorePlayerFromDock(); } }}>
          <CoverDot title={track.title} coverUrl={library.find((item) => item.id === activeTrackId)?.coverUrl} /><span className="mini-track-meta"><strong>{track.title}</strong><small>{track.artist}</small></span>
          <span className="mini-controls" onClick={(event) => event.stopPropagation()}>
            <button {...control("previous")} title={t("controls.previous")} aria-label={t("controls.previous")} disabled={library.length < 2} onClick={() => moveTrack(-1, false)}><PlayerIcon name="previous" /></button>
            <button {...control(playing ? "pause" : "play")} className="mini-play-toggle" title={playing ? t("controls.pause") : t("controls.play")} aria-label={playing ? t("controls.pause") : t("controls.play")} onClick={() => { void togglePlay(); }}><PlayerIcon name={playing ? "pause" : "play"} /></button>
            <button {...control("next")} title={t("controls.next")} aria-label={t("controls.next")} disabled={library.length < 2} onClick={() => moveTrack(1, false)}><PlayerIcon name="next" /></button>
          </span>
        </div>}
      </>}

      <input ref={audioInputRef} className="file-input" type="file" accept="audio/*" onChange={loadAudio} />
      {availableUpdate && (
        <AppUpdateBanner
          language={language}
          update={availableUpdate}
          onDismiss={() => setAvailableUpdate(undefined)}
          onOpenSettings={() => {
            setAvailableUpdate(undefined);
            void navigateToPage("settings").then(() => {
              window.setTimeout(() => window.dispatchEvent(new Event("nanomusic:trigger-update-check")), 180);
            });
          }}
        />
      )}
      {operationFailure && <div role="alert" className="operation-error"><span>{operationFailure}</span><button aria-label={language === "en" ? "Dismiss" : "关闭"} onClick={() => setOperationFailure(undefined)}>×</button></div>}
    </main>
  );
}

function WindowControls({ platform, language }: { platform: DesktopPlatform; language: SupportedLanguage }) {
  const [maximized, setMaximized] = useState(false);
  const windowLabel = language === "zh-CN" ? "窗口控制" : "Window controls";
  const appWindow = useMemo(() => getCurrentWindow(), []);

  useEffect(() => {
    let disposed = false;
    let stopResize: (() => void) | undefined;
    const syncMaximized = () => {
      void appWindow.isMaximized().then((value) => { if (!disposed) setMaximized(value); }).catch(() => undefined);
    };
    syncMaximized();
    void appWindow.onResized(syncMaximized).then((unlisten) => {
      if (disposed) unlisten();
      else stopResize = unlisten;
    }).catch(() => undefined);
    return () => { disposed = true; stopResize?.(); };
  }, [appWindow]);

  const toggleMaximize = async () => {
    await appWindow.toggleMaximize();
    setMaximized(await appWindow.isMaximized());
  };

  return <aside className="window-chrome" data-no-window-drag aria-label={`${windowLabel} · ${platform.version}`} title={platform.version}>
    <button type="button" className="window-control" aria-label={language === "zh-CN" ? "最小化到托盘" : "Minimize to tray"} title={language === "zh-CN" ? "最小化到托盘" : "Minimize to tray"} onClick={() => { void appWindow.hide(); }}><span className="window-icon minimize" aria-hidden="true" /></button>
    <button type="button" className="window-control" aria-label={maximized ? (language === "zh-CN" ? "还原窗口" : "Restore window") : (language === "zh-CN" ? "最大化" : "Maximize")} title={maximized ? (language === "zh-CN" ? "还原窗口" : "Restore window") : (language === "zh-CN" ? "最大化" : "Maximize")} onClick={() => { void toggleMaximize(); }}><span className={`window-icon ${maximized ? "restore" : "maximize"}`} aria-hidden="true" /></button>
    <button type="button" className="window-control close" aria-label={language === "zh-CN" ? "关闭到托盘" : "Close to tray"} title={language === "zh-CN" ? "关闭到托盘" : "Close to tray"} onClick={() => { void appWindow.hide(); }}><span className="window-icon close-icon" aria-hidden="true" /></button>
  </aside>;
}

function CoverDot({ coverUrl, title }: { coverUrl?: string; title?: string }) {
  const initial = title?.trim().slice(0, 1).toUpperCase();
  return <span className={`mini-cover${coverUrl ? " has-art" : ""}`}>{coverUrl ? <img src={coverUrl} alt="" /> : initial ? <span>{initial}</span> : <PlayerIcon name="music" />}</span>;
}
