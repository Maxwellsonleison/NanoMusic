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
  const observedName = command === "theme_repository" ? command + "/" + String((args as { request?: { op?: string } } | undefined)?.request?.op ?? "unknown") : command;
  if (command !== "theme_repository" && !observed.has(command)) return nativeInvoke<T>(command, args, options);
  const stats = (nativeCommandObservations[observedName] ??= {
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
