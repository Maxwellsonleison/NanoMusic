import type { PlayerEffect } from "../lib/playerEffects";
import type { PlayerLyrics } from "../lib/playerLyrics";

export const effect: PlayerEffect = {
  glows: [{ id: "halo", color: "#A78BFA", opacity: 0.6, rect: [0.2, 0.1, 0.5, 0.5] }],
  particles: [{ id: "dust", color: "#FFFFFF", opacity: 0.5, rect: [0, 0, 1, 1], count: 24, speed: 0.4 }],
};
export const lyric: PlayerLyrics = {
  bottom: true, font: "system", size: 36, weight: 600, lineHeight: 1.4,
  color: "#FFFFFF", contextColor: "#D5C8ED", contextLines: 1, transition: "fade",
};
