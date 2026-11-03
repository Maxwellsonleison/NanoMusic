import { runtimePlatform } from "./lib/platform";
import { useState } from "react";
import type { LocalTrack } from "./BrowseViews";
import { downloadOnlineLyrics, loadDesktopTrackLyrics, searchMoreOnlineLyrics, searchOnlineLyrics, type OnlineLyricCandidate } from "./lib/desktopLibrary";
import { parseLrc } from "./lib/lyrics";
import type { LyricLine } from "./types";

function formatDuration(value?: number) {
  if (!value) return "";
  return `${Math.floor(value / 60000)}:${String(Math.floor(value / 1000) % 60).padStart(2, "0")}`;
}

export default function LyricMatchDialog({ track, onClose, onSaved }: { track: LocalTrack; onClose: () => void; onSaved: (lyrics: LyricLine[]) => void }) {
  const [artist, setArtist] = useState(track.artist);
  const [title, setTitle] = useState(track.title);
  const [album, setAlbum] = useState(track.album ?? "");
  const [results, setResults] = useState<OnlineLyricCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string>();
  const [primarySource, setPrimarySource] = useState<OnlineLyricCandidate["source"]>();
  const [searchedMore, setSearchedMore] = useState(false);
  const [message, setMessage] = useState("");

  const search = async () => {
    setSearching(true);
    setMessage("");
    try {
      const result = await searchOnlineLyrics(artist, title, album);
      setResults(result.candidates);
      setPrimarySource(result.source);
      setSearchedMore(false);
      if (!result.candidates.length) setMessage("没有找到匹配结果，请调整搜索信息后重试。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSearching(false);
    }
  };

  const searchMore = async () => {
    setSearching(true);
    setSearchedMore(true);
    setMessage("");
    try {
      const candidates = await searchMoreOnlineLyrics(artist, title, album);
      setResults((current) => [...candidates, ...current]);
      if (!candidates.length) setMessage("QQ 音乐没有返回更多候选结果。");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSearching(false);
    }
  };

  const download = async (candidate: OnlineLyricCandidate) => {
    if (!track.nativePath) return;
    setDownloadingId(candidate.id);
    setMessage("");
    try {
      await downloadOnlineLyrics(track.nativePath, candidate.source, candidate.id);
      // Reload through the existing native cache path so the playing screen updates immediately.
      const source = await loadDesktopTrackLyrics(track.nativePath);
      const lyrics = source ? parseLrc(source) : [];
      if (!lyrics.length) throw new Error("下载的歌词没有可用的时间轴。");
      onSaved(lyrics);
      onClose();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setDownloadingId(undefined);
    }
  };

  const android = runtimePlatform() === "android";
  return <div className={`lyric-match-backdrop${android ? " lyric-match-screen" : ""}`} role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !searching && !downloadingId) onClose(); }}>
    <section className="lyric-match-dialog" role="dialog" aria-modal="true" aria-label="匹配歌词">
      <header><div><p className="section-kicker">联网歌词</p><h2>匹配歌词</h2><p>仅在你手动搜索时联网；下载后将保存为与当前歌曲同名的 LRC 文件。</p></div><button onClick={onClose} disabled={searching || Boolean(downloadingId)} aria-label="关闭">×</button></header>
      <div className="lyric-match-fields">
        <label><span>艺术家</span><input value={artist} onChange={(event) => setArtist(event.target.value)} placeholder="可留空" /></label>
        <label><span>歌曲名</span><input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="可留空" autoFocus={!android} /></label>
        <label><span>专辑名</span><input value={album} onChange={(event) => setAlbum(event.target.value)} placeholder="可留空" /></label>
      </div>
      <div className="lyric-match-toolbar"><span>{message || (results.length ? `找到 ${results.length} 个候选结果` : "填写信息后点击搜索")}</span>{results.length > 0 && primarySource === "netease" && !searchedMore && <button className="text-button lyric-search-more" onClick={() => { void searchMore(); }} disabled={searching}>搜索更多</button>}<button className="primary-button" onClick={() => { if (android && document.activeElement instanceof HTMLElement) document.activeElement.blur(); void search(); }} disabled={searching || ![artist, title, album].some((value) => value.trim())}>{searching ? "正在搜索…" : "搜索"}</button></div>
      <div className="lyric-match-results">{results.map((candidate) => <article key={`${candidate.source}-${candidate.id}`}><div><strong>{candidate.title}</strong><span>{candidate.artist || "未知艺术家"}{candidate.album ? ` · ${candidate.album}` : ""}{candidate.durationMs ? ` · ${formatDuration(candidate.durationMs)}` : ""}</span></div><button className="secondary-button" onClick={() => { void download(candidate); }} disabled={searching || Boolean(downloadingId)}>{downloadingId === candidate.id ? "正在下载…" : "下载歌词"}</button></article>)}{!results.length && !message && <p className="lyric-match-empty">搜索结果会显示在这里。</p>}</div>
      {(searching || downloadingId) && <div className="lyric-match-loading"><span>{searching ? "正在搜索歌词…" : "正在下载并保存歌词…"}</span></div>}
    </section>
  </div>;
}
