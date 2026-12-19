// QA build alias only. Forward every operation and export to the unmodified
// installed Tauri API. Do not mutate its non-writable transport or invoke key.
import {
  invoke as nativeInvoke,
  type InvokeArgs,
  type InvokeOptions,
} from "../../node_modules/@tauri-apps/api/core.js";
export * from "../../node_modules/@tauri-apps/api/core.js";
export const nativeCommandObservations: Record<
  string,
  { calls: number; completed: number; failed: number }
> = {};
// Keep playback IPC separate from the background calls compared by the probe.
export const playbackRequests = { pending: 0, calls: 0 };
const observed = new Set([
  "open_web_visual_session",
  "close_web_visual_session",
  "renew_web_visual_session",
  "prepare_scene_wallpaper",
  "prepare_macos_visual_video",
  "open_macos_visual_video",
]);
export async function invoke<T>(
  command: string,
  args?: InvokeArgs,
  options?: InvokeOptions,
): Promise<T> {
  if (command === "theme_repository") {
    const op = (args as { request?: { op?: string } } | undefined)?.request?.op;
    if (op && ["openPlayback", "playbackResult"].includes(op)) {
      playbackRequests.calls++;
      playbackRequests.pending++;
      try {
        return await nativeInvoke<T>(command, args, options);
      } finally {
        playbackRequests.pending--;
      }
    }
  }
  if (!observed.has(command)) return nativeInvoke<T>(command, args, options);
  const stats = (nativeCommandObservations[command] ??= {
    calls: 0,
    completed: 0,
    failed: 0,
  });
  stats.calls++;
  try {
    const result = await nativeInvoke<T>(command, args, options);
    stats.completed++;
    return result;
  } catch (error) {
    stats.failed++;
    throw error;
  }
}
