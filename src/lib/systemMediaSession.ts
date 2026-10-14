export type SystemMediaCommand = "play" | "pause" | "stop" | "next" | "previous" | "seek";
export type SystemMediaHandler = (action: SystemMediaCommand, position: number) => void;

/** System events must use the current queue and media element. */
export function bindSystemMediaCommands(
  session: Pick<MediaSession, "setActionHandler">,
  currentHandler: () => SystemMediaHandler,
): () => void {
  const actions: [MediaSessionAction, MediaSessionActionHandler][] = [
    ["play", () => currentHandler()("play", 0)],
    ["pause", () => currentHandler()("pause", 0)],
    ["stop", () => currentHandler()("stop", 0)],
    ["nexttrack", () => currentHandler()("next", 0)],
    ["previoustrack", () => currentHandler()("previous", 0)],
    ["seekto", details => {
      if (typeof details.seekTime === "number" && Number.isFinite(details.seekTime)) currentHandler()("seek", details.seekTime);
    }],
  ];
  const registered: MediaSessionAction[] = [];
  for (const [action, handler] of actions) {
    try { session.setActionHandler(action, handler); registered.push(action); }
    catch { /* Older engines can reject individual actions. Keep the rest. */ }
  }
  return () => {
    for (const action of registered) {
      try { session.setActionHandler(action, null); } catch { /* Webview is closing. */ }
    }
  };
}

/** WebKit creates its OS command listener only after playback activation.
 * Registering before that can succeed in JS while losing the OS capabilities.
 */
export function syncSystemMediaSession(
  session: Pick<MediaSession, "setActionHandler" | "metadata" | "playbackState">,
  state: { metadata: MediaMetadata | null; playbackState: MediaSessionPlaybackState },
  currentHandler: () => SystemMediaHandler,
): () => void {
  session.metadata = state.metadata;
  session.playbackState = state.playbackState;
  if (state.playbackState === "none") return () => {};
  return bindSystemMediaCommands(session, currentHandler);
}
