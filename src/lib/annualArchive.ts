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
  resolve(report.loop);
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

export async function loadYear(year: number) {
  if (year < new Date().getFullYear()) {
    try {
      const saved = await archive<unknown>({ action: "read", year });
      if (saved) return unpackYear(saved);
    } catch (error) { console.warn("Annual snapshot unavailable", error); }
  }
  return summarizeYear(await getListeningYear(yearRange(year)));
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
