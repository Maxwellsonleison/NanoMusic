import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { desktopMediaUrl } from "./lib/desktopLibrary";
import { annualTrack, chapterQueue } from "./lib/annualPlayback";
import { latestReportYear, loadYear } from "./lib/annualArchive";
import type { ListeningYear, Song } from "./lib/listeningYear";
import type { Props as BrowseProps } from "./BrowseViews";
import PlayerIcon from "./PlayerIcon";
import { ArtistIntro, ArtistAward, CalendarPopUp, DiscTrain, FilmTunnel, Finale, NightWindow, Overture, RankingArt, Reels, Turntable, order } from "./AnnualScenes";
import "./annualReport.css";
import "./annualMotion.css";
import "./annualArtist.css";

type Props = Pick<BrowseProps, "library" | "artistAvatarUrls" | "annualPlayback" | "currentTrackId" | "playing" | "onCreatePlaylist" | "reduceMotion"> & {
  language: string;
  onClose: () => void;
};
type Translate = (zh: string, en: string) => string;

function chapters(r: ListeningYear, t: Translate) {
  return [
    { id: "cover", name: t("年度听歌报告", "Year in music") },
    { id: "time", name: t("有音乐的日子", "Days with music") },
    { id: "months", name: t("听歌月历", "Month by month") },
    ...(r.loop ? [{ id: "loop", name: t("单曲循环日", "On repeat") }] : []),
    ...(r.artists.length ? [{ id: "artist", name: t("年度歌手", "Artist of the year") }] : []),
    ...(r.artists.length > 1 ? [{ id: "artists", name: t("年度歌手榜", "Top artists") }] : []),
    { id: "song", name: t("年度歌曲", "Song of the year") },
    { id: "playlist", name: t("年度歌单", "Your playlist") },
    ...(r.albums.length ? [{ id: "album", name: t("年度专辑", "Top albums") }] : []),
    ...(r.seasons.filter(Boolean).length > 1 ? [{ id: "seasons", name: t("四季留声", "Through the seasons") }] : []),
    ...(r.night ? [{ id: "night", name: t("深夜时刻", "After midnight") }] : []),
    { id: "summary", name: t("年度纪念卡", "Your year in music") },
  ];
}

function Cover({ song, url, portrait }: { song: Song; url?: string; portrait?: string }) {
  const [brokenPortrait, setBrokenPortrait] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const label = portrait !== undefined ? song.artist.trim() : song.title;
  const hue = Array.from(label).reduce((n, c) => (n * 31 + c.codePointAt(0)!) % 360, 17);
  return <div className="yr-art" style={{ "--hue": hue } as CSSProperties} aria-hidden="true">
    {portrait && brokenPortrait !== portrait ? <img src={portrait} alt="" draggable={false} onError={() => setBrokenPortrait(portrait)} />
      : url && failed !== url ? <img src={url} alt="" draggable={false} onError={() => setFailed(url)} /> : <span>{Array.from(label)[0]}</span>}
  </div>;
}

