import MetadataCompletion from "./MetadataCompletion";
import { SCENE_DIAGNOSTICS_ENABLED } from "./lib/scene/sceneDiagnostics";
import { imageDecodingMode } from "./lib/imageDecodePolicy";
import ExternalFilesView, { type ExternalFileActions } from "./ExternalFilesView";
import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import PlayerIcon, { type PlayerIconName } from "./PlayerIcon";
import MacIcon, { type MacIconName } from "./MacIcon";
import { AutomationSettings } from "./Automation";
import { isTauriRuntime } from "./lib/nativeDialog";
import { runtimePlatform } from "./lib/platform";
import { createPortal } from "react-dom";
import { useTranslation, type SupportedLanguage, type TranslationKey } from "./i18n";
import { useCollator } from "./i18n/locale";
import type { SceneAudioIntensity } from "./types";
import { BUILT_IN_THEMES } from "./extensions/registry/builtInThemes";
import { desktopMediaUrl } from "./lib/desktopLibrary";
import type { DesktopLibraryFolder, DesktopPlaylist } from "./lib/desktopLibrary";
import { ALL_EXTERNAL_VISUAL_KINDS, chooseSceneAssetRoot, listSceneAssetRoots, normalizeExternalVisualKinds, removeSceneAssetRoot, type ExternalVisualKind, type ExternalVisualResource, type SceneAssetRoot, type VisualLibraryFolder } from "./lib/visualLibrary";
import type { AnnualPlayback } from "./lib/annualPlayback";
import StatsView from "./StatsView";
import DownloaderView from "./DownloaderView";
import NowPlayingIcon from "./NowPlayingIcon";
import CoverMatchDialog from "./CoverMatchDialog";
import MacHomeContent from "./MacHomeContent";
import HomeCoverCollage from "./HomeCoverCollage";
import BrowseOverlay from "./BrowseOverlay";
import MacTrackTable, { type MacTrackActions } from "./MacTrackTable";
import AppUpdateSection from "./AppUpdateSection";

export type AppPage = "home" | "list" | "playlist" | "smart" | "settings" | "player" | "stats" | "downloader" | "external" | "themes" | "plugins";

export type LocalTrack = { id: string; title: string; artist: string; album?: string; url: string; nativePath?: string; coverUrl?: string; favorite: boolean; duration?: number; progressMs?: number; lyricPath?: string; playCount?: number; lastPlayedMs?: number; addedAtMs?: number; favoriteAtMs?: number; qualityLabel?: "hq" | "hires"; mediaKind?: "audio" | "video"; externalOpenedAtMs?: number; available?: boolean };
export type SmartCollectionCover = Partial<Record<"favorites" | "daily" | "recent" | "stats", string>>;
export type PlaylistCover = Partial<Record<number, string>>;

export type Props = {
  annualPlayback: AnnualPlayback;
  onContinueListening: (track: LocalTrack) => void;
  externalFileActions?: ExternalFileActions;
  themeSettings?: ReactNode;
  pluginSettings?: ReactNode;
  showDownloader?: boolean;
  sceneProjectSettings?: ReactNode;
  macSystemSettings?: ReactNode; macPerformanceSettings?: ReactNode; macSceneSettings?: ReactNode; macVideoSettings?: ReactNode; macTrackActions?: MacTrackActions; macLayout?: boolean; macSearchQuery?: string; macAppVersion?: string; macSearchRequest?: number;
  page: Exclude<AppPage, "player">; library: LocalTrack[]; playlists: DesktopPlaylist[]; activePlaylist?: DesktopPlaylist; activePlaylistTracks: LocalTrack[]; activeSmartCollection?: { title: string; description: string; tracks: LocalTrack[]; kind?: "favorites" | "daily" | "recent" | "artist"; coverUrl?: string }; smartCollectionCovers: SmartCollectionCover; playlistCovers: PlaylistCover; homeHeroCoverUrls: string[]; artistAvatarUrls: Record<string, string>; recommendedArtists: string[]; currentTrackId?: string; playing: boolean; visualMode: string; wallpaperEngineEnabled: boolean; reduceMotion: boolean; sceneAudioIntensity: SceneAudioIntensity; metadataOnline: boolean; artistImageOnline: boolean; lastFmApiKey: string; fanartApiKey: string; hideDelay: number | null; sleepTimerMinutes: number; language: string; libraryFolders: DesktopLibraryFolder[]; libraryStatus?: string; visualLibraries: VisualLibraryFolder[]; externalVisuals: ExternalVisualResource[]; externalVisualKinds: ExternalVisualKind[]; visualLibraryStatus?: string; externalDisclaimerAccepted: boolean;
  onNavigate: (page: AppPage) => void; onOpenPlaylist: (playlistId: number) => void; onOpenSmartCollection: (kind: "favorites" | "daily" | "recent") => void; onOpenArtist: (artist: string) => void; onOpenStats: () => void; onImport: () => void; onPlayTrack: (track: LocalTrack, sourceTracks?: LocalTrack[], origin?: string) => void; onPlayPlaylistTrack: (track: LocalTrack, sourceTracks?: LocalTrack[]) => void; onPlaySmartTrack: (track: LocalTrack, sourceTracks?: LocalTrack[]) => void; onToggleFavorite: (id: string) => void; onRevealTrack?: (track: LocalTrack) => void; onUpdateTrackCover?: (track: LocalTrack) => void; onRemoveLibraryTrack?: (track: LocalTrack) => void; onCreatePlaylist: (title: string, description: string, coverPath: string | undefined, trackIds: string[]) => Promise<void>; onUpdatePlaylist: (playlistId: number, revision: number, title: string, description: string, coverPath?: string) => Promise<void>; onUpdatePlaylistTracks: (playlistId: number, revision: number, trackIds: string[]) => Promise<void>; onDeletePlaylist: (playlistId: number, revision: number) => Promise<void>; onChoosePlaylistCover: () => Promise<string | undefined>; onVisualMode: (mode: string) => void; onWallpaperEngineEnabled: (value: boolean) => void; onReduceMotion: (value: boolean) => void; onSceneAudioIntensity: (value: SceneAudioIntensity) => void; onMetadataOnline: (value: boolean) => void; onArtistImageOnline: (value: boolean) => void; onLastFmApiKey: (value: string) => void; onFanartApiKey: (value: string) => void; onHideDelay: (value: number | null) => void; onSleepTimer: (value: number) => void; onLanguage: (value: SupportedLanguage) => void; onAddLibraryFolder: () => void; onSyncLibrary: () => void; onRemoveLibraryFolder: (path: string) => void; onAddVisualLibrary: (kinds: ExternalVisualKind[]) => void; onSyncVisualLibraries: (kinds: ExternalVisualKind[]) => void; onRemoveVisualLibrary: (path: string) => void; onAcceptExternalDisclaimer: () => void;
};

