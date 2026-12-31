import type { CSSProperties, ReactNode } from "react";
import type { ListeningYear, Song } from "./lib/listeningYear";

export type Artwork = (song: Song) => ReactNode;
export const order = (i: number) => ({ "--i": i } as CSSProperties);

// Keep the formatted value in the accessibility tree. The reels only decorate
// its digits, so separators, line width and the final value never jump.
export function Reels({ value }: { value: string }) {
  return <span className="yr-reels">
    <span className="yr-value">{value}</span>
    <span className="yr-digits" aria-hidden="true">{Array.from(value, (char, i) => /\d/.test(char)
      ? <span key={i}><span style={order(i)}>{Array.from({ length: 11 }, (_, n) => <b key={n}>{(n + Number(char)) % 10}</b>)}</span></span>
      : char)}</span>
  </span>;
}

export function Overture({ songs, art }: { songs: Song[]; art: Artwork }) {
  return <div className="yr-overture" aria-hidden="true">
    {[0, 1].map(side => <div className="yr-curtain" key={side}>
      {[0, 1, 2, 3].map(row => <div key={row}>
        {Array.from({ length: 8 }, (_, n) => <div key={n}>{art(songs[(side * 32 + row * 8 + n) % songs.length])}</div>)}
      </div>)}
    </div>)}
  </div>;
}

function Disc({ song, art }: { song: Song; art: Artwork }) {
  return <div className="yr-disc">{art(song)}</div>;
}

export function DiscTrain({ songs, art, vertical = false }: { songs: Song[]; art: Artwork; vertical?: boolean }) {
  // Offset the loops so the top track arrives at the focal point first.
  const count = vertical ? 10 : 12;
  const focus = vertical ? 5 : 4;
  const tracks = songs.slice(0, count);
  if (!tracks.length) return null;
  return <div className={vertical ? "yr-vinyl-column" : "yr-orbit"} aria-hidden="true">
    <div className="yr-records">
      {Array.from({ length: count }, (_, i) => <div key={i} style={order((focus - i + count) % count)}>
        <Disc song={tracks[i % tracks.length]} art={art} />
      </div>)}
    </div>
    {!vertical && <div className="yr-lead"><b>NanoMusic</b></div>}
  </div>;
}

export function Turntable({ song, art }: { song: Song; art: Artwork }) {
  return <div className="yr-turntable" aria-hidden="true">
    <div className="yr-platter">
      <i /><i /><i />
      <div className="yr-flip"><Disc song={song} art={art} /><div className="yr-silver" /></div>
    </div>
    <div className="yr-sparks">{Array.from({ length: 12 }, (_, i) => <i key={i} style={order(i)} />)}</div>
  </div>;
}

// Each shot has its own local date labels on one continuous sheet of paper.
// The spacing is camera travel, not a date delta (two songs can share a day).
const stops = [
  { view: "leaf", x: 0, y: 0 },
  { view: "stack", x: -5, y: 0 },
  { view: "window", x: -5, y: -4 },
];
const position = ({ x, y }: typeof stops[number]) => ({ "--x": x, "--y": y } as CSSProperties);

function CalendarDates({ stamp }: { stamp: number }) {
  const date = new Date(stamp);
  return <div className="yr-dates">
    {Array.from({ length: 35 }, (_, i) => {
      const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + i - 17);
      return <span key={i}>{d.getDate()}</span>;
    })}
  </div>;
}

export function CalendarPopUp({ loops, art, target, displayed, onLand }: {
  loops: ListeningYear["loops"]; art: Artwork; target: number; displayed: number; onLand: () => void;
}) {
  return <div className="yr-diorama" data-view={stops[target].view} data-moving={displayed !== target} aria-hidden="true">
    <div className="yr-floor">
      <div className="yr-map" style={position(stops[target])}>
        {loops.map(({ song, stamp }, i) => <div className="yr-location" key={i} style={position(stops[i])} data-target={target === i}>
          <CalendarDates stamp={stamp} />
          {displayed === i && <div className="yr-today">
            {i === 2 ? <div className="yr-shutters">{art(song)}<i /><i /></div> : <>
              <div className="yr-echo">{art(song)}</div>
              <div className="yr-leaf">{art(song)}<div>{new Date(stamp).getDate()}</div></div>
              {i === 1 && Array.from({ length: 5 }, (_, n) =>
                <div className="yr-paper" key={n} style={order(n)}>{n === 4 && <b>{song.title}</b>}</div>)}
            </>}
          </div>}
        </div>)}
      </div>
    </div>
    {displayed !== target && <div className="yr-calendar-light" key={target} onAnimationEnd={onLand} />}
  </div>;
}

export function NightWindow({ song, art }: { song: Song; art: Artwork }) {
  return <div className="yr-window" aria-hidden="true">
    <div className="yr-sky">
      <div className="yr-stars" /><div className="yr-moon" /><div className="yr-beam" />
      <div className="yr-haze" />
    </div>
    <div className="yr-cross" />
    <div className="yr-lit">{art(song)}</div>
  </div>;
}

