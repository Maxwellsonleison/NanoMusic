import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, MouseEvent } from "react";
import SpatialLyricsTheme from "./themes/SpatialLyricsTheme";
import OceanGridTheme from "./themes/OceanGridTheme";
import ParticlesTheme from "./themes/ParticlesTheme";
import WaveTheme from "./themes/WaveTheme";
import SpectrumRingTheme from "./themes/SpectrumRingTheme";
import TunnelGridTheme from "./themes/TunnelGridTheme";
import MatrixEarthTheme from "./themes/MatrixEarthTheme";
import RainWindowTheme from "./themes/RainWindowTheme";
import ExternalVisualTheme from "./themes/ExternalVisualTheme";
import BrowseViews from "./BrowseViews";
import type { AppPage, LocalTrack, PlaylistCover, SmartCollectionCover } from "./BrowseViews";
import { demoLyrics, lyricIndexAt, parseLrc } from "./lib/lyrics";
import { readPreference, writePreference } from "./lib/preferences";
import { chooseDesktopAudio, isTauriRuntime } from "./lib/nativeDialog";
import { chooseAndScanDesktopDirectory, choosePlaylistCover, createDesktopPlaylist, deleteDesktopPlaylist, desktopMediaUrl, enrichDesktopArtistImage, enrichDesktopTrackMetadata, getDailyRecommendations, getDesktopPlaylistTracks, listDesktopLibrary, listDesktopLibraryFolders, listDesktopPlaylists, loadDesktopTrackLyrics, persistDesktopFavorite, recordDesktopPlayback, removeDesktopLibraryFolder, replaceDesktopPlaylistTracks, syncDesktopLibrary, updateDesktopPlaylist } from "./lib/desktopLibrary";
import type { DesktopLibraryFolder, DesktopLibraryTrack, DesktopPlaylist } from "./lib/desktopLibrary";
import { chooseAndScanVisualDirectory, listExternalVisualResources, listVisualLibraries, removeVisualLibrary, syncVisualLibraries, visualFileUrl } from "./lib/visualLibrary";
import type { ExternalVisualResource, VisualLibraryFolder } from "./lib/visualLibrary";
import type { AnalysisFrame, LyricLine, ThemeId } from "./types";

const themes: Array<{ id: ThemeId; label: string; detail: string }> = [
  { id: "spatial", label: "空间歌词", detail: "Three.js" },
  { id: "ocean", label: "海浪网格", detail: "Canvas" },
  { id: "wave", label: "波形", detail: "Canvas" },
  { id: "particles", label: "粒子", detail: "Canvas" },
  { id: "spectrum", label: "环形频谱", detail: "Canvas" },
  { id: "tunnel", label: "霓虹隧道", detail: "Three.js" },
  { id: "earth", label: "矩阵地球", detail: "Three.js" },
  { id: "rain", label: "下雨窗户", detail: "Video" },
];

const createFrame = (): AnalysisFrame => ({
  frequency: new Uint8Array(1024),
  timeDomain: new Uint8Array(1024),
  energy: 0,
  bass: 0,
  mid: 0,
  treble: 0,
  beat: 0,
});

type LoopMode = "order" | "all" | "single" | "shuffle";
type ExternalVisualMode = `external:${string}`;
type VisualMode = ThemeId | "auto" | ExternalVisualMode;
type VisualChoice = { id: ThemeId | ExternalVisualMode; label: string; detail: string; previewUrl?: string };

const loopLabels: Record<LoopMode, string> = {
  order: "顺序播放",
  all: "全部循环",
  single: "单曲循环",
  shuffle: "随机播放",
};

function readableTime(value: number) {
  if (!Number.isFinite(value)) return "00:00";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}

