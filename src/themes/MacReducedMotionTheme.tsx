export default function MacReducedMotionTheme({ text, title }: { text: string; title: string }) {
  return <div className="mac-reduced-motion-theme" aria-label="歌词静态播放页"><div className="mac-reduced-motion-art" aria-hidden="true" /><p aria-live="polite" aria-atomic="true">{text || title}</p></div>;
}
