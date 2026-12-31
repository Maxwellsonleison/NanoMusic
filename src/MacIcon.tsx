import type { CSSProperties, ReactNode } from "react";

export type MacIconName = "home" | "music" | "download" | "chart" | "settings" | "search" | "plus" | "heart" | "clock" | "shuffle" | "folder" | "play" | "arrow" | "album" | "palette" | "plugin" | "more" | "close";

const paths: Record<MacIconName, ReactNode> = {
  palette: <><path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.3 1.6 1.6 0 0 1 1.2-2.7H18a3 3 0 0 0 3-3c0-5-4-9-9-9Z" /><path d="M7.5 12h.01M9 7.8h.01M14 7h.01M17.5 10.5h.01" strokeWidth="2.5" /></>,
  plugin: <><rect x="3.5" y="3.5" width="17" height="17" rx="3" /><path d="M12 8v8m-4-4h8" /></>,
  home: <><path d="m3 10 9-7 9 7M5 9v11h14V9" /><path d="M9 20v-7h6v7" /></>,
  music: <><path d="M10 17V5l10-2v12M10 9l10-2" /><ellipse cx="7" cy="18" rx="3" ry="2.5" /><ellipse cx="17" cy="16" rx="3" ry="2.5" /></>,
  download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" /></>,
  chart: <><path d="M4 3v17h17M8 15v-4m5 4V6m5 9V9" /></>,
  settings: <><path d="m9 3-1 3-3 1-2 4 2 2v4l3 1 1 3h6l1-3 3-1v-4l2-2-2-4-3-1-1-3Z" /><circle cx="12" cy="12" r="3" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  heart: <path d="M12 20S3 14.5 3 8.5a4.5 4.5 0 0 1 9-1 4.5 4.5 0 0 1 9 1C21 14.5 12 20 12 20Z" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  shuffle: <><path d="M3 6h3c5 0 7 12 12 12h3M3 18h3c5 0 7-12 12-12h3m-3-3 3 3-3 3m0 6 3 3-3 3" /></>,
  folder: <path d="M3 6h7l2 2h9v12H3Zm0 0V4h7l2 2" />,
  play: <path d="m8 4 12 8-12 8Z" />,
  arrow: <path d="M4 12h16m-6-6 6 6-6 6" />,
  album: <><rect x="3" y="3" width="18" height="18" rx="4" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
  more: <><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1.2" fill="currentColor" stroke="none" /></>,
  close: <path d="m6 6 12 12M6 18 18 6" />,
};

export default function MacIcon({ name, style }: { name: MacIconName; style?: CSSProperties }) {
  return <svg className="mac-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}>{paths[name]}</svg>;
}
