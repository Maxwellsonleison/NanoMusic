import { requireDesktopFileAccess } from "./platform.ts";

export function isTauriRuntime() {
  return "__TAURI_INTERNALS__" in window;
}

export async function chooseDesktopAudio(
  title?: string,
  filterName?: string,
): Promise<{ name: string; url: string; path: string } | null> {
  requireDesktopFileAccess();
  const [{ open }, { convertFileSrc }] = await Promise.all([
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/api/core"),
  ]);
  const selected = await open({
    multiple: false,
    directory: false,
    title,
    filters: [{ name: filterName ?? "音频文件", extensions: ["mp3", "m4a", "aac", "flac", "wav", "ogg", "opus"] }],
  });
  if (!selected || Array.isArray(selected)) return null;
  const name = selected.split(/[\\/]/).pop() ?? selected;
  return { name, url: convertFileSrc(selected), path: selected };
}
