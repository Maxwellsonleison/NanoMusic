import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ThemeId } from "./types";
import { desktopMediaUrl } from "./lib/desktopLibrary";
import type { DesktopLibraryFolder, DesktopPlaylist } from "./lib/desktopLibrary";
import type { ExternalVisualResource, VisualLibraryFolder } from "./lib/visualLibrary";

export type AppPage = "home" | "list" | "playlist" | "smart" | "settings" | "player";

export type LocalTrack = { id: string; title: string; artist: string; album?: string; url: string; nativePath?: string; coverUrl?: string; favorite: boolean; duration?: number; progressMs?: number; lyricPath?: string; playCount?: number; lastPlayedMs?: number; addedAtMs?: number; favoriteAtMs?: number; qualityLabel?: "hq" | "hires"; mediaKind?: "audio" | "video" };
export type SmartCollectionCover = Partial<Record<"favorites" | "daily" | "recent", string>>;
export type PlaylistCover = Partial<Record<number, string>>;

type Props = {
  page: Exclude<AppPage, "player">; library: LocalTrack[]; playlists: DesktopPlaylist[]; activePlaylist?: DesktopPlaylist; activePlaylistTracks: LocalTrack[]; activeSmartCollection?: { title: string; description: string; tracks: LocalTrack[]; kind?: "artist" }; smartCollectionCovers: SmartCollectionCover; playlistCovers: PlaylistCover; homeHeroCoverUrls: string[]; artistAvatarUrls: Record<string, string>; recommendedArtists: string[]; currentTrackId?: string; playing: boolean; visualMode: string; reduceMotion: boolean; artistImageOnline: boolean; lastFmApiKey: string; fanartApiKey: string; hideDelay: number | null; sleepTimerMinutes: number; language: string; libraryFolders: DesktopLibraryFolder[]; libraryStatus?: string; visualLibraries: VisualLibraryFolder[]; externalVisuals: ExternalVisualResource[]; visualLibraryStatus?: string; externalDisclaimerAccepted: boolean;
  onNavigate: (page: AppPage) => void; onOpenPlaylist: (playlistId: number) => void; onOpenSmartCollection: (kind: "favorites" | "daily" | "recent") => void; onOpenArtist: (artist: string) => void; onImport: () => void; onPlayTrack: (track: LocalTrack, sourceTracks?: LocalTrack[]) => void; onPlayPlaylistTrack: (track: LocalTrack, sourceTracks?: LocalTrack[]) => void; onPlaySmartTrack: (track: LocalTrack, sourceTracks?: LocalTrack[]) => void; onToggleFavorite: (id: string) => void; onCreatePlaylist: (title: string, description: string, coverPath: string | undefined, trackIds: string[]) => Promise<void>; onUpdatePlaylist: (playlistId: number, title: string, description: string, coverPath?: string) => Promise<void>; onUpdatePlaylistTracks: (playlistId: number, trackIds: string[]) => Promise<void>; onDeletePlaylist: (playlistId: number) => Promise<void>; onChoosePlaylistCover: () => Promise<string | undefined>; onVisualMode: (mode: string) => void; onReduceMotion: (value: boolean) => void; onArtistImageOnline: (value: boolean) => void; onLastFmApiKey: (value: string) => void; onFanartApiKey: (value: string) => void; onHideDelay: (value: number | null) => void; onSleepTimer: (value: number) => void; onLanguage: (value: string) => void; onAddLibraryFolder: () => void; onSyncLibrary: () => void; onRemoveLibraryFolder: (path: string) => void; onAddVisualLibrary: () => void; onSyncVisualLibraries: () => void; onRemoveVisualLibrary: (path: string) => void; onAcceptExternalDisclaimer: () => void;
};