const duration = (value?: number) => !value || !Number.isFinite(value) ? "—" : `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
const totalDuration = (library: LocalTrack[], t: (key: TranslationKey, values?: Record<string, string | number>) => string) => {
  const minutes = Math.round(library.reduce((sum, item) => sum + (item.duration ?? 0), 0) / 60);
  return minutes >= 60 ? t("list.totalDurationHours", { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) }) : t("list.totalDuration", { duration: String(minutes) });
};
const hueFor = (text: string) => Array.from(text).reduce((value, char) => (value * 31 + char.codePointAt(0)!) % 360, 17);
const searchKey = (value: string) => value.toLocaleLowerCase().replace(/[\s\p{P}\p{S}_]+/gu, "");
const greedyMatch = (value: string, query: string) => {
  const source = searchKey(value);
  const target = searchKey(query);
  let cursor = 0;
  for (const character of target) { cursor = source.indexOf(character, cursor); if (cursor < 0) return false; cursor += 1; }
  return Boolean(target);
};
const trackMatches = (track: LocalTrack, query: string) => query.trim().split(/\s+/).filter(Boolean).every((token) => [track.title, track.artist, track.album ?? ""].some((field) => greedyMatch(field, token)));
const artistIndexLetters = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
let activeTrackActions: Pick<Props, "onRevealTrack" | "onUpdateTrackCover" | "onRemoveLibraryTrack"> = {};
const artistInitial = (artist: string, collator: Intl.Collator) => {
  const normalized = artist.trim();
  const first = normalized.charAt(0).toLocaleUpperCase();
  if (/^[A-Z]$/.test(first)) return first;
  if (/^[0-9#]/.test(first)) return "#";
  const letter = artistIndexLetters.find((candidate, index) => collator.compare(normalized, candidate) >= 0 && (index === artistIndexLetters.length - 1 || collator.compare(normalized, artistIndexLetters[index + 1]) < 0));
  return letter ?? "#";
};
type ArtistSummary = { name: string; trackCount: number; coverUrl?: string; initial: string };

type TrackSortKey = "title" | "addedAt";
type TrackSortDirection = "asc" | "desc";
type TrackSort = { key: TrackSortKey; direction: TrackSortDirection };
const defaultTrackSort: TrackSort = { key: "addedAt", direction: "asc" };
const sortTracks = (tracks: LocalTrack[], sort: TrackSort, collator: Intl.Collator, timestampFor: (track: LocalTrack) => number = (track) => track.addedAtMs ?? 0) => [...tracks].sort((left, right) => {
  const value = sort.key === "title"
    ? collator.compare(left.title, right.title) || collator.compare(left.artist, right.artist) || left.id.localeCompare(right.id)
    : timestampFor(left) - timestampFor(right) || collator.compare(left.title, right.title) || left.id.localeCompare(right.id);
  return sort.direction === "asc" ? value : -value;
});
const sortRecentTracks = (tracks: LocalTrack[], collator: Intl.Collator) => [...tracks].sort((left, right) => (right.lastPlayedMs ?? 0) - (left.lastPlayedMs ?? 0) || (right.playCount ?? 0) - (left.playCount ?? 0) || collator.compare(left.title, right.title));

function TrackSortMenu({ sort, onChange, language, recentLocked = false, timeLabelKey = "list.sort.byAddedAt" }: { sort: TrackSort; onChange: (sort: TrackSort) => void; language: string; recentLocked?: boolean; timeLabelKey?: TranslationKey }) {
  const { t } = useTranslation(language);
  const [open, setOpen] = useState(false);
  const choose = (next: TrackSort) => { onChange(next); setOpen(false); };
  if (recentLocked) return <span className="track-sort-status" title={t("list.sort.recentLocked")}><PlayerIcon name="refresh" /></span>;
  return <div className="track-sort-menu-wrap">
    <button className="track-sort-trigger" onClick={() => setOpen((value) => !value)} aria-label={t("list.sortTooltip")} aria-haspopup="menu" aria-expanded={open} title={t("list.sortTooltip")}><PlayerIcon name="sort" /></button>
    {open && <div className="track-sort-popover" role="menu" aria-label={t("list.sortTooltip")}>
      <button className={sort.key === "addedAt" ? "active" : ""} onClick={() => choose({ ...sort, key: "addedAt" })} role="menuitem">{t(timeLabelKey)}</button>
      <button className={sort.key === "title" ? "active" : ""} onClick={() => choose({ ...sort, key: "title" })} role="menuitem">{t("list.sort.byTitle")}</button>
      <span className="track-sort-divider" />
      <button className={sort.direction === "asc" ? "active" : ""} onClick={() => choose({ ...sort, direction: "asc" })} role="menuitem">{t("list.sort.asc")}</button>
      <button className={sort.direction === "desc" ? "active" : ""} onClick={() => choose({ ...sort, direction: "desc" })} role="menuitem">{t("list.sort.desc")}</button>
    </div>}
  </div>;
}

function TrackTableHeader({ language, ...sortProps }: { language: string; sort: TrackSort; onChange: (sort: TrackSort) => void; recentLocked?: boolean; timeLabelKey?: TranslationKey }) {
  const { t } = useTranslation(language);
  return <div className="track-header">
    <span>{t("list.header.number")}</span><span>{t("list.header.song")}</span><span>{t("list.header.artistAlbum")}</span>
    <span className="track-heading-actions"><TrackSortMenu language={language} {...sortProps} /></span>
    <span className="track-heading-favorite">{t("list.header.favorite")}</span><span className="track-heading-duration">{t("list.header.duration")}</span>
  </div>;
}

function Nav({ page, onNavigate, language, showDownloader = false }: { page: Exclude<AppPage, "player">; onNavigate: (page: AppPage) => void; language: string; showDownloader?: boolean }) {
  const { t } = useTranslation(language);
  const android = runtimePlatform() === "android";
  const en = language === "en";
  const items: { id: AppPage; label: string; shortLabel?: string; icon: PlayerIconName; desktopIcon: MacIconName }[] = [
    { id: "home", label: t("nav.home"), icon: "home", desktopIcon: "home" },
    { id: "list", label: t("nav.list"), shortLabel: en ? "Songs" : "曲库", icon: "library", desktopIcon: "music" },
    ...((showDownloader || page === "downloader") ? [{ id: "downloader" as const, label: t("nav.downloader"), shortLabel: en ? "Cache" : "下载", icon: "download" as const, desktopIcon: "download" as const }] : []),
    { id: "stats", label: t("nav.stats"), icon: "stats", desktopIcon: "chart" },
    { id: "themes", label: en ? "Interface Themes" : "界面主题", shortLabel: en ? "Themes" : "主题", icon: "palette", desktopIcon: "palette" },
    { id: "plugins", label: en ? "Plugin Manager" : "插件管理", shortLabel: en ? "Plugins" : "插件", icon: "plugin", desktopIcon: "plugin" },
    { id: "settings", label: t("nav.settings"), icon: "settings", desktopIcon: "settings" },
  ];
  return <nav className="app-nav" aria-label={t("nav.main")}>
    {items.map((item) => <Fragment key={item.id}>
      {!android && item.id === "themes" && <span className="nav-divider" aria-hidden="true" />}
      <button className={page === item.id ? "nav-button active" : "nav-button"} onClick={() => onNavigate(item.id)}
        aria-label={item.label} aria-current={page === item.id ? "page" : undefined}>
        {android ? <>
          <span className="nav-icon"><PlayerIcon name={item.icon} /></span>
          <span className="nav-label">{item.shortLabel ?? item.label}</span>
        </> : <><MacIcon name={item.desktopIcon} /><span className="nav-label">{item.label}</span></>}
      </button>
    </Fragment>)}
  </nav>;
}

function Cover({ title, coverUrl, small = false, monogram = false, empty = false }: { title: string; coverUrl?: string; small?: boolean; monogram?: boolean; empty?: boolean }) {
  const hue = hueFor(title);
  return <div className={`${small ? "cover small" : "cover"}${monogram ? " monogram" : ""}${coverUrl ? " has-art" : ""}${empty ? " empty" : ""}`} style={{ "--cover-hue": String(hue) } as React.CSSProperties} aria-hidden="true">{coverUrl && <img src={coverUrl} alt="" loading="lazy" decoding={imageDecodingMode()} onError={(event) => { event.currentTarget.style.display = "none"; event.currentTarget.parentElement?.classList.remove("has-art"); }} />}{empty ? <MacIcon name="music" /> : <span>{title.slice(0, 1).toUpperCase()}</span>}</div>;
}

function TrackBadges({ track, language }: { track: LocalTrack; language: string }) {
  const { t } = useTranslation(language);
  if (!track.qualityLabel && track.mediaKind !== "video") return null;
  return <span className="track-badges" aria-label={track.mediaKind === "video" ? t("track.video") : track.qualityLabel === "hires" ? t("track.hiRes") : track.qualityLabel === "hq" ? t("track.hq") : undefined}>
    {track.qualityLabel === "hq" && <i className="quality-hq">HQ</i>}
    {track.qualityLabel === "hires" && <i className="quality-hires">Hi-Res</i>}
    {track.mediaKind === "video" && <i className="media-video-tag" title={t("track.video")}><PlayerIcon name="play" /></i>}
  </span>;
}

function TrackText({ track, subtitle, language }: { track: LocalTrack; subtitle?: string; language: string }) {
  const meta = track.available === false
    ? (language === "en" ? "File unavailable · relink in Opened files" : "文件暂不可用 · 在外部打开中重新定位")
    : subtitle;
  return <span><span className="track-title-line"><strong>{track.title}</strong><TrackBadges track={track} language={language} /></span>{meta && <small>{meta}</small>}</span>;
}

function TrackNumber({ index, isPlaying }: { index: number; isPlaying: boolean }) {
  return <span className={isPlaying ? "track-number now-playing" : "track-number"}>{isPlaying
    ? <NowPlayingIcon />
    : index + 1}</span>;
}

function TrackPickerSearch({ query, onChange, placeholder, clearLabel }: { query: string; onChange: (value: string) => void; placeholder: string; clearLabel: string }) {
  return <label className="playlist-track-search"><PlayerIcon name="search" /><input value={query} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} />{query && <button type="button" onClick={() => onChange("")} aria-label={clearLabel}><PlayerIcon name="close" /></button>}</label>;
}

function Home({ macLayout, library, playlists, smartCollectionCovers, playlistCovers, homeHeroCoverUrls, artistAvatarUrls, recommendedArtists, currentTrackId, language, onContinueListening, onImport, onNavigate, onOpenPlaylist, onOpenSmartCollection, onOpenStats, onOpenArtist, onPlayTrack, onToggleFavorite, onCreatePlaylist, onChoosePlaylistCover }: Pick<Props, "macLayout" | "library" | "playlists" | "smartCollectionCovers" | "playlistCovers" | "homeHeroCoverUrls" | "artistAvatarUrls" | "recommendedArtists" | "currentTrackId" | "language" | "onContinueListening" | "onImport" | "onNavigate" | "onOpenPlaylist" | "onOpenSmartCollection" | "onOpenStats" | "onOpenArtist" | "onPlayTrack" | "onToggleFavorite" | "onCreatePlaylist" | "onChoosePlaylistCover">) {
  const { t } = useTranslation(language);
  const { artistName } = useCollator(language);
  const resumeTrack = useMemo(() => {
    const playable = library.filter(track => track.available !== false);
    return playable.find(track => track.id === currentTrackId)
      ?? playable.reduce<LocalTrack | undefined>((latest, track) => !latest || (track.lastPlayedMs ?? 0) > (latest.lastPlayedMs ?? 0) ? track : latest, undefined);
  }, [library, currentTrackId]);
  const continueLabel = t(currentTrackId || resumeTrack?.lastPlayedMs ? "home.continueListening" : "home.startListening");
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [playlistTitle, setPlaylistTitle] = useState("");
  const [playlistDescription, setPlaylistDescription] = useState("");
  const [coverPath, setCoverPath] = useState<string>();
  const [selectedTracks, setSelectedTracks] = useState<Set<string>>(new Set());
  const [creatorTrackQuery, setCreatorTrackQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [artistsOpen, setArtistsOpen] = useState(false);
  const [artistsLeaving, setArtistsLeaving] = useState(false);
  const [coverTrack, setCoverTrack] = useState<LocalTrack>();
  const favoriteCount = library.filter((track) => track.favorite).length;
  const cards = [{ title: t("home.favorites"), caption: t("home.favoritesCaption", { count: favoriteCount }), key: "favorites" as const }, ...(library.length > 10 ? [{ title: t("home.daily"), caption: t("home.dailyCaption"), key: "daily" as const }] : []), { title: t("home.recent"), caption: t("home.recentCaption"), key: "recent" as const }, { title: t("home.stats"), caption: t("home.statsCaption"), key: "stats" as const }];
  const statsCoverUrl = useMemo(() => {
    const track = [...library]
      .filter((item) => (item.playCount ?? 0) > 0 && item.coverUrl)
      .sort((left, right) => (right.playCount ?? 0) - (left.playCount ?? 0))[0];
    return track?.coverUrl;
  }, [library]);
  const artists = recommendedArtists;
  const allArtists = useMemo(() => {
    const grouped = new Map<string, ArtistSummary>();
    for (const track of library) {
      const name = track.artist.trim();
      if (!name || name === t("track.unknownArtist") || name === t("track.localFile")) continue;
      const current = grouped.get(name);
      grouped.set(name, current ? { ...current, trackCount: current.trackCount + 1, coverUrl: current.coverUrl ?? track.coverUrl } : { name, trackCount: 1, coverUrl: track.coverUrl, initial: artistInitial(name, artistName) });
    }
    return [...grouped.values()].sort((left, right) => left.initial.localeCompare(right.initial) || artistName.compare(left.name, right.name));
  }, [library, artistName, t]);
  const artistGroups = useMemo(() => {
    const groups = new Map<string, ArtistSummary[]>();
    for (const artist of allArtists) groups.set(artist.initial, [...(groups.get(artist.initial) ?? []), artist]);
    return [...groups.entries()].sort(([left], [right]) => left === "#" ? 1 : right === "#" ? -1 : left.localeCompare(right));
  }, [allArtists]);
  const filteredCreatorTracks = useMemo(() => creatorTrackQuery.trim() ? library.filter((track) => trackMatches(track, creatorTrackQuery)) : library, [creatorTrackQuery, library]);
  const closeCreator = () => { setCreatorOpen(false); setPlaylistTitle(""); setPlaylistDescription(""); setCoverPath(undefined); setSelectedTracks(new Set()); setCreatorTrackQuery(""); };
  const closeArtists = () => { setArtistsLeaving(true); window.setTimeout(() => { setArtistsOpen(false); setArtistsLeaving(false); }, 260); };
  const submitPlaylist = async () => {
    if (!playlistTitle.trim() || !selectedTracks.size) return;
    setCreating(true);
    try { await onCreatePlaylist(playlistTitle, playlistDescription, coverPath, [...selectedTracks]); closeCreator(); } catch { /* App displays the persistence error as a toast. */ } finally { setCreating(false); }
  };
  return <>
    {macLayout ? <MacHomeContent resumeTrack={resumeTrack} continueLabel={continueLabel} onContinueListening={onContinueListening} homeHeroCoverUrls={homeHeroCoverUrls} library={library} playlists={playlists} playlistCovers={playlistCovers} artistAvatarUrls={artistAvatarUrls} recommendedArtists={recommendedArtists} language={language} onImport={onImport} onNavigate={onNavigate} onOpenPlaylist={onOpenPlaylist} onOpenSmartCollection={onOpenSmartCollection} onOpenStats={onOpenStats} onOpenArtist={onOpenArtist} onPlayTrack={onPlayTrack} onToggleFavorite={onToggleFavorite} onCreate={() => setCreatorOpen(true)} onAllArtists={() => setArtistsOpen(true)} /> : <>
    <section className={`home-hero${homeHeroCoverUrls.length >= 3 ? " has-album-art" : ""}${library.length ? " has-library" : ""}`}>
      <div className="home-hero-copy"><h1>{library.length && resumeTrack ? resumeTrack.title : t(library.length ? "home.welcomeBack" : "home.title")}</h1>
        <p className="home-hero-summary">{resumeTrack ? `${resumeTrack.artist} · ${t("list.songsCount", { count: library.length })}` : t("home.noMusicDesc")}</p>
        <div className="home-hero-actions">{resumeTrack && <button className="primary-button home-continue" onClick={() => onContinueListening(resumeTrack)}><PlayerIcon name="play" />{continueLabel}</button>}<button className={resumeTrack ? "secondary-button" : "primary-button"} onClick={onImport}><PlayerIcon name="plus" />{t("home.import")}</button></div>
      </div>
      {homeHeroCoverUrls.length >= 3 && <HomeCoverCollage coverUrls={homeHeroCoverUrls} label={t("home.heroCovers", { count: homeHeroCoverUrls.length })} />}
    </section>
    <section className="browse-section"><div className="section-heading"><h2>{t("home.forYou")}</h2></div><div className="card-grid">{cards.map((card) => { const isStats = card.key === "stats"; const coverUrl = isStats ? statsCoverUrl : smartCollectionCovers[card.key]; return <button className="media-card" key={card.key} onClick={() => isStats ? onOpenStats() : onOpenSmartCollection(card.key)}><Cover title={card.title} coverUrl={coverUrl} empty={!coverUrl} /><strong>{card.title}</strong><span>{card.caption}</span></button>; })}</div></section>
    <section className="browse-section"><div className="section-heading"><h2>{t("home.artistRecommendations")}</h2><button onClick={() => setArtistsOpen(true)}>{t("home.viewAll")}</button></div>{artists.length ? <div className="artist-cards">{artists.map((artist) => <button key={artist} onClick={() => onOpenArtist(artist)}><span className={artistAvatarUrls[artist] ? "artist-avatar has-image" : "artist-avatar"}>{artistAvatarUrls[artist] ? <img src={artistAvatarUrls[artist]} alt="" loading="lazy" /> : <span>{artist.trim().slice(0, 1).toUpperCase()}</span>}</span><span><strong>{artist}</strong><small>{t("artist.songs", { count: library.filter((track) => track.artist === artist).length })}</small></span></button>)}</div> : <p className="section-empty">{t("home.importMoreArtists")}</p>}</section>
    <section className="browse-section"><div className="section-heading"><h2>{t("home.myPlaylists")}</h2><button onClick={() => setCreatorOpen(true)}>{t("home.newPlaylist")}</button></div>{playlists.length ? <div className="playlist-grid">{playlists.map((playlist) => { const coverUrl = playlist.coverPath ? desktopMediaUrl(playlist.coverPath) : playlistCovers[playlist.id]; return <button className="playlist-card" key={playlist.id} onClick={() => onOpenPlaylist(playlist.id)}><Cover title={playlist.title} coverUrl={coverUrl} /><strong>{playlist.title}</strong><span>{playlist.description || t("playlist.noDescription")}</span><small>{t("artist.songs", { count: playlist.trackCount })}</small></button>; })}</div> : <div className="empty-card"><strong>{t("home.createFirst")}</strong><span>{t("home.createFirstDesc")}</span><button onClick={() => setCreatorOpen(true)}>{t("home.createPlaylist")}</button></div>}</section>
    <section className="browse-section"><div className="section-heading"><h2>{t("home.recentAdded")}</h2><button onClick={() => onNavigate("list")}>{t("home.songList")}</button></div>{library.length ? <div className="track-preview">{library.slice(0, 6).map((track) => <div className="preview-row" key={track.id}><button className="preview-main" onClick={() => onPlayTrack(track)}><Cover title={track.title} coverUrl={track.coverUrl} small /><span><strong>{track.title}</strong><small>{track.artist}</small></span></button><TrackMoreMenu track={track} removeLabel="从音乐库移除" onReveal={() => activeTrackActions.onRevealTrack?.(track)} onUpdateCover={() => activeTrackActions.onUpdateTrackCover?.(track)} onDownloadCover={() => setCoverTrack(track)} onRemove={() => activeTrackActions.onRemoveLibraryTrack?.(track)} /><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label={t("list.toggleFavorite")} aria-pressed={track.favorite}><PlayerIcon name="heart" /></button></div>)}</div> : <div className="empty-card"><strong>{t("home.noMusic")}</strong><span>{t("home.noMusicDesc")}</span><button onClick={onImport}>{t("home.selectAudio")}</button></div>}</section>
    </>}
    {coverTrack && <CoverMatchDialog track={coverTrack} onClose={() => setCoverTrack(undefined)} onSaved={(saved) => { window.dispatchEvent(new CustomEvent("nanomusic:track-cover-updated", { detail: saved })); }} />}
    {artistsOpen && <BrowseOverlay onClose={closeArtists}><section className={artistsLeaving ? "artist-overlay leaving" : "artist-overlay"} role="dialog" aria-modal="true" aria-label={t("artist.allArtists")}><div className="artist-overlay-panel"><header><div><h1>{t("artist.allArtists")}</h1><p>{t("artist.count", { count: allArtists.length })}</p></div><button className="artist-overlay-close" onClick={closeArtists} aria-label={t("artist.close")}><PlayerIcon name="close" /></button></header><div className="artist-overlay-scroll">{artistGroups.map(([initial, group]) => <section className="artist-index-group" id={`artist-index-${initial}`} key={initial}><h2>{initial}</h2><div className="artist-all-grid">{group.map((artist) => <button key={artist.name} onClick={() => onOpenArtist(artist.name)}><span className={artistAvatarUrls[artist.name] || artist.coverUrl ? "artist-avatar has-image" : "artist-avatar"}>{(artistAvatarUrls[artist.name] || artist.coverUrl) ? <img src={artistAvatarUrls[artist.name] || artist.coverUrl} alt="" loading="lazy" /> : <span>{artist.name.trim().slice(0, 1).toUpperCase()}</span>}</span><span><strong>{artist.name}</strong><small>{t("artist.songs", { count: artist.trackCount })}</small></span></button>)}</div></section>)}</div><nav className="artist-index-bar" aria-label={t("artist.indexNav")}>{artistGroups.map(([initial]) => <button key={initial} onClick={() => document.getElementById(`artist-index-${initial}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}>{initial}</button>)}</nav></div></section></BrowseOverlay>}
    {creatorOpen && <BrowseOverlay onClose={closeCreator}><div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeCreator(); }}><section className="playlist-dialog" role="dialog" aria-modal="true" aria-label={t("playlist.new")}><header><div><h2>{t("playlist.new")}</h2></div><button onClick={closeCreator} aria-label={t("common.close")}><PlayerIcon name="close" /></button></header><div className="playlist-dialog-body"><label><span>{t("playlist.name")}</span><input value={playlistTitle} maxLength={60} onChange={(event) => setPlaylistTitle(event.target.value)} placeholder={t("playlist.namePlaceholder")} /></label><label><span>{t("playlist.description")}</span><textarea value={playlistDescription} maxLength={240} onChange={(event) => setPlaylistDescription(event.target.value)} placeholder={t("playlist.descriptionPlaceholder")} /></label><div className="playlist-cover-picker"><span><strong>{t("playlist.cover")}</strong><small>{coverPath ? coverPath.split(/[\\/]/).pop() : t("playlist.coverNone")}</small></span><button className="secondary-button" onClick={() => { void onChoosePlaylistCover().then(path => { if (path) setCoverPath(path); }).catch(() => undefined); }}>{t("playlist.chooseImage")}</button></div><div className="playlist-track-picker"><div><strong>{t("playlist.selectSongs")}</strong><small>{t("playlist.selectedCount", { count: selectedTracks.size })}</small></div><TrackPickerSearch query={creatorTrackQuery} onChange={setCreatorTrackQuery} placeholder={t("list.searchPlaceholder")} clearLabel={t("list.clearSearch")} /><div className="playlist-track-list">{filteredCreatorTracks.map((track) => <label key={track.id}><input type="checkbox" checked={selectedTracks.has(track.id)} onChange={() => setSelectedTracks((current) => { const next = new Set(current); if (next.has(track.id)) next.delete(track.id); else next.add(track.id); return next; })} /><Cover title={track.title} coverUrl={track.coverUrl} small /><span><strong>{track.title}</strong><small>{track.artist}</small></span></label>)}{!filteredCreatorTracks.length && <p className="playlist-track-empty">{t("list.searchEmpty")}</p>}</div></div></div><footer><button className="secondary-button" onClick={closeCreator}>{t("common.cancel")}</button><button className="primary-button" disabled={!playlistTitle.trim() || !selectedTracks.size || creating} onClick={() => { void submitPlaylist(); }}>{creating ? t("playlist.creating") : t("playlist.create", { count: selectedTracks.size })}</button></footer></section></div></BrowseOverlay>}
  </>;
}

