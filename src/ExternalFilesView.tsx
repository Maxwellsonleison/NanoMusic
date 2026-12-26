import { useState, type CSSProperties } from "react";
import BrowseOverlay from "./BrowseOverlay";
import PlayerIcon from "./PlayerIcon";
import type { LocalTrack } from "./BrowseViews";

export type ExternalFileActions = {
  onOpen: (paths: string[]) => Promise<void>;
  onChoose: () => Promise<void>;
  onRelocate: (track: LocalTrack) => Promise<void>;
  onRefresh: () => Promise<void>;
  onRemove: (track: LocalTrack) => Promise<void>;
};

const hueFor = (value: string) => Array.from(value).reduce((acc, char) => (acc * 31 + char.codePointAt(0)!) % 360, 17);

export default function ExternalFilesView({ library, language, actions, currentTrackId, playing, onPlay }: { library: LocalTrack[]; language: string; actions: ExternalFileActions; currentTrackId?: string; playing: boolean; onPlay: (track: LocalTrack, source: LocalTrack[]) => void }) {
  const text = (zh: string, en: string) => (language === "en" ? en : zh);
  const tracks = library.filter((track) => track.externalOpenedAtMs).sort((a, b) => (b.externalOpenedAtMs ?? 0) - (a.externalOpenedAtMs ?? 0));
  const playable = tracks.filter((track) => track.available !== false);
  const [pathOpen, setPathOpen] = useState(false);
  const [paths, setPaths] = useState("");
  const [removing, setRemoving] = useState<LocalTrack>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setStatus("");
    try {
      await job();
    } catch (error) {
      setStatus(String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="external-files-page">
      <header className="external-files-heading">
        <div>
          <h1>{text("外部打开", "Opened files")}</h1>
          <p>{text("记录通过 Finder、打开方式或路径打开的原始文件，不复制音频；若文件移动可在此重新定位。", "Tracks opened from Finder, Open With, or a local path stay in place; relink moved files here.")}</p>
        </div>
        <div className="list-actions">
          <button className="primary-button compact" disabled={busy} onClick={() => void run(actions.onChoose)}>
            <PlayerIcon name="plus" />
            {text("打开音乐文件", "Open music files")}
          </button>
          <button className="secondary-button" disabled={busy} onClick={() => { setStatus(""); setPathOpen(true); }}>
            {text("通过路径打开", "Open a path")}
          </button>
          <button className="secondary-button" disabled={busy} onClick={() => void run(actions.onRefresh)}>
            <PlayerIcon name="refresh" />
            {text("重新检查", "Check files")}
          </button>
        </div>
      </header>
      {status && <p className="external-files-status" role="alert">{status}</p>}
      <div className="external-files-summary">
        {text(`${tracks.length} 个记录 · ${tracks.length - playable.length} 个暂不可用`, `${tracks.length} records · ${tracks.length - playable.length} unavailable`)}
      </div>
      {!tracks.length ? (
        <div className="empty-card large">
          <strong>{text("尚无外部打开记录", "No externally opened files")}</strong>
          <span>{text("在 Finder 中右键音乐文件，选择「打开方式 → NanoMusic」，或点击上方「通过路径打开」。", "In Finder choose Open With → NanoMusic, or use Open a path above.")}</span>
        </div>
      ) : (
        <div className="external-file-list">
          {tracks.map((track) => {
            const initial = track.title.trim().slice(0, 1).toUpperCase();
            return (
              <article className={`external-file-row${track.available === false ? " unavailable" : ""}${track.id === currentTrackId ? " current" : ""}`} key={track.id}>
                <button
                  className={`external-file-play${track.coverUrl ? " has-art" : ""}`}
                  style={track.coverUrl ? undefined : ({ "--cover-hue": String(hueFor(track.title)) } as CSSProperties)}
                  disabled={busy || track.available === false}
                  onClick={() => onPlay(track, playable)}
                  aria-label={`${text("播放", "Play")} ${track.title}`}
                >
                  {track.coverUrl ? <img src={track.coverUrl} alt="" loading="lazy" /> : initial ? <span>{initial}</span> : <PlayerIcon name="music" />}
                  <span className="external-file-play-icon"><PlayerIcon name="play" /></span>
                </button>
                <div className="external-file-meta">
                  <strong>{track.title}</strong>
                  <span>
                    {track.artist}
                    {track.id === currentTrackId && playing ? text(" · 正在播放", " · Playing") : ""}
                    {" · "}
                    <em className="external-file-availability">
                      {track.available === false ? text("暂不可用", "Unavailable") : text("可用", "Available")}
                    </em>
                  </span>
                  <small title={track.nativePath}>{track.nativePath}</small>
                </div>
                <div className="external-file-actions">
                  <button className="secondary-button" disabled={busy} onClick={() => void run(() => actions.onRelocate(track))}>
                    {text("重新定位", "Relink")}
                  </button>
                  <button className="text-danger" disabled={busy} onClick={() => setRemoving(track)}>
                    {text("移除", "Remove")}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
      {pathOpen && (
        <BrowseOverlay onClose={() => { if (!busy) setPathOpen(false); }}>
          <div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setPathOpen(false); }}>
            <section className="playlist-dialog external-path-dialog" role="dialog" aria-modal="true" aria-label={text("通过路径打开", "Open a path")}>
              <header>
                <h2>{text("通过路径打开音乐", "Open music by path")}</h2>
                <button disabled={busy} className="playlist-dialog-close" onClick={() => setPathOpen(false)} aria-label={text("关闭", "Close")}>
                  <PlayerIcon name="close" />
                </button>
              </header>
              <div className="playlist-dialog-body">
                <label>
                  <span>{text("本地文件路径", "Local file paths")}</span>
                  <textarea
                    value={paths}
                    onChange={(event) => setPaths(event.target.value)}
                    placeholder={text("/Users/你的名字/Music/歌曲.mp3\n也支持 ~/Music/歌曲.mp3 或 file:///…，多个路径每行一个。", "/Users/you/Music/song.mp3\nAlso accepts ~/Music/song.mp3 or file:///…; one path per line.")}
                    rows={5}
                  />
                </label>
                <p>{text("仅打开指定文件，不扫描所在文件夹。", "Only the specified files are opened; their folders are not scanned.")}</p>
                {status && <p role="alert">{status}</p>}
              </div>
              <footer>
                <button className="secondary-button" disabled={busy} onClick={() => setPathOpen(false)}>{text("取消", "Cancel")}</button>
                <button
                  className="primary-button compact"
                  disabled={busy || !paths.trim()}
                  onClick={() => void run(async () => {
                    await actions.onOpen(paths.split(/\r?\n/).map((path) => path.trim()).filter(Boolean));
                    setPaths("");
                    setPathOpen(false);
                  })}
                >
                  {busy ? text("正在打开…", "Opening…") : text("打开并播放", "Open and play")}
                </button>
              </footer>
            </section>
          </div>
        </BrowseOverlay>
      )}
      {removing && (
        <BrowseOverlay onClose={() => { if (!busy) setRemoving(undefined); }}>
          <div className="playlist-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setRemoving(undefined); }}>
            <section className="playlist-dialog external-path-dialog" role="alertdialog" aria-modal="true" aria-label={text("移除记录", "Remove record")}>
              <header><h2>{text("移除这条音乐记录？", "Remove this music record?")}</h2></header>
              <div className="playlist-dialog-body">
                <strong>{removing.title}</strong>
                <p>{text("会移除音乐库记录、收藏、歌单关联和统计；原始音乐文件不会删除。", "Library records, favorites, playlist links and listening history will be removed. The original music file stays in place.")}</p>
                {status && <p role="alert">{status}</p>}
              </div>
              <footer>
                <button className="secondary-button" disabled={busy} onClick={() => setRemoving(undefined)}>{text("取消", "Cancel")}</button>
                <button className="text-danger" disabled={busy} onClick={() => void run(async () => { await actions.onRemove(removing); setRemoving(undefined); })}>
                  {text("移除记录", "Remove record")}
                </button>
              </footer>
            </section>
          </div>
        </BrowseOverlay>
      )}
    </section>
  );
}
