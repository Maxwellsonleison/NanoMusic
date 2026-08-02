type NowPlayingIconProps = { className?: string };

export default function NowPlayingIcon({ className }: NowPlayingIconProps) {
  return <svg className={["now-playing-icon", className].filter(Boolean).join(" ")} viewBox="0 0 16 16" aria-hidden="true">
    <rect x="4.25" y="3.5" width="2.5" height="9" rx="1" />
    <rect x="9.25" y="3.5" width="2.5" height="9" rx="1" />
  </svg>;
}