function TrackMoreMenu({ track, removeLabel, onReveal, onUpdateCover, onDownloadCover, onRemove }: { track: LocalTrack; removeLabel: string; onReveal: () => void; onUpdateCover: () => void; onDownloadCover: () => void; onRemove: () => void }) {
  const android = runtimePlatform() === "android";
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number }>();
  const triggerRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return;
    const trigger = triggerRef.current.getBoundingClientRect(), menu = menuRef.current.getBoundingClientRect();
    setPosition({ left: Math.max(8, Math.min(trigger.right - menu.width, innerWidth - menu.width - 8)), top: trigger.bottom + 6 + menu.height <= innerHeight - 8 ? trigger.bottom + 6 : Math.max(8, trigger.top - menu.height - 6) });
  }, [open]);
  useEffect(() => {
    if (!open || android) return;
    const close = (event: PointerEvent) => { if (!triggerRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); triggerRef.current?.querySelector("button")?.focus(); } };
    const dismiss = () => setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", escape); window.removeEventListener("scroll", dismiss, true); window.removeEventListener("resize", dismiss); };
  }, [open, android]);
  const closeMenu = () => setOpen(false);
  if (android) return <span className="track-more-wrap">
    <button className="track-more-trigger" onClick={() => setOpen(value => !value)} aria-label="更多操作" aria-expanded={open}><PlayerIcon name="more" /></button>
    {open && <BrowseOverlay onClose={closeMenu}>
      <div className="queue-backdrop" aria-hidden="true" onClick={closeMenu} />
      <section className="track-action-sheet" role="dialog" aria-modal="true" aria-label={track.title}>
        <header><strong>{track.title}</strong><button onClick={closeMenu} aria-label="关闭"><PlayerIcon name="close" /></button></header>
        <button onClick={() => { onUpdateCover(); closeMenu(); }}>更新封面</button>
        <button className="track-more-remove" onClick={() => { onRemove(); closeMenu(); }}>{removeLabel}</button>
      </section>
    </BrowseOverlay>}
  </span>;
  const blur = (event: FocusEvent<HTMLElement>) => { const next = event.relatedTarget as Node | null; if (!next || (!triggerRef.current?.contains(next) && !menuRef.current?.contains(next))) setOpen(false); };
  return <span className="track-more-wrap" ref={triggerRef} onBlur={blur}><button className="track-more-trigger" onClick={() => { setPosition(undefined); setOpen(value => !value); }} aria-label="更多操作" aria-haspopup="menu" aria-controls={open ? menuId : undefined} aria-expanded={open}><PlayerIcon name="more" /></button>{open && createPortal(<div id={menuId} ref={menuRef} className="track-more-menu is-floating" role="menu" onBlur={blur} style={{ top: position?.top ?? 0, left: position?.left ?? 0, visibility: position ? "visible" : "hidden" }}><button role="menuitem" onClick={() => { onReveal(); setOpen(false); }}>查看位置</button><button role="menuitem" onClick={() => { onUpdateCover(); setOpen(false); }}>更新封面</button><button role="menuitem" onClick={() => { onDownloadCover(); setOpen(false); }}>下载封面</button><button role="menuitem" className="track-more-remove" onClick={() => { onRemove(); setOpen(false); }}>{removeLabel}</button></div>, document.querySelector(".player-shell") ?? document.body)}</span>;
}

function CollectionStickyHeader({ title, count, language, playLabel, onPlay, playDisabled, onBack, actions }: {
  title: string;
  count: number;
  language: string;
  playLabel: string;
  onPlay: () => void;
  playDisabled: boolean;
  onBack?: () => void;
  actions?: ReactNode;
}) {
  const { t } = useTranslation(language);
  const headerRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const android = runtimePlatform() === "android";

  useEffect(() => {
    const header = headerRef.current;
    const content = header?.closest<HTMLElement>(".browse-content");
    const hero = header?.nextElementSibling;
    const bar = header?.firstElementChild;
    if (!content || !hero || !bar) return;
    const update = () => {
      const bounds = hero.getBoundingClientRect();
      setCollapsed(bounds.height > 0 && bounds.bottom <= content.getBoundingClientRect().top + bar.getBoundingClientRect().height);
    };
    const observer = new ResizeObserver(update);
    observer.observe(hero);
    observer.observe(bar);
    content.addEventListener("scroll", update, { passive: true });
    update();
    return () => { observer.disconnect(); content.removeEventListener("scroll", update); };
  }, [android, title]);

  if (!android) return null;
  const scrollTop = () => headerRef.current?.closest(".browse-content")?.scrollTo({ top: 0, behavior: "smooth" });
  return <div ref={headerRef} className="collection-sticky" data-collapsed={collapsed || undefined} inert={!collapsed || undefined}>
    <div className="collection-sticky-bar">
      <div className="collection-sticky-title">
        <button onClick={onBack ?? scrollTop} aria-label={t(onBack ? "collection.backToHome" : "list.toTop")}>
          <PlayerIcon name={onBack ? "back" : "toTop"} />
        </button>
        <strong>{title}</strong>
      </div>
      <div className="collection-sticky-actions">
        <button className="collection-sticky-play" onClick={onPlay} disabled={playDisabled} aria-label={playLabel}><PlayerIcon name="play" /></button>
        <span>{t("artist.songs", { count })}</span>
        {actions}
      </div>
    </div>
  </div>;
}

