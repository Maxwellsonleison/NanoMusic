import type { ThemeManager } from "../../extensions/manager/themeManager.ts";

type Opening = { instance: string; needsHealth: boolean };
type Outcome = "closed" | "failed" | "healthy";

// Only the format 2 fixture waits for a native acknowledgement. Release the
// edit queue on unmount or timeout, but still dispose a late token by identity.
export function observePlayback(
  manager: Pick<ThemeManager, "run" | "mutate">,
  open: () => Promise<Opening>,
  ready: (instance: string, fail: () => void) => void,
) {
  let stopped = false;
  let live: string | undefined;
  let unblock: (() => void) | undefined;
  let health: ReturnType<typeof setTimeout> | undefined;

  const report = (instance: string, outcome: Outcome) =>
    manager.mutate("playbackResult", { instance, outcome });
  const close = (instance: string) => report(instance, "closed").catch(() => undefined);
  function stop(failed = false) {
    if (stopped) return;
    stopped = true;
    unblock?.();
    clearTimeout(health);
    const token = live;
    if (!token) return;
    // The native fault transaction consumes the token on success.
    if (failed) void report(token, "failed").catch(() => close(token));
    else void close(token);
  }

  void manager.run(async () => {
    if (stopped) return;
    const cancelled = new Promise<void>(resolve => { unblock = resolve; });
    const timeout = setTimeout(stop, 5000);
    try {
      const opening = open().then(({ instance, needsHealth }) => {
        if (stopped) {
          void close(instance);
          return;
        }
        live = instance;
        if (needsHealth) {
          health = setTimeout(() => {
            void report(instance, "healthy").catch(() => undefined);
          }, 30000);
        }
        ready(instance, () => stop(true));
      });
      await Promise.race([opening, cancelled]);
    } finally {
      clearTimeout(timeout);
      unblock = undefined;
    }
  }).catch(() => stop());
  return () => stop();
}
