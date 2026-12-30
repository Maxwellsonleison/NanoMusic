import { Menu } from "@tauri-apps/api/menu";
import { useEffect, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWindow } from "@tauri-apps/api/window";
import BrowseViews, { type Props, type AppPage } from "./BrowseViews";
import { useTranslation } from "./i18n";
import MacIcon, { type MacIconName } from "./MacIcon";

export default function MacBrowseViews(props: Props) {
  const { t } = useTranslation(props.language);
  const en = props.language === "en";
  const text = (zh: string, english: string) => (en ? english : zh);
  const [query, setQuery] = useState("");
  const [appVersion, setAppVersion] = useState<string>();
  const addMenuRef = useRef<Menu | undefined>(undefined);
  useEffect(() => () => { void addMenuRef.current?.close().catch(() => undefined); }, []);
  const addMusic = async () => {
    const menu = await Menu.new({ items: [
      { text: text("添加音乐文件…", "Add Music Files…"), action: () => { void props.macTrackActions?.onImportFiles(); } },
      { text: text("添加音乐文件夹…", "Add Music Folder…"), action: props.onImport },
    ] });
    await addMenuRef.current?.close();
    addMenuRef.current = menu;
    await menu.popup();
  };
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { void getVersion().then(setAppVersion).catch(() => undefined); }, []);
  useEffect(() => {
    if (props.macSearchRequest && props.page === "list") {
      searchRef.current?.focus({ preventScroll: true });
      searchRef.current?.select();
    }
  }, [props.macSearchRequest]);
  const items: { id: AppPage; label: string; icon: MacIconName }[] = [
    { id: "home", label: t("nav.home"), icon: "home" },
    { id: "list", label: t("nav.list"), icon: "music" },
    ...((props.showDownloader || props.page === "downloader") ? [{ id: "downloader" as const, label: t("nav.downloader"), icon: "download" as const }] : []),
    { id: "stats", label: t("nav.stats"), icon: "chart" },
    ...(props.externalFileActions ? [{ id: "external" as const, label: text("外部打开", "Opened files"), icon: "music" as const }] : []),
    { id: "themes", label: text("界面主题", "Interface Themes"), icon: "palette" },
    { id: "plugins", label: text("插件管理", "Plugin Manager"), icon: "plugin" },
    { id: "settings", label: t("nav.settings"), icon: "settings" },
  ];
  const title = props.page === "playlist"
    ? props.activePlaylist?.title
    : props.page === "smart"
      ? props.activeSmartCollection?.title
      : items.find((item) => item.id === props.page)?.label;
  const countLabel = props.page === "home" || props.page === "list"
    ? t("list.songsCount", { count: props.library.length })
    : props.page === "playlist" && props.activePlaylist
      ? t("list.songsCount", { count: props.activePlaylistTracks.length })
      : props.page === "smart" && props.activeSmartCollection
        ? t("list.songsCount", { count: props.activeSmartCollection.tracks.length })
        : undefined;
  const drag = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, input, label")) return;
    void getCurrentWindow().startDragging().catch(() => undefined);
  };
  const navigate = (page: AppPage) => { setQuery(""); props.onNavigate(page); };
  return (
    <section className="mac-browse-shell">
      <header
        className="mac-toolbar"
        onMouseDown={drag}
        onDoubleClick={(event) => {
          if (!(event.target as HTMLElement).closest("button, input, label")) void getCurrentWindow().toggleMaximize().catch(() => undefined);
        }}
      >
        <div className="mac-toolbar-brand">NanoMusic</div>
        <div className="mac-toolbar-title">
          <strong>{title}</strong>
          {countLabel && <small>{countLabel}</small>}
        </div>
        <label className="mac-toolbar-search">
          <MacIcon name="search" />
          <input
            ref={searchRef}
            value={query}
            placeholder={text("搜索曲库", "Search Library")}
            aria-label={t("list.searchPlaceholder")}
            onFocus={() => { if (query && props.page !== "list") props.onNavigate("list"); }}
            onChange={(event) => { setQuery(event.target.value); props.onNavigate("list"); }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); window.dispatchEvent(new Event("nanomusic:focus-tracks")); }
              if (event.key === "Escape") { setQuery(""); searchRef.current?.blur(); }
            }}
          />
          {query ? (
            <button onClick={() => { setQuery(""); searchRef.current?.focus({ preventScroll: true }); }} aria-label={t("list.clearSearch")}>
              <MacIcon name="close" />
            </button>
          ) : (
            <kbd>⌘F</kbd>
          )}
        </label>
        <button
          className="mac-toolbar-add"
          aria-label={text("添加音乐", "Add Music")}
          title={text("添加音乐文件或文件夹", "Add Music Files or Folders")}
          onClick={() => { void addMusic().catch(() => props.onImport()); }}
        >
          <MacIcon name="plus" />
        </button>
      </header>
      <nav className="mac-sidebar" aria-label={t("nav.main")}>
        <div className="mac-sidebar-group">
          <p>{text("资料库", "Library")}</p>
          {items.slice(0, 2).map((item) => (
            <button
              key={item.id}
              className={props.page === item.id ? "active" : ""}
              aria-current={props.page === item.id ? "page" : undefined}
              onClick={() => navigate(item.id)}
            >
              <MacIcon name={item.icon} />
              <span>{item.label}</span>
              {item.id === "list" && <small>{props.library.length}</small>}
            </button>
          ))}
        </div>
        <div className="mac-sidebar-group">
          <p>{text("歌单", "Playlists")}</p>
          {props.playlists.slice(0, 8).map((playlist) => (
            <button
              key={playlist.id}
              className={props.page === "playlist" && props.activePlaylist?.id === playlist.id ? "active" : ""}
              aria-current={props.page === "playlist" && props.activePlaylist?.id === playlist.id ? "page" : undefined}
              onClick={() => { setQuery(""); props.onOpenPlaylist(playlist.id); }}
            >
              <MacIcon name="album" />
              <span>{playlist.title}</span>
              <small>{playlist.trackCount}</small>
            </button>
          ))}
          {!props.playlists.length && <div className="mac-sidebar-empty">{text("暂无歌单", "No playlists yet")}</div>}
        </div>
        <div className="mac-sidebar-group">
          <p>{text("工具", "Tools")}</p>
          {items.slice(2).map((item) => (
            <button
              key={item.id}
              className={props.page === item.id ? "active" : ""}
              aria-current={props.page === item.id ? "page" : undefined}
              onClick={() => navigate(item.id)}
            >
              <MacIcon name={item.icon} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </nav>
      <BrowseViews {...props} macLayout macSearchQuery={query} macAppVersion={appVersion} />
    </section>
  );
}
