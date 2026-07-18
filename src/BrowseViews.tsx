import type { ThemeId } from "./types";

export type AppPage = "home" | "list" | "settings" | "player";

export type LocalTrack = {
  id: string;
  title: string;
  artist: string;
  url: string;
  favorite: boolean;
  duration?: number;
};

type Props = {
  page: Exclude<AppPage, "player">;
  library: LocalTrack[];
  currentTrackId?: string;
  playing: boolean;
  theme: ThemeId;
  reduceMotion: boolean;
  hideDelay: number | null;
  onNavigate: (page: AppPage) => void;
  onImport: () => void;
  onPlayTrack: (track: LocalTrack) => void;
  onToggleFavorite: (id: string) => void;
  onTheme: (theme: ThemeId) => void;
  onReduceMotion: (value: boolean) => void;
  onHideDelay: (value: number | null) => void;
};

const themeName: Record<ThemeId, string> = { spatial: "空间歌词", ocean: "海浪网格", wave: "极简波形", particles: "粒子" };

function duration(value?: number) {
  if (!value || !Number.isFinite(value)) return "—";
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}

function Nav({ page, onNavigate }: Pick<Props, "page" | "onNavigate">) {
  const items: Array<{ id: Exclude<AppPage, "player">; label: string; icon: string }> = [
    { id: "home", label: "主页", icon: "⌂" },
    { id: "list", label: "歌曲列表", icon: "≡" },
    { id: "settings", label: "设置", icon: "⚙" },
  ];
  return <nav className="app-nav" aria-label="主导航">{items.map((item) => <button key={item.id} className={page === item.id ? "nav-button active" : "nav-button"} onClick={() => onNavigate(item.id)}><span>{item.icon}</span>{item.label}</button>)}</nav>;
}

function Cover({ title, small = false }: { title: string; small?: boolean }) {
  return <div className={small ? "cover small" : "cover"} aria-hidden="true"><span>{title.slice(0, 1).toUpperCase()}</span></div>;
}

function Home({ library, onImport, onNavigate, onPlayTrack, onToggleFavorite }: Pick<Props, "library" | "onImport" | "onNavigate" | "onPlayTrack" | "onToggleFavorite">) {
  const favoriteCount = library.filter((track) => track.favorite).length;
  const cards = [
    { title: "收藏单", caption: `${favoriteCount} 首喜欢的歌`, key: "favorite" },
    { title: "每日十首", caption: library.length ? "来自你的本地音乐" : "导入音乐后生成", key: "daily" },
    { title: "最近常听", caption: library.length ? "刚刚导入的音乐" : "播放后会出现在这里", key: "recent" },
  ];
  return <>
    <section className="home-hero"><div><p className="section-kicker">你的音乐空间</p><h1>让每一首歌都有自己的画面</h1><p>从本地导入音频，歌词与四个独立视觉主题会立刻响应节奏。</p><button className="primary-button" onClick={onImport}>导入音乐</button></div><div className="hero-art"><span>✦</span><span>◌</span><span>✧</span></div></section>
    <section className="browse-section"><div className="section-heading"><h2>为你准备</h2><button onClick={() => onNavigate("list")}>查看全部</button></div><div className="card-grid">{cards.map((card) => <button className="media-card" key={card.key} onClick={() => onNavigate("list")}><Cover title={card.title} /><strong>{card.title}</strong><span>{card.caption}</span></button>)}</div></section>
    <section className="browse-section"><div className="section-heading"><h2>我的歌单</h2><button onClick={() => onNavigate("list")}>歌曲列表</button></div>{library.length ? <div className="track-preview">{library.slice(0, 5).map((track) => <div className="preview-row" key={track.id}><button className="preview-main" onClick={() => onPlayTrack(track)}><Cover title={track.title} small /><span><strong>{track.title}</strong><small>{track.artist}</small></span></button><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label="切换喜爱">♥</button></div>)}</div> : <div className="empty-card"><strong>还没有本地音乐</strong><span>导入一首歌曲后，它会出现在这里。</span><button onClick={onImport}>选择音频文件</button></div>}</section>
  </>;
}

