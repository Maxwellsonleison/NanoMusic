export type VisualObservation = {
  displayed: string | null;
  reason:
    | "WINDOW_MINIMIZED"
    | "WINDOW_HIDDEN"
    | "PLAYER_HIDDEN"
    | "VIDEO_PLAYBACK"
    | "REDUCED_MOTION"
    | "LOADING"
    | "RENDER_FAILED"
    | "RESOURCE_UNAVAILABLE"
    | "LIMITED"
    | "WINDOW_TRANSITION"
    | null;
  renderState: "hidden" | "loading" | "failed" | "limited" | "ready";
};

export function observeVisual(v: {
  minimized: boolean;
  hidden: boolean;
  player: boolean;
  video: boolean;
  reduced: boolean;
  transition: boolean;
  mounted: boolean;
  id: string;
  available: boolean;
  external: boolean;
  externalState?: string;
}): VisualObservation {
  const hidden = v.minimized
    ? "WINDOW_MINIMIZED"
    : v.hidden
      ? "WINDOW_HIDDEN"
      : !v.player
        ? "PLAYER_HIDDEN"
        : v.video
          ? "VIDEO_PLAYBACK"
          : v.transition
            ? "WINDOW_TRANSITION"
            : null;
  if (hidden) return { displayed: null, reason: hidden, renderState: "hidden" };
  if (!v.available) return { displayed: null, reason: "RESOURCE_UNAVAILABLE", renderState: "failed" };
  if (v.external && v.externalState === "failed")
    return { displayed: null, reason: "RENDER_FAILED", renderState: "failed" };
  if (!v.mounted || (v.external && v.externalState !== "ready" && v.externalState !== "limited"))
    return { displayed: null, reason: "LOADING", renderState: "loading" };
  if (v.external && v.externalState === "limited")
    return { displayed: v.id, reason: "LIMITED", renderState: "limited" };
  return { displayed: v.id, reason: v.reduced ? "REDUCED_MOTION" : null, renderState: "ready" };
}
