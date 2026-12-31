import type { CSSProperties, ReactNode } from "react";
import type { Song } from "./lib/listeningYear";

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

export function CalendarPopUp({ stamp, song, art }: { stamp: number; song: Song; art: Artwork }) {
  const date = new Date(stamp);
  return <div className="yr-diorama" aria-hidden="true">
    <div className="yr-floor">
      {Array.from({ length: 35 }, (_, i) => {
        const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + i - 17);
        return <div key={i} className={i === 17 ? "yr-today" : ""}>
          <span>{d.getDate()}</span>
          {i === 17 && <><div className="yr-echo">{art(song)}</div>
            <div className="yr-leaf">{art(song)}<div>{date.getDate()}</div></div></>}
        </div>;
      })}
    </div>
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

export function RankingArt({ songs, art, artist }: { songs: Song[]; art: Artwork; artist: boolean }) {
  if (!artist) return <div className="yr-sleeves" aria-hidden="true">
    {songs.map((song, i) => <div key={song.path} style={order(i)}>{art(song)}</div>)}
  </div>;
  return <div className="yr-chain" aria-hidden="true">
    <svg viewBox="0 0 320 80" fill="none"><path d="M0 4Q160 132 320 4" /></svg>
    {songs.map((song, i) => <div className="yr-pendant" key={song.path} style={order(i)}>
      <div><div className="yr-gold">{art(song)}<b>{i + 1}</b></div></div>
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