export default function AnnualReport({ library, artistAvatarUrls, annualPlayback, currentTrackId, playing, onCreatePlaylist, reduceMotion, language, onClose }: Props) {
  const t: Translate = (zh, en) => language === "en" ? en : zh;
  const locale = t("zh-CN", "en-US");
  const now = new Date();
  const latestYear = latestReportYear(now);
  const [year, setYear] = useState(latestYear);
  const [reload, setReload] = useState(0);
  const [report, setReport] = useState<ListeningYear>();
  const [error, setError] = useState(false);
  const [index, setIndex] = useState(0);
  const [outgoing, setOutgoing] = useState<number | null>(null);
  const [music, setMusic] = useState(true);
  const [choice, setChoice] = useState<Song>();
  const [loopIndex, setLoopIndex] = useState(0);
  const [landedLoop, setLandedLoop] = useState(0);
  const [intro, setIntro] = useState<"playing" | "done" | "skip">("skip");
  const [auto, setAuto] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const [systemStill, setSystemStill] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const still = reduceMotion || systemStill;
  const [expanded, setExpanded] = useState(false);
  const [save, setSave] = useState<Record<number, "saving" | "saved" | "failed">>({});
  const dialog = useRef<HTMLDialogElement>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const local = useMemo(() => new Map(library.map(track => [track.nativePath, track])), [library]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const motion = () => setSystemStill(media.matches);
    const visibility = () => setHidden(document.hidden);
    media.addEventListener("change", motion);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      media.removeEventListener("change", motion);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);
  useEffect(() => {
    if (still) { setAuto(false); setOutgoing(null); setIntro("skip"); }
  }, [still]);
  useEffect(() => {
    if (still) setLandedLoop(loopIndex);
  }, [still, loopIndex]);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    loadYear(year).then(result => {
      if (active) setReport(result);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [year, reload]);

  const pages = report?.songs.length ? chapters(report, t) : [];
  const page = pages[index];
  const revealing = page?.id === "artist" && intro === "playing" && !still;
  const loopCount = page?.id === "loop" ? report?.loops.length ?? 0 : 0;
  const displayedLoop = still ? loopIndex : landedLoop;
  const featured = loopCount ? report?.loops[displayedLoop]?.song : choice;
  const soundtrack = useMemo(() => report && page ? chapterQueue(report, page.id, local, featured) : [],
    [report, page?.id, local, featured]);
  const previousCue = useRef(soundtrack);
  const musicPlaying = music && playing;
  const current = musicPlaying && soundtrack.find(track => track.id === currentTrackId);
  const nowPlaying = !revealing && current && report?.songs.find(song => song.path === current.nativePath);
  // Library enrichment can replace a track object without changing the cue.
  const cueId = soundtrack[0]?.id;
  useEffect(() => {
    // Keep the preceding cue until the winning portrait lands.
    if (!revealing) previousCue.current = soundtrack;
    if (revealing && music) return;
    void annualPlayback.cue(music ? soundtrack : []);
  }, [annualPlayback, music, report, page?.id, cueId, choice, revealing]);
  const toggleMusic = () => {
    if (musicPlaying) {
      setMusic(false);
      return;
    }
    // During the reveal, resume the preceding chapter without giving away the winner.
    if (revealing || music) void annualPlayback.cue(revealing ? previousCue.current : soundtrack);
    setMusic(true);
  };
  useEffect(() => () => { void annualPlayback.close(); }, [annualPlayback]);
  const last = index === pages.length - 1;
  const go = (n: number, continuous = false) => {
    if (n < 0 || n >= pages.length || n === index) return;
    // Inerting a focused cover would otherwise send arrow keys to the body.
    if (dialog.current?.querySelector(".yr-entering")?.contains(document.activeElement)) {
      dialog.current.focus({ preventScroll: true });
    }
    setOutgoing(still ? null : index);
    setAuto(continuous && !still && n < pages.length - 1);
    if (pages[n].id === "loop") { setLoopIndex(0); setLandedLoop(0); }
    if (pages[n].id === "artist") setIntro(still || n < index ? "skip" : "playing");
    setChoice(undefined);
    setIndex(n);
    setExpanded(false);
  };
  const load = (next: number) => {
    setAuto(false);
    setOutgoing(null);
    setChoice(undefined);
    setIndex(0);
    setExpanded(false);
    setReport(undefined);
    setError(false);
    setYear(next);
    setReload(n => n + 1);
  };
  const number = (value: number) => value.toLocaleString(locale);
  const count = (n: number) => t(`${number(n)} 次`, `${number(n)} ${n === 1 ? "play" : "plays"}`);
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale, { month: "short", day: "numeric" });
  const duration = (ms: number) => {
    const m = Math.floor(ms / 60000);
    if (!m) return ms && ms < 1000 ? t("不足 1 秒", "<1s") : Math.floor(ms / 1000) + t(" 秒", "s");
    return (m >= 60 ? Math.floor(m / 60) + t(" 小时 ", "h ") : "") + m % 60 + t(" 分钟", "m");
  };
  const coverUrl = (song: Song) => {
    const cached = song.coverPath ? desktopMediaUrl(song.coverPath) : undefined;
    const live = local.get(song.path)?.coverUrl;
    return year < now.getFullYear() ? cached || live : live || cached;
  };
  const art = (song: Song) => <Cover song={song} url={coverUrl(song)} />;
  const portrait = (song: Song) => <Cover song={song} portrait={artistAvatarUrls?.[song.artist.trim()] ?? ""} url={coverUrl(song)} />;
  // Use real sleeves for the opening montage even if a top track has no artwork.
  const montage = useMemo(() => {
    const songs = report?.songs ?? [];
    const illustrated = songs.filter(s => local.get(s.path)?.coverUrl || s.coverPath);
    return illustrated.length >= 5 ? illustrated : songs;
  }, [local, report]);
  const queue = (songs: Song[]) => songs.flatMap(song => {
    const track = annualTrack(song, local);
    return track ? [track] : [];
  });
  const play = (song?: Song) => {
    if (!song) return;
    if (choice === song && music) void annualPlayback.cue(soundtrack);
    else { setChoice(song); setMusic(true); }
  };
  const listen = (song: Song) => {
    const available = annualTrack(song, local);
    const active = nowPlaying === song;
    return <button className="yr-action" disabled={!available} onClick={() => active ? setMusic(false) : play(song)}>
      <PlayerIcon name={active ? "pause" : "play"} />
      {!available ? t("歌曲暂不可用", "Song unavailable") : active ? t("暂停配乐", "Pause music") : t("播放这首歌", "Play song")}
    </button>;
  };

  function story(r: ListeningYear, page: ReturnType<typeof chapters>[number]) {
    const champion = r.songs[0];
    const artist = r.artists[0];
    const playlist = r.songs.slice(0, 50);
    const available = queue(playlist);
    const saveList = async () => {
      setSave(prev => ({ ...prev, [year]: "saving" }));
      try {
        await onCreatePlaylist(`${year} ${t("年度歌单", "Year in music")}`, t("按年度播放次数排序", "Ranked by annual play count"), undefined, available.map(track => track.id));
        setSave(prev => ({ ...prev, [year]: "saved" }));
      } catch {
        setSave(prev => ({ ...prev, [year]: "failed" }));
      }
    };
    const range = <p className="yr-note">{t("本机收听记录", "Local listening history")} · {date(r.first)} — {date(r.last!)}</p>;
    const title = (song: Song) => <><h2 title={song.title}>{song.title}</h2><p className="yr-sub">{song.artist}</p></>;
    const peak = r.peak;
    const metrics = <div className="yr-stats">
      {[[r.days, t("天有音乐", "Days")], [r.songs.length, t("首歌曲", "Songs")], [r.plays, t("次播放", "Plays")]].map(([n, label]) =>
        <div key={label}><strong><Reels value={number(Number(n))} /></strong><small>{label}</small></div>)}
    </div>;
    const estimate = r.estimated > 0 && <p className="yr-note">{t("其中旧版记录按整首时长估算", "Includes estimated time from older records")} · {duration(r.estimated)}</p>;
    switch (page.id) {
      case "cover":
        return <>
          <div className="yr-copy">
            <div className="yr-year"><Reels value={String(year)} /></div>
            <h2>{t("年度听歌报告", "Your year in music")}</h2>
            {range}
            <button className="yr-action" onClick={() => go(1, true)}>{t("翻开回忆", "Start the story")}<PlayerIcon name="chevronRight" /></button>
          </div>
          <div className="yr-wall" aria-hidden="true">{Array.from({ length: 13 }, (_, i) => <div key={i}>{art(montage[i % montage.length])}</div>)}</div>
        </>;
      case "time":
        return <>
          <div className="yr-copy">
            <p>{t("这一年，你听了", "You spent")}</p>
            <div className="yr-number"><Reels value={number(Math.floor(r.ms / (r.ms < 60000 ? 1000 : 60000)))} /> <small>{r.ms < 60000 ? t("秒", "sec") : t("分钟", "min")}</small></div>
            {metrics}
            <p>{date(peak.stamp)}{t("，是你听得最久的一天。", " was your longest listening day.")}<br />{duration(peak.ms)} · {t(`最长连续收听 ${r.streak} 天`, `Longest streak · ${r.streak}d`)}</p>
            {estimate}
          </div>
          <DiscTrain songs={r.songs} art={art} />
        </>;
      case "months": {
        const max = Math.max(...r.months.map(m => m.ms));
        return <>
          <div className="yr-copy"><h2>{t("每个月，谁陪你最久？", "Who stayed with you each month?")}</h2>
            <p>{t("色条代表每月总时长，名字是当月听得最久的歌手。", "Monthly listening time and your most played artist by duration.")}</p>
            {range}
          </div>
          <div className="yr-calendar">{r.months.map((m, i) => <div key={i} style={order(i)} className={m.ms || m.plays ? "" : "quiet"}>
            <small>{new Date(year, i, 1).toLocaleDateString(locale, { month: "short" })}</small>
            <div><i style={{ width: (max ? 100 * m.ms / max : 0) + "%" }} />{m.winner && <div className="yr-month-cover">{art(m.winner.song)}</div>}<span title={m.winner?.name}>{m.winner?.name || "—"}</span></div>
            <small>{m.ms || m.plays ? duration(m.ms) : "—"}</small>
          </div>)}</div>
        </>;
      }
      case "loop": {
        const { stamp, song, plays } = r.loops[displayedLoop];
        const moving = displayedLoop !== loopIndex;
        return <>
          <div className="yr-loop-caption" data-moving={moving} inert={moving}>
            <div className="yr-copy" key={displayedLoop}>
              <p>{date(stamp)}{t("，这首歌播放了", " · On repeat")}</p>
              <div className="yr-number"><Reels value={number(plays)} /> <small>{t("次", "plays")}</small></div>
              {title(song)}
              {listen(song)}
            </div>
          </div>
          <div className="yr-calendar-scene">
            <CalendarPopUp loops={r.loops} art={art} target={loopIndex} displayed={displayedLoop}
              onLand={() => { if (loopCount) setLandedLoop(loopIndex); }} />
            {r.loops.length > 1 && <div className="yr-loop-picks" role="group" aria-label={t("切换循环歌曲", "Choose a repeated song")}>
              {r.loops.map((item, i) => {
                const label = `${item.song.title} · ${item.song.artist} · ${date(item.stamp)} · ${count(item.plays)}`;
                return <button key={i} aria-label={label} title={label} aria-pressed={i === loopIndex}
                  onClick={() => { setAuto(false); setLoopIndex(i); }}>
                  {art(item.song)}
                </button>;
              })}
            </div>}
          </div>
        </>;
      }
      case "night":
      case "song": {
        const night = page.id === "night" ? r.night : undefined;
        const song = night?.song ?? champion;
        return <>
          <div className="yr-copy">
            {night && <><p>{date(night.stamp)} · {t("凌晨", "After midnight")}</p><div className="yr-number"><Reels value={new Date(night.stamp).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })} /></div></>}
            {title(song)}
            {night ? <p className="yr-note">{t("在零点到清晨五点的播放记录里，这首歌开始得最晚。", "Your latest start between midnight and 5 am.")}</p>
              : <><p><Reels value={count(song.plays)} /> · {duration(song.ms)}</p><p className="yr-note">{t("年内最早收听记录", "First heard this year")} · {date(song.first)}</p></>}
            {listen(song)}
          </div>
          {night ? <NightWindow song={song} art={art} /> : <Turntable song={song} art={art} />}
        </>;
      }
      case "artist":
        return <ArtistAward year={year} artist={artist} portrait={portrait(artist.song)}
          duration={duration(artist.ms)} plays={number(artist.plays)} tracks={number(artist.size)} t={t} />;
      case "artists":
      case "album": {
        const isArtist = page.id === "artists";
        const groups = isArtist ? r.artists : r.albums;
        const first = groups[0];
        return <>
          <div className="yr-copy">
            {isArtist ? <p>{t(`这一年，你听过 ${number(groups.length)} 位歌手`, `${number(groups.length)} artists in your year`)}</p>
              : <><p>{t("听得最久的专辑", "Your most played album by time")}</p>
                <h2 title={first.name}>{first.name}</h2>
                <p className="yr-sub">{first.song.artist}</p>
                <p>{duration(first.ms)} · {count(first.plays)}</p></>}
            <RankingArt artist={isArtist} songs={groups.slice(0, 5).map(g => g.song)} art={isArtist ? portrait : art} />
          </div>
          <div className="yr-ranks">{groups.slice(0, 5).map((g, i) => <div className="yr-row" key={i} style={order(i)}>
            <small>0{i + 1}</small>{art(g.song)}<div><strong title={g.name}>{g.name}</strong><small>{isArtist ? g.song.title : g.song.artist}</small></div><small>{duration(g.ms)}</small>
          </div>)}</div>
        </>;
      }
      case "playlist":
        return <>
          <div className="yr-copy"><h2>{year}<br />{page.name}</h2>
            <p>{t(`按播放次数排序，可用 ${available.length} / ${playlist.length} 首`, `By play count · ${available.length} of ${playlist.length} available`)}</p>
            <div className="yr-actions">
              <button className="yr-action" disabled={!available.length} onClick={() => play(playlist.find(song => annualTrack(song, local)))}><PlayerIcon name="play" />{t("播放全部", "Play all")}</button>
              <button className="yr-action alt" onClick={saveList} disabled={!available.length || save[year] === "saved" || save[year] === "saving"}>
                {save[year] === "saved" ? t("已保存", "Saved") : save[year] === "saving" ? t("保存中…", "Saving…") : save[year] === "failed" ? t("保存失败，重试", "Retry save") : t("保存为歌单", "Save playlist")}
              </button>
            </div>
          </div>
          <DiscTrain songs={playlist} art={art} vertical />
          <div className="yr-list">{playlist.slice(0, expanded ? 50 : 10).map((song, i) => <button className="yr-row" key={song.path} style={order(i)}
            aria-current={nowPlaying === song ? "true" : undefined}
            disabled={!annualTrack(song, local)} onClick={() => play(song)}>
            <small>{String(i + 1).padStart(2, "0")}</small>{art(song)}
            <div><strong title={song.title}>{song.title}</strong><small>{song.artist}</small></div><small>{count(song.plays)}</small>
          </button>)}
          {playlist.length > 10 && <button className="yr-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? t("收起", "Show less") : t(`查看全部 ${playlist.length} 首`, `Show all ${playlist.length}`)}
          </button>}</div>
        </>;
      case "seasons":
        return <div className="yr-stamps">{r.seasons.map((s, i) => s && <div key={i} style={order(i)}>
          <p>{[t("春日", "Spring"), t("盛夏", "Summer"), t("秋日", "Autumn"), t("冬日", "Winter")][i]} · {count(s.plays)}</p>
          {art(s.song)}<strong title={s.song.title}>{s.song.title}</strong><small>{s.song.artist}</small>
        </div>)}</div>;
      default:
        return <>
          <div className="yr-copy"><div className="yr-year">{year}</div><h2>{t("这一年，听见你", "Your year in music")}</h2>
            {range}<button className="yr-action" onClick={() => go(0)}><PlayerIcon name="refresh" />{t("再看一遍", "Watch again")}</button>
          </div>
          <div className="yr-card">
            {art(champion)}<p>{t("年度歌曲", "Song of the year")}</p><strong>{champion.title}</strong>
            {artist && <p>{t("年度歌手", "Artist of the year")} · {artist.name}</p>}
            {metrics}<b>{duration(r.ms)}</b>{estimate}
          </div>
        </>;
    }
  }

  function sheet(n: number, leaving: boolean) {
    const chapter = pages[n];
    return <div key={n} className={`yr-sheet yr-${chapter?.id ?? "empty"} ${leaving ? "yr-leaving" : "yr-entering"}`}
      inert={leaving} aria-hidden={leaving} data-instant={chapter?.id === "artist" && intro === "skip"}
      onAnimationEnd={e => {
        if (leaving && e.target === e.currentTarget && (e.animationName === "yr-depart" || e.animationName === "yr-dissolve")) setOutgoing(null);
      }}>
      <div className="yr-stage" aria-live={leaving ? "off" : "polite"}
        onPointerDown={e => { if (e.button === 0) setAuto(false); }}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") setAuto(false); }}
        onWheel={() => setAuto(false)}
        onTouchStart={e => { const p = e.touches[0]; touch.current = { x: p.clientX, y: p.clientY }; }}
        onTouchEnd={e => {
          if (!touch.current) return;
          const dx = e.changedTouches[0].clientX - touch.current.x;
          const dy = e.changedTouches[0].clientY - touch.current.y;
          touch.current = null;
          if (Math.abs(dx) > Math.max(55, Math.abs(dy) * 1.5)) {
            go(index + (dx < 0 ? 1 : -1));
          } else if (e.currentTarget.scrollHeight <= e.currentTarget.clientHeight + 1 &&
              !(e.target as Element).closest(".yr-list") && Math.abs(dy) > Math.max(65, Math.abs(dx) * 1.5)) {
            go(index + (dy < 0 ? 1 : -1));
          }
        }}>
        {chapter && report ? <div className="yr-frame">
          <h1><span>{String(n + 1).padStart(2, "0")}</span> {chapter.name}</h1>
          <div className="yr-scene">{story(report, chapter)}</div>
        </div> : <div className="yr-status" role="status">
          {error ? <>{t("无法读取听歌记录", "Could not load history")}<button className="yr-action" onClick={() => load(year)}>{t("重试", "Retry")}</button></>
            : !report ? t("正在整理听歌记录…", "Gathering your history…") : t(`${year} 年还没有本机收听记录，可切换年份查看。`, `No listening history for ${year}. Try another year.`)}
        </div>}
      </div>
      {!still && report && chapter?.id === "cover" && <Overture songs={montage} art={art} />}
      {report && chapter?.id === "artist" && intro === "playing" && !still &&
        <ArtistIntro year={year} songs={report.artists.slice(0, 6).map(a => a.song)} art={portrait}
          prompt={t("这一年，谁陪你最久？", "Who kept you company the longest?")}
          onFinish={() => { if (!leaving) setIntro("done"); }} />}
      {!still && report && chapter?.id === "seasons" && <FilmTunnel songs={montage} art={art} />}
      {!still && chapter?.id === "summary" && <Finale year={year} />}
    </div>;
  }

  const musicLabel = musicPlaying ? t("暂停报告配乐", "Pause report music") : t("播放报告配乐", "Play report music");
  return createPortal(<dialog className={`yr-dialog yr-${page?.id ?? "empty"}${still ? " yr-still" : ""}`} ref={dialog}
    data-back={outgoing !== null && outgoing > index} data-hidden={hidden} data-revealing={revealing}
    aria-label={t("年度听歌报告", "Year in music")} onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => {
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        go(index + (e.key === "ArrowRight" ? 1 : -1));
      }
    }}>
    <header className="yr-header">
      <span><PlayerIcon name="music" />NanoMusic</span>
      <div>
        <button aria-label={t("上一年", "Previous year")} disabled={year <= 1971} onClick={() => load(year - 1)}><PlayerIcon name="chevronLeft" /></button>
        {year}
        <button aria-label={t("下一年", "Next year")} disabled={year >= latestYear} onClick={() => load(year + 1)}><PlayerIcon name="chevronRight" /></button>
      </div>
      <div className="yr-tools">
        {revealing && <button className="yr-skip" onClick={() => setIntro("skip")}>{t("跳过", "Skip")}</button>}
        {soundtrack.length > 0 && <button className="yr-music" aria-label={musicLabel}
          title={nowPlaying ? `${musicLabel} · ${nowPlaying.title} — ${nowPlaying.artist}` : musicLabel} onClick={toggleMusic}>
          <PlayerIcon name={musicPlaying ? "pause" : "play"} />
        </button>}
        <button aria-label={t("关闭报告", "Close report")} onClick={onClose}><PlayerIcon name="close" /></button>
      </div>
    </header>
    <div className="yr-deck" key={year}>
      {outgoing !== null && sheet(outgoing, true)}
      {sheet(index, false)}
    </div>
    {page && <footer className="yr-footer">
      <button disabled={index === 0} onClick={() => go(index - 1)} aria-label={t("上一页", "Previous")}><PlayerIcon name="chevronLeft" /></button>
      {!still && !last && <button className="yr-auto" role="switch" aria-checked={auto} onClick={() => setAuto(!auto)}>
        <span aria-hidden="true" />{t("自动翻页", "Auto-advance")}
      </button>}
      <nav aria-label={t("报告目录", "Chapters")}>{pages.map((item, n) => <button key={item.id} title={item.name} aria-label={item.name}
        aria-current={index === n ? "step" : undefined} onClick={() => go(n)}>
        {index === n && !last && !still && <span key={loopIndex} className="yr-clock" data-running={auto}
          style={loopCount > 1 ? {
            animationDuration: "6s", "--from": loopIndex / loopCount, "--to": (loopIndex + 1) / loopCount,
          } as CSSProperties : { animationDuration: item.id === "playlist" || item.id === "artist" ? "12s" : item.id === "cover" ? "5s" : "8s" }}
          onAnimationEnd={() => {
            if (!auto) return;
            if (loopIndex + 1 < loopCount) setLoopIndex(loopIndex + 1);
            else go(index + 1, true);
          }} />}
      </button>)}</nav>
      <button onClick={() => last ? onClose() : go(index + 1)}>{last ? t("完成", "Done") : t("下一页", "Next")}<PlayerIcon name="chevronRight" /></button>
    </footer>}
  </dialog>, document.body);
}
