import type { ReactNode } from "react";

export type PlayerIconName = "home" | "queue" | "more" | "fullscreen" | "play" | "previous" | "next" | "order" | "all" | "single" | "shuffle" | "effects" | "offset" | "volume" | "muted" | "minus" | "plus" | "toTop" | "toBottom" | "locate" | "search" | "close" | "check" | "edit" | "trash" | "library" | "download" | "stats" | "settings" | "pause" | "music" | "back" | "palette" | "plugin" | "heart" | "refresh" | "chevronDown" | "chevronLeft" | "chevronRight" | "sort";

const paths: Record<PlayerIconName, ReactNode> = {
  back: <path d="m15 5-7 7 7 7" />,
  palette: <><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.3 1.6 1.6 0 0 1 1.2-2.7H18a3 3 0 0 0 3-3c0-5-4-9-9-9Z" /><path d="M7.5 12h.01M9 7.8h.01M14 7h.01M17.5 10.5h.01" strokeWidth="2.5" /></>,
  plugin: <><rect x="3.5" y="3.5" width="17" height="17" rx="3" /><path d="M12 8v8m-4-4h8" /></>,
  home: <><path d="m3 10 9-7 9 7M5 9v11h14V9" /><path d="M9 20v-7h6v7" /></>,
  library: <path d="M3 5h17M3 10h10M3 15h8m7 2V9l4 1m-4 7c0 1.1-1 2-2.5 2S13 18.4 13 17.4s1-1.9 2.5-1.9c1.4 0 2.5.6 2.5 1.5Z" />,
  download: <path d="M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5" />,
  stats: <path d="M4 20h16M6 16v-4m6 4V5m6 11V9" />,
  settings: <><path d="M4 6h7m4 0h5M4 12h2m4 0h10M4 18h10m4 0h2" /><circle cx="13" cy="6" r="2" /><circle cx="8" cy="12" r="2" /><circle cx="16" cy="18" r="2" /></>,
  pause: <path d="M9 5v14m6-14v14" strokeWidth="2.5" />,
  music: <path d="M10 17V6l10-2v11m-10 2c0 1.1-1.3 2-3 2s-3-.6-3-1.7 1.3-2 3-2 3 .6 3 1.7Zm10-2c0 1.1-1.3 2-3 2s-3-.6-3-1.7 1.3-2 3-2 3 .6 3 1.7Z" />,
  queue: <><path d="M4 5h16M4 10h16M4 15h7M4 20h7" /><path d="m16 14 5 3-5 3Z" /></>,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  fullscreen: <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />,
  play: <path d="m8 5 11 7-11 7Z" />,
  previous: <><path d="M5 5v14m14-14L8 12l11 7Z" /></>,
  next: <><path d="M19 5v14M5 5l11 7-11 7Z" /></>,
  order: <><path d="M4 6h16M4 12h16M4 18h16m-3-3 3 3-3 3" /></>,
  all: <><path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3" /></>,
  single: <><path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3M11 10l1-1v6" /></>,
  shuffle: <path d="M3 6h3c5 0 7 12 12 12h3M3 18h3c5 0 7-12 12-12h3m-3-3 3 3-3 3m0 6 3 3-3 3" />,
  effects: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5ZM20 2v4m-2-2h4" /></>,
  offset: <><path d="M3 5h12M3 9h8M3 13h5" /><circle cx="16" cy="16" r="6" /><path d="M16 12v4l2 1" /></>,
  volume: <><path d="M11 4 6 8H3v8h3l5 4ZM15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" /></>,
  muted: <><path d="M11 4 6 8H3v8h3l5 4ZM16 9l6 6m0-6-6 6" /></>,
  minus: <path d="M5 12h14" />,
  plus: <path d="M5 12h14M12 5v14" />,
  toTop: <path d="M5 4h14M12 20V8m-5 5 5-5 5 5" />,
  toBottom: <path d="M5 20h14M12 4v12m-5-5 5 5 5-5" />,
  locate: <><circle cx="12" cy="12" r="4" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  close: <path d="m6 6 12 12M6 18 18 6" />,
  edit: <path d="m14 5 5 5M4 20l5-1L20 8a2 2 0 0 0-4-4L5 15Z" />,
  trash: <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />,
  check: <path d="m5 12 4 4L19 6" />,
  heart: <path d="M12 20S3 14.5 3 8.5a4.5 4.5 0 0 1 9-1 4.5 4.5 0 0 1 9 1C21 14.5 12 20 12 20Z" />,
  refresh: <><path d="M20 12a8 8 0 1 1-2.3-5.6L20 8.5" /><path d="M20 4v4.5h-4.5" /></>,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  chevronLeft: <path d="m15 6-6 6 6 6" />,
  chevronRight: <path d="m9 6 6 6-6 6" />,
  sort: <><path d="M4 7h12M4 12h9M4 17h6" /><path d="m17 10 3-3 3 3m-3-3v10" /></>,
};

export default function PlayerIcon({ name }: { name: PlayerIconName }) {
  return <svg className="player-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