function List({ macLayout, macTrackActions, macSearchQuery, library, currentTrackId, playing, language, onImport, onPlayTrack, onToggleFavorite, onRevealTrack = (track) => activeTrackActions.onRevealTrack?.(track), onUpdateTrackCover = (track) => activeTrackActions.onUpdateTrackCover?.(track), onRemoveLibraryTrack = (track) => activeTrackActions.onRemoveLibraryTrack?.(track) }: Pick<Props, "macLayout" | "macTrackActions" | "macSearchQuery" | "library" | "currentTrackId" | "playing" | "language" | "onImport" | "onPlayTrack" | "onToggleFavorite" | "onRevealTrack" | "onUpdateTrackCover" | "onRemoveLibraryTrack">) {
  const { t } = useTranslation(language);
  const { trackTitle } = useCollator(language);
  const [localQuery, setQuery] = useState("");
  const query = macSearchQuery ?? localQuery;
  const [sort, setSort] = useState<TrackSort>(defaultTrackSort);
  const [coverTrack, setCoverTrack] = useState<LocalTrack>();
  const sortedLibrary = useMemo(() => sortTracks(library, sort, trackTitle), [library, sort, trackTitle]);
  const filteredLibrary = useMemo(() => query.trim() ? sortedLibrary.filter((track) => trackMatches(track, query)) : sortedLibrary, [sortedLibrary, query]);
  const searchRef = useRef<HTMLInputElement>(null);
  const focusSearch = () => {
    const input = searchRef.current;
    input?.closest(".browse-content")?.scrollTo({ top: 0, behavior: "instant" });
    input?.focus({ preventScroll: true });
  };
  const playFromList = (track: LocalTrack) => onPlayTrack(track, filteredLibrary, query.trim() ? "search" : "library");
  const playAll = () => filteredLibrary[0] && playFromList(filteredLibrary[0]);
  const playShuffle = () => filteredLibrary.length && onPlayTrack(filteredLibrary[Math.floor(Math.random() * filteredLibrary.length)], filteredLibrary, "shuffle");
  const android = runtimePlatform() === "android";
  return <section className={android ? "list-page" : "list-page library-page"}>
    {android ? <>
    <CollectionStickyHeader title={t("list.title")} count={library.length} language={language}
      playLabel={t("list.playAll")} playDisabled={!filteredLibrary.length} onPlay={playAll}
      actions={<>
        <button aria-label={t("list.searchPlaceholder")} onClick={focusSearch}><PlayerIcon name="search" /></button>
        <button aria-label={t("list.shuffle")} disabled={!filteredLibrary.length} onClick={playShuffle}><PlayerIcon name="shuffle" /></button>
        <button aria-label={t("list.importMore")} onClick={onImport}><PlayerIcon name="plus" /></button>
      </>} />
    <header className="list-hero playlist-hero library-hero">
      <Cover title={t("list.title")} coverUrl={runtimePlatform() === "android" ? library.find(track => track.coverUrl)?.coverUrl : undefined} />
      <div>
        <h1>{t("list.title")}</h1>
        <p className="playlist-description">{t("list.songsCount", { count: library.length })} · {totalDuration(library, t)}</p>
        <div className="list-actions playlist-actions">
          <button className="primary-button compact playlist-play" onClick={playAll} disabled={!filteredLibrary.length}>{t("list.playAll")}</button>
          <button className="secondary-button library-action-button" onClick={playShuffle} disabled={!filteredLibrary.length} aria-label={t("list.shuffle")} title={t("list.shuffle")}>
            <span className="playlist-action-icon"><PlayerIcon name="shuffle" /></span><span className="playlist-action-label">{t("list.shuffle")}</span>
          </button>
          <button className="secondary-button library-action-button" onClick={onImport} aria-label={t("list.importMore")} title={t("list.importMore")}>
            <span className="playlist-action-icon"><PlayerIcon name="plus" /></span><span className="playlist-action-label">{t("list.importMore")}</span>
          </button>
        </div>
      </div>
      <MetadataCompletion tracks={filteredLibrary} language={language} />
    </header>
    </> : <>
    <header className="library-heading"><div><h1>{t("list.title")}</h1></div><p>{t("list.songsCount", { count: library.length })} · {totalDuration(library, t)}</p></header>
    <div className="library-toolbar">
      <div className="list-actions"><button className="primary-button compact" onClick={playAll} disabled={!filteredLibrary.length}><PlayerIcon name="play" />{t("list.playAll")}</button><button className="secondary-button" onClick={playShuffle} disabled={!filteredLibrary.length}><PlayerIcon name="shuffle" />{t("list.shuffle")}</button><button className="secondary-button" onClick={onImport}><PlayerIcon name="plus" />{t("list.importMore")}</button><MetadataCompletion tracks={filteredLibrary} language={language} /></div>
      {!macLayout && library.length > 0 && <label className="library-search"><PlayerIcon name="search" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("list.searchPlaceholder")} aria-label={t("list.searchPlaceholder")} />{query && <button onClick={() => setQuery("")} aria-label={t("list.clearSearch")}><PlayerIcon name="close" /></button>}</label>}
    </div>
    </>}
    {library.length ? <>
      {android && <label className="library-search"><PlayerIcon name="search" /><input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("list.searchPlaceholder")} aria-label={t("list.searchPlaceholder")} />{query && <button onClick={() => setQuery("")} aria-label={t("list.clearSearch")}><PlayerIcon name="close" /></button>}</label>}
      <p className="search-summary" role="status">{query.trim() ? t("list.searchSummaryQuery", { count: filteredLibrary.length, query: query.trim() }) : ""}</p>
      {macLayout ? <MacTrackTable tracks={filteredLibrary} currentTrackId={currentTrackId} playing={playing} language={language} actions={macTrackActions} sortControl={<TrackSortMenu sort={sort} onChange={setSort} language={language} />} onPlay={playFromList} onFavorite={onToggleFavorite} onDownloadCover={setCoverTrack} onReveal={onRevealTrack} onUpdateCover={onUpdateTrackCover} onRemove={items => { items.forEach(onRemoveLibraryTrack); }} /> : <div className="track-table"><TrackTableHeader sort={sort} onChange={setSort} language={language} />
        {filteredLibrary.map((track, index) => <div data-track-id={track.id} className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><TrackNumber index={index} isPlaying={track.id === currentTrackId && playing} /><button className="track-main" onClick={() => playFromList(track)}><Cover title={track.title} coverUrl={track.coverUrl} small /><TrackText track={track} subtitle={track.id === currentTrackId ? t("track.currentlyPlaying") : undefined} language={language} /></button><span className="track-artist" title={[track.artist, track.album].filter(Boolean).join(" / ")}>{track.artist}<small>{track.album || t("track.unknownAlbum")}</small></span><TrackMoreMenu track={track} removeLabel="从音乐库移除" onReveal={() => onRevealTrack(track)} onUpdateCover={() => onUpdateTrackCover(track)} onDownloadCover={() => setCoverTrack(track)} onRemove={() => onRemoveLibraryTrack(track)} /><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label={t("list.toggleFavorite")} aria-pressed={track.favorite}><PlayerIcon name="heart" /></button><span className="track-duration">{duration(track.duration)}</span></div>)}
        {!filteredLibrary.length && <div className="search-empty">{t("list.searchEmpty")}</div>}
      </div>}
    </> : <div className="empty-card large"><strong>{t("list.start")}</strong><span>{macLayout ? (language === "en" ? "Drop songs or folders from Finder, or use Add Music in the toolbar." : "从 Finder 拖入歌曲或文件夹，或使用工具栏的添加音乐入口。") : t("list.startDesc")}</span><button onClick={onImport}>{t("list.import")}</button></div>}{coverTrack && <CoverMatchDialog track={coverTrack} onClose={() => setCoverTrack(undefined)} onSaved={(saved) => { window.dispatchEvent(new CustomEvent("nanomusic:track-cover-updated", { detail: saved })); }} />}
  </section>;
}

