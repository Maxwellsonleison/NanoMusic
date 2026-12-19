import type { ThemeManager } from "../../extensions/manager/themeManager.ts";

type Opening = { instance: string };

// Only the format 2 fixture waits for a native acknowledgement. Release the
// edit queue on unmount or timeout, but still dispose a late token by identity.
export function observePlayback(
  manager: Pick<ThemeManager, "run" | "mutate">,
  open: () => Promise<Opening>,
  ready: (fail: () => void) => void,
) {
  let stopped = false;
  let live: { instance: string; started: number } | undefined;
  let unblock: (() => void) | undefined;

  const close = (instance: string, observedMs = 0) =>
    manager.mutate("playbackResult", { instance, outcome: "closed", observedMs }).catch(() => undefined);
  function stop(failed = false) {
    if (stopped) return;
    stopped = true;
    unblock?.();
    if (!live) return;
    const { instance, started } = live;
    live = undefined;
    // Freeze duration before the mutation queue. No background health IPC.
    const observedMs = Math.max(0, Math.floor(performance.now() - started));
    if (failed) {
      void manager.mutate("playbackResult", { instance, outcome: "failed", observedMs })
        .catch(() => close(instance));
    } else void close(instance, observedMs);
  }

  void manager.run(async () => {
    if (stopped) return;
    const cancelled = new Promise<void>(resolve => { unblock = resolve; });
    const timeout = setTimeout(stop, 5000);
    try {
      const opening = open().then(({ instance }) => {
        if (stopped) {
          void close(instance);
          return;
        }
        live = { instance, started: performance.now() };
        ready(() => stop(true));
      });
      await Promise.race([opening, cancelled]);
    } finally {
      clearTimeout(timeout);
      unblock = undefined;
    }
  }).catch(() => stop());
  return () => stop();
}