export function ArtistIntro({ year, songs, art, prompt, onFinish }: {
  year: number; songs: Song[]; art: Artwork; prompt: string; onFinish: () => void;
}) {
  return <div className="yr-curtain-call" aria-hidden="true" onAnimationEnd={event => {
    if (event.target === event.currentTarget) onFinish();
  }}>
    <div className="yr-invitation">
      <b>NanoMusic · {year}</b>
      <svg viewBox="0 0 160 150" fill="none">
        <defs>
          <linearGradient id="yr-brass" x2=".4" y2="1">
            <stop stopColor="#fff9be"/><stop offset=".22" stopColor="#b37137"/><stop offset=".46" stopColor="#fff4b9"/>
            <stop offset=".65" stopColor="#94512e"/><stop offset=".87" stopColor="#ffe4a3"/><stop offset="1" stopColor="#ae6a3c"/>
          </linearGradient>
        </defs>
        <path stroke="url(#yr-brass)" strokeWidth="8" d="M80 136C68 108 14 96 14 54C14 15 59 4 80 35C101 4 146 15 146 54C146 96 92 108 80 136Z"/>
        <path fill="url(#yr-brass)" d="M80 31Q83 63 137 66Q83 68 80 130Q77 68 23 66Q77 63 80 31"/>
      </svg>
      <strong>{prompt}</strong>
    </div>
    <div className="yr-marquee">
      <div className="yr-stage-lights"><i/><i/><i/><i/></div>
      <div className="yr-casting-frame"><div className="yr-casting">
        {songs.slice(1).reverse().map((song, i) =>
          <div className="yr-candidate" key={i} style={order(i)}>{art(song)}</div>)}
        {songs.length > 2 && <div className="yr-runner">{art(songs[2])}</div>}
        <div className="yr-winner">{art(songs[0])}</div>
      </div></div>
    </div>
  </div>;
}

function Laurel() {
  return <svg aria-hidden="true" viewBox="0 0 36 84" fill="currentColor">
    <path d="M32 80Q-9 41 32 4Q-5 41 32 80"/>
    {[0, 1, 2, 3, 4].map(i => <path key={i} transform={`translate(${12 + (i-2)**2 * 2.4} ${17 + i * 12}) rotate(${(i-2)*-16})`}
      d="M0 0Q-11 -3 -9 -14Q-1 -10 0 0M0 4Q2 -6 10 -8Q9 1 0 4"/>)}
  </svg>;
}

export function ArtistAward({ year, artist, portrait, duration, plays, tracks, t }: {
  year: number; artist: ListeningYear["artists"][number]; portrait: ReactNode;
  duration: string; plays: string; tracks: string; t: (zh: string, en: string) => string;
}) {
  return <>
    <div className="yr-portrait" aria-hidden="true">
      {portrait}
      <i/><i/><i/>
    </div>
    <div className="yr-award">
      <div className="yr-laurels"><Laurel/><h2 title={artist.name} data-long={Array.from(artist.name).length > 8}>{artist.name}</h2><Laurel/></div>
      <p>{t("这一年，陪伴你", "Together for")} <strong><Reels value={duration}/></strong></p>
      <div className="yr-award-stats">
        <div><small>{t("全年播放", "Plays")}</small><strong><Reels value={plays}/></strong></div>
        <div><small>{t("听过的歌曲", "Songs heard")}</small><strong><Reels value={tracks}/></strong></div>
        <div className="yr-gem" aria-hidden="true"><b>✦</b>{year}<span>{t("年度歌手", "TOP ARTIST")}</span></div>
      </div>
    </div>
  </>;
}

export function RankingArt({ songs, art, artist }: { songs: Song[]; art: Artwork; artist: boolean }) {
  if (!artist) return <div className="yr-sleeves" aria-hidden="true">
    {songs.map((song, i) => <div key={song.path} style={order(i)}>{art(song)}</div>)}
  </div>;
  return <div className="yr-chain" aria-hidden="true">
    <svg viewBox="0 0 320 80" fill="none"><path d="M0 4Q160 132 320 4" /></svg>
    {songs.map((song, i) => <div className="yr-pendant" key={song.path} style={order(i)}>
      <div><div className="yr-gold">{art(song)}<b><span>TOP </span>{i + 1}</b></div></div>
    </div>)}
  </div>;
}

export function FilmTunnel({ songs, art }: { songs: Song[]; art: Artwork }) {
  return <div className="yr-tunnel" aria-hidden="true">
    {[0, 1, 2].map(ring => <div key={ring}>
      {Array.from({ length: 16 }, (_, i) => <div key={i} style={order(i)}>{art(songs[(i + ring * 5) % songs.length])}</div>)}
    </div>)}
  </div>;
}

export function Finale({ year }: { year: number }) {
  return <div className="yr-finale" aria-hidden="true">
    {Array.from({ length: 9 }, (_, i) => <div key={i} style={order(i)}>
      <b>NanoMusic<br />{year}</b>
      <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" strokeWidth="2.2">
        <circle cx="24" cy="24" r="19" /><circle cx="24" cy="24" r="5" />
        <path d="M11 24a13 13 0 0 1 13-13m13 13a13 13 0 0 1-13 13" />
      </svg>
    </div>)}
  </div>;
}
