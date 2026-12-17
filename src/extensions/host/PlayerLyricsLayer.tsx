import type { lyricAppearance } from "../manager/playbackSelection";
import type { lyricWindow } from "../../lib/playerLyrics";

const fonts = {
  system: "system-ui, sans-serif",
  sans: "Arial, sans-serif",
  serif: "Georgia, serif",
  mono: "ui-monospace, monospace",
};

export function PlayerLyricsLayer({ definition, lines, reducedMotion }: {
  definition: ReturnType<typeof lyricAppearance>;
  lines: NonNullable<ReturnType<typeof lyricWindow>>;
  reducedMotion: boolean;
}) {
  const { bottom, font, size, weight, lineHeight, color, contextColor, transition } = definition;
  const animate = !reducedMotion && transition !== "none";
  return (
    <div className={`plugin-lyrics-region ${bottom ? "is-bottom" : "is-centered"}`}
      data-plugin-lyrics aria-live="polite">
      <div data-template={bottom ? "bottom-v1" : "centered-v1"} style={{
        position: "absolute", inset: 0, display: "flex", flexDirection: "column",
        justifyContent: bottom ? "flex-end" : "center", alignItems: "center",
        textAlign: "center", padding: "5%", boxSizing: "border-box",
        fontFamily: fonts[font], fontSize: `clamp(16px, 4vw, ${size}px)`,
        fontWeight: weight, lineHeight,
      }}>
        {lines.map(({ index, text, offset }) => (
          <div key={index} data-current={offset === 0} style={{
            maxWidth: "100%", overflowWrap: "anywhere", whiteSpace: "pre-wrap",
            color: offset === 0 ? color : contextColor, opacity: offset === 0 ? 1 : 0.7,
            transition: animate ? "color 180ms, opacity 180ms, transform 180ms" : undefined,
            transform: animate && transition === "slide" ? `translateY(${Math.sign(offset) * 4}px)` : undefined,
          }}>{text}</div>
        ))}
      </div>
    </div>
  );
}
