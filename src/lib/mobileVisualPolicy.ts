import type { MacVisualPolicy } from "./macVisualPolicy";

/** Native music and continuously animated wallpapers have separate clocks. */
export function resolveMobileVisualPolicy(options: {
  player: boolean; visible: boolean; playing: boolean; reduceMotion: boolean; pixelRatio: number;
}): MacVisualPolicy {
  return {
    active: options.player && options.visible,
    fps: options.reduceMotion ? 5 : options.playing ? 30 : 15,
    // Android SceneRuntime explicitly continues when music is paused. Keep
    // that animation on the display clock; its two-frame GPU fence still
    // bounds submitted work. Other visualizers keep their existing budget.
    sceneFps: options.reduceMotion ? 5 : 60,
    pixelRatio: Math.min(options.pixelRatio || 1, options.reduceMotion ? 1 : 1.25),
    analysisFps: 10,
    reducedMotion: options.reduceMotion,
  };
}
