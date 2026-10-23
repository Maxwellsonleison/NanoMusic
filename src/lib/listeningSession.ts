import type { ListeningTracker } from "./listeningTracker.ts";

type ListeningMedia = EventTarget & Pick<HTMLMediaElement, "paused" | "seeking" | "readyState">;
type Lifecycle = {
  page: EventTarget;
  visibility: EventTarget;
  timers: {
    setInterval(callback: () => void, delay: number): number;
    clearInterval(timer: number): void;
  };
};

/** Binds the player's media and page lifecycle to one listening session.
 * App owns track selection; this boundary owns listeners and checkpointing. */
export function bindListeningSession(
  tracker: ListeningTracker,
  mediaElements: readonly (ListeningMedia | null | undefined)[],
  activeMedia: () => ListeningMedia | null | undefined,
  lifecycle: Lifecycle = { page: window, visibility: document, timers: window },
): () => void {
  let disposed = false;
  const cleanups: Array<() => void> = [];
  for (const media of new Set(mediaElements)) {
    if (!media) continue;
    const resume = () => {
      if (!disposed && activeMedia() === media && !media.paused && !media.seeking && media.readyState >= 3) tracker.resume();
    };
    const stop = () => { if (!disposed && activeMedia() === media) tracker.stop(); };
    const resumeEvents = ["playing", "seeked"];
    const stopEvents = ["pause", "ended", "waiting", "seeking", "error", "emptied"];
    for (const event of resumeEvents) media.addEventListener(event, resume);
    for (const event of stopEvents) media.addEventListener(event, stop);
    cleanups.push(() => {
      for (const event of resumeEvents) media.removeEventListener(event, resume);
      for (const event of stopEvents) media.removeEventListener(event, stop);
    });
  }
  const flush = () => { if (!disposed) tracker.flush(); };
  const timer = lifecycle.timers.setInterval(flush, 5000);
  lifecycle.visibility.addEventListener("visibilitychange", flush);
  lifecycle.page.addEventListener("pagehide", flush);
  return () => {
    if (disposed) return;
    disposed = true;
    lifecycle.timers.clearInterval(timer);
    for (const cleanup of cleanups) cleanup();
    lifecycle.visibility.removeEventListener("visibilitychange", flush);
    lifecycle.page.removeEventListener("pagehide", flush);
    tracker.stop();
  };
}
