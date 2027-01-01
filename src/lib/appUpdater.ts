import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "./nativeDialog";
import { readPreference, writePreference } from "./preferences";

export type AppReleaseInfo = {
  version: string;
  identifier: string;
  platform: string;
  arch: string;
  target: string;
  repo: string;
  manifestUrl: string;
  releasesUrl: string;
  canAutoInstall: boolean;
  installLocation?: string | null;
};

export type UpdateCheckResult = {
  status: "available" | "up-to-date" | "error";
  reason?: string | null;
  currentVersion: string;
  latestVersion?: string | null;
  target: string;
  publishedAt?: string | null;
  releaseNotes?: string | null;
  releaseUrl: string;
  downloadUrl?: string | null;
  installerUrl?: string | null;
  sha256?: string | null;
  fileSize?: number | null;
  canAutoInstall: boolean;
  source: string;
  message?: string | null;
};

export type UpdateProgressEvent = {
  stage: "downloading" | "verifying" | "installing" | "ready" | "error" | string;
  downloadedBytes: number;
  totalBytes?: number | null;
  percent?: number | null;
  message: string;
};

export type UpdateInstallResult = {
  action: "restarting" | "launching-installer" | "opened-installer" | "opened-folder" | "downloaded" | string;
  filePath?: string | null;
  message: string;
};

const AUTO_CHECK_KEY = "appUpdate.autoCheck";
const LAST_CHECK_KEY = "appUpdate.lastCheckAt";
const DISMISSED_VERSION_KEY = "appUpdate.dismissedVersion";
export const STARTUP_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export async function getAppReleaseInfo(): Promise<AppReleaseInfo | undefined> {
  if (!isTauriRuntime()) return undefined;
  return invoke<AppReleaseInfo>("app_release_info");
}

export async function checkAppUpdate(): Promise<UpdateCheckResult | undefined> {
  if (!isTauriRuntime()) return undefined;
  const result = await invoke<UpdateCheckResult>("check_app_update");
  await writePreference(LAST_CHECK_KEY, Date.now()).catch(() => undefined);
  return result;
}

export async function installAppUpdate(
  downloadUrl: string,
  expectedVersion: string,
  sha256?: string | null,
): Promise<UpdateInstallResult> {
  if (!isTauriRuntime()) {
    throw new Error("In-app update requires desktop runtime");
  }
  return invoke<UpdateInstallResult>("install_app_update", {
    downloadUrl,
    sha256: sha256 ?? null,
    expectedVersion,
  });
}

export async function openReleaseUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("open_external_url", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function subscribeUpdateProgress(
  handler: (event: UpdateProgressEvent) => void,
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  return listen<UpdateProgressEvent>("nanomusic://update-progress", (event) => {
    handler(event.payload);
  });
}

export async function readAutoCheckUpdates(): Promise<boolean> {
  try {
    const saved = await readPreference<boolean>(AUTO_CHECK_KEY);
    return saved === true;
  } catch {
    return false;
  }
}

export async function writeAutoCheckUpdates(enabled: boolean): Promise<void> {
  await writePreference(AUTO_CHECK_KEY, enabled);
}

export async function readLastUpdateCheckAt(): Promise<number | undefined> {
  try {
    return await readPreference<number>(LAST_CHECK_KEY);
  } catch {
    return undefined;
  }
}

export async function readDismissedUpdateVersion(): Promise<string | undefined> {
  try {
    return await readPreference<string>(DISMISSED_VERSION_KEY);
  } catch {
    return undefined;
  }
}

export async function dismissUpdateVersion(version: string): Promise<void> {
  await writePreference(DISMISSED_VERSION_KEY, version);
}

export function formatBytes(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
