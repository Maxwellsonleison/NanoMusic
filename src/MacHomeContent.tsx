import type { Props, LocalTrack } from "./BrowseViews";
import { desktopMediaUrl } from "./lib/desktopLibrary";
import { useTranslation } from "./i18n";
import HomeCoverCollage from "./HomeCoverCollage";
import MacIcon, { type MacIconName } from "./MacIcon";

type HomeProps = Pick<Props, "homeHeroCoverUrls" | "library" | "playlists" | "playlistCovers" | "artistAvatarUrls" | "recommendedArtists" | "language" | "onContinueListening" | "onImport" | "onNavigate" | "onOpenPlaylist" | "onOpenSmartCollection" | "onOpenStats" | "onOpenArtist" | "onPlayTrack" | "onToggleFavorite"> & {
  resumeTrack?: LocalTrack;
  continueLabel: string;
  onCreate: () => void;
  onAllArtists: () => void;
};

function TrackArtwork({ track }: { track: LocalTrack }) {
  return <span className="mac-artwork">{track.coverUrl ? <img src={track.coverUrl} alt="" loading="lazy" /> : <MacIcon name="music" />}</span>;
}

export default function MacHomeContent(props: HomeProps) {
  const { t } = useTranslation(props.language);
  const en = props.language === "en";
  const text = (zh: string, english: string) => en ? english : zh;
  const recent = [...props.library].filter(track => track.lastPlayedMs).sort((a, b) => (b.lastPlayedMs ?? 0) - (a.lastPlayedMs ?? 0)).slice(0, 4);
  const added = [...props.library].sort((a, b) => (b.addedAtMs ?? 0) - (a.addedAtMs ?? 0)).slice(0, 5);
  const shortcuts: { icon: MacIconName; title: string; subtitle: string; action: () => void }[] = [
    { icon: "heart", title: t("home.favorites"), subtitle: t("home.favoritesCaption", { count: props.library.filter(track => track.favorite).length }), action: () => props.onOpenSmartCollection("favorites") },
    { icon: "clock", title: t("home.recent"), subtitle: text("继续上次的旋律", "Pick up where you left off"), action: () => props.onOpenSmartCollection("recent") },
    { icon: "chart", title: t("home.stats"), subtitle: text("发现你的收听习惯", "Your listening, at a glance"), action: props.onOpenStats },
    ...(props.library.length > 10 ? [{ icon: "shuffle" as const, title: t("home.daily"), subtitle: t("home.dailyCaption"), action: () => props.onOpenSmartCollection("daily") }] : []),
  ];

  return <div className="mac-home">
    <section className={`mac-welcome ${props.library.length ? "has-library" : ""} ${props.homeHeroCoverUrls.length >= 3 ? "has-album-art" : ""}`}>
      <div className="mac-welcome-copy">
        <p className="mac-eyebrow">{t("home.kicker")}</p>
        <h1>{props.library.length ? text("欢迎回到你的音乐世界", "Welcome back to your music") : text("好音乐，从你的收藏开始", "Great music starts with your collection")}</h1>
        <p>{props.library.length ? text(`${props.library.length} 首歌曲，每一首都有自己的画面。`, `${props.library.length} songs. A world of visuals for every track.`) : text("添加本地音乐文件夹，随音乐进入沉浸式歌词与视觉空间。", "Add a music folder. Let your songs come to life with lyrics and immersive visuals.")}</p>
        <div className="mac-welcome-actions">{props.resumeTrack && <button className="mac-primary home-continue" onClick={() => props.onContinueListening(props.resumeTrack!)}><MacIcon name="play" />{props.continueLabel}</button>}<button className={props.resumeTrack ? "mac-secondary" : "mac-primary"} onClick={props.onImport}><MacIcon name="plus" />{text("添加音乐文件夹", "Add Music Folder")}</button>{!props.library.length && <span className="mac-key-hint">⇧⌘O</span>}</div>
      </div>
      {props.homeHeroCoverUrls.length >= 3 ? <HomeCoverCollage coverUrls={props.homeHeroCoverUrls} label={t("home.heroCovers", { count: props.homeHeroCoverUrls.length })} /> : <div className="mac-welcome-art" aria-hidden="true"><span className="mac-record"><span /><MacIcon name="music" /></span><div className="mac-record-caption">LOCAL MUSIC · YOUR SPACE</div></div>}
    </section>

    <div className="mac-shortcuts">{shortcuts.map(item => <button key={item.icon} onClick={item.action}><span className={`mac-shortcut-icon ${item.icon}`}><MacIcon name={item.icon} /></span><span><strong>{item.title}</strong><small>{item.subtitle}</small></span><MacIcon name="arrow" /></button>)}</div>

    {recent.length > 0 && <section className="mac-section"><header><h2>{text("继续收听", "Keep Listening")}</h2><button onClick={() => props.onOpenSmartCollection("recent")}>{t("home.viewAll")}<MacIcon name="arrow" /></button></header><div className="mac-recent-grid">{recent.map(track => <button className="mac-recent-card" key={track.id} onClick={() => props.onPlayTrack(track, recent)}><TrackArtwork track={track} /><span><strong>{track.title}</strong><small>{track.artist}</small></span><MacIcon name="play" /></button>)}</div></section>}

    <section className="mac-section"><header><h2>{t("home.recentAdded")}</h2><button onClick={() => props.onNavigate("list")}>{t("home.songList")}<MacIcon name="arrow" /></button></header>{added.length ? <div className="mac-track-list">{added.map(track => <div key={track.id} className="mac-home-track"><button onClick={() => props.onPlayTrack(track, props.library)}><TrackArtwork track={track} /><span><strong>{track.title}</strong><small>{track.artist}</small></span></button><span className="mac-track-time">{track.duration ? `${Math.floor(track.duration / 60)}:${String(Math.floor(track.duration % 60)).padStart(2, "0")}` : "—"}</span><button className={`mac-favorite ${track.favorite ? "active" : ""}`} aria-label={t("list.toggleFavorite")} aria-pressed={track.favorite} onClick={() => props.onToggleFavorite(track.id)}><MacIcon name="heart" /></button></div>)}</div> : <div className="mac-library-empty"><span className="mac-empty-icon"><MacIcon name="folder" /></span><div><strong>{text("把熟悉的旋律带到这里", "Bring your favorite songs here")}</strong><p>{text("从 Finder 拖入歌曲或文件夹，自动匹配同目录 LRC 歌词，原始文件保留。", "Drop songs or folders from Finder. Matching LRC lyrics load automatically. Original files stay in place.")}</p></div><button className="mac-secondary" onClick={props.onImport}>{text("选择文件夹", "Choose Folder")}</button></div>}</section>

    <section className="mac-section"><header><h2>{t("home.myPlaylists")}</h2><button onClick={props.onCreate}><MacIcon name="plus" />{t("home.createPlaylist")}</button></header>{props.playlists.length ? <div className="mac-playlist-grid">{props.playlists.map(playlist => {
      const cover = playlist.coverPath ? desktopMediaUrl(playlist.coverPath) : props.playlistCovers[playlist.id];
      return <button key={playlist.id} onClick={() => props.onOpenPlaylist(playlist.id)}><span className="mac-artwork">{cover ? <img src={cover} alt="" loading="lazy" /> : <MacIcon name="album" />}</span><span><strong>{playlist.title}</strong><small>{t("artist.songs", { count: playlist.trackCount })}</small></span><MacIcon name="arrow" /></button>;
    })}</div> : <button className="mac-playlist-empty" onClick={props.onCreate}><span className="mac-empty-icon"><MacIcon name="plus" /></span><span><strong>{t("home.createFirst")}</strong><small>{text("为某种心情，留一张歌单。", "A playlist for every mood.")}</small></span><MacIcon name="arrow" /></button>}</section>

    {props.recommendedArtists.length > 0 && <section className="mac-section"><header><h2>{t("home.artistRecommendations")}</h2><button onClick={props.onAllArtists}>{t("home.viewAll")}<MacIcon name="arrow" /></button></header><div className="mac-artist-grid">{props.recommendedArtists.map(artist => <button key={artist} onClick={() => props.onOpenArtist(artist)}><span className="mac-artist-avatar">{props.artistAvatarUrls[artist] ? <img src={props.artistAvatarUrls[artist]} alt="" loading="lazy" /> : <MacIcon name="music" />}</span><span><strong>{artist}</strong><small>{t("artist.songs", { count: props.library.filter(track => track.artist === artist).length })}</small></span></button>)}</div></section>}
  </div>;
}
