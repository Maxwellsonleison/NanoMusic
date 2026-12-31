import { invoke } from "@tauri-apps/api/core";
import { getListeningYear } from "./desktopLibrary.ts";
import { summarizeYear, yearRange, type ListeningYear } from "./listeningYear.ts";

// Store local calendar fields as well as timestamps. A later timezone change
// must not move a calendar tile, the first listen, or the late-night clock.
function calendar(ms: number) {
  const d = new Date(ms);
  return [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds()];
}

export function packYear(report: ListeningYear) {
  const indexes = new Map(report.songs.map((song, i) => [song, i]));
  return JSON.parse(JSON.stringify(report, (key, value) => {
    if (key === "song") return indexes.get(value);
    if (typeof value === "number" && ["stamp", "first", "last"].includes(key)) {
      return { timestamp: value, local: calendar(value) };
    }
    return value;
  }));
}

export function unpackYear(snapshot: unknown): ListeningYear {
  const report: ListeningYear = JSON.parse(JSON.stringify(snapshot), (key, value) => {
    if (value?.local && typeof value.timestamp === "number") {
      const [y,m,d,h,min,s,ms] = value.local;
      return new Date(y,m,d,h,min,s,ms).getTime();
    }
    return key === "seasons" ? value.map((item: unknown) => item ?? undefined) : value;
  });
  // The player and list use object identity to highlight the same song.
  const resolve = (item?: { song: ListeningYear["songs"][number] }) => {
    if (!item) return;
    const song = report.songs[Number(item.song)];
    if (!song) throw new Error("Invalid archived song");
    item.song = song;
  };
  // Early v1 snapshots only stored the winning day.
  report.loops ??= report.loop ? [report.loop] : [];
  report.loops.forEach(resolve);
  report.loop = report.loops.at(0);
  resolve(report.night);
  report.artists.forEach(resolve);
  report.albums.forEach(resolve);
  report.seasons.forEach(resolve);
  report.months = report.months.map(({ plays, ms, winner }) => {
    resolve(winner);
    return { plays, ms, winner };
  });
  return report;
}

const archive = <T>(request: Record<string, unknown>) => invoke<T>("annual_archive", { request });

// Keep the frozen winner, metadata and artwork. Only fill missing places
// when the local history still matches the archived dates and totals.
async function completeLegacyLoops(report: ListeningYear, year: number) {
  const winner = report.loop;
  if (!winner) return;
  const live = summarizeYear(await getListeningYear(yearRange(year)));
  if (live.loop?.song.historyId !== winner.song.historyId || live.loop?.stamp !== winner.stamp ||
      live.loop.plays !== winner.plays || live.loop.ms !== winner.ms) return;
  const archived = new Map(report.songs.map(song => [song.historyId, song]));
  for (const day of live.loops.slice(1)) {
    const song = archived.get(day.song.historyId);
    if (song && song.historyId != null && song.plays === day.song.plays &&
        song.ms === day.song.ms && song.first === day.song.first) {
      report.loops.push({ ...day, song });
    }
  }
}

// The live report opens in December. Only completed years are archived.
export const REPORT_OPEN_DAY = 15;

export function latestReportYear(now: Date) {
  const year = now.getFullYear();
  return now.getMonth() === 11 && now.getDate() >= REPORT_OPEN_DAY ? year : year - 1;
}

export async function loadYear(year: number, now = new Date()) {
  if (year > latestReportYear(now)) throw new RangeError("Annual report is not available yet");
  if (year < now.getFullYear()) {
    try {
      const saved = await archive<{ loops?: unknown } | null>({ action: "read", year });
      if (saved) {
        const report = unpackYear(saved);
        if (!saved.loops) {
          try { await completeLegacyLoops(report, year); }
          catch (error) { console.warn("Using archived repeat day", error); }
        }
        return report;
      }
    } catch (error) { console.warn("Annual snapshot unavailable", error); }
  }
  return summarizeYear(await getListeningYear(yearRange(year, now.getTime())));
}

export function missingYears(first: number | null, saved: number[], now: number) {
  const years: number[] = [];
  if (first !== null) {
    for (let y = new Date(now).getFullYear() - 1; y >= Math.max(1971, new Date(first).getFullYear()); y--) {
      if (!saved.includes(y)) years.push(y);
    }
  }
  return years;
}

async function archiveCompletedYears(now: number) {
  const { first, saved } = await archive<{ first: number | null; saved: number[] }>({ action: "pending" });
  for (const year of missingYears(first, saved, now)) {
    const range = yearRange(year, now);
    const rows = await getListeningYear(range);
    if (!rows.length) continue;
    const summary = packYear(summarizeYear(rows));
    await archive({ action: "save", year, start: range.startMs, end: range.endMs, summary });
  }
}

// Run at startup, on return from sleep and across midnight. Android must
// finish importing its durable service journal before the year is sealed.
export function scheduleAnnualArchives(nativeJournal: boolean, flush: () => Promise<void>) {
  let stopped = false, busy = false, checked = 0;
  const check = async () => {
    const now = Date.now(), year = new Date(now).getFullYear();
    if (stopped || busy || checked === year || document.hidden || now - new Date(year, 0, 1).getTime() < 15000) return;
    busy = true;
    try {
      await flush();
      if (!stopped) { await archiveCompletedYears(now); checked = year; }
    } catch (error) { console.warn("Will retry annual archive", error); }
    finally { busy = false; }
  };
  const event = nativeJournal ? "nanomusic:listening-synced" : "visibilitychange";
  document.addEventListener(event, check);
  const timer = nativeJournal ? undefined : window.setInterval(check, 60000);
  if (!nativeJournal) void check();
  return () => {
    stopped = true;
    window.clearInterval(timer);
    document.removeEventListener(event, check);
  };
}
