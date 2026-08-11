import { useState } from "react";
import type { LocalTrack } from "./BrowseViews";
import { downloadOnlineCover, searchMoreOnlineLyrics, searchOnlineLyrics, type DesktopLibraryTrack, type OnlineLyricCandidate } from "./lib/desktopLibrary";

export default function CoverMatchDialog({ track, onClose, onSaved }: { track: LocalTrack; onClose: () => void; onSaved: (track: DesktopLibraryTrack) => void }) {
  const [artist, setArtist] = useState(track.artist);
  const [title, setTitle] = useState(track.title);
  const [album, setAlbum] = useState(track.album ?? "");
  const [items, setItems] = useState<OnlineLyricCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [primarySource, setPrimarySource] = useState<OnlineLyricCandidate["source"]>();
  const [searchedMore, setSearchedMore] = useState(false);

  const search = async () => {
    setBusy(true); setMessage("");
    try {
      const result = await searchOnlineLyrics(artist, title, album);
      setItems(result.candidates); setPrimarySource(result.source); setSearchedMore(false);
      if (!result.candidates.length) setMessage("没有找到候选封面，请调整搜索信息后重试。");
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  };
  const searchMore = async () => {
    setBusy(true); setSearchedMore(true); setMessage("");
    try {
      const candidates = await searchMoreOnlineLyrics(artist, title, album);
      setItems((current) => [...candidates, ...current]);
      if (!candidates.length) setMessage("QQ 音乐没有返回更多候选封面。");
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  };
  const download = async (item: OnlineLyricCandidate) => {
    if (!track.nativePath) return;
    setBusy(true); setMessage("");
    try {
      const saved = await downloadOnlineCover(track.nativePath, item.source, item.coverId);
      if (!saved) throw new Error("歌曲不在媒体库中");
      onSaved(saved); onClose();
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  };
  const canSearch = [artist, title, album].some((value) => value.trim());
  return <div className="lyric-match-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="lyric-match-dialog cover-match-dialog" role="dialog" aria-modal="true" aria-label="下载封面">
      <header><div><p className="section-kicker">联网封面</p><h2>下载封面</h2><p>仅在点击搜索或下载时联网；网易云优先，QQ 音乐作为备选。</p></div><button onClick={onClose} disabled={busy} aria-label="关闭">×</button></header>
      <div className="lyric-match-fields"><label><span>艺术家</span><input value={artist} onChange={(event) => setArtist(event.target.value)} placeholder="可留空" /></label><label><span>歌曲名</span><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="可留空" autoFocus /></label><label><span>专辑名</span><input value={album} onChange={(event) => setAlbum(event.target.value)} placeholder="可留空" /></label></div>
      <div className="lyric-match-toolbar"><span>{message || (items.length ? `找到 ${items.length} 个候选结果` : "填写信息后点击搜索")}</span>{items.length > 0 && primarySource === "netease" && !searchedMore && <button className="text-button lyric-search-more" onClick={() => { void searchMore(); }} disabled={busy}>搜索更多</button>}<button className="primary-button" onClick={() => { void search(); }} disabled={busy || !canSearch}>{busy ? "正在搜索…" : "搜索"}</button></div>
      <div className="lyric-match-results cover-match-results">{items.map((item) => <article key={`${item.source}-${item.id}`}><div className="cover-match-item"><span className="cover-match-thumbnail">{item.coverUrl ? <img src={item.coverUrl} alt={`${item.album || item.title} 封面`} /> : <i>{item.title.slice(0, 1).toUpperCase()}</i>}</span><div><strong>{item.title}</strong><span>{item.artist || "未知艺术家"}{item.album ? ` · ${item.album}` : ""}</span></div></div><button className="secondary-button" onClick={() => { void download(item); }} disabled={busy || !item.coverId}>{busy ? "正在下载…" : "下载封面"}</button></article>)}{!items.length && !message && <p className="lyric-match-empty">搜索结果会显示在这里。</p>}</div>
      {busy && <div className="lyric-match-loading"><span>正在处理封面…</span></div>}
    </section>
  </div>;
}
