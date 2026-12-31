import type { CSSProperties } from "react";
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

const hueFor = (value: string) => Array.from(value).reduce((acc, char) => (acc * 31 + char.codePointAt(0)!) % 360, 17);

function InitialArtwork({ title, coverUrl, className = "mac-artwork" }: { title: string; coverUrl?: string; className?: string }) {
  const initial = title.trim().slice(0, 1).toUpperCase();
  return (
    <span
      className={`${className}${coverUrl ? " has-art" : ""}`}
      style={coverUrl ? undefined : ({ "--cover-hue": String(hueFor(title)) } as CSSProperties)}
      aria-hidden="true"
    >
      {coverUrl ? <img src={coverUrl} alt="" loading="lazy" /> : initial ? <span>{initial}</span> : <MacIcon name="music" />}
    </span>
  );
}

export default function MacHomeContent(props: HomeProps) {
  const { t } = useTranslation(props.language);
  const en = props.language === "en";
  const text = (zh: string, english: string) => (en ? english : zh);
  const recent = [...props.library]
    .filter((track) => track.lastPlayedMs)
    .sort((a, b) => (b.lastPlayedMs ?? 0) - (a.lastPlayedMs ?? 0))
    .slice(0, 4);
  const added = [...props.library]
    .sort((a, b) => (b.addedAtMs ?? 0) - (a.addedAtMs ?? 0))
    .slice(0, 6);
  const favoriteCount = props.library.filter((track) => track.favorite).length;
  const shortcuts: { icon: MacIconName; title: string; subtitle: string; action: () => void }[] = [
    { icon: "heart", title: t("home.favorites"), subtitle: t("home.favoritesCaption", { count: favoriteCount }), action: () => props.onOpenSmartCollection("favorites") },
    { icon: "clock", title: t("home.recent"), subtitle: text("上次听过的曲目", "Recently played"), action: () => props.onOpenSmartCollection("recent") },
    { icon: "chart", title: t("home.stats"), subtitle: text("周、月与年度报告", "Weekly, monthly & yearly"), action: props.onOpenStats },
    ...(props.library.length > 10 ? [{ icon: "shuffle" as const, title: t("home.daily"), subtitle: t("home.dailyCaption"), action: () => props.onOpenSmartCollection("daily") }] : []),
  ];

  const hasLibrary = props.library.length > 0;
  const heroTitle = hasLibrary
    ? (props.resumeTrack ? props.resumeTrack.title : text("本地曲库", "Local Library"))
    : text("从本地音乐文件夹开始", "Start with a Local Music Folder");
  const heroSummary = hasLibrary
    ? (props.resumeTrack
      ? `${props.resumeTrack.artist} · ${t("list.songsCount", { count: props.library.length })}`
      : t("list.songsCount", { count: props.library.length }))
    : text("导入文件夹后将自动扫描音频与同目录 LRC 歌词，原始文件保留在原位。", "Import a folder to scan audio and matching LRC lyrics while keeping original files in place.");

  return (
    <div className="mac-home">
      <section className={`mac-welcome${hasLibrary ? " has-library" : ""}${props.homeHeroCoverUrls.length >= 3 ? " has-album-art" : ""}`}>
        <div className="mac-welcome-copy">
          <h1>{heroTitle}</h1>
          <p>{heroSummary}</p>
          <div className="mac-welcome-actions">
            {props.resumeTrack && (
              <button className="mac-primary home-continue" onClick={() => props.onContinueListening(props.resumeTrack!)}>
                <MacIcon name="play" />
                {props.continueLabel}
              </button>
            )}
            <button className={props.resumeTrack ? "mac-secondary" : "mac-primary"} onClick={props.onImport}>
              <MacIcon name="plus" />
              {text("添加音乐文件夹", "Add Music Folder")}
            </button>
            {!hasLibrary && <kbd className="mac-key-hint">⇧⌘O</kbd>}
          </div>
        </div>
        {props.homeHeroCoverUrls.length >= 3 && (
          <HomeCoverCollage coverUrls={props.homeHeroCoverUrls} label={t("home.heroCovers", { count: props.homeHeroCoverUrls.length })} />
        )}
      </section>

      <div className="mac-shortcuts">
        {shortcuts.map((item) => (
          <button key={item.icon} onClick={item.action}>
            <MacIcon name={item.icon} />
            <span>
              <strong>{item.title}</strong>
              <small>{item.subtitle}</small>
            </span>
          </button>
        ))}
      </div>

      {recent.length > 0 && (
        <section className="mac-section">
          <header>
            <h2>{text("继续收听", "Recently Played")}</h2>
            <button onClick={() => props.onOpenSmartCollection("recent")}>{t("home.viewAll")}</button>
          </header>
          <div className="mac-recent-grid">
            {recent.map((track) => (
              <button className="mac-recent-card" key={track.id} onClick={() => props.onPlayTrack(track, recent)}>
                <InitialArtwork title={track.title} coverUrl={track.coverUrl} />
                <span>
                  <strong>{track.title}</strong>
                  <small>{track.artist}</small>
                </span>
                <span className="mac-recent-play" aria-hidden="true"><MacIcon name="play" /></span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="mac-section">
        <header>
          <h2>{t("home.recentAdded")}</h2>
          <button onClick={() => props.onNavigate("list")}>{t("home.songList")}</button>
        </header>
        {added.length ? (
          <div className="mac-track-list">
            {added.map((track) => (
              <div key={track.id} className="mac-home-track">
                <button onClick={() => props.onPlayTrack(track, props.library)}>
                  <InitialArtwork title={track.title} coverUrl={track.coverUrl} />
                  <span>
                    <strong>{track.title}</strong>
                    <small>{track.artist}</small>
                  </span>
                </button>
                <span className="mac-track-time">
                  {track.duration ? `${Math.floor(track.duration / 60)}:${String(Math.floor(track.duration % 60)).padStart(2, "0")}` : "—"}
                </span>
                <button
                  className={`mac-favorite${track.favorite ? " active" : ""}`}
                  aria-label={t("list.toggleFavorite")}
                  aria-pressed={track.favorite}
                  onClick={() => props.onToggleFavorite(track.id)}
                >
                  <MacIcon name="heart" />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="mac-library-empty">
            <div>
              <strong>{text("尚无本地曲目", "No local tracks yet")}</strong>
              <p>{text("从 Finder 拖入音频文件或文件夹，自动匹配同目录 LRC 歌词，原始文件保留。", "Drop audio files or folders from Finder. Matching LRC lyrics load automatically while original files stay in place.")}</p>
            </div>
            <button className="mac-secondary" onClick={props.onImport}>{text("选择文件夹", "Choose Folder")}</button>
          </div>
        )}
      </section>

      <section className="mac-section">
        <header>
          <h2>{t("home.myPlaylists")}</h2>
          <button onClick={props.onCreate}>
            <MacIcon name="plus" />
            {t("home.createPlaylist")}
          </button>
        </header>
        {props.playlists.length ? (
          <div className="mac-playlist-grid">
            {props.playlists.map((playlist) => {
              const cover = playlist.coverPath ? desktopMediaUrl(playlist.coverPath) : props.playlistCovers[playlist.id];
              return (
                <button key={playlist.id} onClick={() => props.onOpenPlaylist(playlist.id)}>
                  <InitialArtwork title={playlist.title} coverUrl={cover} />
                  <span>
                    <strong>{playlist.title}</strong>
                    <small>{t("artist.songs", { count: playlist.trackCount })}</small>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <button className="mac-playlist-empty" onClick={props.onCreate}>
            <MacIcon name="plus" />
            <span>
              <strong>{t("home.createFirst")}</strong>
              <small>{text("按专辑、场景或心情整理本地曲目。", "Organize local tracks by mood, album, or session.")}</small>
            </span>
          </button>
        )}
      </section>

      {props.recommendedArtists.length > 0 && (
        <section className="mac-section">
          <header>
            <h2>{t("home.artistRecommendations")}</h2>
            <button onClick={props.onAllArtists}>{t("home.viewAll")}</button>
          </header>
          <div className="mac-artist-grid">
            {props.recommendedArtists.map((artist) => (
              <button key={artist} onClick={() => props.onOpenArtist(artist)}>
                <InitialArtwork title={artist} coverUrl={props.artistAvatarUrls[artist]} className="mac-artist-avatar" />
                <span>
                  <strong>{artist}</strong>
                  <small>{t("artist.songs", { count: props.library.filter((track) => track.artist === artist).length })}</small>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
