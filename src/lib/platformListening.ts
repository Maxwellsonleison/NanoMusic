import { invoke } from "@tauri-apps/api/core";
import { runtimePlatform } from "./platform.ts";
import { isTauriRuntime } from "./nativeDialog.ts";

export type ListeningTrackUpdate = { path: string; playCount: number; lastPlayedMs: number | null };
type SyncResult = {
  journalState: "NOT_CREATED" | "INITIALIZING" | "OBSERVED";
  imported: { importedPlays: number; intervalUpdates: number; listeningMs: number; tracks: ListeningTrackUpdate[] };
  hasMore: boolean; pendingRows: number | null; skippedMs: number | null;
  skippedIntervals: number | null; capacityRejections: number | null; ioFailures: number | null; cleanupError: string | null;
};
const transientMessages = [
  "后台收听记录暂时无法同步，请稍后重试。",
  "Background listening history could not sync. Please try again later.",
] as const;

export function platformOwnsListeningHistory() {
  return runtimePlatform() === "android" && isTauriRuntime();
}

/** Maintenance IPC is separate from playback/PCM polling. Hidden pages stop
 * syncing; the independent native service keeps durable checkpoints. */
export function startPlatformListeningSync(changed: (tracks: ListeningTrackUpdate[]) => void, issue: (message: string) => void, language: string, recovered?: (messages: readonly string[]) => void) {
  if (!platformOwnsListeningHistory()) return () => {};
  let stopped = false, busy = false, requested = false, timer: ReturnType<typeof setTimeout> | undefined;
  let lastIssue: { message: string; incomplete: boolean } | undefined;
  let lastDiagnostic: string | undefined;
  const diagnostic = (error: unknown) => {
    const message = String(error).slice(0, 512);
    if (!stopped && message !== lastDiagnostic) {
      lastDiagnostic = message;
      console.warn("Native listening sync failed:", message);
    }
  };
  const report = (incomplete: boolean) => {
    const zh = language.startsWith("zh");
    const message = incomplete ? (zh ? "部分后台收听记录未能完整保存。" : "Some background listening history could not be saved completely.")
      : transientMessages[zh ? 0 : 1];
    // A transient retry must not replace a confirmed incomplete-record warning.
    if (lastIssue?.incomplete && !incomplete) return;
    if (!stopped && message !== lastIssue?.message) { lastIssue = { message, incomplete }; issue(message); }
  };
  const schedule = (ms: number) => { clearTimeout(timer); if (!stopped && !document.hidden) timer = setTimeout(run, ms); };
  const run = async () => {
    if (stopped || document.hidden) return;
    if (busy) { requested = true; return; }
    busy = true; requested = false;
    const updates = new Map<string, ListeningTrackUpdate>(); let modified = false, next = 30_000;
    try {
      for (let batch = 0; batch < 32 && !stopped && !document.hidden; batch++) {
        const result = await invoke<SyncResult>("android_media", { request: { op: "syncListening" } });
        for (const track of result.imported.tracks) updates.set(track.path, track);
        modified ||= result.imported.importedPlays > 0 || result.imported.intervalUpdates > 0;
        if ((result.skippedIntervals ?? 0) > 0 || (result.ioFailures ?? 0) > 0 || (result.capacityRejections ?? 0) > 0) report(true);
        else if (result.cleanupError) { diagnostic(result.cleanupError); report(false); }
        else if (result.journalState === "OBSERVED" && !result.hasMore
          && [result.skippedIntervals, result.ioFailures, result.capacityRejections].every(value => value === 0)
          && !lastIssue?.incomplete) {
          lastIssue = undefined; lastDiagnostic = undefined;
          // Also handles a prior instance/language's transient banner. The
          // caller may clear only these owned messages, never another error.
          if (!stopped) recovered?.(transientMessages);
        }
        if (result.journalState === "INITIALIZING") { next = 1000; break; }
        if (!result.hasMore) {
          if (!result.cleanupError && (result.pendingRows ?? 0) < 256) {
            document.dispatchEvent(new Event("nanomusic:listening-synced"));
          }
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      if (!stopped && modified) { changed([...updates.values()]); window.dispatchEvent(new Event("nanomusic:listening-updated")); }
    } catch (error) { diagnostic(error); report(false); }
    finally { busy = false; schedule(requested ? 0 : next); }
  };
  const refresh = () => { clearTimeout(timer); schedule(0); };
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("nanomusic:native-playback-started", refresh);
  schedule(0);
  return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", refresh); window.removeEventListener("nanomusic:native-playback-started", refresh); };
}