function PlaylistView({ macLayout, macTrackActions, playlist, tracks, library, currentTrackId, playing, language, onBack, onPlayTrack, onToggleFavorite, onRevealTrack = () => undefined, onUpdateTrackCover = () => undefined, onUpdatePlaylist, onUpdatePlaylistTracks, onDeletePlaylist, onChoosePlaylistCover }: { macLayout?: boolean; macTrackActions?: MacTrackActions; playlist?: DesktopPlaylist; tracks: LocalTrack[]; library: LocalTrack[]; currentTrackId?: string; playing: boolean; language: string; onBack: () => void; onPlayTrack: Props["onPlayPlaylistTrack"]; onToggleFavorite: (id: string) => void; onRevealTrack?: Props["onRevealTrack"]; onUpdateTrackCover?: Props["onUpdateTrackCover"]; onUpdatePlaylist: Props["onUpdatePlaylist"]; onUpdatePlaylistTracks: Props["onUpdatePlaylistTracks"]; onDeletePlaylist: Props["onDeletePlaylist"]; onChoosePlaylistCover: Props["onChoosePlaylistCover"] }) {
  const { t } = useTranslation(language);
  const { trackTitle } = useCollator(language);
  const [editing, setEditing] = useState(false);
  const [selectingTracks, setSelectingTracks] = useState(false);
  const [editVersion, setEditVersion] = useState(0);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [title, setTitle] = useState(playlist?.title ?? "");
  const [description, setDescription] = useState(playlist?.description ?? "");
  const [coverPath, setCoverPath] = useState<string>();
  const [selectedTrackIds, setSelectedTrackIds] = useState<Set<string>>(new Set());
  const [trackPickerQuery, setTrackPickerQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [sort, setSort] = useState<TrackSort>(defaultTrackSort);
  const [coverTrack, setCoverTrack] = useState<LocalTrack>();
  const sortedTracks = useMemo(() => sortTracks(tracks, sort, trackTitle), [tracks, sort, trackTitle]);

  const filteredPickerTracks = useMemo(() => trackPickerQuery.trim() ? library.filter((track) => trackMatches(track, trackPickerQuery)) : library, [library, trackPickerQuery]);
  if (!playlist) return <section className="list-page"><div className="empty-card large"><strong>{t("collection.notFound")}</strong><button onClick={onBack}>{t("common.back")}</button></div></section>;
  const coverUrl = playlist.coverPath ? desktopMediaUrl(playlist.coverPath) : tracks.find((track) => track.coverUrl)?.coverUrl;
  const openEditor = () => { setEditVersion(playlist.revision); setTitle(playlist.title); setDescription(playlist.description); setCoverPath(undefined); setEditing(true); };
  const openTrackPicker = () => { setEditVersion(playlist.revision); setSelectedTrackIds(new Set(tracks.map((track) => track.id))); setTrackPickerQuery(""); setSelectingTracks(true); };
  const toggleTrack = (id: string) => setSelectedTrackIds((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const saveDetails = async () => {
    if (!title.trim()) return;
    setSaving(true);
    try { await onUpdatePlaylist(playlist.id, editVersion, title, description, coverPath); setEditing(false); } catch { /* The app-level toast reports the error. */ } finally { setSaving(false); }
  };
  const saveTracks = async () => {
    setSaving(true);
    try { await onUpdatePlaylistTracks(playlist.id, editVersion, library.filter((track) => selectedTrackIds.has(track.id)).map((track) => track.id)); setSelectingTracks(false); } catch { /* The app-level toast reports the error. */ } finally { setSaving(false); }
  };
  const removeTrack = async (track: LocalTrack) => {
    if (!playlist) return;
    await onUpdatePlaylistTracks(playlist.id, playlist.revision, tracks.filter((item) => item.id !== track.id).map((item) => item.id));
  };
  const confirmDelete = async () => {
    setSaving(true);
    try { await onDeletePlaylist(playlist.id, editVersion); } catch { setSaving(false); return; }
    setSaving(false);
  };
  const managingPlaylist = editing || selectingTracks || confirmingDelete;
  const playPlaylist = () => sortedTracks[0] && onPlayTrack(sortedTracks[0], sortedTracks);
  const playlistHeader = runtimePlatform() === "android" ? <>
    <CollectionStickyHeader title={playlist.title} count={tracks.length} language={language} onBack={onBack}
      playLabel={t("collection.play")} playDisabled={!sortedTracks.length} onPlay={playPlaylist}
      actions={<>
        <button aria-label={t("playlist.edit")} onClick={openEditor}><PlayerIcon name="edit" /></button>
        <button aria-label={t("playlist.addSongs")} onClick={openTrackPicker}><PlayerIcon name="plus" /></button>
      </>} />
    <header className="list-hero playlist-hero">
      <Cover title={playlist.title} coverUrl={coverUrl} />
      <div className="playlist-hero-content">
        <button className="back-button" onClick={onBack}>{t("collection.backToHome")}</button>
        <h1>{playlist.title}</h1>
        <p className={`playlist-description${playlist.description ? "" : " is-empty"}`}>{playlist.description || t("playlist.noDescription")}<span className="playlist-count playlist-count-mobile"> · {t("artist.songs", { count: tracks.length })}</span></p>
        <div className="list-actions playlist-actions">
          <button className="primary-button compact playlist-play" disabled={!sortedTracks.length} onClick={playPlaylist}>
            <PlayerIcon name="play" />{t("collection.play")}
          </button>
          <button className="secondary-button playlist-manage-button" onClick={openEditor} aria-label={t("playlist.edit")} title={t("playlist.edit")}>
            <span className="playlist-action-icon"><PlayerIcon name="edit" /></span><span className="playlist-action-label">{t("playlist.edit")}</span>
          </button>
          <button className="secondary-button playlist-manage-button" onClick={openTrackPicker} aria-label={t("playlist.addSongs")} title={t("playlist.addSongs")}>
            <span className="playlist-action-icon"><PlayerIcon name="plus" /></span><span className="playlist-action-label">{t("playlist.addSongs")}</span>
          </button>
          <button className="text-danger playlist-manage-button" onClick={() => { setEditVersion(playlist.revision); setConfirmingDelete(true); }} aria-label={t("playlist.delete")} title={t("playlist.delete")}>
            <span className="playlist-action-icon"><PlayerIcon name="trash" /></span><span className="playlist-action-label">{t("playlist.delete")}</span>
          </button>
          {managingPlaylist && <span className="playlist-count">{t("artist.songs", { count: tracks.length })}</span>}
        </div>
      </div>
    </header>
  </> : (
    <header className="list-hero playlist-hero"><Cover title={playlist.title} coverUrl={coverUrl} /><div><button className="back-button" onClick={onBack}>{t("collection.backToHome")}</button><h1>{playlist.title}</h1><p>{playlist.description || t("playlist.noDescription")} · {t("artist.songs", { count: tracks.length })}</p><div className="list-actions"><button className="primary-button compact" disabled={!sortedTracks.length} onClick={() => sortedTracks[0] && onPlayTrack(sortedTracks[0], sortedTracks)}><PlayerIcon name="play" />{t("collection.play")}</button><button className="secondary-button playlist-manage-button" onClick={openEditor}>{t("playlist.edit")}</button><button className="secondary-button playlist-manage-button" onClick={openTrackPicker}>{t("playlist.addSongs")}</button><button className="text-danger playlist-manage-button" onClick={() => { setEditVersion(playlist.revision); setConfirmingDelete(true); }}>{t("playlist.delete")}</button></div></div></header>
  );
  if (!managingPlaylist) return <section className="list-page">{playlistHeader}{macLayout ? <MacTrackTable tracks={sortedTracks} currentTrackId={currentTrackId} playing={playing} language={language} actions={macTrackActions} sortControl={<TrackSortMenu sort={sort} onChange={setSort} language={language} />} onPlay={onPlayTrack} onFavorite={onToggleFavorite} onDownloadCover={setCoverTrack} onReveal={track => activeTrackActions.onRevealTrack?.(track)} onUpdateCover={track => activeTrackActions.onUpdateTrackCover?.(track)} removeFromPlaylist onRemove={items => onUpdatePlaylistTracks(playlist.id, playlist.revision, tracks.filter(track => !items.some(item => item.id === track.id)).map(track => track.id))} /> : <div className="track-table"><TrackTableHeader sort={sort} onChange={setSort} language={language} />{sortedTracks.map((track, index) => <div data-track-id={track.id} className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><TrackNumber index={index} isPlaying={track.id === currentTrackId && playing} /><button className="track-main" onClick={() => onPlayTrack(track, sortedTracks)}><Cover title={track.title} coverUrl={track.coverUrl} small /><TrackText track={track} subtitle={track.id === currentTrackId ? t("track.currentlyPlaying") : undefined} language={language} /></button><span className="track-artist" title={[track.artist, track.album].filter(Boolean).join(" / ")}>{track.artist}<small>{track.album || t("track.unknownAlbum")}</small></span><TrackMoreMenu track={track} removeLabel="从当前歌单移除" onReveal={() => activeTrackActions.onRevealTrack?.(track)} onUpdateCover={() => activeTrackActions.onUpdateTrackCover?.(track)} onDownloadCover={() => setCoverTrack(track)} onRemove={() => { void removeTrack(track); }} /><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label={t("list.toggleFavorite")} aria-pressed={track.favorite}><PlayerIcon name="heart" /></button><span className="track-duration">{duration(track.duration)}</span></div>)}</div>}{coverTrack && <CoverMatchDialog track={coverTrack} onClose={() => setCoverTrack(undefined)} onSaved={(saved) => { window.dispatchEvent(new CustomEvent("nanomusic:track-cover-updated", { detail: saved })); }} />}</section>;
  return <section className="list-page"><header className="list-hero playlist-hero"><Cover title={playlist.title} coverUrl={coverUrl} /><div><button className="back-button" onClick={onBack}>{t("collection.backToHome")}</button><h1>{playlist.title}</h1><p>{playlist.description || t("playlist.noDescription")} · {t("artist.songs", { count: tracks.length })}</p><div className="list-actions"><button className="primary-button compact" disabled={!sortedTracks.length} onClick={() => sortedTracks[0] && onPlayTrack(sortedTracks[0], sortedTracks)}><PlayerIcon name="play" />{t("collection.play")}</button><button className="secondary-button playlist-manage-button" onClick={openEditor}>{t("playlist.edit")}</button><button className="secondary-button playlist-manage-button" onClick={openTrackPicker}>{t("playlist.addSongs")}</button><button className="text-danger playlist-manage-button" onClick={() => { setEditVersion(playlist.revision); setConfirmingDelete(true); }}>{t("playlist.delete")}</button></div></div></header>{tracks.length ? (macLayout ? <MacTrackTable tracks={sortedTracks} currentTrackId={currentTrackId} playing={playing} language={language} actions={macTrackActions} sortControl={<TrackSortMenu sort={sort} onChange={setSort} language={language} />} onPlay={onPlayTrack} onFavorite={onToggleFavorite} onDownloadCover={setCoverTrack} onReveal={track => activeTrackActions.onRevealTrack?.(track)} onUpdateCover={track => activeTrackActions.onUpdateTrackCover?.(track)} removeFromPlaylist onRemove={items => onUpdatePlaylistTracks(playlist.id, playlist.revision, tracks.filter(track => !items.some(item => item.id === track.id)).map(track => track.id))} /> : <div className="track-table"><TrackTableHeader sort={sort} onChange={setSort} language={language} />{sortedTracks.map((track, index) => <div data-track-id={track.id} className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><TrackNumber index={index} isPlaying={track.id === currentTrackId && playing} /><button className="track-main" onClick={() => onPlayTrack(track, sortedTracks)}><Cover title={track.title} coverUrl={track.coverUrl} small /><TrackText track={track} subtitle={track.id === currentTrackId ? t("track.currentlyPlaying") : undefined} language={language} /></button><span className="track-artist" title={[track.artist, track.album].filter(Boolean).join(" / ")}>{track.artist}<small>{track.album || t("track.unknownAlbum")}</small></span><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label={t("list.toggleFavorite")} aria-pressed={track.favorite}><PlayerIcon name="heart" /></button><span className="track-duration">{duration(track.duration)}</span></div>)}</div>) : <div className="empty-card large"><strong>{t("playlist.noAvailableSongs")}</strong><span>{t("playlist.addSongsHint")}</span></div>}
    {editing && <BrowseOverlay onClose={() => setEditing(false)}><div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditing(false); }}><section className="playlist-dialog playlist-edit-dialog" role="dialog" aria-modal="true" aria-label={t("playlist.edit")}><header><div><h2>{t("playlist.edit")}</h2></div><button onClick={() => setEditing(false)} aria-label={t("common.close")}><PlayerIcon name="close" /></button></header><div className="playlist-dialog-body"><label><span>{t("playlist.name")}</span><input value={title} maxLength={60} onChange={(event) => setTitle(event.target.value)} autoFocus /></label><label><span>{t("playlist.description")}</span><textarea value={description} maxLength={240} onChange={(event) => setDescription(event.target.value)} placeholder={t("playlist.descriptionPlaceholder")} /></label><div className="playlist-cover-picker"><span><strong>{t("playlist.cover")}</strong><small>{coverPath ? coverPath.split(/[\\/]/).pop() : playlist.coverPath ? t("playlist.coverCurrent") : t("playlist.coverDefault")}</small></span><button className="secondary-button" onClick={() => { void onChoosePlaylistCover().then(setCoverPath); }}>{t("playlist.changeImage")}</button></div></div><footer><button className="secondary-button" onClick={() => setEditing(false)}>{t("common.cancel")}</button><button className="primary-button" disabled={!title.trim() || saving} onClick={() => { void saveDetails(); }}>{saving ? t("playlist.saving") : t("playlist.save")}</button></footer></section></div></BrowseOverlay>}
    {selectingTracks && <BrowseOverlay onClose={() => setSelectingTracks(false)}><div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectingTracks(false); }}><section className="playlist-dialog playlist-tracks-dialog" role="dialog" aria-modal="true" aria-label={t("playlist.manageSongs")}><header><div><h2>{t("playlist.addSongs")}</h2></div><button onClick={() => setSelectingTracks(false)} aria-label={t("common.close")}><PlayerIcon name="close" /></button></header><div className="playlist-dialog-body"><div className="playlist-track-picker"><div><strong>{t("playlist.selectSongs")}</strong><small>{t("playlist.songsHint")}</small></div><TrackPickerSearch query={trackPickerQuery} onChange={setTrackPickerQuery} placeholder={t("list.searchPlaceholder")} clearLabel={t("list.clearSearch")} /><div className="playlist-track-list">{filteredPickerTracks.map((track) => <label key={track.id}><input type="checkbox" checked={selectedTrackIds.has(track.id)} onChange={() => toggleTrack(track.id)} /><Cover title={track.title} coverUrl={track.coverUrl} small /><span><strong>{track.title}</strong><small>{track.artist}</small></span></label>)}{!filteredPickerTracks.length && <p className="playlist-track-empty">{t("list.searchEmpty")}</p>}</div></div></div><footer><span className="playlist-count">{t("playlist.selectedCount", { count: selectedTrackIds.size })}</span><button className="secondary-button" onClick={() => setSelectingTracks(false)}>{t("common.cancel")}</button><button className="primary-button" disabled={saving} onClick={() => { void saveTracks(); }}>{saving ? t("playlist.updating") : t("playlist.update")}</button></footer></section></div></BrowseOverlay>}
    {confirmingDelete && <BrowseOverlay onClose={() => { if (!saving) setConfirmingDelete(false); }}><div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmingDelete(false); }}><section className="playlist-dialog playlist-confirm-dialog" role="alertdialog" aria-modal="true" aria-label={t("playlist.deleteConfirmTitle", { title: playlist.title })}><header><div><h2>{t("playlist.deleteConfirmTitle", { title: playlist.title })}</h2></div></header><div className="playlist-dialog-body"><p className="playlist-confirm-copy">{t("playlist.deleteConfirmText")}</p></div><footer><button className="secondary-button" onClick={() => setConfirmingDelete(false)} disabled={saving}>{t("common.cancel")}</button><button className="text-danger playlist-delete-confirm" onClick={() => { void confirmDelete(); }} disabled={saving}>{saving ? t("playlist.deleting") : t("playlist.confirmDelete")}</button></footer></section></div></BrowseOverlay>}
  </section>;
}