function fileNameToMeta(name: string) {
  const plain = name.replace(/\.[^.]+$/, "");
  const parts = plain.split(/\s+-\s+/);
  return parts.length > 1
    ? { artist: parts[0], title: parts.slice(1).join(" - ") }
    : { artist: "未知艺术家", title: plain };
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

function recommendedArtists(library: LocalTrack[]) {
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const dayKey = Math.floor(Date.now() / 86_400_000);
  const buckets = new Map<string, { trackCount: number; favorites: number; playCount: number; recentPlays: number; latest: number }>();
  for (const track of library) {
    const artist = track.artist.trim();
    if (!artist || artist === "未知艺术家") continue;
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
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const demoStartedRef = useRef(performance.now());
  const analysisRef = useRef<AnalysisFrame>(createFrame());
  const audioInputRef = useRef<HTMLInputElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const overlayHoverRef = useRef(false);
  const moveTrackRef = useRef<(direction: -1 | 1, naturalEnd?: boolean) => void>(() => undefined);
  const lyricRequestRef = useRef(0);
  const playbackRequestRef = useRef(0);
  const metadataEnrichmentTimerRef = useRef<number | null>(null);

  const [theme, setTheme] = useState<ThemeId>("spatial");
  const [visualMode, setVisualMode] = useState<VisualMode>("spatial");
  const [lyrics, setLyrics] = useState<LyricLine[]>(demoLyrics);
  const [lyricState, setLyricState] = useState<"ready" | "loading" | "missing">("ready");
  const [lyricOffset, setLyricOffset] = useState(0);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [hasAudio, setHasAudio] = useState(false);
  const [track, setTrack] = useState({ title: "未加载音频 · 演示模式", artist: "NanoMusic Demo" });
  const [controlsVisible, setControlsVisible] = useState(true);
  const [notice, setNotice] = useState("选择本地音频和 LRC，体验四个独立视觉主题");
  const [page, setPage] = useState<AppPage>("home");
  const [library, setLibrary] = useState<LocalTrack[]>([]);
  const [libraryFolders, setLibraryFolders] = useState<DesktopLibraryFolder[]>([]);
  const [playlists, setPlaylists] = useState<DesktopPlaylist[]>([]);
  const [activePlaylist, setActivePlaylist] = useState<DesktopPlaylist>();
  const [activePlaylistTracks, setActivePlaylistTracks] = useState<LocalTrack[]>([]);
  const [activeSmartCollection, setActiveSmartCollection] = useState<{ title: string; description: string; tracks: LocalTrack[]; kind?: "artist" }>();
  const [smartCollectionCovers, setSmartCollectionCovers] = useState<SmartCollectionCover>({});
  const [playlistCovers, setPlaylistCovers] = useState<PlaylistCover>({});
  const [homeHeroCoverIds, setHomeHeroCoverIds] = useState<string[]>([]);
  const [artistAvatarUrls, setArtistAvatarUrls] = useState<Record<string, string>>({});
  const [artistImageOnline, setArtistImageOnline] = useState(true);
  const [lastFmApiKey, setLastFmApiKey] = useState("");
  const [fanartApiKey, setFanartApiKey] = useState("");
  const [libraryStatus, setLibraryStatus] = useState("");
  const [visualLibraries, setVisualLibraries] = useState<VisualLibraryFolder[]>([]);
  const [externalVisuals, setExternalVisuals] = useState<ExternalVisualResource[]>([]);
  const [visualLibraryStatus, setVisualLibraryStatus] = useState("");
  const [externalDisclaimerAccepted, setExternalDisclaimerAccepted] = useState(false);
  const [activeExternalVisualId, setActiveExternalVisualId] = useState<string>();
  const [activeTrackId, setActiveTrackId] = useState<string>();
  const [reduceMotion, setReduceMotion] = useState(false);
  const [hideDelay, setHideDelay] = useState<number | null>(3000);
  const [queue, setQueue] = useState<string[]>([]);
  const [queueOpen, setQueueOpen] = useState(false);
  const [effectsOpen, setEffectsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [compactControlsOpen, setCompactControlsOpen] = useState(false);
  const [loopMode, setLoopMode] = useState<LoopMode>("all");
  const [volume, setVolume] = useState(0.72);
  const [muted, setMuted] = useState(false);
  const [sleepTimerMinutes, setSleepTimerMinutes] = useState(0);
  const [language, setLanguage] = useState("zh-CN");
  const [preferencesReady, setPreferencesReady] = useState(false);

  const visualChoices = useMemo<VisualChoice[]>(() => [
    ...themes,
    ...externalVisuals.map((resource) => ({
      id: `external:${resource.id}` as ExternalVisualMode,
      label: resource.title,
      detail: resource.kind === "web" ? "Wallpaper Web" : "Wallpaper Video",
      previewUrl: visualFileUrl(resource.previewPath),
    })),
  ], [externalVisuals]);
  const artistRecommendations = useMemo(() => recommendedArtists(library), [library]);
  const activeVisualChoiceId: ThemeId | ExternalVisualMode = activeExternalVisualId ? `external:${activeExternalVisualId}` : theme;
  const activeExternalVisual = externalVisuals.find((resource) => resource.id === activeExternalVisualId);

  const activeIsVideo = library.find((item) => item.id === activeTrackId)?.mediaKind === "video";
  const activeMediaElement = () => activeIsVideo ? videoRef.current : audioRef.current;

  const ensureAudioGraph = useCallback(() => {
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
        if (!overlayHoverRef.current) setControlsVisible(false);
      }, hideDelay);
    }
  }, [hideDelay, playing]);

  useEffect(() => {
    const audio = new Audio();
    audio.crossOrigin = "anonymous";
    audio.preload = "metadata";
    audio.volume = volume;
    audioRef.current = audio;
    const onPlay = () => { setPlaying(true); setNotice("正在播放 · 移动鼠标或轻触画面可呼出控件"); };
    const onPause = () => setPlaying(false);
    const onMetadata = () => {
      setDuration(audio.duration || 0);
    };
    const onEnded = () => moveTrackRef.current(1, true);
    const onSeeking = () => setPosition(audio.currentTime);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("loadedmetadata", onMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("seeking", onSeeking);
    audio.addEventListener("seeked", onSeeking);
    return () => {
      if (metadataEnrichmentTimerRef.current) window.clearTimeout(metadataEnrichmentTimerRef.current);
      audio.pause();
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("loadedmetadata", onMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("seeking", onSeeking);
      audio.removeEventListener("seeked", onSeeking);
      audioContextRef.current?.close();
      videoRef.current?.pause();
      objectUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    for (const media of [audioRef.current, videoRef.current]) {
      if (!media) continue;
      media.volume = volume;
      media.muted = muted;
    }
  }, [muted, volume]);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, select, textarea")) return;
      if (event.key.toLowerCase() === "m") {
        setMuted((value) => !value);
        revealControls();
      }
      if (event.key.toLowerCase() === "t" && page === "player" && !activeIsVideo) {
        setEffectsOpen((value) => !value);
        revealControls();
      }
      if (page === "player" && effectsOpen && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        const index = visualChoices.findIndex((item) => item.id === activeVisualChoiceId);
        const direction = event.key === "ArrowRight" ? 1 : -1;
        const item = visualChoices[(Math.max(0, index) + direction + visualChoices.length) % visualChoices.length];
        if (item.id.startsWith("external:")) setActiveExternalVisualId(item.id.slice(9));
        else { setActiveExternalVisualId(undefined); setTheme(item.id as ThemeId); }
        setVisualMode(item.id);
        setReduceMotion(false);
        setNotice(`已切换至${item.label}特效`);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [activeIsVideo, activeVisualChoiceId, effectsOpen, page, revealControls, visualChoices]);

  useEffect(() => {
    if (!playing || !sleepTimerMinutes) return;
    const timer = window.setTimeout(() => {
      audioRef.current?.pause();
      setSleepTimerMinutes(0);
      setNotice("定时播放已结束");
    }, sleepTimerMinutes * 60_000);
    return () => window.clearTimeout(timer);
  }, [playing, sleepTimerMinutes]);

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
    });

  const applyDesktopLibrary = (records: Awaited<ReturnType<typeof listDesktopLibrary>>) => {
    const items: LocalTrack[] = records.map(toLocalTrack);
    setLibrary(items);
    setQueue(items.map((item) => item.id));
    return items;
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
        const candidate = tracks.find((item) => item.nativePath && !item.coverUrl && item.artist !== "未知艺术家");
        if (!candidate?.nativePath) continue;
        try {
          const enriched = await enrichDesktopTrackMetadata(candidate.nativePath);
          if (cancelled || !enriched?.coverPath) continue;
          const updated = toLocalTrack(enriched);
          if (updated.coverUrl) next[key] = updated.coverUrl;
          setLibrary((items) => items.map((item) => item.id === updated.id ? updated : item));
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
          const candidate = tracks.find((item) => item.nativePath && !item.coverUrl && item.artist !== "未知艺术家");
          if (!candidate?.nativePath) continue;
          const enriched = await enrichDesktopTrackMetadata(candidate.nativePath);
          if (cancelled || !enriched?.coverPath) continue;
          const updated = toLocalTrack(enriched);
          if (!updated.coverUrl) continue;
          next[playlist.id] = updated.coverUrl;
          setPlaylistCovers((current) => ({ ...current, [playlist.id]: updated.coverUrl }));
          setLibrary((items) => items.map((item) => item.id === updated.id ? updated : item));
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
    const discoveredArtists = [...new Set(library.map((track) => track.artist.trim()).filter((artist) => artist && artist !== "未知艺术家"))];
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
      if (items.length) setNotice(`已恢复 ${items.length} 首本地音乐`);
    }).catch(() => setNotice("无法读取本地媒体库，请重新选择音乐目录"));
  }, []);

  useEffect(() => {
    let disposed = false;
    const restore = async () => {
      try {
        const [savedTheme, savedVisualMode, savedReduceMotion, savedHideDelay, savedLoopMode, savedExternalDisclaimer, savedHomeHeroCoverIds, savedArtistImageOnline, savedLastFmApiKey, savedFanartApiKey] = await Promise.all([
          readPreference<ThemeId>("theme"), readPreference<VisualMode>("visualMode"), readPreference<boolean>("reduceMotion"), readPreference<number | null>("hideDelay"), readPreference<LoopMode>("loopMode"), readPreference<boolean>("externalDisclaimerAccepted"), readPreference<string[]>("homeHeroCoverIds"), readPreference<boolean>("artistImageOnline"), readPreference<string>("lastFmApiKey"), readPreference<string>("fanartApiKey"),
        ]);
        if (disposed) return;
        if (savedTheme) setTheme(savedTheme);
        if (savedVisualMode === "auto") setVisualMode("auto");
        else if (savedVisualMode && (themes.some((item) => item.id === savedVisualMode) || savedVisualMode.startsWith("external:"))) setVisualMode(savedVisualMode);
        if (typeof savedReduceMotion === "boolean") setReduceMotion(savedReduceMotion);
        if (savedHideDelay === null || typeof savedHideDelay === "number") setHideDelay(savedHideDelay);
        if (savedLoopMode) setLoopMode(savedLoopMode);
        if (savedExternalDisclaimer === true) setExternalDisclaimerAccepted(true);
        if (Array.isArray(savedHomeHeroCoverIds)) setHomeHeroCoverIds(savedHomeHeroCoverIds.filter((id): id is string => typeof id === "string"));
        if (typeof savedArtistImageOnline === "boolean") setArtistImageOnline(savedArtistImageOnline);
        if (typeof savedLastFmApiKey === "string") setLastFmApiKey(savedLastFmApiKey);
        if (typeof savedFanartApiKey === "string") setFanartApiKey(savedFanartApiKey);
      } catch {
        setNotice("浏览器偏好存储不可用，设置只在本次会话生效");
      } finally {
        if (!disposed) setPreferencesReady(true);
      }
    };
    void restore();
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!visualMode.startsWith("external:")) return;
    const resourceId = visualMode.slice(9);
    if (externalVisuals.some((resource) => resource.id === resourceId)) setActiveExternalVisualId(resourceId);
  }, [externalVisuals, visualMode]);

  useEffect(() => {
    if (!preferencesReady) return;
    void Promise.all([
      writePreference("theme", theme),
      writePreference("visualMode", visualMode),
      writePreference("reduceMotion", reduceMotion),
      writePreference("hideDelay", hideDelay),
      writePreference("loopMode", loopMode),
      writePreference("homeHeroCoverIds", homeHeroCoverIds),
      writePreference("artistImageOnline", artistImageOnline),
      writePreference("lastFmApiKey", lastFmApiKey),
      writePreference("fanartApiKey", fanartApiKey),
    ]);
  }, [artistImageOnline, fanartApiKey, hideDelay, homeHeroCoverIds, lastFmApiKey, loopMode, preferencesReady, reduceMotion, theme, visualMode]);

  useEffect(() => {
    let animation = 0;
    let lastUiUpdate = 0;
    const tick = (now: number) => {
      const analyser = analyserRef.current;
      if (analyser) {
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
      animation = requestAnimationFrame(tick);
    };
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [activeIsVideo, hasAudio]);

  useEffect(() => {
    if (!playing) {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      setControlsVisible(true);
      return;
    }
    revealControls();
  }, [playing, revealControls]);

  const addAudioSource = (url: string, name: string) => {
    if (!audioRef.current) return;
    audioRef.current.src = url;
    audioRef.current.load();
    const meta = fileNameToMeta(name);
    const localTrack: LocalTrack = { id: crypto.randomUUID(), ...meta, url, favorite: false };
    setLibrary((items) => {
      const next = [...items, localTrack];
      setQueue(next.map((item) => item.id));
      return next;
    });
    setActiveTrackId(localTrack.id);
    setTrack(meta);
    setHasAudio(true);
    setPosition(0);
    setNotice("音频已加载，点击播放开始体验特效");
    setPage("player");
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

  const chooseAudio = async () => {
    if (!isTauriRuntime()) {
      audioInputRef.current?.click();
      return;
    }
    try {
      const selected = await chooseDesktopAudio();
      if (selected) addAudioSource(selected.url, selected.name);
    } catch {
      setNotice("无法打开系统文件选择器，请检查 Tauri 对话框权限");
    }
  };

  const importMusic = async () => {
    if (!isTauriRuntime()) {
      await chooseAudio();
      return;
    }
    try {
      setLibraryStatus("正在扫描所选文件夹，请稍候…");
      const records = await chooseAndScanDesktopDirectory();
      if (!records) { setLibraryStatus("未选择文件夹"); return; }
      applyDesktopLibrary(records);
      setLibraryFolders(await listDesktopLibraryFolders());
      setPage("list");
      setNotice(`音乐目录已索引，共 ${records.length} 首歌曲`);
      setLibraryStatus(`扫描完成：当前媒体库共 ${records.length} 首歌曲`);
    } catch (error) {
      const message = operationError(error, "无法扫描音乐目录，请确认目录权限和文件格式");
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  const syncLibrary = async (quiet = false) => {
    if (!isTauriRuntime()) return;
    try {
      if (!quiet) setLibraryStatus("正在扫描已添加的歌曲库文件夹，请稍候…");
      const [records, folders] = await Promise.all([syncDesktopLibrary(), listDesktopLibraryFolders()]);
      applyDesktopLibrary(records);
      setLibraryFolders(folders);
      if (!quiet) setNotice(`歌曲库已同步，共 ${records.length} 首歌曲`);
      if (!quiet) setLibraryStatus(`扫描完成：当前媒体库共 ${records.length} 首歌曲`);
    } catch (error) {
      const message = operationError(error, "歌曲库同步失败，请检查文件夹权限");
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const initial = window.setTimeout(() => { void syncLibrary(true); }, 3000);
    const timer = window.setInterval(() => { void syncLibrary(true); }, 5 * 60_000);
    return () => { window.clearTimeout(initial); window.clearInterval(timer); };
  }, []);

  const removeLibraryFolder = async (directory: string) => {
    if (!isTauriRuntime()) return;
    try {
      setLibraryStatus("正在移除歌曲库文件夹…");
      const records = await removeDesktopLibraryFolder(directory);
      applyDesktopLibrary(records);
      setLibraryFolders(await listDesktopLibraryFolders());
      setNotice("已移除歌曲库文件夹及其中歌曲");
      setLibraryStatus(`已移除，当前媒体库共 ${records.length} 首歌曲`);
    } catch (error) {
      const message = operationError(error, "无法移除歌曲库文件夹");
      setNotice(message);
      setLibraryStatus(message);
    }
  };

  const createPlaylist = async (title: string, description: string, coverSourcePath: string | undefined, trackIds: string[]) => {
    if (!isTauriRuntime()) { setNotice("自定义歌单仅在桌面本地媒体库中可用"); return; }
    try {
      const trackPaths = trackIds.map((id) => library.find((track) => track.id === id)?.nativePath).filter((path): path is string => Boolean(path));
      const saved = await createDesktopPlaylist(title, description, coverSourcePath, trackPaths);
      setPlaylists(saved);
      setNotice(`已创建歌单「${title.trim()}」`);
    } catch (error) {
      setNotice(operationError(error, "创建歌单失败"));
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
      setNotice(`已更新歌单「${title.trim()}」`);
    } catch (error) {
      const message = operationError(error, "更新歌单失败");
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
      setActivePlaylistTracks(records.map(toLocalTrack));
      setNotice(`歌单歌曲已更新 · ${records.length} 首`);
    } catch (error) {
      const message = operationError(error, "更新歌单歌曲失败");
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
      setActivePlaylistTracks([]);
      setPage("home");
      setNotice("歌单已删除");
    } catch (error) {
      const message = operationError(error, "删除歌单失败");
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
      setActivePlaylistTracks(records.map(toLocalTrack));
      setPage("playlist");
    } catch (error) { setNotice(operationError(error, "无法打开歌单")); }
  };

  const openSmartCollection = async (kind: "favorites" | "daily" | "recent") => {
    let title = "";
    let description = "";
    let tracks: LocalTrack[] = [];
    if (kind === "favorites") {
      title = "收藏单";
      description = "你标记为喜欢的歌曲";
      tracks = library.filter((track) => track.favorite);
    } else if (kind === "recent") {
      title = "历史播放";
      description = "最近 7 天播放过的歌曲，按最近播放时间排序";
      const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      tracks = library.filter((track) => (track.lastPlayedMs ?? 0) >= weekAgo).sort((left, right) => (right.lastPlayedMs ?? 0) - (left.lastPlayedMs ?? 0) || (right.playCount ?? 0) - (left.playCount ?? 0));
    } else {
      title = "每日十首";
      description = "今日随机推荐 · 与昨天不重复";
      if (isTauriRuntime()) tracks = (await getDailyRecommendations()).map(toLocalTrack);
    }
    setActiveSmartCollection({ title, description, tracks });
    setPage("smart");
  };

  const openArtistCollection = (artist: string) => {
    const tracks = library.filter((track) => track.artist === artist);
    setActiveSmartCollection({ title: artist, description: `${artist} 的全部本地歌曲`, tracks, kind: "artist" });
    setPage("smart");
  };

  const loadMatchedLyrics = async (selected: LocalTrack, request: number) => {
    if (!selected.nativePath || !isTauriRuntime()) return;
    try {
      const source = await loadDesktopTrackLyrics(selected.nativePath);
      const parsed = source ? parseLrc(source) : [];
      if (request !== lyricRequestRef.current) return;
      if (parsed.length) {
        setLyrics(parsed);
        setLyricOffset(0);
        setLyricState("ready");
        setNotice(`已自动匹配同名歌词 · ${parsed.length} 行`);
      } else {
        setLyrics([]);
        setLyricState("missing");
        setNotice("未找到可用的同名 LRC 歌词");
      }
    } catch {
      if (request !== lyricRequestRef.current) return;
      setLyrics([]);
      setLyricState("missing");
      setNotice("歌词读取失败，请重新扫描歌曲库");
    }
  };

  const onVideoPlay = () => { setPlaying(true); setNotice("正在播放视频 · 移动鼠标或轻触画面可呼出控件"); };
  const onVideoPause = () => setPlaying(false);
  const onVideoMetadata = () => {
    const video = videoRef.current;
    if (!video) return;
    setDuration(video.duration || 0);
  };
  const onVideoSeeking = () => setPosition(videoRef.current?.currentTime ?? 0);
  const onVideoEnded = () => moveTrackRef.current(1, true);

  const startTrack = async (selected: LocalTrack, openPlayer = true) => {
    const isVideo = selected.mediaKind === "video";
    const audio = audioRef.current;
    const video = videoRef.current;
    const media = isVideo ? video : audio;
    if (!media) return;
    const playbackRequest = ++playbackRequestRef.current;
    const lyricRequest = ++lyricRequestRef.current;
    if (visualMode === "auto" && activeTrackId && activeTrackId !== selected.id && !isVideo) {
      const candidates = visualChoices.filter((item) => item.id !== activeVisualChoiceId);
      const source = candidates.length ? candidates : visualChoices;
      const next = source[Math.floor(Math.random() * source.length)];
      if (next.id.startsWith("external:")) setActiveExternalVisualId(next.id.slice(9));
      else { setActiveExternalVisualId(undefined); setTheme(next.id as ThemeId); }
    }
    if (isVideo) audio?.pause(); else video?.pause();
    setLyrics([]);
    setLyricOffset(0);
    setLyricState(isVideo ? "missing" : selected.nativePath ? "loading" : "missing");
    media.src = selected.url;
    media.load();
    setTrack({ title: selected.title, artist: selected.artist });
    setActiveTrackId(selected.id);
    setHasAudio(true);
    setPosition(0);
    setEffectsOpen(false);
    if (openPlayer) setPage("player");
    if (isVideo) setNotice("正在载入视频"); else void loadMatchedLyrics(selected, lyricRequest);
    if (metadataEnrichmentTimerRef.current) window.clearTimeout(metadataEnrichmentTimerRef.current);
    if (selected.nativePath && !selected.coverUrl && isTauriRuntime()) {
      // Do not compete with first-frame media decode and window interactions.
      metadataEnrichmentTimerRef.current = window.setTimeout(() => {
        if (playbackRequest !== playbackRequestRef.current) return;
        void enrichDesktopTrackMetadata(selected.nativePath!).then((enriched) => {
          if (!enriched) return;
          const next = toLocalTrack(enriched);
          setLibrary((items) => items.map((item) => item.id === next.id ? next : item));
          setActivePlaylistTracks((items) => items.map((item) => item.id === next.id ? next : item));
          setActiveSmartCollection((collection) => collection ? { ...collection, tracks: collection.tracks.map((item) => item.id === next.id ? next : item) } : collection);
        }).catch(() => undefined);
      }, 800);
    }
    if (selected.nativePath && isTauriRuntime()) {
      void recordDesktopPlayback(selected.nativePath);
      const playedAt = Date.now();
      setLibrary((items) => items.map((item) => item.id === selected.id ? { ...item, playCount: (item.playCount ?? 0) + 1, lastPlayedMs: playedAt } : item));
    }
    if (!isVideo) ensureAudioGraph();
    try { await media.play(); } catch { if (playbackRequest === playbackRequestRef.current) setNotice(isVideo ? "视频已选中，点击播放按钮继续" : "音频已选中，点击播放按钮继续"); }
  };

  const playTrack = (selected: LocalTrack, sourceTracks = library) => {
    const nextQueue = sourceTracks.some((item) => item.id === selected.id) ? sourceTracks : [...sourceTracks, selected];
    setQueue(nextQueue.map((item) => item.id));
    void startTrack(selected);
  };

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
    const audio = activeMediaElement();
    if (!audio || !hasAudio) {
      setNotice("请先选择本地音频或视频文件");
      revealControls();
      return;
    }
    if (!activeIsVideo) ensureAudioGraph();
    if (audio.paused) {
      try { await audio.play(); } catch { setNotice("浏览器阻止播放，请再次点击播放按钮"); }
    } else {
      audio.pause();
    }
  };

  const seek = (event: MouseEvent<HTMLDivElement>) => {
    const audio = activeMediaElement();
    if (!audio || !hasAudio || !duration) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    audio.currentTime = Math.max(0, Math.min(duration, ((event.clientX - bounds.left) / bounds.width) * duration));
    setPosition(audio.currentTime);
    revealControls();
  };

  const queueTracks = queue.map((id) => library.find((item) => item.id === id)).filter((item): item is LocalTrack => Boolean(item));

  const moveTrack = (direction: -1 | 1, naturalEnd = false, openPlayer = true) => {
    const audio = activeMediaElement();
    if (!audio || !activeTrackId || !queueTracks.length) return;
    const currentIndex = queueTracks.findIndex((item) => item.id === activeTrackId);
    if (currentIndex < 0) return;
    if (direction === -1 && !naturalEnd && audio.currentTime > 3) {
      audio.currentTime = 0;
      setPosition(0);
      return;
    }
    if (naturalEnd && loopMode === "single") {
      audio.currentTime = 0;
      void audio.play();
      return;
    }
    let nextIndex = currentIndex + direction;
    if (loopMode === "shuffle" && queueTracks.length > 1) {
      do { nextIndex = Math.floor(Math.random() * queueTracks.length); } while (nextIndex === currentIndex);
    }
    if (nextIndex < 0 || nextIndex >= queueTracks.length) {
      if (loopMode === "all" || loopMode === "shuffle") nextIndex = nextIndex < 0 ? queueTracks.length - 1 : 0;
      else {
        audio.pause();
        setNotice(naturalEnd ? "队列播放完成" : "已经是队列边界");
        return;
      }
    }
    void startTrack(queueTracks[nextIndex], openPlayer);
  };

  useEffect(() => { moveTrackRef.current = moveTrack; });

  const currentTime = hasAudio ? position + lyricOffset : position % (demoLyrics.length * 3.8);
  const lyricIndex = lyricIndexAt(lyrics, currentTime);
  const currentLyric = lyrics[lyricIndex]?.text ?? (hasAudio ? lyricState === "loading" ? "歌词加载中…" : lyricState === "missing" ? "未找到同名歌词" : "" : "");
  const progress = duration ? Math.min(position / duration, 1) : 0;
  const effectiveTheme = reduceMotion ? "wave" : theme;
  const showTheme = () => {
    if (!reduceMotion && activeExternalVisual) return <ExternalVisualTheme resource={activeExternalVisual} analysisRef={analysisRef} text={currentLyric} playing={playing} track={track} position={position} duration={duration} coverUrl={library.find((item) => item.id === activeTrackId)?.coverUrl} />;
    if (effectiveTheme === "spatial") return <SpatialLyricsTheme analysisRef={analysisRef} lyrics={lyrics} lyricIndex={lyricIndex} />;
    if (effectiveTheme === "ocean") return <OceanGridTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "wave") return <WaveTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "particles") return <ParticlesTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "spectrum") return <SpectrumRingTheme analysisRef={analysisRef} text={currentLyric} />;
    if (effectiveTheme === "tunnel") return <TunnelGridTheme analysisRef={analysisRef} playing={playing} />;
    if (effectiveTheme === "earth") return <MatrixEarthTheme analysisRef={analysisRef} lyrics={lyrics} lyricIndex={lyricIndex} playing={playing} />;
    return <RainWindowTheme text={currentLyric} playing={playing} />;
  };

  const switchTheme = (nextTheme: ThemeId) => {
    const item = themes.find((candidate) => candidate.id === nextTheme);
    setActiveExternalVisualId(undefined);
    setTheme(nextTheme);
    setVisualMode(nextTheme);
    setReduceMotion(false);
    setNotice(`已切换至${item?.label ?? "新"}特效`);
  };

  const switchVisualChoice = (nextVisual: ThemeId | ExternalVisualMode) => {
    if (!nextVisual.startsWith("external:")) { switchTheme(nextVisual as ThemeId); return; }
    const resourceId = nextVisual.slice(9);
    const resource = externalVisuals.find((item) => item.id === resourceId);
    if (!resource) return;
    setActiveExternalVisualId(resourceId);
    setVisualMode(nextVisual);
    setReduceMotion(false);
    setNotice(`已切换至${resource.title}第三方特效`);
  };

  const switchVisualMode = (nextMode: VisualMode) => {
    if (nextMode === "auto") {
      setVisualMode("auto");
      setNotice("已启用自动视觉模式 · 切歌时会随机切换特效");
      return;
    }
    switchVisualChoice(nextMode);
  };

  const addVisualLibrary = async () => {
    try {
      const resources = await chooseAndScanVisualDirectory();
      if (!resources) return;
      const libraries = await listVisualLibraries();
      setExternalVisuals(resources);
      setVisualLibraries(libraries);
      setVisualLibraryStatus(`扫描完成 · 已载入 ${resources.length} 个受支持资源`);
    } catch (error) { setVisualLibraryStatus(operationError(error, "第三方资源目录扫描失败")); }
  };

  const refreshVisualLibraries = async () => {
    setVisualLibraryStatus("正在扫描第三方视觉资源…");
    try {
      const [resources, libraries] = await Promise.all([syncVisualLibraries(), listVisualLibraries()]);
      setExternalVisuals(resources);
      setVisualLibraries(libraries);
      setVisualLibraryStatus(`扫描完成 · 已载入 ${resources.length} 个受支持资源`);
    } catch (error) { setVisualLibraryStatus(operationError(error, "第三方资源更新失败")); }
  };

  const deleteVisualLibrary = async (directory: string) => {
    try {
      const resources = await removeVisualLibrary(directory);
      setExternalVisuals(resources);
      setVisualLibraries(await listVisualLibraries());
      if (activeExternalVisualId && !resources.some((item) => item.id === activeExternalVisualId)) switchTheme("spatial");
      setVisualLibraryStatus("第三方资源目录已移除");
    } catch (error) { setVisualLibraryStatus(operationError(error, "移除第三方资源目录失败")); }
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setNotice("当前窗口不支持全屏切换");
    }
  };

  return (
    <main className="player-shell" onContextMenu={(event) => event.preventDefault()} onPointerMove={revealControls} onPointerDown={revealControls}>
      <video ref={videoRef} className={page === "player" && activeIsVideo ? "video-player" : "video-player is-hidden"} preload="metadata" playsInline onPlay={onVideoPlay} onPause={onVideoPause} onLoadedMetadata={onVideoMetadata} onEnded={onVideoEnded} onSeeking={onVideoSeeking} onSeeked={onVideoSeeking} />
      {page === "player" ? <>
        {!activeIsVideo && <><div className="ambient ambient-one" /><div className="ambient ambient-two" /><section className="visual-layer">{showTheme()}</section>{!activeExternalVisual && effectiveTheme !== "spatial" && effectiveTheme !== "spectrum" && effectiveTheme !== "earth" && effectiveTheme !== "rain" && <LyricGather key={currentLyric} text={currentLyric} />}</>}

        <header className={`topbar ${controlsVisible ? "" : "is-hidden"}`}>
          <div className="track-meta">
            <h1>{track.title}</h1>
            <p>{track.artist}</p>
          </div>
          <div className="top-actions">
            <button className="outline-button" onClick={() => setPage("home")}>主页</button>
            <button className="outline-button" onClick={() => setQueueOpen((open) => !open)}>队列 {queueTracks.length}</button>
            <div className="more-wrap"><button className="outline-button icon-only" onClick={() => setMoreOpen((open) => !open)} aria-label="更多选项">···</button>{moreOpen && <div className="more-menu"><button onClick={() => { setPage("settings"); setMoreOpen(false); }}>设置</button><button onClick={() => { setReduceMotion((value) => !value); setMoreOpen(false); }}>减少动态效果：{reduceMotion ? "开" : "关"}</button></div>}</div>
            <button className="outline-button icon-only" onClick={() => { void toggleFullscreen(); }} aria-label="全屏">⛶</button>
          </div>
        </header>

        {!activeIsVideo && effectsOpen && <EffectDeck themes={visualChoices} theme={activeVisualChoiceId} reduceMotion={reduceMotion} visible={controlsVisible} onSelect={switchVisualChoice} onOverlayHover={(hovering) => { overlayHoverRef.current = hovering; revealControls(); }} />}

        {queueOpen && <aside className="queue-drawer" aria-label="播放队列">
          <header><span>播放队列</span><button onClick={() => setQueueOpen(false)} aria-label="关闭队列">×</button></header>
          <p>{queueTracks.length} 首歌曲 · {loopLabels[loopMode]}</p>
          <div className="queue-list">{queueTracks.map((item, index) => <button key={item.id} className={item.id === activeTrackId ? "queue-item active" : "queue-item"} onClick={() => { void startTrack(item); setQueueOpen(false); }}><span>{item.id === activeTrackId && playing ? "▮▮" : index + 1}</span><span><strong>{item.title}</strong><small>{item.artist}</small></span></button>)}</div>
          {!queueTracks.length && <div className="queue-empty">从歌曲列表选择音乐后会出现在这里。</div>}
        </aside>}

        <p className={`notice ${controlsVisible ? "" : "is-hidden"}`}>{notice}</p>
        <section className={`controls ${controlsVisible ? "" : "is-hidden"}`} aria-label="播放控制" onPointerEnter={() => { overlayHoverRef.current = true; revealControls(); }} onPointerLeave={() => { overlayHoverRef.current = false; revealControls(); }} onFocusCapture={revealControls}>
          <button className="icon-button" title="上一首" onClick={() => moveTrack(-1)} disabled={library.length < 2}>⏮</button>
          <button className="play-button" onClick={togglePlay} aria-label={playing ? "暂停" : "播放"}>{playing ? "❚❚" : "▶"}</button>
          <button className="icon-button" title="下一首" onClick={() => moveTrack(1)} disabled={library.length < 2}>⏭</button>
          <div className="progress-wrap" role="slider" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={position} onClick={seek}>
            <div className="progress-track"><div className="progress-fill" style={{ width: `${progress * 100}%` }} /><div className="progress-thumb" style={{ left: `${progress * 100}%` }} /></div>
          </div>
          {!activeIsVideo && <button className="offset-button lyric-offset-control" onClick={() => { setLyricOffset((value) => Number((value + 0.5).toFixed(1))); revealControls(); }} onContextMenu={(event) => { event.preventDefault(); setLyricOffset((value) => Number((value - 0.5).toFixed(1))); }}>
            偏移 {lyricOffset > 0 ? "+" : ""}{lyricOffset.toFixed(1)}s
          </button>}
          <button className="offset-button loop-control" onClick={() => { const order: LoopMode[] = ["order", "all", "single", "shuffle"]; const next = order[(order.indexOf(loopMode) + 1) % order.length]; setLoopMode(next); setNotice(`已切换为${loopLabels[next]}`); }} title={loopLabels[loopMode]}>{loopMode === "order" ? "顺序" : loopMode === "all" ? "循环" : loopMode === "single" ? "单曲" : "随机"}</button>
          {!activeIsVideo && <button className={effectsOpen ? "offset-button effect-control active-control" : "offset-button effect-control"} onClick={() => setEffectsOpen((open) => !open)} title="特效切换器 (T)">✦ 特效</button>}
          <div className="volume-control" title="滚轮调节音量，M 静音" onWheel={(event) => { event.preventDefault(); const next = Math.max(0, Math.min(1, volume + (event.deltaY < 0 ? .05 : -.05))); setVolume(next); if (next > 0) setMuted(false); }}>
            <button onClick={() => setMuted((value) => !value)} aria-label={muted ? "取消静音" : "静音"}>{muted || volume === 0 ? "🔇" : "♬"}</button>
            <input aria-label="音量" type="range" min="0" max="1" step="0.01" value={muted ? 0 : volume} onChange={(event) => { const next = Number(event.target.value); setVolume(next); setMuted(next === 0); }} />
          </div>
          {sleepTimerMinutes > 0 && <button className="timer-chip" onClick={() => setSleepTimerMinutes(0)} title="点击取消定时关闭">⏱ {sleepTimerMinutes} 分钟</button>}
          <div className="compact-controls"><button className="offset-button" onClick={() => setCompactControlsOpen((open) => !open)} aria-label="更多播放控制">···</button>{compactControlsOpen && <div className="compact-controls-menu"><button onClick={() => { setLyricOffset((value) => Number((value + 0.5).toFixed(1))); setCompactControlsOpen(false); }}>歌词偏移 +0.5s</button><button onClick={() => { const order: LoopMode[] = ["order", "all", "single", "shuffle"]; setLoopMode(order[(order.indexOf(loopMode) + 1) % order.length]); setCompactControlsOpen(false); }}>切换：{loopLabels[loopMode]}</button></div>}</div>
          <span className="time-box">{readableTime(position)} / {readableTime(duration)}</span>
        </section>
      </> : <>
        <BrowseViews page={page} library={library} playlists={playlists} activePlaylist={activePlaylist} activePlaylistTracks={activePlaylistTracks} activeSmartCollection={activeSmartCollection} smartCollectionCovers={smartCollectionCovers} playlistCovers={playlistCovers} homeHeroCoverUrls={homeHeroCoverIds.flatMap((id) => { const coverUrl = library.find((track) => track.id === id)?.coverUrl; return coverUrl ? [coverUrl] : []; })} artistAvatarUrls={artistAvatarUrls} recommendedArtists={artistRecommendations} currentTrackId={activeTrackId} playing={playing} visualMode={visualMode} reduceMotion={reduceMotion} artistImageOnline={artistImageOnline} lastFmApiKey={lastFmApiKey} fanartApiKey={fanartApiKey} hideDelay={hideDelay} sleepTimerMinutes={sleepTimerMinutes} language={language} libraryFolders={libraryFolders} libraryStatus={libraryStatus} visualLibraries={visualLibraries} externalVisuals={externalVisuals} visualLibraryStatus={visualLibraryStatus} externalDisclaimerAccepted={externalDisclaimerAccepted} onNavigate={setPage} onOpenPlaylist={(playlistId) => { void openPlaylist(playlistId); }} onOpenSmartCollection={(kind) => { void openSmartCollection(kind); }} onOpenArtist={openArtistCollection} onImport={() => { void importMusic(); }} onPlayTrack={(selected, sourceTracks) => { void playTrack(selected, sourceTracks ?? library); }} onPlayPlaylistTrack={(selected, sourceTracks) => { void playTrack(selected, sourceTracks ?? activePlaylistTracks); }} onPlaySmartTrack={(selected, sourceTracks) => { void playTrack(selected, sourceTracks ?? activeSmartCollection?.tracks ?? []); }} onToggleFavorite={toggleFavorite} onCreatePlaylist={(title, description, cover, trackIds) => createPlaylist(title, description, cover, trackIds)} onUpdatePlaylist={updatePlaylist} onUpdatePlaylistTracks={updatePlaylistTracks} onDeletePlaylist={removePlaylist} onChoosePlaylistCover={choosePlaylistCover} onVisualMode={(mode) => switchVisualMode(mode as VisualMode)} onReduceMotion={setReduceMotion} onArtistImageOnline={setArtistImageOnline} onLastFmApiKey={setLastFmApiKey} onFanartApiKey={setFanartApiKey} onHideDelay={setHideDelay} onSleepTimer={setSleepTimerMinutes} onLanguage={setLanguage} onAddLibraryFolder={() => { void importMusic(); }} onSyncLibrary={() => { void syncLibrary(); }} onRemoveLibraryFolder={(directory) => { void removeLibraryFolder(directory); }} onAddVisualLibrary={() => { void addVisualLibrary(); }} onSyncVisualLibraries={() => { void refreshVisualLibraries(); }} onRemoveVisualLibrary={(directory) => { void deleteVisualLibrary(directory); }} onAcceptExternalDisclaimer={() => { setExternalDisclaimerAccepted(true); void writePreference("externalDisclaimerAccepted", true); }} />
        {hasAudio && <div className="mini-player" role="button" tabIndex={0} onClick={() => setPage("player")} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setPage("player"); } }}>
          <CoverDot coverUrl={library.find((item) => item.id === activeTrackId)?.coverUrl} /><span className="mini-track-meta"><strong>{track.title}</strong><small>{track.artist}</small></span>
          <span className="mini-controls" onClick={(event) => event.stopPropagation()}>
            <button title="上一首" aria-label="上一首" disabled={library.length < 2} onClick={() => moveTrack(-1, false, false)}>⏮</button>
            <button className="mini-play-toggle" title={playing ? "暂停" : "播放"} aria-label={playing ? "暂停" : "播放"} onClick={() => { void togglePlay(); }}>{playing ? "❚❚" : "▶"}</button>
            <button title="下一首" aria-label="下一首" disabled={library.length < 2} onClick={() => moveTrack(1, false, false)}>⏭</button>
          </span>
        </div>}
      </>}

      <input ref={audioInputRef} className="file-input" type="file" accept="audio/*" onChange={loadAudio} />
    </main>
  );
}

