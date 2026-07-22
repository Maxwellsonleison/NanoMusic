import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "./i18n";
import { desktopMediaUrl, getDesktopPlaybackStats } from "./lib/desktopLibrary";
import type { LocalTrack } from "./BrowseViews";

type Period = "week" | "month";

type Props = {
  library: LocalTrack[];
  language: string;
  onPlayTrack: (track: LocalTrack, sourceTracks?: LocalTrack[]) => void;
  onBack: () => void;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const hueFor = (text: string) => Array.from(text).reduce((value, char) => (value * 31 + char.codePointAt(0)!) % 360, 17);

function SimpleCover({ title, coverUrl, small = false }: { title: string; coverUrl?: string; small?: boolean }) {
  const hue = hueFor(title);
  return (
    <div
      className={`${small ? "cover small" : "cover"}${coverUrl ? " has-art" : ""}`}
      style={{ "--cover-hue": String(hue) } as React.CSSProperties}
      aria-hidden="true"
    >
      {coverUrl && <img src={coverUrl} alt="" loading="lazy" decoding="async" onError={(event) => { event.currentTarget.style.display = "none"; event.currentTarget.parentElement?.classList.remove("has-art"); }} />}
      <span>{title.slice(0, 1).toUpperCase()}</span>
    </div>
  );
}

function formatMinutes(totalMs: number) {
  return Math.round(totalMs / 60000);
}

export default function StatsView({ library, language, onPlayTrack, onBack }: Props) {
  const { t } = useTranslation(language);
  const [period, setPeriod] = useState<Period>("week");
  const [stats, setStats] = useState<Awaited<ReturnType<typeof getDesktopPlaybackStats>> | null>(null);

  const { startMs, endMs } = useMemo(() => {
    const now = Date.now();
    if (period === "week") {
      return { startMs: now - 7 * MS_PER_DAY, endMs: now };
    }
    const start = new Date();
    start.setDate(1);
    start.setHours(0, 0, 0, 0);
    return { startMs: start.getTime(), endMs: now };
  }, [period]);

  useEffect(() => {
    let cancelled = false;
    getDesktopPlaybackStats(startMs, endMs)
      .then((result) => { if (!cancelled) setStats(result); })
      .catch(() => { if (!cancelled) setStats(null); });
    return () => { cancelled = true; };
  }, [startMs, endMs]);

  const listeningTime = useMemo(() => {
    const minutes = formatMinutes(stats?.totalListeningTimeMs ?? 0);
    if (minutes >= 60) {
      return t("stats.hoursMinutes", { hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) });
    }
    return t("stats.minutes", { minutes: String(minutes) });
  }, [stats, t]);

  const maxDailyPlays = useMemo(() => Math.max(1, ...(stats?.dailyTrend ?? []).map((day) => day.plays)), [stats]);

  const playTopTrack = (path: string) => {
    const track = library.find((item) => item.nativePath === path);
    if (track) onPlayTrack(track, library);
  };

  return (
    <section className="stats-page">
      <header className="stats-hero">
        <SimpleCover title={t("stats.title")} />
        <div>
          <button className="back-button" onClick={onBack}>{t("stats.backToHome")}</button>
          <p className="section-kicker">{t("stats.title")}</p>
          <h1>{t("stats.title")}</h1>
          <div className="period-toggle" role="group" aria-label={t("stats.title")}>
            <button className={period === "week" ? "active" : ""} onClick={() => setPeriod("week")}>{t("stats.week")}</button>
            <button className={period === "month" ? "active" : ""} onClick={() => setPeriod("month")}>{t("stats.month")}</button>
          </div>
        </div>
      </header>

      {!stats || stats.totalPlays === 0 ? (
        <div className="empty-card large">
          <strong>{t("stats.empty")}</strong>
          <span>{t("stats.emptyDesc")}</span>
        </div>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi-card">
              <span>{t("stats.totalPlays")}</span>
              <strong>{stats.totalPlays}</strong>
            </div>
            <div className="kpi-card">
              <span>{t("stats.listeningTime")}</span>
              <strong>{listeningTime}</strong>
            </div>
            <div className="kpi-card">
              <span>{t("stats.uniqueTracks")}</span>
              <strong>{stats.uniqueTracks}</strong>
            </div>
            <div className="kpi-card">
              <span>{t("stats.uniqueArtists")}</span>
              <strong>{stats.uniqueArtists}</strong>
            </div>
          </div>

          <section className="browse-section">
            <div className="section-heading"><h2>{t("stats.chartLabel")}</h2></div>
            <div className="stats-chart">
              <svg className="stats-bar-chart" viewBox="0 0 100 40" preserveAspectRatio="none">
                {(stats.dailyTrend ?? []).map((day, index, array) => {
                  const count = array.length || 1;
                  const gap = 1.5;
                  const width = Math.max(0.5, (100 - gap * (count - 1)) / count);
                  const height = day.plays ? (day.plays / maxDailyPlays) * 34 : 0;
                  const x = index * (width + gap);
                  const y = 40 - height;
                  return (
                    <rect key={day.dayKey} x={x} y={y} width={width} height={height} rx="1">
                      <title>{t("stats.plays", { count: day.plays })}</title>
                    </rect>
                  );
                })}
              </svg>
              <div className="stats-chart-labels">
                {(stats.dailyTrend ?? []).map((day, index, array) => {
                  const show = array.length <= 8 || index % Math.ceil(array.length / 6) === 0 || index === array.length - 1;
                  return (
                    <span key={day.dayKey}>
                      {show ? new Date(day.dayKey).toLocaleDateString(language === "en" ? "en-US" : "zh-CN", { month: "short", day: "numeric" }) : ""}
                    </span>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="browse-section">
            <div className="section-heading"><h2>{t("stats.topTracks")}</h2></div>
            <div className="top-list">
              {stats.topTracks.map((track, index) => {
                const playable = library.some((item) => item.nativePath === track.path);
                return (
                  <button key={track.path} className="top-track-row" disabled={!playable} onClick={() => playTopTrack(track.path)}>
                    <span className="top-rank">{index + 1}</span>
                    <SimpleCover title={track.title} coverUrl={track.coverPath ? desktopMediaUrl(track.coverPath) : undefined} small />
                    <span className="top-meta">
                      <strong>{track.title}</strong>
                      <small>{track.artist}</small>
                    </span>
                    <span className="top-plays">{t("stats.plays", { count: track.plays })}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="browse-section">
            <div className="section-heading"><h2>{t("stats.topArtists")}</h2></div>
            <div className="top-list">
              {stats.topArtists.map((artist, index) => (
                <div key={artist.artist} className="top-artist-row">
                  <span className="top-rank">{index + 1}</span>
                  <span className="top-meta">
                    <strong>{artist.artist}</strong>
                  </span>
                  <span className="top-plays">{t("stats.plays", { count: artist.plays })}</span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </section>
  );
}