function SmartCollectionView({ macLayout, macTrackActions, collection, currentTrackId, playing, language, onBack, onPlayTrack, onToggleFavorite }: { macLayout?: boolean; macTrackActions?: MacTrackActions; collection?: { title: string; description: string; tracks: LocalTrack[]; kind?: "favorites" | "daily" | "recent" | "artist"; coverUrl?: string }; currentTrackId?: string; playing: boolean; language: string; onBack: () => void; onPlayTrack: Props["onPlaySmartTrack"]; onToggleFavorite: (id: string) => void }) {
  const { t } = useTranslation(language);
  const { trackTitle } = useCollator(language);
  const tracks = collection?.tracks ?? [];
  const [sort, setSort] = useState<TrackSort>(defaultTrackSort);
  const recentLocked = collection?.title === t("smart.recent");
  const sortByFavoriteTime = collection?.title === t("smart.favorites");
  const sortedTracks = useMemo(() => recentLocked ? sortRecentTracks(tracks, trackTitle) : sortTracks(tracks, sort, trackTitle, sortByFavoriteTime ? (track) => track.favoriteAtMs ?? 0 : (track) => track.addedAtMs ?? 0), [recentLocked, sort, sortByFavoriteTime, tracks, trackTitle]);
  const [coverTrack, setCoverTrack] = useState<LocalTrack>();
  if (!collection) return <section className="list-page"><div className="empty-card large"><strong>{t("collection.notFound")}</strong><button onClick={onBack}>{t("common.back")}</button></div></section>;
  const heroCoverUrl = collection.coverUrl ?? tracks.map(track => track.coverUrl).find(Boolean);
  const playCollection = () => sortedTracks[0] && onPlayTrack(sortedTracks[0], sortedTracks);
  return <section className="list-page">{runtimePlatform() === "android" ? <>
    <CollectionStickyHeader title={collection.title} count={tracks.length} language={language} onBack={onBack}
      playLabel={t("collection.playCollection")} playDisabled={!sortedTracks.length} onPlay={playCollection} />
    <header className="list-hero playlist-hero">
      <Cover title={collection.title} coverUrl={heroCoverUrl} monogram />
      <div>
        <button className="back-button" onClick={onBack}>{t("collection.backToHome")}</button>
        <h1>{collection.title}</h1>
        <p className="playlist-description">{collection.description}<span className="playlist-count playlist-count-mobile"> · {t("artist.songs", { count: tracks.length })}</span></p>
        <div className="list-actions playlist-actions">
          <button className="primary-button compact playlist-play" disabled={!sortedTracks.length} onClick={playCollection}><PlayerIcon name="play" />{t("collection.playCollection")}</button>
          <span className="playlist-count">{t("artist.songs", { count: tracks.length })}</span>
        </div>
      </div>
    </header>
    </> : <header className="list-hero playlist-hero"><Cover title={collection.title} coverUrl={heroCoverUrl} monogram /><div><button className="back-button" onClick={onBack}>{t("collection.backToHome")}</button><h1>{collection.title}</h1><p>{collection.description} · {t("artist.songs", { count: tracks.length })}</p><div className="list-actions"><button className="primary-button compact" disabled={!sortedTracks.length} onClick={() => sortedTracks[0] && onPlayTrack(sortedTracks[0], sortedTracks)}><PlayerIcon name="play" />{t("collection.playCollection")}</button></div></div></header>}{tracks.length ? (macLayout ? <MacTrackTable tracks={sortedTracks} currentTrackId={currentTrackId} playing={playing} language={language} actions={macTrackActions} sortControl={<TrackSortMenu sort={sort} onChange={setSort} language={language} recentLocked={recentLocked} timeLabelKey={sortByFavoriteTime ? "list.sort.byFavoriteTime" : "list.sort.byAddedAt"} />} onPlay={onPlayTrack} onFavorite={onToggleFavorite} onDownloadCover={setCoverTrack} onReveal={track => activeTrackActions.onRevealTrack?.(track)} onUpdateCover={track => activeTrackActions.onUpdateTrackCover?.(track)} onRemove={items => { items.forEach(track => activeTrackActions.onRemoveLibraryTrack?.(track)); }} /> : <div className="track-table"><TrackTableHeader sort={sort} onChange={setSort} language={language} recentLocked={recentLocked} timeLabelKey={sortByFavoriteTime ? "list.sort.byFavoriteTime" : "list.sort.byAddedAt"} />{sortedTracks.map((track, index) => <div data-track-id={track.id} className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><TrackNumber index={index} isPlaying={track.id === currentTrackId && playing} /><button className="track-main" onClick={() => onPlayTrack(track, sortedTracks)}><Cover title={track.title} coverUrl={track.coverUrl} small /><TrackText track={track} subtitle={track.id === currentTrackId ? t("track.currentlyPlaying") : undefined} language={language} /></button><span className="track-artist" title={[track.artist, track.album].filter(Boolean).join(" / ")}>{track.artist}<small>{track.album || t("track.unknownAlbum")}</small></span><TrackMoreMenu track={track} removeLabel="从音乐库移除" onReveal={() => activeTrackActions.onRevealTrack?.(track)} onUpdateCover={() => activeTrackActions.onUpdateTrackCover?.(track)} onDownloadCover={() => setCoverTrack(track)} onRemove={() => activeTrackActions.onRemoveLibraryTrack?.(track)} /><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label={t("list.toggleFavorite")} aria-pressed={track.favorite}><PlayerIcon name="heart" /></button><span className="track-duration">{duration(track.duration)}</span></div>)}</div>) : <div className="empty-card large"><strong>{t("collection.noSongs")}</strong><span>{collection.title === t("smart.favorites") ? t("collection.noFavorites") : collection.title === t("smart.recent") ? t("collection.noRecent") : t("collection.noDaily")}</span></div>}{coverTrack && <CoverMatchDialog track={coverTrack} onClose={() => setCoverTrack(undefined)} onSaved={(saved) => { window.dispatchEvent(new CustomEvent("nanomusic:track-cover-updated", { detail: saved })); }} />}</section>;
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) { return <input className="setting-toggle" type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />; }