function CoverDot({ coverUrl }: { coverUrl?: string }) { return <span className="mini-cover">{coverUrl ? <img src={coverUrl} alt="" /> : "♫"}</span>; }

function EffectDeck({ themes: availableThemes, theme, reduceMotion, visible, onSelect, onOverlayHover }: { themes: VisualChoice[]; theme: ThemeId | ExternalVisualMode; reduceMotion: boolean; visible: boolean; onSelect: (id: ThemeId | ExternalVisualMode) => void; onOverlayHover: (hovering: boolean) => void }) {
  const activeIndex = availableThemes.findIndex((item) => item.id === theme);
  return <section className={`effect-deck ${visible ? "" : "is-hidden"}${reduceMotion ? " reduced" : ""}`} aria-label="视觉特效切换器" onPointerEnter={() => onOverlayHover(true)} onPointerLeave={() => onOverlayHover(false)} onFocus={() => onOverlayHover(true)} onBlur={() => onOverlayHover(false)}>
    {availableThemes.map((item, index) => {
      let distance = index - activeIndex;
      if (distance > availableThemes.length / 2) distance -= availableThemes.length;
      if (distance < -availableThemes.length / 2) distance += availableThemes.length;
      const depth = Math.abs(distance);
      const direction = distance === 0 ? 0 : Math.sign(distance);
      const hidden = depth > 3;
      const horizontalOffset = depth === 0 ? 0 : depth === 1 ? 148 : depth === 2 ? 216 : 276;
      const maskId = `effect-mask-${item.id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      const builtInClass = item.id.startsWith("external:") ? "external" : item.id;
      return <button key={item.id} className={`effect-card ${distance === 0 ? "active" : ""}${hidden ? " far" : ""}`} onClick={() => onSelect(item.id)} style={{ "--deck-x": `${direction * horizontalOffset}px`, "--deck-y": `${depth * 5}px`, "--deck-scale": String(depth === 0 ? 1 : depth === 1 ? .86 : depth === 2 ? .74 : .64), "--deck-opacity": String(depth === 0 ? 1 : depth === 1 ? .55 : depth === 2 ? .38 : .24), "--deck-blur": `${depth === 0 ? 0 : depth === 1 ? 4 : depth === 2 ? 9 : 14}px`, zIndex: 10 - depth } as React.CSSProperties} aria-pressed={distance === 0}>
        <span className={`effect-poster ${builtInClass}`} style={item.previewUrl ? { backgroundImage: `linear-gradient(rgba(11,9,20,.18),rgba(11,9,20,.52)),url("${item.previewUrl}")` } : undefined} />
        {distance === 0 ? <svg className="effect-cutout" viewBox="0 0 216 120" aria-hidden="true"><defs><mask id={maskId}><rect width="216" height="120" fill="white" /><text x="108" y="70" textAnchor="middle" fill="black">{item.label}</text></mask></defs><rect width="216" height="120" fill="white" mask={`url(#${maskId})`} /></svg> : <span className="effect-card-label">{item.label}</span>}
      </button>;
    })}
  </section>;
}

function LyricGather({ text }: { text: string }) {
  const characters = useMemo(() => [...text].map((character, index) => {
    if (character === " ") return { character, index, space: true, tx: 0, ty: 0, rotation: 0 };
    const angle = Math.random() * Math.PI * 2;
    const distance = 120 + Math.random() * 180;
    return { character, index, space: false, tx: Math.cos(angle) * distance, ty: Math.sin(angle) * distance, rotation: (Math.random() - 0.5) * 90 };
  }), [text]);
  if (!text) return null;
  return <div className="lyric-overlay lyric-gather" aria-live="polite">{characters.map((item) => item.space ? <span key={item.index}> </span> : <span key={item.index} className="lyric-char" style={{ "--tx": `${item.tx}px`, "--ty": `${item.ty}px`, "--rot": `${item.rotation}deg`, animationDelay: `${item.index * 0.03}s` } as React.CSSProperties}>{item.character}</span>)}</div>;
}
