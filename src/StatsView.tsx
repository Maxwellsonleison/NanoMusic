import { imageDecodingMode } from "./lib/imageDecodePolicy";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "./i18n";
import { desktopMediaUrl, getDesktopPlaybackStats, type DesktopPlaybackStats } from "./lib/desktopLibrary";
import { rankedItems, reviewRange, type ReviewPeriod } from "./lib/listeningReview";
import { latestReportYear, REPORT_OPEN_DAY } from "./lib/annualArchive";
import PlayerIcon from "./PlayerIcon";
import NowPlayingIcon from "./NowPlayingIcon";
import AnnualReport from "./AnnualReport";
import type { LocalTrack, Props as BrowseProps } from "./BrowseViews";

const copy = {
  "zh-CN": {
    title: "你的听歌手记", subtitle: "回到那些，被音乐填满的日子。", week: "周回顾", month: "月回顾", previous: "上一段时间", next: "下一段时间", current: "回到当前", refresh: "刷新", loading: "正在整理你的听歌记忆…", error: "暂时无法读取听歌记录", retry: "重试", time: "收听时长", plays: "播放次数", days: "有音乐的日子", tracks: "听过的歌曲", songUnit: "首歌曲", estimatedTag: "含历史估算", artists: "遇见的艺术家", companion: "陪你最久的旋律", replay: "重播这段回忆", rhythm: "每天的音乐足迹", chartHint: "点击一天，回看那天的歌曲；再次点击返回整段回顾。", all: "整段回顾", dayEmpty: "这一天，留了一点安静。", dayEmptyHint: "选择其他日期，或者返回整段回顾。", songs: "常听歌曲", artistTab: "常听艺术家", showMore: "展开更多", showLess: "收起", clearArtist: "全部艺术家", peak: "最投入的一天", active: "有音乐相伴", seconds: "秒", minutes: "分钟", hours: "小时", times: "次", dayUnit: "天", estimated: "旧版记录按整首长度估算；新版记录按实际播放时长计入，暂停、缓冲和跳转进度不计时。", exact: "按实际播放时长记录；暂停、缓冲和跳转进度不计时。", noSource: "歌曲已不在资料库中", now: "正在播放", play: "播放", today: "今天", future: "尚未到来", range: "回顾时间", rankMetric: "排行依据", lessMinute: "不足 1 分钟",
  },
  en: {
    title: "Your listening journal", subtitle: "Return to the days filled with music.", week: "Weekly", month: "Monthly", previous: "Previous period", next: "Next period", current: "Back to now", refresh: "Refresh", loading: "Gathering your listening memories…", error: "Could not load listening history", retry: "Try again", time: "Listening time", plays: "Play count", days: "Days with music", tracks: "Songs explored", songUnit: "songs", estimatedTag: "Includes estimates", artists: "Artists heard", companion: "Your closest companion", replay: "Replay these memories", rhythm: "Your daily soundtrack", chartHint: "Choose a day to revisit its songs. Choose it again to return to the whole period.", all: "Full period", dayEmpty: "A little quiet on this day.", dayEmptyHint: "Choose another day or return to the full period.", songs: "Most played songs", artistTab: "Favourite artists", showMore: "Show more", showLess: "Show less", clearArtist: "All artists", peak: "Your busiest listening day", active: "Days with a soundtrack", seconds: "sec", minutes: "min", hours: "h", times: "plays", dayUnit: "days", estimated: "Older records estimate time using full song lengths. New records count actual playback, excluding pauses, buffering and seeking.", exact: "Actual playback time, excluding pauses, buffering and seeking.", noSource: "No longer in your library", now: "Playing", play: "Play", today: "Today", future: "Upcoming", range: "Review period", rankMetric: "Rank by", lessMinute: "Under 1 min",
  },
};

function Artwork({ title, url, small = false }: { title: string; url?: string; small?: boolean }) {
  const hue = Array.from(title).reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 360, 17);
  return <div className={`cover review-art${small ? " small" : ""}${url ? " has-art" : ""}`} style={{ "--cover-hue": String(hue) } as React.CSSProperties} aria-hidden="true">
    {url && <img src={url} alt="" loading="lazy" decoding={imageDecodingMode()} onError={event => { event.currentTarget.style.display = "none"; event.currentTarget.parentElement?.classList.remove("has-art"); }} />}
    <span>{title.slice(0, 1).toUpperCase()}</span>
  </div>;
}