export function Settings({ macLayout, macAppVersion, macSystemSettings, macPerformanceSettings, macSceneSettings, macVideoSettings, sceneProjectSettings, visualMode, wallpaperEngineEnabled, reduceMotion, sceneAudioIntensity, metadataOnline, artistImageOnline, lastFmApiKey, fanartApiKey, hideDelay, sleepTimerMinutes, language, libraryFolders, libraryStatus, visualLibraries, externalVisuals, externalVisualKinds, visualLibraryStatus, externalDisclaimerAccepted, onVisualMode, onWallpaperEngineEnabled, onReduceMotion, onSceneAudioIntensity, onMetadataOnline, onArtistImageOnline, onLastFmApiKey, onFanartApiKey, onHideDelay, onSleepTimer, onLanguage, onAddLibraryFolder, onSyncLibrary, onRemoveLibraryFolder, onAddVisualLibrary, onSyncVisualLibraries, onRemoveVisualLibrary, onAcceptExternalDisclaimer }: Pick<Props, "macLayout" | "macAppVersion" | "macSystemSettings" | "macPerformanceSettings" | "macSceneSettings" | "macVideoSettings" | "sceneProjectSettings" | "visualMode" | "wallpaperEngineEnabled" | "reduceMotion" | "sceneAudioIntensity" | "metadataOnline" | "artistImageOnline" | "lastFmApiKey" | "fanartApiKey" | "hideDelay" | "sleepTimerMinutes" | "language" | "libraryFolders" | "libraryStatus" | "visualLibraries" | "externalVisuals" | "externalVisualKinds" | "visualLibraryStatus" | "externalDisclaimerAccepted" | "onVisualMode" | "onWallpaperEngineEnabled" | "onReduceMotion" | "onSceneAudioIntensity" | "onMetadataOnline" | "onArtistImageOnline" | "onLastFmApiKey" | "onFanartApiKey" | "onHideDelay" | "onSleepTimer" | "onLanguage" | "onAddLibraryFolder" | "onSyncLibrary" | "onRemoveLibraryFolder" | "onAddVisualLibrary" | "onSyncVisualLibraries" | "onRemoveVisualLibrary" | "onAcceptExternalDisclaimer">) {
  const { t } = useTranslation(language);
  const en = language === "en";
  const text = (zh: string, english: string) => (en ? english : zh);
  const pageRef = useRef<HTMLElement>(null);
  const [activeSection, setActiveSection] = useState("general");
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  const [sceneAssetRoots, setSceneAssetRoots] = useState<SceneAssetRoot[]>([]);
  const [visualKindDraft, setVisualKindDraft] = useState<ExternalVisualKind[]>(() => normalizeExternalVisualKinds(externalVisualKinds));
  useEffect(() => { if (SCENE_DIAGNOSTICS_ENABLED) void listSceneAssetRoots().then(setSceneAssetRoots).catch(() => setSceneAssetRoots([])); }, []);
  useEffect(() => { setVisualKindDraft(normalizeExternalVisualKinds(externalVisualKinds)); }, [externalVisualKinds]);
  useEffect(() => {
    if (!disclaimerOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDisclaimerOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [disclaimerOpen]);
  useEffect(() => {
    const root = pageRef.current;
    const scroller = root?.closest<HTMLElement>(".browse-content");
    if (!root || !scroller) return;
    const onScroll = () => {
      const groups = Array.from(root.querySelectorAll<HTMLElement>(".settings-group[data-settings-section]"));
      if (!groups.length) return;
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 8) {
        const last = groups[groups.length - 1]?.dataset.settingsSection;
        if (last) { setActiveSection(last); return; }
      }
      const top = scroller.getBoundingClientRect().top + 88;
      let current = groups[0]?.dataset.settingsSection ?? "general";
      for (const group of groups) {
        if (group.getBoundingClientRect().top <= top && group.dataset.settingsSection) current = group.dataset.settingsSection;
      }
      setActiveSection(current);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, []);
  const jumpTo = (section: string) => {
    setActiveSection(section);
    const target = pageRef.current?.querySelector<HTMLElement>(`.settings-group[data-settings-section="${section}"]`);
    const instant = reduceMotion || runtimePlatform() === "windows" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target?.scrollIntoView({ behavior: instant ? "auto" : "smooth", block: "start" });
  };
  const tocItems = [
    { id: "general", label: t("settings.appearance") },
    { id: "library", label: text("音乐库", "Music Library"), count: libraryFolders.length || undefined },
    { id: "visual", label: t("settings.visualResources"), count: wallpaperEngineEnabled && visualLibraries.length ? visualLibraries.length : undefined },
    { id: "network", label: t("settings.network") },
    { id: "about", label: text("关于与更新", "About & Updates") },
  ];
  const toggleVisualKind = (kind: ExternalVisualKind) => setVisualKindDraft((current) => (
    current.includes(kind) ? current.filter((candidate) => candidate !== kind) : normalizeExternalVisualKinds([...current, kind])
  ));
  const visualKindLabel = (kind: ExternalVisualKind) => t(kind === "video" ? "settings.visualKindVideo" : kind === "scene" ? "settings.visualKindScene" : "settings.visualKindWeb");
  const requestVisualDirectory = () => externalDisclaimerAccepted ? onAddVisualLibrary(visualKindDraft) : setDisclaimerOpen(true);
  const acceptDisclaimer = () => { setDisclaimerOpen(false); onAcceptExternalDisclaimer(); onAddVisualLibrary(visualKindDraft); };

  return (
    <section ref={pageRef} className="settings-page">
      <header className="settings-header">
        <h1>{t("settings.title")}</h1>
        <p>{text("管理播放行为、本地曲库、视觉资源与版本更新。", "Manage playback, local libraries, visual resources, and updates.")}</p>
      </header>
      <div className="settings-layout">
        <nav className="settings-toc" aria-label={text("设置分区", "Settings sections")}>
          {tocItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className={activeSection === item.id ? "active" : ""}
              aria-current={activeSection === item.id ? "location" : undefined}
              onClick={() => jumpTo(item.id)}
            >
              <span>{item.label}</span>
              {item.count !== undefined && <small>{item.count}</small>}
            </button>
          ))}
        </nav>

        <div className="settings-groups">
          {macLayout && macSystemSettings}

          <div className="settings-group" data-settings-section="general">
            <div className="settings-group-header">
              <h2>{t("settings.appearance")}</h2>
            </div>
            {runtimePlatform() === "windows" && isTauriRuntime() && <AutomationSettings language={language} />}
            <label className="setting-row">
              <span><strong>{t("settings.hideControls")}</strong><small>{t("settings.hideControlsDesc")}</small></span>
              <select value={hideDelay ?? "never"} onChange={(event) => onHideDelay(event.target.value === "never" ? null : Number(event.target.value))}>
                <option value="never">{t("settings.hideControlsAlways")}</option>
                <option value="3000">{t("settings.hideControls3s")}</option>
                <option value="6000">{t("settings.hideControls6s")}</option>
              </select>
            </label>
            <label className="setting-row">
              <span><strong>{t("settings.sleepTimer")}</strong><small>{t("settings.sleepTimerDesc")}</small></span>
              <select value={sleepTimerMinutes} onChange={(event) => onSleepTimer(Number(event.target.value))}>
                <option value="0">{t("settings.sleepTimerOff")}</option>
                <option value="15">{t("settings.sleepTimer15")}</option>
                <option value="30">{t("settings.sleepTimer30")}</option>
                <option value="45">{t("settings.sleepTimer45")}</option>
                <option value="60">{t("settings.sleepTimer60")}</option>
              </select>
            </label>
            {runtimePlatform() === "android" && <div className="setting-row">
              <span><strong>{text("均衡器", "Equalizer")}</strong><small>{text("Android 原生播放暂不支持内置 EQ，频谱沿用系统分析。", "Built-in EQ is unavailable on Android. Visualization uses native analysis.")}</small></span>
            </div>}
            <label className="setting-row">
              <span><strong>{t("settings.reduceMotion")}</strong><small>{macLayout ? t("settings.macReduceMotionDesc") : t("settings.reduceMotionDesc")}</small></span>
              <Toggle checked={reduceMotion} onChange={onReduceMotion} />
            </label>
            <label className="setting-row">
              <span><strong>{t("settings.language")}</strong><small>{t("settings.languageHint")}</small></span>
              <select value={language} onChange={(event) => onLanguage(event.target.value as SupportedLanguage)}>
                <option value="zh-CN">简体中文</option>
                <option value="en">English</option>
              </select>
            </label>
          </div>
          {macLayout && macPerformanceSettings}

          <div className="settings-group" data-settings-section="library">
            <div className="settings-group-header">
              <div>
                <h2>{t("settings.libraryFolders")}</h2>
                {libraryFolders.length > 0 && <small>{text(`已添加 ${libraryFolders.length} 个目录`, `${libraryFolders.length} folders linked`)}</small>}
              </div>
              <div className="library-folder-actions">
                <button className="primary-button compact" onClick={onAddLibraryFolder}>{t("settings.addFolder")}</button>
                <button className="scan-button" onClick={onSyncLibrary} aria-label={t("settings.scan")} title={t("settings.scan")}><PlayerIcon name="refresh" /></button>
              </div>
            </div>
            {libraryStatus && <p className="library-status" role="status">{libraryStatus}</p>}
            {libraryFolders.length ? (
              <div className="folder-list">
                {libraryFolders.map((folder) => (
                  <div className="folder-row" key={folder.path}>
                    <span>
                      <strong>{folder.path}</strong>
                      <small>{folder.available ? t("library.folderAccessible") : t("library.folderInaccessible")}</small>
                    </span>
                    <button className="text-danger" onClick={() => onRemoveLibraryFolder(folder.path)}>{t("settings.remove")}</button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="settings-empty">{t("settings.noFolders")}</p>
            )}
          </div>

          <div className="settings-group" data-settings-section="visual">
            <div className="settings-group-header">
              <h2>{t("settings.visualResources")}</h2>
            </div>
            {(() => {
              const externalVisualSuspended = !wallpaperEngineEnabled && visualMode.startsWith("external:");
              const displayedVisualMode = externalVisualSuspended ? "spatial" : visualMode;
              return (
                <label className="setting-row playback-visual-setting">
                  <span>
                    <strong>{t("settings.visualMode")}</strong>
                    <small>{externalVisualSuspended ? t("settings.visualModeFallbackDesc") : visualMode === "auto" ? t("settings.visualModeAutoDesc") : t("settings.visualModeFixedDesc")}</small>
                  </span>
                  <select value={displayedVisualMode} onChange={(event) => onVisualMode(event.target.value)}>
                    <option value="auto">{t("settings.visualModeAuto")}</option>
                    <optgroup label={t("settings.builtIn")}>{BUILT_IN_THEMES.map(({ id, labelKey }) => <option value={id} key={id}>{t(labelKey)}</option>)}</optgroup>
                    {wallpaperEngineEnabled && externalVisuals.length > 0 && <optgroup label={t("settings.thirdParty")}>{externalVisuals.map((resource) => <option value={`external:${resource.id}`} key={resource.id}>{resource.title} · {resource.kind === "web" ? "Web" : resource.kind === "scene" ? "Scene" : "Video"}</option>)}</optgroup>}
                  </select>
                </label>
              );
            })()}
            <label className="setting-row wallpaper-engine-setting">
              <span>
                <strong>{t("settings.wallpaperEngineCompat")}</strong>
                <small>
                  {t("settings.wallpaperEngineCompatDesc")}
                  {!wallpaperEngineEnabled && visualLibraries.length > 0 ? text(`（已保留 ${visualLibraries.length} 个资源目录）`, ` (${visualLibraries.length} saved folders preserved)`) : ""}
                </small>
              </span>
              <Toggle checked={wallpaperEngineEnabled} onChange={onWallpaperEngineEnabled} />
            </label>
            {wallpaperEngineEnabled && (
              <div className="we-compat-panel">
                <div className="settings-subsection-header">
                  <div>
                    <h3>{text("Wallpaper Engine 资源目录", "Wallpaper Engine Resource Folders")}</h3>
                    <small>{visualLibraries.length ? text(`已添加 ${visualLibraries.length} 个资源目录`, `${visualLibraries.length} resource folders`) : text("支持 Video、Web 与 Scene 本地资源包", "Supports local Video, Web, and Scene packages")}</small>
                  </div>
                  <div className="library-folder-actions">
                    <button className="secondary-button" onClick={requestVisualDirectory} disabled={!visualKindDraft.length}>{t("settings.addVisualDirectory")}</button>
                    <button className="scan-button" onClick={() => onSyncVisualLibraries(visualKindDraft)} disabled={!visualLibraries.length} aria-label={t("settings.scanUpdate")} title={t("settings.scanUpdate")}><PlayerIcon name="refresh" /></button>
                  </div>
                </div>
                <details className="visual-kind-filter">
                  <summary>
                    <strong>{t("settings.visualKinds")}</strong>
                    <span className="visual-kind-summary-right">
                      <span className="visual-kind-pills">
                        {visualKindDraft.length ? visualKindDraft.map((kind) => <span className="visual-kind-pill" key={kind}>{visualKindLabel(kind)}</span>) : <span className="visual-kind-pill is-empty">{t("settings.visualKindsNone")}</span>}
                      </span>
                      <span className="visual-kind-filter-chevron" aria-hidden="true"><PlayerIcon name="chevronDown" /></span>
                    </span>
                  </summary>
                  <div className="visual-kind-filter-panel">
                    {ALL_EXTERNAL_VISUAL_KINDS.map((kind) => {
                      const checked = visualKindDraft.includes(kind);
                      return (
                        <label key={kind} className={`visual-kind-option${checked ? " is-checked" : ""}`}>
                          <input type="checkbox" checked={checked} onChange={() => toggleVisualKind(kind)} />
                          <span>
                            <strong>{visualKindLabel(kind)}</strong>
                            <small>{t(kind === "video" ? "settings.visualKindVideoDesc" : kind === "scene" ? "settings.visualKindSceneDesc" : "settings.visualKindWebDesc")}</small>
                          </span>
                        </label>
                      );
                    })}
                    <p>{t("settings.visualKindsHint")}</p>
                  </div>
                </details>
                <p className="settings-note">{t("settings.visualNote")}</p>
                {visualLibraryStatus && <p className="library-status" role="status">{visualLibraryStatus}</p>}
                {visualLibraries.length ? (
                  <div className="folder-list">
                    {visualLibraries.map((folder) => (
                      <div className="folder-row" key={folder.path}>
                        <span>
                          <strong>{folder.path}</strong>
                          <small>{folder.available ? t("settings.visualAccessible", { count: folder.resourceCount }) : t("settings.visualInaccessible")}</small>
                        </span>
                        <button className="text-danger" onClick={() => onRemoveVisualLibrary(folder.path)}>{t("settings.remove")}</button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="settings-empty">{t("settings.noVisualDirs")}</p>
                )}
                <div className="we-scene-options">
                  <label className="setting-row">
                    <span><strong>{t("settings.sceneAudioIntensity")}</strong><small>{t("settings.sceneAudioIntensityDesc")}</small></span>
                    <select value={sceneAudioIntensity} onChange={(event) => onSceneAudioIntensity(event.target.value as SceneAudioIntensity)}>
                      <option value="off">{t("settings.sceneAudioOff")}</option>
                      <option value="subtle">{t("settings.sceneAudioSubtle")}</option>
                      <option value="balanced">{t("settings.sceneAudioBalanced")}</option>
                      <option value="strong">{t("settings.sceneAudioStrong")}</option>
                    </select>
                  </label>
                  {macLayout && macSceneSettings}
                  {macLayout && macVideoSettings}
                </div>
                {SCENE_DIAGNOSTICS_ENABLED && (
                  <div className="we-scene-debug">
                    <div className="settings-subsection-header">
                      <div>
                        <h3>{t("settings.sceneAssetRoots")}</h3>
                        <small>{text("开发调试 · 自动或手动指定 Wallpaper Engine assets 目录", "Diagnostics · Auto-detected or custom Wallpaper Engine assets root")}</small>
                      </div>
                      <div className="library-folder-actions">
                        <button className="secondary-button" onClick={() => { void chooseSceneAssetRoot(t("settings.addSceneAssetRoot")).then((roots) => { if (roots) setSceneAssetRoots(roots); }); }}>{t("settings.addSceneAssetRoot")}</button>
                      </div>
                    </div>
                    <p className="settings-note">{t("settings.sceneAssetRootsNote")}</p>
                    {sceneAssetRoots.length ? (
                      <div className="folder-list">
                        {sceneAssetRoots.map((root) => (
                          <div className="folder-row" key={`${root.source}:${root.path}`}>
                            <span>
                              <strong>{root.path}</strong>
                              <small>{root.available ? (root.source === "we-assets" ? t("settings.sceneAssetRootAuto") : t("settings.sceneAssetRootConfigured")) : t("settings.sceneAssetRootUnavailable")}</small>
                            </span>
                            {root.source === "user-assets" && <button className="text-danger" onClick={() => { void removeSceneAssetRoot(root.path).then(setSceneAssetRoots); }}>{t("settings.remove")}</button>}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="settings-empty">{t("settings.sceneAssetRootsEmpty")}</p>
                    )}
                    {sceneProjectSettings}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="settings-group" data-settings-section="network">
            <div className="settings-group-header">
              <h2>{t("settings.network")}</h2>
            </div>
            <label className="setting-row">
              <span><strong>{t("settings.onlineMetadata")}</strong><small>{t("settings.onlineMetadataDesc")}</small></span>
              <Toggle checked={metadataOnline} onChange={onMetadataOnline} />
            </label>
            <label className="setting-row">
              <span><strong>{t("settings.onlineArtistImages")}</strong><small>{t("settings.onlineArtistImagesDesc")}</small></span>
              <Toggle checked={artistImageOnline} onChange={onArtistImageOnline} />
            </label>
            <label className={`setting-row api-key-row${artistImageOnline ? "" : " is-muted"}`}>
              <span>
                <strong>{t("settings.lastFmKey")}</strong>
                <small>{t("settings.lastFmKeyDesc")}{!artistImageOnline ? text("（开启上方开关后生效）", " (active when online lookup is enabled)") : ""}</small>
              </span>
              <input type="password" value={lastFmApiKey} onChange={(event) => onLastFmApiKey(event.target.value.trim())} placeholder={t("settings.lastFmPlaceholder")} autoComplete="off" />
            </label>
            <label className={`setting-row api-key-row${artistImageOnline ? "" : " is-muted"}`}>
              <span>
                <strong>{t("settings.fanartKey")}</strong>
                <small>{t("settings.fanartKeyDesc")}{!artistImageOnline ? text("（开启上方开关后生效）", " (active when online lookup is enabled)") : ""}</small>
              </span>
              <input type="password" value={fanartApiKey} onChange={(event) => onFanartApiKey(event.target.value.trim())} placeholder={t("settings.fanartPlaceholder")} autoComplete="off" />
            </label>
          </div>

          <div className="settings-group" data-settings-section="about">
            <div className="settings-group-header">
              <h2>{t("settings.about")}</h2>
            </div>
            <AppUpdateSection language={language} fallbackVersion={macAppVersion} />
          </div>
        </div>
      </div>

      {disclaimerOpen && <div className="playlist-dialog-backdrop external-disclaimer-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDisclaimerOpen(false); }}><section className="external-disclaimer-dialog" role="alertdialog" aria-modal="true" aria-labelledby="external-disclaimer-title" aria-describedby="external-disclaimer-copy"><div className="external-disclaimer-heading"><h2 id="external-disclaimer-title">{t("settings.externalDisclaimerTitle")}</h2></div><p id="external-disclaimer-copy" className="external-disclaimer-copy">{t("settings.externalDisclaimerText")}</p><p className="external-disclaimer-detail">{t("settings.externalDisclaimerDetail")}</p><footer><button className="secondary-button" onClick={() => setDisclaimerOpen(false)}>{t("settings.cancel")}</button><button className="primary-button compact" autoFocus onClick={acceptDisclaimer}>{t("settings.acknowledgeContinue")}</button></footer></section></div>}
    </section>
  );
}

function ListFloatNavigator({ visible, canLocate, language, onTop, onLocate, onBottom }: { visible: boolean; canLocate: boolean; language: string; onTop: () => void; onLocate: () => void; onBottom: () => void }) {
  const { t } = useTranslation(language);
  if (!visible) return null;
  return <aside className="list-float-nav" aria-label={t("list.navigator")}><button onClick={onTop} title={t("list.toTop")} aria-label={t("list.toTop")}><PlayerIcon name="toTop" /></button>{canLocate && <button className="locate" onClick={onLocate} title={t("list.locateCurrent")} aria-label={t("list.locateCurrent")}><PlayerIcon name="locate" /></button>}<button onClick={onBottom} title={t("list.toBottom")} aria-label={t("list.toBottom")}><PlayerIcon name="toBottom" /></button></aside>;
}

export default function BrowseViews(props: Props) {
  activeTrackActions = { onRevealTrack: props.onRevealTrack, onUpdateTrackCover: props.onUpdateTrackCover, onRemoveLibraryTrack: props.onRemoveLibraryTrack };
  const { page, library, playlists, activePlaylist, activePlaylistTracks, activeSmartCollection, smartCollectionCovers, playlistCovers, homeHeroCoverUrls, currentTrackId, playing, visualMode, wallpaperEngineEnabled, reduceMotion, hideDelay, sleepTimerMinutes, language, libraryFolders, libraryStatus, visualLibraries, externalVisuals, externalVisualKinds, visualLibraryStatus, externalDisclaimerAccepted, onNavigate, onOpenPlaylist, onOpenSmartCollection, onOpenStats, onImport, onPlayTrack, onToggleFavorite, onCreatePlaylist, onChoosePlaylistCover, onVisualMode, onWallpaperEngineEnabled, onReduceMotion, onHideDelay, onSleepTimer, onLanguage, onAddLibraryFolder, onSyncLibrary, onRemoveLibraryFolder, onAddVisualLibrary, onSyncVisualLibraries, onRemoveVisualLibrary, onAcceptExternalDisclaimer } = props;
  const { metadataOnline, artistImageOnline, lastFmApiKey, fanartApiKey, onMetadataOnline, onArtistImageOnline, onLastFmApiKey, onFanartApiKey } = props;
  const contentRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (runtimePlatform() === "android" && (page === "list" || page === "playlist" || page === "smart")) {
      contentRef.current?.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [page, activePlaylist?.id, activeSmartCollection?.title]);
  const [showNavigator, setShowNavigator] = useState(false);
  const navigationTracks = page === "playlist" ? activePlaylistTracks : page === "smart" ? activeSmartCollection?.tracks ?? [] : library;
  const canLocate = Boolean(currentTrackId && navigationTracks.some((track) => track.id === currentTrackId));
  const scrollContainer = () => {
    const content = contentRef.current;
    const table = content?.querySelector<HTMLElement>(".track-table");
    return table && getComputedStyle(table).overflowY === "auto" ? table : content;
  };
  useLayoutEffect(() => {
    if (props.macLayout) return;
    if (contentRef.current) contentRef.current.scrollTop = 0;
    const scroll = scrollContainer();
    if (scroll) scroll.scrollTop = 0;
  }, [page, activePlaylist?.id, activeSmartCollection?.title, props.macLayout]);
  useEffect(() => {
    const pane = contentRef.current;
    if (!pane || (page !== "list" && page !== "playlist" && page !== "smart")) { setShowNavigator(false); return; }
    let observedTable: HTMLElement | null = null;
    const check = () => {
      // Short Windows windows switch from the table to the enclosing pane.
      // Re-read the scroll owner when layout or the result rows change.
      const table = pane.querySelector<HTMLElement>(".track-table");
      if (table !== observedTable) {
        if (observedTable) observer.unobserve(observedTable);
        if (table) observer.observe(table);
        observedTable = table;
      }
      const scroll = scrollContainer();
      setShowNavigator(Boolean(scroll && scroll.scrollHeight > scroll.clientHeight + 8));
    };
    const observer = new ResizeObserver(check);
    observer.observe(pane);
    const mutation = new MutationObserver(check);
    mutation.observe(pane, { childList: true, subtree: true });
    check();
    return () => { observer.disconnect(); mutation.disconnect(); };
  }, [activePlaylistTracks.length, activeSmartCollection?.tracks.length, library.length, page]);
  const scrollTo = (top: number) => scrollContainer()?.scrollTo({ top, behavior: runtimePlatform() === "windows" ? "instant" : "smooth" });
  const locateCurrent = () => {
    const escapedId = currentTrackId && CSS.escape(currentTrackId);
    const row = escapedId ? contentRef.current?.querySelector<HTMLElement>(`[data-track-id="${escapedId}"]`) : undefined;
    const scroll = scrollContainer();
    if (!row || !scroll) return;
    if (scroll === contentRef.current) {
      row.scrollIntoView({ block: "center", behavior: "smooth" });
    } else {
      const headerHeight = scroll.querySelector(".track-header")?.getBoundingClientRect().height ?? 0;
      const bounds = row.getBoundingClientRect();
      const rowTop = bounds.top - scroll.getBoundingClientRect().top + scroll.scrollTop;
      const top = rowTop - headerHeight - Math.max(0, (scroll.clientHeight - headerHeight - bounds.height) / 2);
      scroll.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
    }
  };
  const onLocate = locateCurrent;
  return <section className={`browse-shell${["list", "playlist", "smart"].includes(page) ? " is-track-page" : ""}`}>{!props.macLayout && <Nav page={page} onNavigate={onNavigate} language={language} showDownloader={props.showDownloader} />}<main ref={contentRef} className="browse-content">{page === "home" && <Home onContinueListening={props.onContinueListening} currentTrackId={currentTrackId} macLayout={props.macLayout} library={library} playlists={playlists} smartCollectionCovers={smartCollectionCovers} playlistCovers={playlistCovers} homeHeroCoverUrls={homeHeroCoverUrls} artistAvatarUrls={props.artistAvatarUrls} recommendedArtists={props.recommendedArtists} language={language} onImport={onImport} onNavigate={onNavigate} onOpenPlaylist={onOpenPlaylist} onOpenSmartCollection={onOpenSmartCollection} onOpenStats={onOpenStats} onOpenArtist={props.onOpenArtist} onPlayTrack={onPlayTrack} onToggleFavorite={onToggleFavorite} onCreatePlaylist={onCreatePlaylist} onChoosePlaylistCover={onChoosePlaylistCover} />}{page === "list" && <List macLayout={props.macLayout} macTrackActions={props.macTrackActions} macSearchQuery={props.macSearchQuery} library={library} currentTrackId={currentTrackId} playing={playing} language={language} onImport={onImport} onPlayTrack={onPlayTrack} onToggleFavorite={onToggleFavorite} />}{page === "playlist" && <PlaylistView macLayout={props.macLayout} macTrackActions={props.macTrackActions} playlist={activePlaylist} tracks={activePlaylistTracks} library={library} currentTrackId={currentTrackId} playing={playing} language={language} onBack={() => onNavigate("home")} onPlayTrack={props.onPlayPlaylistTrack} onToggleFavorite={onToggleFavorite} onUpdatePlaylist={props.onUpdatePlaylist} onUpdatePlaylistTracks={props.onUpdatePlaylistTracks} onDeletePlaylist={props.onDeletePlaylist} onChoosePlaylistCover={onChoosePlaylistCover} />}{page === "smart" && <SmartCollectionView macLayout={props.macLayout} macTrackActions={props.macTrackActions} collection={activeSmartCollection} currentTrackId={currentTrackId} playing={playing} language={language} onBack={() => onNavigate("home")} onPlayTrack={props.onPlaySmartTrack} onToggleFavorite={onToggleFavorite} />}{page === "external" && props.externalFileActions && <ExternalFilesView library={library} language={language} actions={props.externalFileActions} currentTrackId={currentTrackId} playing={playing} onPlay={onPlayTrack} />}{page === "stats" && <StatsView artistAvatarUrls={props.artistAvatarUrls} annualPlayback={props.annualPlayback} onCreatePlaylist={props.onCreatePlaylist} reduceMotion={reduceMotion} library={library} language={language} currentTrackId={currentTrackId} playing={playing} onPlayTrack={onPlayTrack} onBack={() => onNavigate("home")} />}{page === "downloader" && <DownloaderView language={language} onOpenPlugins={() => onNavigate("plugins")} />}{page === "themes" && props.themeSettings}{page === "plugins" && props.pluginSettings}{page === "settings" && <Settings macLayout={props.macLayout} macAppVersion={props.macAppVersion} macSystemSettings={props.macSystemSettings} macPerformanceSettings={props.macPerformanceSettings} macSceneSettings={props.macSceneSettings} macVideoSettings={props.macVideoSettings} sceneProjectSettings={props.sceneProjectSettings} visualMode={visualMode} wallpaperEngineEnabled={wallpaperEngineEnabled} reduceMotion={reduceMotion} sceneAudioIntensity={props.sceneAudioIntensity} metadataOnline={metadataOnline} artistImageOnline={artistImageOnline} lastFmApiKey={lastFmApiKey} fanartApiKey={fanartApiKey} hideDelay={hideDelay} sleepTimerMinutes={sleepTimerMinutes} language={language} libraryFolders={libraryFolders} libraryStatus={libraryStatus} visualLibraries={visualLibraries} externalVisuals={externalVisuals} externalVisualKinds={externalVisualKinds} visualLibraryStatus={visualLibraryStatus} externalDisclaimerAccepted={externalDisclaimerAccepted} onVisualMode={onVisualMode} onWallpaperEngineEnabled={onWallpaperEngineEnabled} onReduceMotion={onReduceMotion} onSceneAudioIntensity={props.onSceneAudioIntensity} onMetadataOnline={onMetadataOnline} onArtistImageOnline={onArtistImageOnline} onLastFmApiKey={onLastFmApiKey} onFanartApiKey={onFanartApiKey} onHideDelay={onHideDelay} onSleepTimer={onSleepTimer} onLanguage={onLanguage} onAddLibraryFolder={onAddLibraryFolder} onSyncLibrary={onSyncLibrary} onRemoveLibraryFolder={onRemoveLibraryFolder} onAddVisualLibrary={onAddVisualLibrary} onSyncVisualLibraries={onSyncVisualLibraries} onRemoveVisualLibrary={onRemoveVisualLibrary} onAcceptExternalDisclaimer={onAcceptExternalDisclaimer} />}</main><ListFloatNavigator visible={showNavigator} canLocate={canLocate} language={language} onTop={() => scrollTo(0)} onLocate={onLocate} onBottom={() => scrollTo(scrollContainer()?.scrollHeight ?? 0)} /></section>;
}
