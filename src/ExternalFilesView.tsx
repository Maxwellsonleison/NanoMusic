import { useState } from "react";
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
export default function ExternalFilesView({ library, language, actions, currentTrackId, playing, onPlay }: { library: LocalTrack[]; language: string; actions: ExternalFileActions; currentTrackId?: string; playing: boolean; onPlay: (track: LocalTrack, source: LocalTrack[]) => void }) {
  const text = (zh: string,en: string) => language === "en" ? en : zh;
  const tracks = library.filter(track => track.externalOpenedAtMs).sort((a,b) => (b.externalOpenedAtMs ?? 0) - (a.externalOpenedAtMs ?? 0));
  const playable = tracks.filter(track => track.available !== false);
  const [pathOpen,setPathOpen] = useState(false);
  const [paths,setPaths] = useState("");
  const [removing,setRemoving] = useState<LocalTrack>();
  const [busy,setBusy] = useState(false);
  const [status,setStatus] = useState("");
  const run = async (job: () => Promise<void>) => { setBusy(true); setStatus(""); try { await job(); } catch(error) { setStatus(String(error)); } finally { setBusy(false); } };
  return <section className="external-files-page">
    <header className="external-files-heading"><p className="section-kicker">{text("本地文件","LOCAL FILES")}</p><h1>{text("外部打开","Opened files")}</h1><p>{text("从 Finder、打开方式或路径打开的音乐，都留在这里。","Music opened from Finder, Open With or a local path stays here.")}</p><p className="external-files-explanation">{text("记录原文件位置，不复制音乐。文件移动或磁盘断开时保留记录、收藏和歌单；重新定位后继续使用。","Original files stay in place. If files move or a drive disconnects, records, favorites and playlist links are kept; relink the file to continue.")}</p><div className="list-actions"><button className="primary-button compact" disabled={busy} onClick={() => void run(actions.onChoose)}>{text("打开音乐文件","Open music files")}</button><button className="secondary-button" disabled={busy} onClick={() => { setStatus(""); setPathOpen(true); }}>{text("通过路径打开","Open a path")}</button><button className="secondary-button" disabled={busy} onClick={() => void run(actions.onRefresh)}>{text("重新检查文件","Check files again")}</button></div></header>
    {status && <p className="external-files-status" role="alert">{status}</p>}
    <div className="external-files-summary">{text(`${tracks.length} 个记录 · ${tracks.length-playable.length} 个暂不可用`,`${tracks.length} records · ${tracks.length-playable.length} unavailable`)}</div>
    {!tracks.length ? <div className="empty-card large"><strong>{text("把音乐交给 NanoMusic","Open your music with NanoMusic")}</strong><span>{text("在 Finder 中右键音乐文件，选择「打开方式 → NanoMusic」，或在这里粘贴本地路径。","In Finder choose Open With → NanoMusic, or paste a local path here.")}</span></div> : <div className="external-file-list">{tracks.map(track => <article className={`external-file-row${track.available === false ? " unavailable" : ""}${track.id === currentTrackId ? " current" : ""}`} key={track.id}>
      <button className="external-file-play" disabled={busy || track.available === false} onClick={() => onPlay(track,playable)} aria-label={`${text("播放","Play")} ${track.title}`}>{track.coverUrl ? <img src={track.coverUrl} alt="" loading="lazy"/> : <span>♫</span>}<span className="external-file-play-icon"><PlayerIcon name="play" /></span></button>
      <div className="external-file-meta"><strong>{track.title}</strong><span>{track.artist}{track.id === currentTrackId && playing ? text(" · 正在播放"," · Playing") : ""}</span><small title={track.nativePath}>{track.nativePath}</small><span className="external-file-availability">{track.available === false ? text("文件暂不可用 · 已移动、删除或磁盘未连接","Unavailable · moved, removed or drive disconnected") : text("文件可用","Available")}</span></div>
      <div className="external-file-actions"><button disabled={busy} onClick={() => void run(() => actions.onRelocate(track))}>{text("重新定位","Relink file")}</button><button disabled={busy} onClick={() => setRemoving(track)}>{text("移除记录","Remove record")}</button></div>
    </article>)}</div>}
    {pathOpen && <BrowseOverlay onClose={() => { if(!busy) setPathOpen(false); }}><section className="playlist-dialog external-path-dialog" role="dialog" aria-modal="true" aria-label={text("通过路径打开","Open a path")}><header><h2>{text("通过路径打开音乐","Open music by path")}</h2><button disabled={busy} className="playlist-dialog-close" onClick={() => setPathOpen(false)} aria-label={text("关闭","Close")}>×</button></header><div className="playlist-dialog-body"><label>{text("本地文件路径","Local file paths")}<textarea value={paths} onChange={event => setPaths(event.target.value)} placeholder={text("/Users/你的名字/Music/歌曲.mp3\n也支持 ~/Music/歌曲.mp3 或 file:///…，多个路径每行一个。","/Users/you/Music/song.mp3\nAlso accepts ~/Music/song.mp3 or file:///…; one path per line.")} rows={5}/></label><p>{text("仅打开指定文件，不扫描所在文件夹。","Only the specified files are opened; their folders are not scanned.")}</p>{status && <p role="alert">{status}</p>}</div><footer><button className="secondary-button" disabled={busy} onClick={() => setPathOpen(false)}>{text("取消","Cancel")}</button><button className="primary-button compact" disabled={busy || !paths.trim()} onClick={() => void run(async () => { await actions.onOpen(paths.split(/\r?\n/).map(path => path.trim()).filter(Boolean)); setPaths(""); setPathOpen(false); })}>{busy ? text("正在打开…","Opening…") : text("打开并播放","Open and play")}</button></footer></section></BrowseOverlay>}
    {removing && <BrowseOverlay onClose={() => { if(!busy) setRemoving(undefined); }}><section className="playlist-dialog external-path-dialog" role="alertdialog" aria-modal="true" aria-label={text("移除记录","Remove record")}><header><h2>{text("移除这条音乐记录？","Remove this music record?")}</h2></header><div className="playlist-dialog-body"><strong>{removing.title}</strong><p>{text("会移除音乐库记录、收藏、歌单关联和统计；原始音乐文件不会删除。","Library records, favorites, playlist links and listening history will be removed. The original music file stays in place.")}</p>{status && <p role="alert">{status}</p>}</div><footer><button className="secondary-button" disabled={busy} onClick={() => setRemoving(undefined)}>{text("取消","Cancel")}</button><button className="text-danger" disabled={busy} onClick={() => void run(async () => { await actions.onRemove(removing); setRemoving(undefined); })}>{text("移除记录","Remove record")}</button></footer></section></BrowseOverlay>}
  </section>;
}
