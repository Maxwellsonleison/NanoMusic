// Host display parameters. No package files, scripts, playback data or media handles.
export const EFFECT_GROUP_OPACITY = 0.18;
export const EFFECT_WIDTH = 1920;
export const EFFECT_HEIGHT = 1080;
export const EFFECT_CANVAS_BYTES = EFFECT_WIDTH * EFFECT_HEIGHT * 4;

export type Glow = Readonly<{
  id: string;
  color: string;
  opacity: number;
  rect: readonly [number, number, number, number];
}>;

export type ParticleLayer = Glow & Readonly<{ count: number; speed: number }>;
export type PlayerEffect = Readonly<{
  glows: readonly Glow[];
  particles: readonly ParticleLayer[];
}>;
