import type { ThemeManager } from "../../extensions/manager/themeManager.ts";

type Finish = Awaited<ReturnType<ThemeManager["playback"]["openPlayback"]>>;

// Only the format 2 fixture waits for a native acknowledgement. Release the
// edit queue on unmount or timeout, but still dispose a late token by identity.
export function observePlayback(
  manager: Pick<ThemeManager, "run">,
  open: () => Promise<Finish>,
  ready: (fail: () => void) => void,
) {
  let stopped = false;
  let live: Finish | undefined;
  let unblock: (() => void) | undefined;

  function stop(failed = false) {
    if (stopped) return;
    stopped = true;
    unblock?.();
    void live?.(failed ? "failed" : "closed").catch(() => undefined);
    live = undefined;
  }

  void manager.run(async () => {
    if (stopped) return;
    const cancelled = new Promise<void>(resolve => { unblock = resolve; });
    const timeout = setTimeout(stop, 5000);
    try {
      const opening = open().then(finish => {
        if (stopped) {
          void finish("cancelled").catch(() => undefined);
          return;
        }
        live = finish;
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