function List({ library, currentTrackId, playing, onImport, onPlayTrack, onToggleFavorite }: Pick<Props, "library" | "currentTrackId" | "playing" | "onImport" | "onPlayTrack" | "onToggleFavorite">) {
  return <section className="list-page"><header className="list-hero"><Cover title="我的音乐" /><div><p className="section-kicker">本地媒体库</p><h1>我的歌曲</h1><p>{library.length} 首歌曲 · 用户导入即加入此列表</p><button className="primary-button compact" onClick={onImport}>导入更多音乐</button></div></header>{library.length ? <div className="track-table"><div className="track-header"><span>#</span><span>歌曲</span><span>艺术家 / 专辑</span><span>喜爱</span><span>时长</span></div>{library.map((track, index) => <div className={track.id === currentTrackId ? "track-row current" : "track-row"} key={track.id}><span className="track-number">{track.id === currentTrackId && playing ? "▮▮" : index + 1}</span><button className="track-main" onClick={() => onPlayTrack(track)}><Cover title={track.title} small /><span><strong>{track.title}</strong><small>{track.id === currentTrackId ? "正在播放" : "本地文件"}</small></span></button><span className="track-artist">{track.artist}<small>未知专辑</small></span><button className={track.favorite ? "heart active" : "heart"} onClick={() => onToggleFavorite(track.id)} aria-label="切换喜爱">♥</button><span className="track-duration">{duration(track.duration)}</span></div>)}</div> : <div className="empty-card large"><strong>从一首歌开始</strong><span>选择本地音频文件后，播放器会自动将它加入音乐库。</span><button onClick={onImport}>导入音乐</button></div>}</section>;
}

function Settings({ theme, reduceMotion, hideDelay, onTheme, onReduceMotion, onHideDelay }: Pick<Props, "theme" | "reduceMotion" | "hideDelay" | "onTheme" | "onReduceMotion" | "onHideDelay">) {
  return <section className="settings-page"><header><p className="section-kicker">偏好设置</p><h1>让播放器更像你</h1></header><div className="settings-group"><h2>外观与播放页</h2><label className="setting-row"><span><strong>默认视觉主题</strong><small>新打开播放页时的特效主题</small></span><select value={theme} onChange={(event) => onTheme(event.target.value as ThemeId)}>{Object.entries(themeName).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label><label className="setting-row"><span><strong>播放控件自动隐藏</strong><small>播放中无操作时隐藏覆盖控件</small></span><select value={hideDelay ?? "never"} onChange={(event) => onHideDelay(event.target.value === "never" ? null : Number(event.target.value))}><option value="never">始终显示</option><option value="3000">3 秒</option><option value="6000">6 秒</option></select></label><label className="setting-row"><span><strong>减少动态效果</strong><small>锁定极简波形，关闭高成本动效</small></span><input type="checkbox" checked={reduceMotion} onChange={(event) => onReduceMotion(event.target.checked)} /></label></div><div className="settings-group"><h2>语言与定时关闭</h2><label className="setting-row"><span><strong>界面语言</strong><small>更多语言将在后续版本加入</small></span><select defaultValue="zh-CN"><option value="zh-CN">简体中文</option><option value="en">English</option></select></label><div className="setting-row disabled"><span><strong>定时关闭</strong><small>将在 Media3 与桌面壳接入后启用</small></span><span>开发中</span></div></div></section>;
}

export default function BrowseViews(props: Props) {
  const { page, library, currentTrackId, playing, theme, reduceMotion, hideDelay, onNavigate, onImport, onPlayTrack, onToggleFavorite, onTheme, onReduceMotion, onHideDelay } = props;
  return <section className="browse-shell"><Nav page={page} onNavigate={onNavigate} /><main className="browse-content">{page === "home" && <Home library={library} onImport={onImport} onNavigate={onNavigate} onPlayTrack={onPlayTrack} onToggleFavorite={onToggleFavorite} />}{page === "list" && <List library={library} currentTrackId={currentTrackId} playing={playing} onImport={onImport} onPlayTrack={onPlayTrack} onToggleFavorite={onToggleFavorite} />}{page === "settings" && <Settings theme={theme} reduceMotion={reduceMotion} hideDelay={hideDelay} onTheme={onTheme} onReduceMotion={onReduceMotion} onHideDelay={onHideDelay} />}</main></section>;
}
