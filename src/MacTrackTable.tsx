import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type KeyboardEvent } from "react";
import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { LocalTrack } from "./BrowseViews";
import type { DesktopPlaylist } from "./lib/desktopLibrary";
import { selectMacTracks, selectedMacTracks } from "./lib/macTrackSelection";
import MacIcon from "./MacIcon";
import NowPlayingIcon from "./NowPlayingIcon";

const hueFor = (value: string) => Array.from(value).reduce((acc, char) => (acc * 31 + char.codePointAt(0)!) % 360, 17);

export type MacTrackActions = {
  playlists: DesktopPlaylist[];
  onImportFiles: () => Promise<void>;
  onRemoveLibrary: (tracks: LocalTrack[]) => Promise<void>;
  onQueue: (tracks: LocalTrack[], next: boolean) => void;
  onAddToPlaylist: (playlistId: number, tracks: LocalTrack[]) => Promise<void>;
  onTogglePlay: () => void;
  onSetFavorites: (tracks: LocalTrack[], favorite: boolean) => Promise<void>;
};
type Props = {
  tracks: LocalTrack[]; currentTrackId?: string; playing: boolean; language: string;
  sortControl?: ReactNode; covers?: Record<string, string>; actions?: MacTrackActions;
  onPlay: (track: LocalTrack, source: LocalTrack[]) => void;
  onFavorite: (id: string) => void; onReveal?: (track: LocalTrack) => void;
  onUpdateCover?: (track: LocalTrack) => void; onDownloadCover: (track: LocalTrack) => void;
  onRemove?: (tracks: LocalTrack[]) => void | Promise<void>; removeFromPlaylist?: boolean;
};
export default function MacTrackTable(props: Props) {
  const { tracks, currentTrackId, playing, language, actions } = props;
  const remove = props.removeFromPlaylist ? props.onRemove : actions?.onRemoveLibrary ?? props.onRemove;
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState<string>();
  const [removing, setRemoving] = useState<LocalTrack[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const anchor = useRef<string | undefined>(undefined);
  const table = useRef<HTMLDivElement>(null);
  const menu = useRef<Menu | undefined>(undefined);
  const ids = tracks.map(track => track.id);
  const selected = selectedMacTracks(tracks, selection);
  const selectionRef = useRef(selection); selectionRef.current = selection;
  const tracksRef = useRef(tracks); tracksRef.current = tracks;
  const idsKey = JSON.stringify(ids);
  useEffect(() => {
    const available = new Set(tracksRef.current.map(track => track.id));
    setSelection(current => new Set([...current].filter(id => available.has(id))));
    setFocused(current => current && available.has(current) ? current : tracksRef.current[0]?.id);
    if (anchor.current && !available.has(anchor.current)) anchor.current = undefined;
  }, [idsKey]);
  useEffect(() => {
    const focus = () => {
      const row = table.current?.querySelector<HTMLElement>("[role=row][tabindex='0']");
      row?.focus();
      if (!selectionRef.current.size && row?.dataset.trackId) { setSelection(new Set([row.dataset.trackId])); anchor.current = row.dataset.trackId; }
    };
    const selectAll = () => {
      if (!table.current?.contains(document.activeElement)) return;
      setSelection(new Set(tracksRef.current.map(track => track.id)));
    };
    window.addEventListener("nanomusic:focus-tracks", focus);
    window.addEventListener("nanomusic:select-all-tracks", selectAll);
    return () => {
      window.removeEventListener("nanomusic:focus-tracks", focus);
      window.removeEventListener("nanomusic:select-all-tracks", selectAll);
      void menu.current?.close().catch(() => undefined);
    };
  }, []);
  const choose = (id: string, extend = false, toggle = false) => {
    setSelection(current => selectMacTracks(ids, current, anchor.current, id, extend, toggle));
    if (!extend) anchor.current = id;
    setFocused(id);
  };
  const focusRow = (id: string) => {
    setFocused(id);
    const row = Array.from(table.current?.querySelectorAll<HTMLElement>("[data-track-id]") ?? []).find(row => row.dataset.trackId === id);
    row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: "nearest" });
  };
  const play = (track: LocalTrack, chosen = selected) => props.onPlay(track, chosen.length > 1 && chosen.some(item => item.id === track.id) ? chosen : tracks);
  const run = (action: () => void | Promise<void>) => { void Promise.resolve().then(action).catch(error => setStatus(String(error))); };
  const openMenu = async (track: LocalTrack, x?: number, y?: number) => {
    const chosen = selectionRef.current.has(track.id) ? selectedMacTracks(tracks, selectionRef.current) : [track];
    if (!selectionRef.current.has(track.id)) { choose(track.id); setSelection(new Set([track.id])); }
    focusRow(track.id);
    const one = chosen.length === 1 ? chosen[0] : undefined;
    const allFavorite = chosen.every(item => item.favorite);
    const items: MenuOptions["items"] = [
      { text: text("播放", "Play"), action: () => play(track, chosen) },
      { text: text("接下来播放", "Play Next"), enabled: Boolean(actions), action: () => actions?.onQueue(chosen, true) },
      { text: text("添加到播放队列", "Add to Queue"), enabled: Boolean(actions), action: () => actions?.onQueue(chosen, false) },
      { item: "Separator" },
      { text: allFavorite ? text("取消收藏", "Remove from Favorites") : text("添加到收藏", "Add to Favorites"), action: () => run(() => actions ? actions.onSetFavorites(chosen, !allFavorite) : chosen.forEach(item => { if (item.favorite === allFavorite) props.onFavorite(item.id); })) },
      { text: text("添加到歌单", "Add to Playlist"), enabled: Boolean(actions?.playlists.length), items: actions?.playlists.map(playlist => ({ text: playlist.title, action: () => run(() => actions.onAddToPlaylist(playlist.id, chosen)) })) ?? [] },
      { item: "Separator" },
      { text: text("在 Finder 中显示", "Show in Finder"), enabled: Boolean(one?.nativePath && props.onReveal), action: () => one && props.onReveal?.(one) },
      { text: text("更新封面…", "Update Cover…"), enabled: Boolean(one?.nativePath && props.onUpdateCover), action: () => one && props.onUpdateCover?.(one) },
      { text: text("下载封面…", "Download Cover…"), enabled: Boolean(one?.nativePath), action: () => one && props.onDownloadCover(one) },
      { item: "Separator" },
      { text: props.removeFromPlaylist ? text("从当前歌单移除", "Remove from Playlist") : text("从音乐库移除…", "Remove from Library…"), enabled: Boolean(remove), action: () => props.removeFromPlaylist ? run(() => remove?.(chosen)) : setRemoving(chosen) },
    ];
    try {
      const next = await Menu.new({ items });
      await menu.current?.close(); menu.current = next;
      await next.popup(x === undefined || y === undefined ? undefined : new LogicalPosition(x, y), getCurrentWindow());
    } catch (error) { setStatus(String(error)); }
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>, track: LocalTrack) => {
    if ((event.target as HTMLElement).closest("button, input, textarea, select")) { event.stopPropagation(); return; }
    const index = ids.indexOf(track.id);
    const destination = event.key === "Home" || (event.metaKey && event.key === "ArrowUp") ? 0
      : event.key === "End" || (event.metaKey && event.key === "ArrowDown") ? ids.length - 1
      : event.key === "ArrowUp" ? Math.max(0, index - 1)
      : event.key === "ArrowDown" ? Math.min(ids.length - 1, index + 1) : undefined;
    if (destination !== undefined) { event.preventDefault(); event.stopPropagation(); if (!anchor.current) anchor.current = track.id; choose(ids[destination], event.shiftKey); focusRow(ids[destination]); }
    else if (event.metaKey && event.key.toLowerCase() === "a") { event.preventDefault(); event.stopPropagation(); setSelection(new Set(ids)); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setSelection(new Set()); anchor.current = undefined; }
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault(); event.stopPropagation();
      if (event.key === " " && track.id === currentTrackId && actions) actions.onTogglePlay(); else play(track);
    } else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault(); event.stopPropagation(); const rect = event.currentTarget.getBoundingClientRect();
      void openMenu(track, rect.left + 100, rect.bottom);
    }
  };
  return <>
    <div className="mac-track-tools"><span aria-live="polite">{selected.length ? text(`已选中 ${selected.length} 首`, `${selected.length} selected`) : text(`共 ${tracks.length} 首`, `${tracks.length} songs`)}</span>{props.sortControl}</div>
    <div ref={table} className="track-table mac-track-table" role="grid" aria-label={text("歌曲列表", "Songs")} aria-multiselectable="true">
      <div className="mac-track-head" role="row"><span role="columnheader">#</span><span role="columnheader">{text("歌曲", "Song")}</span><span role="columnheader">{text("歌手 / 专辑", "Artist / Album")}</span><span /><span /><span role="columnheader">{text("时长", "Time")}</span></div>
      {tracks.map((track, index) => {
        const coverUrl = props.covers?.[track.id] || track.coverUrl;
        const initial = track.title.trim().slice(0, 1).toUpperCase();
        const metaParts = [
          track.available === false
            ? text("文件暂不可用 · 在外部打开中重新定位", "Unavailable · relink in Opened files")
            : track.qualityLabel === "hires"
              ? "Hi-Res"
              : track.qualityLabel === "hq"
                ? "HQ"
                : track.mediaKind === "video"
                  ? text("视频", "Video")
                  : "",
          track.id === currentTrackId ? text("正在播放", "Now Playing") : "",
        ].filter(Boolean);
        return <div key={track.id} data-track-id={track.id} className={`track-row mac-track-row${track.id === currentTrackId ? " current" : ""}${selection.has(track.id) ? " selected" : ""}`} role="row" aria-selected={selection.has(track.id)} tabIndex={(focused ?? tracks[0]?.id) === track.id ? 0 : -1}
          onFocus={event => { if (event.target === event.currentTarget) setFocused(track.id); }}
          onClick={event => { if ((event.target as HTMLElement).closest("button")) return; choose(track.id, event.shiftKey, event.metaKey); event.currentTarget.focus({ preventScroll: true }); }}
          onDoubleClick={event => { if (!(event.target as HTMLElement).closest("button")) play(track); }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); void openMenu(track, event.clientX, event.clientY); }} onKeyDown={event => onKey(event, track)}>
          <span className="mac-track-number" role="gridcell">{track.id === currentTrackId && playing ? <NowPlayingIcon /> : index + 1}</span>
          <div className="mac-track-song" role="gridcell">
            <div className={`mac-track-cover${coverUrl ? " has-art" : ""}`} style={coverUrl ? undefined : ({ "--cover-hue": String(hueFor(track.title)) } as CSSProperties)} aria-hidden="true">
              {coverUrl ? <img src={coverUrl} alt="" loading="lazy" /> : initial ? <span>{initial}</span> : <MacIcon name="music" />}
            </div>
            <span><strong>{track.title}</strong>{metaParts.length > 0 && <small>{metaParts.join(" · ")}</small>}</span>
          </div>
          <span className="track-artist" role="gridcell">{track.artist}<small>{track.album || text("未知专辑", "Unknown Album")}</small></span>
          <span role="gridcell"><button className="mac-track-more" tabIndex={-1} aria-label={text(`更多操作：${track.title}`, `More actions: ${track.title}`)} onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); void openMenu(track, rect.left, rect.bottom); }}><MacIcon name="more" /></button></span>
          <span role="gridcell"><button tabIndex={-1} className={track.favorite ? "heart active" : "heart"} aria-label={text(`收藏：${track.title}`, `Favorite: ${track.title}`)} aria-pressed={track.favorite} onClick={() => props.onFavorite(track.id)}><MacIcon name="heart" /></button></span>
          <span className="track-duration" role="gridcell">{track.duration && Number.isFinite(track.duration) ? `${String(Math.floor(track.duration / 60)).padStart(2, "0")}:${String(Math.floor(track.duration % 60)).padStart(2, "0")}` : "—"}</span>
        </div>;
      })}
      {!tracks.length && <div className="search-empty">{text("没有符合条件的歌曲", "No matching songs")}</div>}
    </div>
    {status && <p className="mac-track-error" role="alert">{status}<button aria-label={text("关闭提示", "Dismiss")} onClick={() => setStatus("")}><MacIcon name="close" /></button></p>}
    {removing && <div className="playlist-dialog-backdrop" onKeyDown={event => { if (event.key === "Escape" && !busy) setRemoving(undefined); }}><section className="playlist-dialog" role="alertdialog" aria-modal="true" aria-label={text("从音乐库移除", "Remove from Library")}><header><h2>{text(`移除 ${removing.length} 首歌曲？`, `Remove ${removing.length} songs?`)}</h2></header><p>{text("仅移除音乐库记录、收藏和歌单关联，原始文件保留在 Finder 中。", "Library records, favorites and playlist references will be removed. Original files stay in Finder.")}</p><footer><button autoFocus disabled={busy} className="secondary-button" onClick={() => setRemoving(undefined)}>{text("取消", "Cancel")}</button><button disabled={busy} className="text-danger" onClick={() => { setBusy(true); void Promise.resolve().then(() => remove?.(removing)).then(() => setRemoving(undefined)).catch(error => setStatus(String(error))).finally(() => setBusy(false)); }}>{busy ? text("正在移除…", "Removing…") : text("移除", "Remove")}</button></footer></section></div>}
  </>;
}