const themeName: Record<ThemeId, string> = { spatial: "空间歌词", ocean: "海浪网格", wave: "极简波形", particles: "粒子", spectrum: "环形频谱", tunnel: "霓虹隧道", earth: "矩阵地球", rain: "下雨窗户" };
const duration = (value?: number) => !value || !Number.isFinite(value) ? "—" : `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
const totalDuration = (library: LocalTrack[]) => {
  const minutes = Math.round(library.reduce((sum, item) => sum + (item.duration ?? 0), 0) / 60);
  return minutes >= 60 ? `约 ${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}` : `约 ${minutes} 分钟`;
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
const artistNameCollator = new Intl.Collator("zh-Hans-u-co-pinyin", { numeric: true, sensitivity: "base" });
const artistIndexLetters = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ");
const artistInitial = (artist: string) => {
  const normalized = artist.trim();
  const first = normalized.charAt(0).toLocaleUpperCase("zh-CN");
  if (/^[A-Z]$/.test(first)) return first;
  if (/^[0-9#]/.test(first)) return "#";
  const letter = artistIndexLetters.find((candidate, index) => artistNameCollator.compare(normalized, candidate) >= 0 && (index === artistIndexLetters.length - 1 || artistNameCollator.compare(normalized, artistIndexLetters[index + 1]) < 0));
  return letter ?? "#";
};
type ArtistSummary = { name: string; trackCount: number; coverUrl?: string; initial: string };

function heroCoverWallStyle(index: number, total: number) {
  const random = (salt: number) => {
    const value = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
    return value - Math.floor(value);
  };
  const columns = Math.max(3, Math.ceil(Math.sqrt(total * 2)));
  const rows = Math.max(1, Math.ceil(total / columns));
  const column = index % columns;
  const row = Math.floor(index / columns);
  const x = Math.max(-2, Math.min(91, column / Math.max(1, columns - 1) * 88 + (random(1) - .5) * 7));
  const y = Math.max(-3, Math.min(77, row / Math.max(1, rows - 1) * 76 + (random(2) - .5) * 10));
  const size = Math.round(Math.max(48, Math.min(118, 104 - total * .55 + random(3) * 42)));
  const tilt = ((random(4) - .5) * 16).toFixed(1);
  return { "--hero-x": `${x.toFixed(1)}%`, "--hero-y": `${y.toFixed(1)}%`, "--hero-size": `${size}px`, "--hero-tilt": `${tilt}deg`, "--hero-layer": String(index + 1) } as React.CSSProperties;
}
type TrackSortKey = "title" | "addedAt";
type TrackSortDirection = "asc" | "desc";
type TrackSort = { key: TrackSortKey; direction: TrackSortDirection };
const defaultTrackSort: TrackSort = { key: "addedAt", direction: "asc" };
const trackTitleCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const sortTracks = (tracks: LocalTrack[], sort: TrackSort, timestampFor: (track: LocalTrack) => number = (track) => track.addedAtMs ?? 0) => [...tracks].sort((left, right) => {
  const value = sort.key === "title"
    ? trackTitleCollator.compare(left.title, right.title) || trackTitleCollator.compare(left.artist, right.artist) || left.id.localeCompare(right.id)
    : timestampFor(left) - timestampFor(right) || trackTitleCollator.compare(left.title, right.title) || left.id.localeCompare(right.id);
  return sort.direction === "asc" ? value : -value;
});
const sortRecentTracks = (tracks: LocalTrack[]) => [...tracks].sort((left, right) => (right.lastPlayedMs ?? 0) - (left.lastPlayedMs ?? 0) || (right.playCount ?? 0) - (left.playCount ?? 0) || trackTitleCollator.compare(left.title, right.title));

function TrackSortMenu({ sort, onChange, recentLocked = false, timeLabel = "添加时间" }: { sort: TrackSort; onChange: (sort: TrackSort) => void; recentLocked?: boolean; timeLabel?: string }) {
  const [open, setOpen] = useState(false);
  const choose = (next: TrackSort) => { onChange(next); setOpen(false); };
  if (recentLocked) return <span className="track-sort-status" title="历史播放固定按最近播放时间排序">↻</span>;
  return <div className="track-sort-menu-wrap">
    <button className="track-sort-trigger" onClick={() => setOpen((value) => !value)} aria-label="列表排序" aria-haspopup="menu" aria-expanded={open} title="列表排序">⋮</button>
    {open && <div className="track-sort-popover" role="menu" aria-label="列表排序选项">
      <button className={sort.key === "addedAt" ? "active" : ""} onClick={() => choose({ ...sort, key: "addedAt" })} role="menuitem">按{timeLabel}</button>
      <button className={sort.key === "title" ? "active" : ""} onClick={() => choose({ ...sort, key: "title" })} role="menuitem">按名称</button>
      <span className="track-sort-divider" />
      <button className={sort.direction === "asc" ? "active" : ""} onClick={() => choose({ ...sort, direction: "asc" })} role="menuitem">正序</button>
      <button className={sort.direction === "desc" ? "active" : ""} onClick={() => choose({ ...sort, direction: "desc" })} role="menuitem">逆序</button>
    </div>}
  </div>;
}

function TrackSortControl({ sort, onChange, recentLocked = false, timeLabel = "添加时间" }: { sort: TrackSort; onChange: (sort: TrackSort) => void; recentLocked?: boolean; timeLabel?: string }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setTarget(document.querySelector<HTMLElement>(".list-page .track-table .track-header > span:last-child"));
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return target ? createPortal(<TrackSortMenu sort={sort} onChange={onChange} recentLocked={recentLocked} timeLabel={timeLabel} />, target) : null;
}

function Nav({ page, onNavigate }: Pick<Props, "page" | "onNavigate">) {
  const items: Array<{ id: Exclude<AppPage, "player" | "playlist" | "smart">; label: string; icon: string }> = [{ id: "home", label: "主页", icon: "⌂" }, { id: "list", label: "歌曲列表", icon: "≡" }, { id: "settings", label: "设置", icon: "⚙" }];
  return <nav className="app-nav" aria-label="主导航">{items.map((item) => <button key={item.id} className={page === item.id ? "nav-button active" : "nav-button"} onClick={() => onNavigate(item.id)}><span>{item.icon}</span>{item.label}</button>)}</nav>;
}

function Cover({ title, coverUrl, small = false, monogram = false, empty = false }: { title: string; coverUrl?: string; small?: boolean; monogram?: boolean; empty?: boolean }) {
  const hue = hueFor(title);
  return <div className={`${small ? "cover small" : "cover"}${monogram ? " monogram" : ""}${coverUrl ? " has-art" : ""}${empty ? " empty" : ""}`} style={{ "--cover-hue": String(hue) } as React.CSSProperties} aria-hidden="true">{coverUrl && <img src={coverUrl} alt="" loading="lazy" decoding="async" onError={(event) => { event.currentTarget.style.display = "none"; event.currentTarget.parentElement?.classList.remove("has-art"); }} />}{!empty && <span>{title.slice(0, 1).toUpperCase()}</span>}</div>;
}

function TrackBadges({ track }: { track: LocalTrack }) {
  return <span className="track-badges" aria-label={track.mediaKind === "video" ? "视频" : track.qualityLabel === "hires" ? "Hi Res 高解析音频" : track.qualityLabel === "hq" ? "HQ 无损音频" : undefined}>
    {track.qualityLabel === "hq" && <i className="quality-hq">HQ</i>}
    {track.qualityLabel === "hires" && <i className="quality-hires">Hi Res</i>}
    {track.mediaKind === "video" && <i className="media-video-tag" title="视频">▶</i>}
  </span>;
}

function TrackText({ track, subtitle }: { track: LocalTrack; subtitle: string }) {
  return <span><span className="track-title-line"><strong>{track.title}</strong><TrackBadges track={track} /></span><small>{subtitle}</small></span>;
}

function Home({ library, playlists, smartCollectionCovers, playlistCovers, homeHeroCoverUrls, artistAvatarUrls, recommendedArtists, onImport, onNavigate, onOpenPlaylist, onOpenSmartCollection, onOpenArtist, onPlayTrack, onToggleFavorite, onCreatePlaylist, onChoosePlaylistCover }: Pick<Props, "library" | "playlists" | "smartCollectionCovers" | "playlistCovers" | "homeHeroCoverUrls" | "artistAvatarUrls" | "recommendedArtists" | "onImport" | "onNavigate" | "onOpenPlaylist" | "onOpenSmartCollection" | "onOpenArtist" | "onPlayTrack" | "onToggleFavorite" | "onCreatePlaylist" | "onChoosePlaylistCover">) {
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [playlistTitle, setPlaylistTitle] = useState("");
  const [playlistDescription, setPlaylistDescription] = useState("");
  const [coverPath, setCoverPath] = useState<string>();
  const [selectedTracks, setSelectedTracks] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [artistsOpen, setArtistsOpen] = useState(false);
  const [artistsLeaving, setArtistsLeaving] = useState(false);
  const favoriteCount = library.filter((track) => track.favorite).length;
  const cards = [{ title: "收藏单", caption: `${favoriteCount} 首喜欢的歌`, key: "favorites" as const }, ...(library.length > 10 ? [{ title: "每日十首", caption: "今日随机推荐", key: "daily" as const }] : []), { title: "历史播放", caption: "最近 7 天的播放记录", key: "recent" as const }];
  const artists = recommendedArtists;
  const allArtists = useMemo(() => {
    const grouped = new Map<string, ArtistSummary>();
    for (const track of library) {
      const name = track.artist.trim();
      if (!name || name === "未知艺术家" || name === "本地文件") continue;
      const current = grouped.get(name);
      grouped.set(name, current ? { ...current, trackCount: current.trackCount + 1, coverUrl: current.coverUrl ?? track.coverUrl } : { name, trackCount: 1, coverUrl: track.coverUrl, initial: artistInitial(name) });
    }
    return [...grouped.values()].sort((left, right) => left.initial.localeCompare(right.initial) || artistNameCollator.compare(left.name, right.name));
  }, [library]);
  const artistGroups = useMemo(() => {
    const groups = new Map<string, ArtistSummary[]>();
    for (const artist of allArtists) groups.set(artist.initial, [...(groups.get(artist.initial) ?? []), artist]);
    return [...groups.entries()].sort(([left], [right]) => left === "#" ? 1 : right === "#" ? -1 : left.localeCompare(right));
  }, [allArtists]);
  const closeCreator = () => { setCreatorOpen(false); setPlaylistTitle(""); setPlaylistDescription(""); setCoverPath(undefined); setSelectedTracks(new Set()); };
  const closeArtists = () => { setArtistsLeaving(true); window.setTimeout(() => { setArtistsOpen(false); setArtistsLeaving(false); }, 260); };
  useEffect(() => {
    if (!artistsOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") closeArtists(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [artistsOpen]);
  const submitPlaylist = async () => {
    if (!playlistTitle.trim() || !selectedTracks.size) return;
    setCreating(true);
    try { await onCreatePlaylist(playlistTitle, playlistDescription, coverPath, [...selectedTracks]); closeCreator(); } catch { /* App displays the persistence error as a toast. */ } finally { setCreating(false); }
  };
  return <>
    <section className={homeHeroCoverUrls.length >= 3 ? "home-hero has-album-art" : "home-hero"}><div className="home-hero-copy"><p className="section-kicker">你的音乐空间</p><h1>让每一首歌都有自己的画面</h1><button className="primary-button" onClick={onImport}>导入音乐</button></div>{homeHeroCoverUrls.length >= 3 ? <div className={homeHeroCoverUrls.length > 5 ? "hero-cover-collage is-dense" : "hero-cover-collage"} aria-label={`来自本地曲库的 ${homeHeroCoverUrls.length} 张专辑封面`}><span className="hero-collage-glow" />{homeHeroCoverUrls.map((coverUrl, index) => <img src={coverUrl} alt="" key={coverUrl} className={`hero-cover hero-cover-${index + 1}`} style={homeHeroCoverUrls.length > 5 ? heroCoverWallStyle(index, homeHeroCoverUrls.length) : undefined} loading="eager" decoding="async" />)}</div> : <div className="hero-art" aria-hidden="true"><span>✦</span><span>◌</span><span>✧</span></div>}</section>
    <section className="browse-section"><div className="section-heading"><h2>为你准备</h2></div><div className="card-grid">{cards.map((card) => <button className="media-card" key={card.key} onClick={() => onOpenSmartCollection(card.key)}><Cover title={card.title} coverUrl={smartCollectionCovers[card.key]} empty={!smartCollectionCovers[card.key]} /><strong>{card.title}</strong><span>{card.caption}</span></button>)}</div></section>
    <section className="browse-section"><div className="section-heading"><h2>艺术家推荐</h2><button onClick={() => setArtistsOpen(true)}>查看全部</button></div>{artists.length ? <div className="artist-cards">{artists.map((artist) => <button key={artist} onClick={() => onOpenArtist(artist)}><span className={artistAvatarUrls[artist] ? "artist-avatar has-image" : "artist-avatar"}>{artistAvatarUrls[artist] && <img src={artistAvatarUrls[artist]} alt="" loading="lazy" />}</span><span><strong>{artist}</strong><small>{library.filter((track) => track.artist === artist).length} 首歌曲</small></span></button>)}</div> : <p className="section-empty">导入更多音乐后，会按你的本地艺术家建立推荐。</p>}</section>
    <section className="browse-section"><div className="section-heading"><h2>我的歌单</h2><button onClick={() => setCreatorOpen(true)}>＋ 新建歌单</button></div>{playlists.length ? <div className="playlist-grid">{playlists.map((playlist) => { const coverUrl = playlist.coverPath ? desktopMediaUrl(playlist.coverPath) : playlistCovers[playlist.id]; return <button className="playlist-card" key={playlist.id} onClick={() => onOpenPlaylist(playlist.id)}><Cover title={playlist.title} coverUrl={coverUrl} empty={!coverUrl} /><strong>{playlist.title}</strong><span>{playlist.description || "未添加描述"}</span><small>{playlist.trackCount} 首歌曲</small></button>; })}</div> : <div className="empty-card"><strong>创建你的第一张歌单</strong><span>从本地歌曲库选择歌曲，加入名称、描述和封面。</span><button onClick={() => setCreatorOpen(true)}>新建歌单</button></div>}</section>
    <section className="browse-section"><div className="section-heading"><h2>最近加入</h2><button onClick={() => onNavigate("list")}>歌曲列表</button></div>{library.length ? <div className="track-preview">{library.slice(0, 5).map((track) => <div className="preview-row" key={track.id}><button className="preview-main" onClick={() => onPlayTrack(track)}><Cover title={track.title} coverUrl={track.coverUrl} small /><span><strong>{track.title}</strong><small>{track.artist}</small></span></button><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label="切换喜爱">♥</button></div>)}</div> : <div className="empty-card"><strong>还没有本地音乐</strong><span>导入一首歌曲后，它会出现在这里。</span><button onClick={onImport}>选择音频文件</button></div>}</section>
    {artistsOpen && <section className={artistsLeaving ? "artist-overlay leaving" : "artist-overlay"} role="dialog" aria-modal="true" aria-label="全部艺术家"><div className="artist-overlay-panel"><header><div><p className="section-kicker">本地音乐库</p><h1>全部艺术家</h1><p>{allArtists.length} 位艺术家 · 按名称首字母排列</p></div><button className="artist-overlay-close" onClick={closeArtists} aria-label="关闭全部艺术家">×</button></header><div className="artist-overlay-scroll">{artistGroups.map(([initial, group]) => <section className="artist-index-group" id={`artist-index-${initial}`} key={initial}><h2>{initial}</h2><div className="artist-all-grid">{group.map((artist) => <button key={artist.name} onClick={() => onOpenArtist(artist.name)}><span className={artistAvatarUrls[artist.name] || artist.coverUrl ? "artist-avatar has-image" : "artist-avatar"}>{(artistAvatarUrls[artist.name] || artist.coverUrl) && <img src={artistAvatarUrls[artist.name] || artist.coverUrl} alt="" loading="lazy" />}</span><span><strong>{artist.name}</strong><small>{artist.trackCount} 首歌曲</small></span></button>)}</div></section>)}</div><nav className="artist-index-bar" aria-label="艺术家首字母导航">{artistGroups.map(([initial]) => <button key={initial} onClick={() => document.getElementById(`artist-index-${initial}`)?.scrollIntoView({ block: "start", behavior: "smooth" })}>{initial}</button>)}</nav></div></section>}
    {creatorOpen && <div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeCreator(); }}><section className="playlist-dialog" role="dialog" aria-modal="true" aria-label="新建歌单"><header><div><p className="section-kicker">自定义歌单</p><h2>新建歌单</h2></div><button onClick={closeCreator} aria-label="关闭">×</button></header><label><span>歌单名称</span><input value={playlistTitle} maxLength={60} onChange={(event) => setPlaylistTitle(event.target.value)} placeholder="例如：深夜循环" autoFocus /></label><label><span>描述</span><textarea value={playlistDescription} maxLength={240} onChange={(event) => setPlaylistDescription(event.target.value)} placeholder="为这张歌单写一句说明（可选）" /></label><div className="playlist-cover-picker"><span><strong>歌单封面</strong><small>{coverPath ? coverPath.split(/[\\/]/).pop() : "未选择时优先使用歌单首个真实专辑封面"}</small></span><button className="secondary-button" onClick={() => { void onChoosePlaylistCover().then(setCoverPath); }}>选择图片</button></div><div className="playlist-track-picker"><div><strong>选择歌曲</strong><small>已选 {selectedTracks.size} 首</small></div><div className="playlist-track-list">{library.map((track) => <label key={track.id}><input type="checkbox" checked={selectedTracks.has(track.id)} onChange={() => setSelectedTracks((current) => { const next = new Set(current); if (next.has(track.id)) next.delete(track.id); else next.add(track.id); return next; })} /><Cover title={track.title} coverUrl={track.coverUrl} small /><span><strong>{track.title}</strong><small>{track.artist}</small></span></label>)}</div></div><footer><button className="secondary-button" onClick={closeCreator}>取消</button><button className="primary-button" disabled={!playlistTitle.trim() || !selectedTracks.size || creating} onClick={() => { void submitPlaylist(); }}>{creating ? "正在创建…" : `创建歌单（${selectedTracks.size}）`}</button></footer></section></div>}
  </>;
}

function List({ library, currentTrackId, playing, onImport, onPlayTrack, onToggleFavorite }: Pick<Props, "library" | "currentTrackId" | "playing" | "onImport" | "onPlayTrack" | "onToggleFavorite">) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<TrackSort>(defaultTrackSort);
  const sortedLibrary = useMemo(() => sortTracks(library, sort), [library, sort]);
  const filteredLibrary = useMemo(() => query.trim() ? sortedLibrary.filter((track) => trackMatches(track, query)) : sortedLibrary, [sortedLibrary, query]);
  const playAll = () => filteredLibrary[0] && onPlayTrack(filteredLibrary[0], filteredLibrary);
  const playShuffle = () => filteredLibrary.length && onPlayTrack(filteredLibrary[Math.floor(Math.random() * filteredLibrary.length)], filteredLibrary);
  return <section className="list-page">
    <header className="list-hero"><Cover title="我的音乐" /><div><div className="list-topline"><TrackSortControl sort={sort} onChange={setSort} /></div><p className="section-kicker">本地媒体库</p><h1>我的歌曲</h1><p>{library.length} 首歌曲 · {totalDuration(library)}</p><div className="list-actions"><button className="primary-button compact" onClick={playAll} disabled={!filteredLibrary.length}>▶ 播放全部</button><button className="secondary-button" onClick={playShuffle} disabled={!filteredLibrary.length}>↯ 随机播放</button><button className="secondary-button" onClick={onImport}>导入更多音乐</button></div></div></header>
    {library.length ? <>
      <label className="library-search"><span>⌕</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索歌名、艺术家；空格可组合条件" aria-label="搜索歌曲和艺术家" />{query && <button onClick={() => setQuery("")} aria-label="清除搜索">×</button>}</label>
      <p className="search-summary">{query.trim() ? `找到 ${filteredLibrary.length} 首与“${query.trim()}”匹配的歌曲` : "输入歌名或艺术家搜索；支持字符顺序匹配和空格组合"}</p>
      <div className="track-table"><div className="track-header"><span>#</span><span>歌曲</span><span>艺术家 / 专辑</span><span>喜爱</span><span>时长</span></div>
        {filteredLibrary.map((track, index) => <div data-track-id={track.id} className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><span className="track-number">{track.id === currentTrackId && playing ? "▮▮" : index + 1}</span><button className="track-main" onClick={() => onPlayTrack(track, filteredLibrary)}><Cover title={track.title} coverUrl={track.coverUrl} small /><TrackText track={track} subtitle={track.id === currentTrackId ? "正在播放" : "本地文件"} /></button><span className="track-artist">{track.artist}<small>{track.album || "未知专辑"}</small></span><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label="切换喜爱">♥</button><span className="track-duration">{duration(track.duration)}</span></div>)}
        {!filteredLibrary.length && <div className="search-empty">没有匹配结果。可尝试减少字符，或用空格分隔歌名和艺术家。</div>}
      </div>
    </> : <div className="empty-card large"><strong>从一首歌开始</strong><span>选择本地音频文件后，播放器会自动将它加入音乐库。</span><button onClick={onImport}>导入音乐</button></div>}
  </section>;
}

function PlaylistView({ playlist, tracks, library, currentTrackId, playing, onBack, onPlayTrack, onToggleFavorite, onUpdatePlaylist, onUpdatePlaylistTracks, onDeletePlaylist, onChoosePlaylistCover }: { playlist?: DesktopPlaylist; tracks: LocalTrack[]; library: LocalTrack[]; currentTrackId?: string; playing: boolean; onBack: () => void; onPlayTrack: Props["onPlayPlaylistTrack"]; onToggleFavorite: (id: string) => void; onUpdatePlaylist: Props["onUpdatePlaylist"]; onUpdatePlaylistTracks: Props["onUpdatePlaylistTracks"]; onDeletePlaylist: Props["onDeletePlaylist"]; onChoosePlaylistCover: Props["onChoosePlaylistCover"] }) {
  const [editing, setEditing] = useState(false);
  const [selectingTracks, setSelectingTracks] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [title, setTitle] = useState(playlist?.title ?? "");
  const [description, setDescription] = useState(playlist?.description ?? "");
  const [coverPath, setCoverPath] = useState<string>();
  const [selectedTrackIds, setSelectedTrackIds] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [sort, setSort] = useState<TrackSort>(defaultTrackSort);
  const sortedTracks = useMemo(() => sortTracks(tracks, sort), [tracks, sort]);

  if (!playlist) return <section className="list-page"><div className="empty-card large"><strong>未找到歌单</strong><button onClick={onBack}>返回主页</button></div></section>;
  const coverUrl = playlist.coverPath ? desktopMediaUrl(playlist.coverPath) : tracks.find((track) => track.coverUrl)?.coverUrl;
  const openEditor = () => { setTitle(playlist.title); setDescription(playlist.description); setCoverPath(undefined); setEditing(true); };
  const openTrackPicker = () => { setSelectedTrackIds(new Set(tracks.map((track) => track.id))); setSelectingTracks(true); };
  const toggleTrack = (id: string) => setSelectedTrackIds((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const saveDetails = async () => {
    if (!title.trim()) return;
    setSaving(true);
    try { await onUpdatePlaylist(playlist.id, title, description, coverPath); setEditing(false); } catch { /* The app-level toast reports the error. */ } finally { setSaving(false); }
  };
  const saveTracks = async () => {
    setSaving(true);
    try { await onUpdatePlaylistTracks(playlist.id, library.filter((track) => selectedTrackIds.has(track.id)).map((track) => track.id)); setSelectingTracks(false); } catch { /* The app-level toast reports the error. */ } finally { setSaving(false); }
  };
  const confirmDelete = async () => {
    setSaving(true);
    try { await onDeletePlaylist(playlist.id); } catch { setSaving(false); return; }
    setSaving(false);
  };
  return <section className="list-page"><header className="list-hero playlist-hero"><Cover title={playlist.title} coverUrl={coverUrl} empty={!coverUrl} /><div><button className="back-button" onClick={onBack}>← 返回主页</button><div className="list-topline"><TrackSortControl sort={sort} onChange={setSort} /></div><p className="section-kicker">自定义歌单</p><h1>{playlist.title}</h1><p>{playlist.description || "未添加描述"}</p><div className="list-actions"><button className="primary-button compact" disabled={!sortedTracks.length} onClick={() => sortedTracks[0] && onPlayTrack(sortedTracks[0], sortedTracks)}>▶ 播放歌单</button><button className="secondary-button playlist-manage-button" onClick={openEditor}>✎ 编辑</button><button className="secondary-button playlist-manage-button" onClick={openTrackPicker}>＋ 添加歌曲</button><button className="text-danger playlist-manage-button" onClick={() => setConfirmingDelete(true)}>⌫ 删除歌单</button><span className="playlist-count">{tracks.length} 首歌曲</span></div></div></header>{tracks.length ? <div className="track-table"><div className="track-header"><span>#</span><span>歌曲</span><span>艺术家 / 专辑</span><span>喜爱</span><span>时长</span></div>{sortedTracks.map((track, index) => <div data-track-id={track.id} className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><span className="track-number">{track.id === currentTrackId && playing ? "▮▮" : index + 1}</span><button className="track-main" onClick={() => onPlayTrack(track, sortedTracks)}><Cover title={track.title} coverUrl={track.coverUrl} small /><TrackText track={track} subtitle={track.id === currentTrackId ? "正在播放" : "歌单歌曲"} /></button><span className="track-artist">{track.artist}<small>{track.album || "未知专辑"}</small></span><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label="切换喜爱">♥</button><span className="track-duration">{duration(track.duration)}</span></div>)}</div> : <div className="empty-card large"><strong>这张歌单还没有可用歌曲</strong><span>点击“添加歌曲”，从全部歌曲列表勾选要加入此歌单的歌曲。</span></div>}
    {editing && <div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditing(false); }}><section className="playlist-dialog playlist-edit-dialog" role="dialog" aria-modal="true" aria-label="编辑歌单"><header><div><p className="section-kicker">自定义歌单</p><h2>编辑歌单</h2></div><button onClick={() => setEditing(false)} aria-label="关闭">×</button></header><label><span>歌单名称</span><input value={title} maxLength={60} onChange={(event) => setTitle(event.target.value)} autoFocus /></label><label><span>描述</span><textarea value={description} maxLength={240} onChange={(event) => setDescription(event.target.value)} placeholder="为这张歌单写一句说明（可选）" /></label><div className="playlist-cover-picker"><span><strong>歌单封面</strong><small>{coverPath ? coverPath.split(/[\\/]/).pop() : playlist.coverPath ? "保持当前自定义封面" : "当前使用歌单歌曲的专辑封面"}</small></span><button className="secondary-button" onClick={() => { void onChoosePlaylistCover().then(setCoverPath); }}>更换图片</button></div><footer><button className="secondary-button" onClick={() => setEditing(false)}>取消</button><button className="primary-button" disabled={!title.trim() || saving} onClick={() => { void saveDetails(); }}>{saving ? "正在保存…" : "保存修改"}</button></footer></section></div>}
    {selectingTracks && <div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectingTracks(false); }}><section className="playlist-dialog playlist-tracks-dialog" role="dialog" aria-modal="true" aria-label="管理歌单歌曲"><header><div><p className="section-kicker">{playlist.title}</p><h2>添加歌曲</h2></div><button onClick={() => setSelectingTracks(false)} aria-label="关闭">×</button></header><div className="playlist-track-picker"><div><strong>全部歌曲</strong><small>勾选加入；取消勾选即可从此歌单移除</small></div><div className="playlist-track-list">{library.map((track) => <label key={track.id}><input type="checkbox" checked={selectedTrackIds.has(track.id)} onChange={() => toggleTrack(track.id)} /><Cover title={track.title} coverUrl={track.coverUrl} small /><span><strong>{track.title}</strong><small>{track.artist}</small></span></label>)}</div></div><footer><span className="playlist-count">已选择 {selectedTrackIds.size} 首</span><button className="secondary-button" onClick={() => setSelectingTracks(false)}>取消</button><button className="primary-button" disabled={saving} onClick={() => { void saveTracks(); }}>{saving ? "正在更新…" : "更新歌单"}</button></footer></section></div>}
    {confirmingDelete && <div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setConfirmingDelete(false); }}><section className="playlist-dialog playlist-confirm-dialog" role="alertdialog" aria-modal="true" aria-label="确认删除歌单"><header><div><p className="section-kicker">删除歌单</p><h2>确定删除「{playlist.title}」？</h2></div></header><p className="playlist-confirm-copy">此操作会移除歌单及其歌曲关联，不会删除歌曲库中的任何音频、视频或封面文件。</p><footer><button className="secondary-button" onClick={() => setConfirmingDelete(false)} disabled={saving}>取消</button><button className="text-danger playlist-delete-confirm" onClick={() => { void confirmDelete(); }} disabled={saving}>{saving ? "正在删除…" : "确认删除"}</button></footer></section></div>}
  </section>;
}

function SmartCollectionView({ collection, currentTrackId, playing, onBack, onPlayTrack, onToggleFavorite }: { collection?: { title: string; description: string; tracks: LocalTrack[]; kind?: "artist" }; currentTrackId?: string; playing: boolean; onBack: () => void; onPlayTrack: Props["onPlaySmartTrack"]; onToggleFavorite: (id: string) => void }) {
  const tracks = collection?.tracks ?? [];
  const [sort, setSort] = useState<TrackSort>(defaultTrackSort);
  const recentLocked = collection?.title === "历史播放";
  const sortByFavoriteTime = collection?.title === "收藏单";
  const sortedTracks = useMemo(() => recentLocked ? sortRecentTracks(tracks) : sortTracks(tracks, sort, sortByFavoriteTime ? (track) => track.favoriteAtMs ?? 0 : (track) => track.addedAtMs ?? 0), [recentLocked, sort, sortByFavoriteTime, tracks]);
  if (!collection) return <section className="list-page"><div className="empty-card large"><strong>未找到歌单</strong><button onClick={onBack}>返回主页</button></div></section>;
  return <section className="list-page"><header className="list-hero playlist-hero"><Cover title={collection.title} monogram /><div><button className="back-button" onClick={onBack}>← 返回主页</button><div className="list-topline"><TrackSortControl sort={sort} onChange={setSort} recentLocked={recentLocked} timeLabel={sortByFavoriteTime ? "收藏时间" : "添加时间"} /></div><p className="section-kicker">{collection.kind === "artist" ? "艺术家" : "智能歌单"}</p><h1>{collection.title}</h1><p>{collection.description}</p><div className="list-actions"><button className="primary-button compact" disabled={!sortedTracks.length} onClick={() => sortedTracks[0] && onPlayTrack(sortedTracks[0], sortedTracks)}>▶ 播放歌单</button><span className="playlist-count">{tracks.length} 首歌曲</span></div></div></header>{tracks.length ? <div className="track-table"><div className="track-header"><span>#</span><span>歌曲</span><span>艺术家 / 专辑</span><span>喜爱</span><span>时长</span></div>{sortedTracks.map((track, index) => <div data-track-id={track.id} className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><span className="track-number">{track.id === currentTrackId && playing ? "▮▮" : index + 1}</span><button className="track-main" onClick={() => onPlayTrack(track, sortedTracks)}><Cover title={track.title} coverUrl={track.coverUrl} small /><TrackText track={track} subtitle={track.id === currentTrackId ? "正在播放" : collection.kind === "artist" ? "艺术家歌曲" : "智能歌单歌曲"} /></button><span className="track-artist">{track.artist}<small>{track.album || "未知专辑"}</small></span><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label="切换喜爱">♥</button><span className="track-duration">{duration(track.duration)}</span></div>)}</div> : <div className="empty-card large"><strong>这里还没有歌曲</strong><span>{collection.title === "收藏单" ? "点击歌曲右侧的心形图标，将歌曲加入收藏。" : collection.title === "历史播放" ? "播放音乐后，最近 7 天内的记录会出现在这里。" : "歌曲库少于或等于 10 首时不会生成每日推荐。"}</span></div>}</section>;
}

function Toggle({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) { return <input className="setting-toggle" type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />; }

function Settings({ visualMode, reduceMotion, artistImageOnline, lastFmApiKey, fanartApiKey, hideDelay, sleepTimerMinutes, language, libraryFolders, libraryStatus, visualLibraries, externalVisuals, visualLibraryStatus, externalDisclaimerAccepted, onVisualMode, onReduceMotion, onArtistImageOnline, onLastFmApiKey, onFanartApiKey, onHideDelay, onSleepTimer, onLanguage, onAddLibraryFolder, onSyncLibrary, onRemoveLibraryFolder, onAddVisualLibrary, onSyncVisualLibraries, onRemoveVisualLibrary, onAcceptExternalDisclaimer }: Pick<Props, "visualMode" | "reduceMotion" | "artistImageOnline" | "lastFmApiKey" | "fanartApiKey" | "hideDelay" | "sleepTimerMinutes" | "language" | "libraryFolders" | "libraryStatus" | "visualLibraries" | "externalVisuals" | "visualLibraryStatus" | "externalDisclaimerAccepted" | "onVisualMode" | "onReduceMotion" | "onArtistImageOnline" | "onLastFmApiKey" | "onFanartApiKey" | "onHideDelay" | "onSleepTimer" | "onLanguage" | "onAddLibraryFolder" | "onSyncLibrary" | "onRemoveLibraryFolder" | "onAddVisualLibrary" | "onSyncVisualLibraries" | "onRemoveVisualLibrary" | "onAcceptExternalDisclaimer">) {
  const [disclaimerOpen, setDisclaimerOpen] = useState(false);
  useEffect(() => {
    if (!disclaimerOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDisclaimerOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [disclaimerOpen]);
  const requestVisualDirectory = () => externalDisclaimerAccepted ? onAddVisualLibrary() : setDisclaimerOpen(true);
  const acceptDisclaimer = () => { setDisclaimerOpen(false); onAcceptExternalDisclaimer(); onAddVisualLibrary(); };
  return <section className="settings-page"><header><p className="section-kicker">偏好设置</p><h1>让播放器更像你</h1></header>
    <div className="settings-group"><h2>歌曲库文件夹</h2><div className="library-folder-actions"><button className="primary-button compact" onClick={onAddLibraryFolder}>添加文件夹</button><button className="secondary-button" onClick={onSyncLibrary}>扫描更新</button></div>{libraryStatus && <p className="library-status" role="status">{libraryStatus}</p>}{libraryFolders.length ? <div className="folder-list">{libraryFolders.map((folder) => <div className="folder-row" key={folder.path}><span><strong>{folder.path}</strong><small>{folder.available ? "可访问 · 同名 LRC 将自动匹配" : "文件夹不可访问，扫描后会移除其中歌曲"}</small></span><button className="text-danger" onClick={() => onRemoveLibraryFolder(folder.path)}>移除</button></div>)}</div> : <p className="settings-empty">添加一个或多个本地音乐文件夹，NanoMusic 会在扫描时同步新增、删除和歌词文件变化。</p>}</div>
    <div className="settings-group"><h2>第三方视觉资源</h2><div className="library-folder-actions"><button className="primary-button compact" onClick={requestVisualDirectory}>添加资源目录</button><button className="secondary-button" onClick={onSyncVisualLibraries} disabled={!visualLibraries.length}>扫描更新</button></div><p className="settings-note">手动选择 Wallpaper Engine 项目目录或其上级目录。第一版只载入 Video 与 Web 类型；Scene、Application 和无效项目不会显示。</p>{visualLibraryStatus && <p className="library-status" role="status">{visualLibraryStatus}</p>}{visualLibraries.length ? <div className="folder-list">{visualLibraries.map((folder) => <div className="folder-row" key={folder.path}><span><strong>{folder.path}</strong><small>{folder.available ? `可访问 · ${folder.resourceCount} 个受支持效果` : "目录当前不可访问，已索引效果不会运行"}</small></span><button className="text-danger" onClick={() => onRemoveVisualLibrary(folder.path)}>移除</button></div>)}</div> : <p className="settings-empty">Windows 和 Android 均需手动添加目录；NanoMusic 不会自动读取 Steam 资源库。</p>}</div>
    <div className="settings-group"><h2>外观与播放页</h2><label className="setting-row"><span><strong>视觉效果播放模式</strong><small>{visualMode === "auto" ? "每次切换到下一首歌曲时随机更换视觉特效" : "固定使用所选视觉特效"}</small></span><select value={visualMode} onChange={(event) => onVisualMode(event.target.value)}><option value="auto">自动</option><optgroup label="NanoMusic 内置">{Object.entries(themeName).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</optgroup>{externalVisuals.length > 0 && <optgroup label="第三方资源">{externalVisuals.map((resource) => <option value={`external:${resource.id}`} key={resource.id}>{resource.title} · {resource.kind === "web" ? "Web" : "Video"}</option>)}</optgroup>}</select></label><label className="setting-row"><span><strong>播放控件自动隐藏</strong><small>播放中无操作时隐藏覆盖控件</small></span><select value={hideDelay ?? "never"} onChange={(event) => onHideDelay(event.target.value === "never" ? null : Number(event.target.value))}><option value="never">始终显示</option><option value="3000">3 秒</option><option value="6000">6 秒</option></select></label><label className="setting-row"><span><strong>减少动态效果</strong><small>锁定极简波形，关闭高成本动效</small></span><Toggle checked={reduceMotion} onChange={onReduceMotion} /></label></div>
    <div className="settings-group"><h2>联网与媒体资料</h2><label className="setting-row"><span><strong>联网补全艺术家头像</strong><small>仅为首页推荐的少量艺术家后台获取并缓存；无可靠结果时保留空头像</small></span><Toggle checked={artistImageOnline} onChange={onArtistImageOnline} /></label><label className="setting-row api-key-row"><span><strong>Last.fm API Key</strong><small>优先使用自动纠错后的艺术家写真；密钥只保存在本机设置中</small></span><input type="password" value={lastFmApiKey} onChange={(event) => onLastFmApiKey(event.target.value.trim())} placeholder="未配置时跳过 Last.fm" autoComplete="off" /></label><label className="setting-row api-key-row"><span><strong>Fanart.tv API Key</strong><small>经 MusicBrainz 识别后补充高清艺人头像；密钥只保存在本机设置中</small></span><input type="password" value={fanartApiKey} onChange={(event) => onFanartApiKey(event.target.value.trim())} placeholder="未配置时跳过 Fanart.tv" autoComplete="off" /></label></div>
    <div className="settings-group"><h2>播放与语言</h2><label className="setting-row"><span><strong>定时关闭</strong><small>到时暂停播放；播放页会显示剩余定时 chip</small></span><select value={sleepTimerMinutes} onChange={(event) => onSleepTimer(Number(event.target.value))}><option value="0">关闭</option><option value="15">15 分钟</option><option value="30">30 分钟</option><option value="45">45 分钟</option><option value="60">60 分钟</option></select></label><label className="setting-row"><span><strong>界面语言</strong><small>语言包将逐步扩展</small></span><select value={language} onChange={(event) => onLanguage(event.target.value)}><option value="zh-CN">简体中文</option><option value="en">English</option></select></label></div>
    <div className="settings-group"><h2>关于 NanoMusic</h2><div className="setting-row about-row"><span><strong>NanoMusic Desktop</strong><small>本地媒体库、歌词同步与四种实时视觉效果</small></span><span>v0.1 Demo</span></div></div>
    {disclaimerOpen && <div className="playlist-dialog-backdrop external-disclaimer-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setDisclaimerOpen(false); }}><section className="external-disclaimer-dialog" role="alertdialog" aria-modal="true" aria-labelledby="external-disclaimer-title" aria-describedby="external-disclaimer-copy"><div className="external-disclaimer-icon" aria-hidden="true">◇</div><div className="external-disclaimer-heading"><p className="section-kicker">第三方内容提示</p><h2 id="external-disclaimer-title">加载第三方视觉资源</h2></div><p id="external-disclaimer-copy" className="external-disclaimer-copy">第三方资源效果由第三方提供。你知悉并确认，NanoMusic 不为其提供担保，也不为由此带来的后果负责。</p><p className="external-disclaimer-detail">请仅加载来自你信任来源的资源。确认后，本提示将不再重复显示。</p><footer><button className="secondary-button" onClick={() => setDisclaimerOpen(false)}>取消</button><button className="primary-button compact" autoFocus onClick={acceptDisclaimer}>知悉并继续</button></footer></section></div>}
  </section>;
}

function ListFloatNavigator({ visible, canLocate, onTop, onLocate, onBottom }: { visible: boolean; canLocate: boolean; onTop: () => void; onLocate: () => void; onBottom: () => void }) {
  if (!visible) return null;
  return <aside className="list-float-nav" aria-label="列表导航"><button onClick={onTop} title="到列表顶部" aria-label="到列表顶部">⇡</button>{canLocate && <button className="locate" onClick={onLocate} title="定位正在播放的歌曲" aria-label="定位正在播放的歌曲">◎</button>}<button onClick={onBottom} title="到列表底部" aria-label="到列表底部">⇣</button></aside>;
}

export default function BrowseViews(props: Props) {
  const { page, library, playlists, activePlaylist, activePlaylistTracks, activeSmartCollection, smartCollectionCovers, playlistCovers, homeHeroCoverUrls, currentTrackId, playing, visualMode, reduceMotion, hideDelay, sleepTimerMinutes, language, libraryFolders, libraryStatus, visualLibraries, externalVisuals, visualLibraryStatus, externalDisclaimerAccepted, onNavigate, onOpenPlaylist, onOpenSmartCollection, onImport, onPlayTrack, onToggleFavorite, onCreatePlaylist, onChoosePlaylistCover, onVisualMode, onReduceMotion, onHideDelay, onSleepTimer, onLanguage, onAddLibraryFolder, onSyncLibrary, onRemoveLibraryFolder, onAddVisualLibrary, onSyncVisualLibraries, onRemoveVisualLibrary, onAcceptExternalDisclaimer } = props;
  const { artistImageOnline, lastFmApiKey, fanartApiKey, onArtistImageOnline, onLastFmApiKey, onFanartApiKey } = props;
  const contentRef = useRef<HTMLElement>(null);
  const [showNavigator, setShowNavigator] = useState(false);
  const navigationTracks = page === "playlist" ? activePlaylistTracks : page === "smart" ? activeSmartCollection?.tracks ?? [] : library;
  const canLocate = Boolean(currentTrackId && navigationTracks.some((track) => track.id === currentTrackId));
  useEffect(() => {
    const content = contentRef.current;
    if (!content || (page !== "list" && page !== "playlist" && page !== "smart")) { setShowNavigator(false); return; }
    const check = () => setShowNavigator(content.scrollHeight > content.clientHeight + 8);
    const frame = requestAnimationFrame(check);
    const observer = new ResizeObserver(check);
    observer.observe(content);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [activePlaylistTracks.length, activeSmartCollection?.tracks.length, library.length, page]);
  const scrollTo = (top: number) => contentRef.current?.scrollTo({ top, behavior: "smooth" });
  const locateCurrent = () => {
    const escapedId = currentTrackId && CSS.escape(currentTrackId);
    const row = escapedId ? contentRef.current?.querySelector<HTMLElement>(`[data-track-id="${escapedId}"]`) : undefined;
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  const onLocate = locateCurrent;
  return <section className="browse-shell"><Nav page={page} onNavigate={onNavigate} /><main ref={contentRef} className="browse-content">{page === "home" && <Home library={library} playlists={playlists} smartCollectionCovers={smartCollectionCovers} playlistCovers={playlistCovers} homeHeroCoverUrls={homeHeroCoverUrls} artistAvatarUrls={props.artistAvatarUrls} recommendedArtists={props.recommendedArtists} onImport={onImport} onNavigate={onNavigate} onOpenPlaylist={onOpenPlaylist} onOpenSmartCollection={onOpenSmartCollection} onOpenArtist={props.onOpenArtist} onPlayTrack={onPlayTrack} onToggleFavorite={onToggleFavorite} onCreatePlaylist={onCreatePlaylist} onChoosePlaylistCover={onChoosePlaylistCover} />}{page === "list" && <List library={library} currentTrackId={currentTrackId} playing={playing} onImport={onImport} onPlayTrack={onPlayTrack} onToggleFavorite={onToggleFavorite} />}{page === "playlist" && <PlaylistView playlist={activePlaylist} tracks={activePlaylistTracks} library={library} currentTrackId={currentTrackId} playing={playing} onBack={() => onNavigate("home")} onPlayTrack={props.onPlayPlaylistTrack} onToggleFavorite={onToggleFavorite} onUpdatePlaylist={props.onUpdatePlaylist} onUpdatePlaylistTracks={props.onUpdatePlaylistTracks} onDeletePlaylist={props.onDeletePlaylist} onChoosePlaylistCover={onChoosePlaylistCover} />}{page === "smart" && <SmartCollectionView collection={activeSmartCollection} currentTrackId={currentTrackId} playing={playing} onBack={() => onNavigate("home")} onPlayTrack={props.onPlaySmartTrack} onToggleFavorite={onToggleFavorite} />}{page === "settings" && <Settings visualMode={visualMode} reduceMotion={reduceMotion} artistImageOnline={artistImageOnline} lastFmApiKey={lastFmApiKey} fanartApiKey={fanartApiKey} hideDelay={hideDelay} sleepTimerMinutes={sleepTimerMinutes} language={language} libraryFolders={libraryFolders} libraryStatus={libraryStatus} visualLibraries={visualLibraries} externalVisuals={externalVisuals} visualLibraryStatus={visualLibraryStatus} externalDisclaimerAccepted={externalDisclaimerAccepted} onVisualMode={onVisualMode} onReduceMotion={onReduceMotion} onArtistImageOnline={onArtistImageOnline} onLastFmApiKey={onLastFmApiKey} onFanartApiKey={onFanartApiKey} onHideDelay={onHideDelay} onSleepTimer={onSleepTimer} onLanguage={onLanguage} onAddLibraryFolder={onAddLibraryFolder} onSyncLibrary={onSyncLibrary} onRemoveLibraryFolder={onRemoveLibraryFolder} onAddVisualLibrary={onAddVisualLibrary} onSyncVisualLibraries={onSyncVisualLibraries} onRemoveVisualLibrary={onRemoveVisualLibrary} onAcceptExternalDisclaimer={onAcceptExternalDisclaimer} />}</main><ListFloatNavigator visible={showNavigator} canLocate={canLocate} onTop={() => scrollTo(0)} onLocate={onLocate} onBottom={() => scrollTo(contentRef.current?.scrollHeight ?? 0)} /></section>;
}