type Props = Pick<BrowseProps, "artistAvatarUrls" | "annualPlayback" | "onCreatePlaylist" | "reduceMotion"> & { library: LocalTrack[]; language: string; currentTrackId?: string; playing?: boolean; onPlayTrack: (track: LocalTrack, sourceTracks?: LocalTrack[]) => void; onBack: () => void };

export default function StatsView({ artistAvatarUrls, annualPlayback, library, language, currentTrackId, playing, onPlayTrack, onBack, onCreatePlaylist, reduceMotion }: Props) {
  const { t } = useTranslation(language);
  const c = copy[language === "en" ? "en" : "zh-CN"];
  const locale = language === "en" ? "en-US" : "zh-CN";
  const [annual, setAnnual] = useState(false);
  const [period, setPeriod] = useState<ReviewPeriod>("week");
  const [offset, setOffset] = useState(0);
  const [clock, setClock] = useState(() => new Date());
  const reportYear = latestReportYear(clock);
  const [revision, setRevision] = useState(0);
  const [metric, setMetric] = useState<"plays" | "time">("time");
  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [tab, setTab] = useState<"songs" | "artists">("songs");
  const [artist, setArtist] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const dateKey = `${clock.getFullYear()}-${clock.getMonth()}-${clock.getDate()}`;
  const range = useMemo(() => reviewRange(period, offset, clock), [period, offset, dateKey]);
  const requestKey = `${range.startMs}:${range.endMs}`;
  const [result, setResult] = useState<{ key: string; stats: DesktopPlaybackStats } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dayResult, setDayResult] = useState<{ key: number; stats: DesktopPlaybackStats } | null>(null);
  const [dayError, setDayError] = useState<number | null>(null);
  const stats = result?.key === requestKey ? result.stats : null;
  const dayStats = dayResult?.key === selectedDay ? dayResult?.stats : null;
  const focused = selectedDay === null ? stats : dayStats;

  useEffect(() => {
    const refresh = () => { setClock(new Date()); setRevision(value => value + 1); };
    const tick = window.setInterval(() => setClock(new Date()), 30000);
    window.addEventListener("nanomusic:listening-updated", refresh);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(tick); window.removeEventListener("nanomusic:listening-updated", refresh); window.removeEventListener("focus", refresh); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setError(null);
    getDesktopPlaybackStats(range.startMs, range.endMs, range.dayBoundaries)
      .then(stats => { if (!cancelled) setResult({ key: requestKey, stats }); })
      .catch(() => { if (!cancelled) setError(requestKey); });
    return () => { cancelled = true; };
  }, [requestKey, revision]);
  useEffect(() => {
    if (selectedDay === null) return;
    const index = range.dayBoundaries.indexOf(selectedDay);
    const end = range.dayBoundaries[index + 1];
    if (!end) { setSelectedDay(null); return; }
    let cancelled = false;
    setDayError(null);
    getDesktopPlaybackStats(selectedDay, end, [selectedDay, end])
      .then(stats => { if (!cancelled) setDayResult({ key: selectedDay, stats }); })
      .catch(() => { if (!cancelled) setDayError(selectedDay); });
    return () => { cancelled = true; };
  }, [selectedDay, requestKey, revision]);

  const formatTime = (ms: number) => {
    const seconds = Math.floor(Math.max(0, ms) / 1000);
    if (seconds < 60) return `${seconds} ${c.seconds}`;
    const minutes = Math.floor(seconds / 60);
    return minutes < 60 ? `${minutes} ${c.minutes}` : `${Math.floor(minutes / 60)} ${c.hours} ${minutes % 60} ${c.minutes}`;
  };
  const date = (ms: number, full = false) => new Date(ms).toLocaleDateString(locale, full ? { month: "long", day: "numeric", weekday: "long" } : { month: "short", day: "numeric" });
  const changeRange = (nextPeriod: ReviewPeriod, nextOffset: number) => {
    setPeriod(nextPeriod); setOffset(nextOffset); setSelectedDay(null); setArtist(null); setExpanded(false);
  };
  const selectDay = (day: number | null) => { setSelectedDay(current => current === day ? null : day); setArtist(null); setExpanded(false); };
  const localTracks = useMemo(() => new Map(library.filter(item => item.nativePath).map(item => [item.nativePath!, item])), [library]);
  const topTracks = rankedItems(focused?.topTracks ?? [], metric).filter(item => !artist || item.artist === artist);
  const topArtists = rankedItems(focused?.topArtists ?? [], metric);
  const maxArtistValue = Math.max(1, ...topArtists.map(item => metric === "time" ? item.listeningTimeMs : item.plays));
  const scopePlays = artist ? topTracks.reduce((n, item) => n + item.plays, 0) : focused?.totalPlays ?? 0;
  const scopeTime = artist ? topTracks.reduce((n, item) => n + item.listeningTimeMs, 0) : focused?.totalListeningTimeMs ?? 0;
  const periodTracks = rankedItems(stats?.topTracks ?? [], "time");
  const coverFor = (item: DesktopPlaybackStats["topTracks"][number]) => localTracks.get(item.path)?.coverUrl || (item.coverPath ? desktopMediaUrl(item.coverPath) : undefined);
  const replayTracks = topTracks.flatMap(item => { const local = localTracks.get(item.path); return local ? [local] : []; });
  const play = (path: string) => { const track = localTracks.get(path); if (track) onPlayTrack(track, replayTracks); };
  const value = (item: { plays: number; listeningTimeMs: number }) => metric === "time" ? item.listeningTimeMs : item.plays;
  const days = stats?.dailyTrend ?? [];
  const maximum = Math.max(1, ...days.map(value));
  const activeDays = days.filter(day => day.plays > 0 || day.listeningTimeMs > 0).length;
  const peak = [...days].sort((a, b) => b.listeningTimeMs - a.listeningTimeMs || b.plays - a.plays)[0];
  const champion = periodTracks[0];
  const endDate = new Date(range.endMs); endDate.setDate(endDate.getDate() - 1);
  const yearLabel = new Date(range.startMs).getFullYear() !== clock.getFullYear() ? `${new Date(range.startMs).getFullYear()} · ` : "";
  const rangeLabel = `${yearLabel}${date(range.startMs)} — ${date(endDate.getTime())}`;
  const showDate = selectedDay === null ? c.all : date(selectedDay, true);
  const hasHistory = Boolean(stats && (stats.totalPlays > 0 || stats.totalListeningTimeMs > 0));
  const focusHasHistory = Boolean(focused && (focused.totalPlays > 0 || focused.totalListeningTimeMs > 0));
  const totalRows = tab === "songs" ? topTracks.length : topArtists.length;
  const visibleLimit = expanded ? totalRows : 8;

  return <section className="stats-page listening-review">
    <header className="review-heading">
      <div><button className="back-button" onClick={onBack}>{t("stats.backToHome")}</button><h1>{c.title}</h1><p>{c.subtitle}</p></div>
      <div className="review-period-controls">
        <div className="period-toggle" role="group" aria-label={c.range}>
          <button aria-pressed={period === "week"} className={period === "week" ? "active" : ""} onClick={() => changeRange("week", 0)}>{c.week}</button>
          <button aria-pressed={period === "month"} className={period === "month" ? "active" : ""} onClick={() => changeRange("month", 0)}>{c.month}</button>
        </div>
        <div className="review-date-nav"><button aria-label={c.previous} title={c.previous} onClick={() => changeRange(period, offset - 1)}><PlayerIcon name="chevronLeft" /></button><span>{rangeLabel}</span><button aria-label={c.next} title={c.next} disabled={offset >= 0} onClick={() => changeRange(period, offset + 1)}><PlayerIcon name="chevronRight" /></button></div>
        <div className="review-date-tools">{offset !== 0 && <button onClick={() => changeRange(period, 0)}>{c.current}</button>}<button onClick={() => { setClock(new Date()); setRevision(n => n + 1); }}>{c.refresh}</button></div>
      </div>
    </header>
    <button className="yr-entry" onClick={() => setAnnual(true)} aria-haspopup="dialog">
      <PlayerIcon name="music" />
      <strong>{reportYear} · {language === "en" ? "Your year in music" : "年度听歌报告"}
        {reportYear < clock.getFullYear() && <small>{language === "en"
          ? `The ${clock.getFullYear()} report opens Dec ${REPORT_OPEN_DAY}`
          : `${clock.getFullYear()} 年报告将于 12 月 ${REPORT_OPEN_DAY} 日开放`}</small>}
      </strong>
      <span>{language === "en" ? "View report" : "查看报告"}</span><PlayerIcon name="chevronRight" />
    </button>
    {annual && <AnnualReport artistAvatarUrls={artistAvatarUrls} library={library} annualPlayback={annualPlayback} currentTrackId={currentTrackId} playing={!!playing} language={language} onCreatePlaylist={onCreatePlaylist} reduceMotion={reduceMotion} onClose={() => setAnnual(false)} />}
    {error === requestKey ? <div className="empty-card large" role="alert"><strong>{c.error}</strong><button className="secondary-button" onClick={() => setRevision(n => n + 1)}>{c.retry}</button></div>
      : !stats ? <div className="empty-card large" role="status">{c.loading}</div>
      : !hasHistory ? <div className="review-empty empty-card large"><strong>{t("stats.empty")}</strong><span>{t("stats.emptyDesc")}</span></div>
      : <>
        <section className="review-hero">
          <div className="review-hero-copy"><span className="review-range-caption">{rangeLabel}</span><h2>{formatTime(stats.totalListeningTimeMs)}</h2><p>{c.time}{stats.estimatedListeningTimeMs > 0 && <span className="review-estimate-tag" title={c.estimated}>{c.estimatedTag}</span>} <span>· {activeDays} {c.dayUnit}{language === "en" ? " with music" : "有音乐相伴"}</span></p>
            {champion && <button className="review-companion" disabled={!localTracks.has(champion.path)} onClick={() => { const local = localTracks.get(champion.path); if (local) onPlayTrack(local, periodTracks.flatMap(item => { const source = localTracks.get(item.path); return source ? [source] : []; })); }} title={localTracks.has(champion.path) ? c.play : c.noSource}><span>{c.companion}</span><strong>{champion.title}</strong><small>{champion.artist} · {formatTime(champion.listeningTimeMs)}</small></button>}
          </div>
          <div className="review-cover-stack" aria-hidden="true">{periodTracks.slice(0, 3).reverse().map(item => <Artwork key={item.path} title={item.title} url={coverFor(item)} />)}</div>
        </section>
        <div className="review-summary">{[[c.plays, stats.totalPlays], [c.tracks, stats.uniqueTracks], [c.artists, stats.uniqueArtists], [c.days, `${activeDays} / ${days.filter(day => day.dayKey <= clock.getTime()).length}`]].map(([label, count]) => <div key={label}><strong>{count}</strong><span>{label}</span></div>)}</div>
        <section className="review-panel review-timeline">
          <div className="review-section-heading"><div><h2>{c.rhythm}</h2><p>{c.chartHint}</p></div><div className="period-toggle" role="group" aria-label={c.rankMetric}>{(["time", "plays"] as const).map(item => <button key={item} className={metric === item ? "active" : ""} aria-pressed={metric === item} onClick={() => setMetric(item)}>{item === "time" ? c.time : c.plays}</button>)}</div></div>
          <div className="review-chart" role="group" aria-label={c.rhythm}>
            {days.map((day, index) => {
              const upcoming = day.dayKey > clock.getTime();
              const selected = selectedDay === day.dayKey;
              const isToday = new Date(day.dayKey).toDateString() === clock.toDateString();
              const label = `${date(day.dayKey, true)} · ${day.plays} ${c.times} · ${formatTime(day.listeningTimeMs)}${isToday ? ` · ${c.today}` : ""}`;
              return <button key={day.dayKey} className={`review-day${selected ? " selected" : ""}${isToday ? " today" : ""}`} disabled={upcoming} aria-label={upcoming ? `${date(day.dayKey)} · ${c.future}` : label} title={label} aria-pressed={selected} onClick={() => selectDay(day.dayKey)} onKeyDown={event => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault(); const target = event.key === "ArrowLeft" ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling;
                  if (target instanceof HTMLButtonElement && !target.disabled) target.focus();
                }
              }}><span className="review-bar-track"><span className="review-bar" style={{ height: `${Math.max(value(day) > 0 ? 3 : 0, value(day) / maximum * 100)}%` }} /></span><span className="review-day-label">{period === "week" ? new Date(day.dayKey).toLocaleDateString(locale, { weekday: "short" }) : index === 0 || index % 5 === 0 || index === days.length - 1 || selected ? new Date(day.dayKey).getDate() : "·"}</span></button>;
            })}
          </div>
          <div className="review-chart-footer"><span>{peak && (peak.listeningTimeMs > 0 || peak.plays > 0) ? `${c.peak} · ${date(peak.dayKey)} · ${formatTime(peak.listeningTimeMs)}` : c.active}</span>{selectedDay !== null && <button className="review-clear-filter" onClick={() => selectDay(null)}>{c.all}<PlayerIcon name="close" /></button>}</div>
        </section>
        <section className="review-panel review-rankings">
          <div className="review-section-heading"><div><h2>{artist || (tab === "songs" ? c.songs : c.artistTab)}</h2>{focused && <p>{showDate} · {scopePlays} {c.times} · {formatTime(scopeTime)}</p>}</div><button className="review-replay" disabled={!replayTracks.length || !focused} onClick={() => replayTracks[0] && onPlayTrack(replayTracks[0], replayTracks)}><PlayerIcon name="play" />{c.replay}</button></div>
          <div className="review-rank-tabs"><div role="group" aria-label={t("stats.title")}>{(["songs", "artists"] as const).map(item => <button key={item} aria-pressed={tab === item} className={tab === item ? "active" : ""} onClick={() => { setTab(item); setArtist(null); setExpanded(false); }}>{item === "songs" ? c.songs : c.artistTab}</button>)}</div>{artist && <button className="review-clear-filter" onClick={() => { setArtist(null); setExpanded(false); }}>{c.clearArtist}<PlayerIcon name="close" /></button>}<span>{metric === "time" ? c.time : c.plays}</span></div>
          {dayError === selectedDay && selectedDay !== null ? <div className="empty-card" role="alert"><strong>{c.error}</strong><button className="secondary-button" onClick={() => setRevision(n => n + 1)}>{c.retry}</button></div>
            : !focused ? <div className="empty-card" role="status">{c.loading}</div>
            : !focusHasHistory ? <div className="empty-card"><strong>{c.dayEmpty}</strong><span>{c.dayEmptyHint}</span></div>
            : <div className="review-rank-list">
              {tab === "songs" ? topTracks.slice(0, visibleLimit).map((item, index) => {
                const local = localTracks.get(item.path); const current = local?.id === currentTrackId && playing;
                return <button className={`review-track-row${current ? " current" : ""}`} key={item.path} disabled={!local} title={local ? `${c.play} ${item.title}` : c.noSource} onClick={() => play(item.path)}>
                  <span className="review-rank">{current ? <NowPlayingIcon /> : String(index + 1).padStart(2, "0")}</span><Artwork title={item.title} url={coverFor(item)} small /><span className="review-track-meta"><strong>{item.title}</strong><small>{item.artist}{!local ? ` · ${c.noSource}` : ""}</small></span><span className="review-row-data"><strong>{metric === "time" ? formatTime(item.listeningTimeMs) : `${item.plays} ${c.times}`}</strong><small>{metric === "time" ? `${item.plays} ${c.times}` : formatTime(item.listeningTimeMs)}</small></span><span className="review-row-play" aria-hidden="true"><PlayerIcon name="play" /></span>
                </button>;
              }) : topArtists.slice(0, visibleLimit).map((item, index) => {
                const track = rankedItems(focused.topTracks.filter(track => track.artist === item.artist), metric)[0];
                return <button className="review-artist-row" key={item.artist} onClick={() => { setArtist(item.artist); setTab("songs"); setExpanded(false); }}><span className="review-rank">{String(index + 1).padStart(2, "0")}</span><Artwork title={item.artist} url={track ? coverFor(track) : undefined} small /><span className="review-track-meta"><strong>{item.artist}</strong><span className="review-artist-meter"><span style={{ width: `${value(item) / maxArtistValue * 100}%` }} /></span></span><span className="review-row-data"><strong>{metric === "time" ? formatTime(item.listeningTimeMs) : `${item.plays} ${c.times}`}</strong><small>{focused.topTracks.filter(track => track.artist === item.artist).length} {c.songUnit}</small></span><span className="review-row-chevron" aria-hidden="true"><PlayerIcon name="chevronRight" /></span></button>;
              })}
            </div>}
          {totalRows > 8 && <button className="review-expand" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? c.showLess : `${c.showMore} (${totalRows})`}</button>}
        </section>
        <p className="review-data-note">{stats.estimatedListeningTimeMs > 0 ? c.estimated : c.exact}</p>
      </>}
  </section>;
}
