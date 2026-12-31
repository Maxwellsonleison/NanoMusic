import { useEffect, useRef, useState } from "react";
import type { LocalTrack } from "./BrowseViews";
import { completeTrackMetadata } from "./lib/desktopLibrary";
import { isTauriRuntime } from "./lib/nativeDialog";
import "./metadataCompletion.css";

const empty = { done: 0, metadata: 0, cover: 0, unresolved: 0, skipped: 0, errors: 0 };

export default function MetadataCompletion({ tracks, language }: { tracks: LocalTrack[]; language: string }) {
  const en = language === "en";
  const dialog = useRef<HTMLDialogElement>(null);
  const stop = useRef(false);
  const [queue, setQueue] = useState<LocalTrack[]>([]);
  const [online, setOnline] = useState(false);
  const [phase, setPhase] = useState<"ready" | "running" | "stopping" | "finished">("ready");
  const [counts, setCounts] = useState(empty);
  const busy = phase === "running" || phase === "stopping";
  useEffect(() => () => { stop.current = true; }, []);

  if (!isTauriRuntime()) return null;
  const audio = tracks.filter(track => track.nativePath && track.mediaKind !== "video");
  const open = () => {
    setQueue(audio.sort((a, b) => (b.playCount ?? 0) - (a.playCount ?? 0)));
    setPhase("ready");
    setCounts(empty);
    setOnline(false);
    dialog.current?.showModal();
  };
  const cancel = () => {
    if (!busy) return dialog.current?.close();
    stop.current = true;
    setPhase("stopping");
  };
  const start = async () => {
    stop.current = false;
    setPhase("running");
    const result = { ...empty };
    for (const track of queue) {
      if (stop.current) break;
      try {
        const row = await completeTrackMetadata(track.nativePath!, online);
        if (row.metadata) result.metadata++;
        if (row.cover) result.cover++;
        if (row.unresolved) result.unresolved++;
        if (row.skipped) result.skipped++;
        if (row.networkError) result.errors++;
      } catch {
        result.errors++;
      }
      result.done++;
      setCounts({ ...result });
    }
    if (result.metadata || result.cover) window.dispatchEvent(new Event("nanomusic:audio-imported"));
    setPhase("finished");
  };

  return <>
    <button className="secondary-button metadata-open" onClick={open} disabled={!audio.length}>{en ? "Fill missing info" : "补全信息"}</button>
    <dialog className="metadata-dialog" ref={dialog} aria-labelledby="metadata-heading"
      onCancel={event => { event.preventDefault(); cancel(); }}>
      <h2 id="metadata-heading">{en ? "Song info and artwork" : "补全歌曲信息与封面"}</h2>
      {phase === "ready" ? <>
        <p>{en ? `Check ${queue.length} songs in this list using local tags and cached album covers. Existing information and custom covers are kept. Audio files stay unchanged.`
          : `检查当前列表中的 ${queue.length} 首歌，优先读取文件标签和同专辑缓存。保留已有信息和手动封面，不修改音乐文件。`}</p>
        <label><input type="checkbox" checked={online} onChange={e => setOnline(e.target.checked)} />
          {en ? "Search online for remaining gaps" : "本地信息不足时联网匹配"}</label>
        <p>{online ? (en ? "Searches NetEase, QQ Music and MusicBrainz by title, artist and album. Ambiguous matches are skipped." : "将用歌名、歌手和专辑名查询网易云音乐、QQ 音乐和 MusicBrainz。匹配不确定时跳过。")
          : (en ? "Local only. Filter the song list first to narrow the selection." : "仅在本地检查。可先搜索歌曲，再对搜索结果补全。")}</p>
      </> : <>
        <p role="status">{busy ? (phase === "stopping" ? (en ? "Stopping after this song…" : "处理完当前歌曲后停止…") : (en ? "Checking" : "正在检查"))
          : counts.done < queue.length ? (en ? "Stopped" : "已停止") : (en ? "Finished" : "检查完成")} · {counts.done} / {queue.length}</p>
        <progress value={counts.done} max={queue.length || 1} />
        {busy && <p className="metadata-current">{queue[counts.done]?.title}</p>}
        <dl>
          {[[en ? "Info updated" : "补全元数据", counts.metadata], [en ? "Artwork cached" : "补全封面", counts.cover],
            [en ? "Still incomplete" : "仍缺信息或封面", counts.unresolved], [en ? "Skipped" : "已跳过", counts.skipped],
            [en ? "Errors" : "请求或处理失败", counts.errors]].map(([label, n]) =>
              <div key={label}><dt>{label}</dt><dd>{n}</dd></div>)}
        </dl>
        {!!counts.errors && <p>{en ? "Retry later. Completed changes are saved." : "可稍后重试，已补全的内容已保存。"}</p>}
      </>}
      <footer>
        {phase !== "finished" && <button className="secondary-button" disabled={phase === "stopping"} onClick={cancel}>
          {busy ? (en ? "Stop" : "停止") : (en ? "Cancel" : "取消")}</button>}
        {phase === "ready" && <button className="primary-button" onClick={() => void start()}>
          {online ? (en ? "Start online search" : "开始联网补全") : (en ? "Start local check" : "开始本地补全")}</button>}
        {phase === "finished" && <button className="primary-button" onClick={() => dialog.current?.close()}>{en ? "Done" : "完成"}</button>}
      </footer>
    </dialog>
  </>;
}
