export type YearTrack = {
  historyId?: number;
  path: string;
  title: string;
  artist: string;
  album?: string | null;
  coverPath?: string | null;
  plays: [start: number, estimate: number][];
  segments: [start: number, end: number][];
};

type Count = { plays: number; ms: number };
export type Song = Omit<YearTrack, "plays" | "segments"> & Count & { first: number };
type Group = Count & { name: string; song: Song; size: number };
type Moment = { stamp: number; song: Song };
type Day = Count & { stamp: number };
const byTime = (a: Count, b: Count) => b.ms - a.ms || b.plays - a.plays;
const byPlays = (a: Count, b: Count) => b.plays - a.plays || b.ms - a.ms;
const bucket = (): Count => ({ plays: 0, ms: 0 });
const localDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const known = (s: string) => !!s && !/^(未知艺术家|未知专辑|unknown( artist| album)?)$/i.test(s);

export function yearRange(year: number, now = Date.now()) {
  return { startMs: new Date(year, 0, 1).getTime(), endMs: Math.min(now, new Date(year + 1, 0, 1).getTime()) };
}

function group(map: Map<string, Group>, key: string, name: string, song: Song, count: Count) {
  const item = map.get(key) ?? { ...bucket(), name, song, size: 0 };
  item.plays += count.plays;
  item.ms += count.ms;
  item.size++;
  if (byTime(song, item.song) < 0) item.song = song;
  map.set(key, item);
}

export function summarizeYear(rows: YearTrack[]) {
  const songs: Song[] = [];
  const artists = new Map<string, Group>();
  const albums = new Map<string, Group>();
  const months = Array.from({ length: 12 }, () => ({ ...bucket(), artists: new Map<string, Group>() }));
  const seasons: (Count & { song: Song } | undefined)[] = Array(4).fill(undefined);
  const days = new Map<number, Day>();
  let estimated = 0;
  const loops: (Day & { song: Song })[] = [];
  let night: Moment | undefined;
  let latestClock = -1;
  const total = bucket();

  // Input is clipped by the native query. A date may contain only a continuation
  // of yesterday's song, with zero starts and a positive listening duration.
  for (const { plays, segments, ...meta } of rows) {
    const song: Song = { ...meta, ...bucket(), first: Infinity };
    // Some multi-track imports use the compilation title as the artist tag.
    // Use an explicit "artist - title" credit only for unmistakable compilations.
    if (/\d+首.*《.+》/.test(song.artist)) {
      const credit = /^(.{1,48}?)\s+-\s+(.+)$/.exec(song.title);
      if (credit) {
        song.artist = credit[1].trim();
        song.title = credit[2].trim();
      }
    }
    const daily = new Map<number, Day>();
    function add(stamp: number, starts: number, ms: number) {
      const key = localDay(new Date(stamp));
      const day = daily.get(key) ?? { ...bucket(), stamp: key };
      day.ms += ms;
      day.plays += starts;
      daily.set(key, day);
      song.first = Math.min(song.first, stamp);
      song.ms += ms;
      song.plays += starts;
    }
    for (const [stamp, estimate] of plays) {
      add(stamp, 1, estimate);
      estimated += estimate;
      const d = new Date(stamp);
      const clock = (d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds();
      if (d.getHours() < 5 && clock > latestClock) {
        latestClock = clock;
        night = { stamp, song };
      }
    }
    for (const [start, end] of segments) {
      for (let cursor = start; cursor < end;) {
        const d = new Date(cursor);
        const next = Math.min(end, new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime());
        add(cursor, 0, next - cursor);
        cursor = next;
      }
    }
    if (!daily.size) continue;
    songs.push(song);
    total.plays += song.plays;
    total.ms += song.ms;
    const artist = song.artist.trim();
    const album = song.album?.trim();
    if (known(artist)) group(artists, artist, artist, song, song);
    if (album && known(album)) group(albums, JSON.stringify([artist, album]), album, song, song);

    const monthly = new Map<number, Count>();
    const seasonal = new Map<number, Count>();
    let bestDay: Day | undefined;
    for (const day of daily.values()) {
      const sum = days.get(day.stamp) ?? { ...bucket(), stamp: day.stamp };
      sum.ms += day.ms;
      sum.plays += day.plays;
      days.set(day.stamp, sum);
      if (day.plays > 1 && (!bestDay || byPlays(day, bestDay) < 0)) bestDay = day;
      const m = new Date(day.stamp).getMonth();
      const season = Math.floor(((m + 10) % 12) / 3); // Mar–May, Jun–Aug, Sep–Nov, Dec/Jan/Feb
      const monthCount = monthly.get(m) ?? bucket();
      const seasonCount = seasonal.get(season) ?? bucket();
      for (const count of [months[m], monthCount, seasonCount]) {
        count.ms += day.ms;
        count.plays += day.plays;
      }
      monthly.set(m, monthCount);
      seasonal.set(season, seasonCount);
    }
    if (bestDay) loops.push({ ...bestDay, song });
    if (known(artist)) {
      for (const [m, count] of monthly) group(months[m].artists, artist, artist, song, count);
    }
    for (const [index, count] of seasonal) {
      const best = seasons[index];
      if (!best || byPlays(count, best) < 0) seasons[index] = { ...count, song };
    }
  }

  const active = [...days.values()].sort((a, b) => a.stamp - b.stamp);
  let streak = 0, run = 0, expected = -1;
  for (const day of active) {
    run = day.stamp === expected ? run + 1 : 1;
    streak = Math.max(run, streak);
    const d = new Date(day.stamp);
    expected = d.setDate(d.getDate() + 1);
  }
  loops.sort(byPlays);
  return {
    ...total, estimated, days: active.length, first: active[0]?.stamp, last: active.at(-1)?.stamp,
    streak, peak: active.sort(byTime)[0], loop: loops.at(0), loops: loops.slice(0, 3), night, seasons,
    songs: songs.sort(byPlays),
    artists: [...artists.values()].sort(byTime),
    albums: [...albums.values()].sort(byTime),
    months: months.map(({ plays, ms, artists }) => ({ plays, ms, winner: [...artists.values()].sort(byTime).at(0) })),
  };
}

export type ListeningYear = ReturnType<typeof summarizeYear>;
