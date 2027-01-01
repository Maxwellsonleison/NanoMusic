import { useCallback, useEffect, useState } from "react";
import StudioInfo from "./StudioInfo";
import { useTranslation } from "./i18n";
import {
  checkAppUpdate,
  formatBytes,
  getAppReleaseInfo,
  installAppUpdate,
  openReleaseUrl,
  readAutoCheckUpdates,
  readLastUpdateCheckAt,
  subscribeUpdateProgress,
  writeAutoCheckUpdates,
  type AppReleaseInfo,
  type UpdateCheckResult,
  type UpdateProgressEvent,
} from "./lib/appUpdater";
import { isTauriRuntime } from "./lib/nativeDialog";

type Props = {
  language: string;
  fallbackVersion?: string;
};

export default function AppUpdateSection({ language, fallbackVersion }: Props) {
  const { t } = useTranslation(language);
  const tauri = isTauriRuntime();
  const [info, setInfo] = useState<AppReleaseInfo>();
  const [autoCheck, setAutoCheck] = useState(false);
  const [lastCheckAt, setLastCheckAt] = useState<number>();
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult>();
  const [progress, setProgress] = useState<UpdateProgressEvent>();
  const [installMessage, setInstallMessage] = useState<string>();
  const [errorMessage, setErrorMessage] = useState<string>();

  useEffect(() => {
    let disposed = false;
    void readAutoCheckUpdates().then((value) => { if (!disposed) setAutoCheck(value); });
    void readLastUpdateCheckAt().then((value) => { if (!disposed) setLastCheckAt(value); });
    if (tauri) {
      void getAppReleaseInfo().then((value) => { if (!disposed && value) setInfo(value); }).catch(() => undefined);
    }
    return () => { disposed = true; };
  }, [tauri]);

  useEffect(() => {
    if (!tauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void subscribeUpdateProgress((event) => {
      if (!disposed) setProgress(event);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => { disposed = true; unlisten?.(); };
  }, [tauri]);

  const handleCheck = useCallback(async () => {
    if (!tauri || checking || installing) return;
    setChecking(true);
    setResult(undefined);
    setProgress(undefined);
    setErrorMessage(undefined);
    setInstallMessage(undefined);
    try {
      const checked = await checkAppUpdate();
      setResult(checked);
      setLastCheckAt(Date.now());
      if (checked?.status === "error") {
        switch (checked.reason) {
          case "rate-limited": setErrorMessage(t("updates.rateLimited")); break;
          case "unavailable": setErrorMessage(t("updates.unavailable")); break;
          case "invalid-release": setErrorMessage(t("updates.invalid")); break;
          default: setErrorMessage(t("updates.checkFailed"));
        }
      }
    } catch {
      setErrorMessage(t("updates.checkFailed"));
    } finally {
      setChecking(false);
    }
  }, [tauri, checking, installing, t]);

  useEffect(() => {
    const onTrigger = () => { void handleCheck(); };
    window.addEventListener("nanomusic:trigger-update-check", onTrigger);
    return () => window.removeEventListener("nanomusic:trigger-update-check", onTrigger);
  }, [handleCheck]);

  const handleInstall = async () => {
    if (!result?.downloadUrl || !result.latestVersion || installing) return;
    setProgress(undefined);
    setInstalling(true);
    setErrorMessage(undefined);
    setInstallMessage(undefined);
    try {
      const installed = await installAppUpdate(result.downloadUrl, result.latestVersion, result.sha256);
      setInstallMessage(
        installed.action === "restarting"
          ? t("updates.restarting")
          : installed.action === "launching-installer"
            ? t("updates.launchingInstaller")
            : installed.action === "opened-installer"
              ? t("updates.openedInstaller")
              : installed.message,
      );
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : String(error));
      setProgress(undefined);
    } finally {
      setInstalling(false);
    }
  };

  const openRelease = (url: string) => {
    void openReleaseUrl(url).catch(() => setErrorMessage(t("updates.openFailed")));
  };

  const toggleAutoCheck = (enabled: boolean) => {
    setAutoCheck(enabled);
    void writeAutoCheckUpdates(enabled).catch(() => undefined);
  };

  const displayVersion = info?.version ? `v${info.version}` : (fallbackVersion ? `v${fallbackVersion}` : t("settings.version"));
  const targetLabel = info ? `${info.platform} · ${info.arch}` : "";
  const formattedTime = lastCheckAt
    ? new Date(lastCheckAt).toLocaleString(language === "en" ? "en-US" : "zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "";

  return (
    <div className="app-update-panel">
      <div className="setting-row about-row">
        <span>
          <strong>{t("app.title")}</strong>
          <small>{t("app.tagline")}{targetLabel ? ` · ${targetLabel}` : ""}</small>
        </span>
        <span className="app-version-pill">{displayVersion}</span>
      </div>

      <StudioInfo language={language} />

      {tauri && (
        <>
          <label className="setting-row">
            <span>
              <strong>{t("updates.autoCheck")}</strong>
              <small>{t("updates.autoCheckDesc")}</small>
            </span>
            <input
              type="checkbox"
              className="setting-toggle"
              checked={autoCheck}
              onChange={(event) => toggleAutoCheck(event.target.checked)}
            />
          </label>

          <div className="setting-row app-update-actions-row">
            <span>
              <strong>{t("updates.softwareUpdate")}</strong>
              <small>
                {checking
                  ? t("updates.checking")
                  : result?.status === "available"
                    ? (result.canAutoInstall ? t("updates.availableDesc", { version: `v${result.latestVersion}` }) : t("updates.manual"))
                    : result?.status === "up-to-date"
                      ? t("updates.upToDate")
                      : formattedTime
                        ? t("updates.lastChecked", { time: formattedTime })
                        : t("updates.checkHint")}
              </small>
            </span>
            <div className="app-update-buttons">
              <button
                type="button"
                className="secondary-button compact"
                disabled={checking || installing}
                onClick={() => { void handleCheck(); }}
              >
                {checking ? t("updates.checkingShort") : t("updates.checkNow")}
              </button>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => { openRelease(result?.releaseUrl || info?.releasesUrl || "https://github.com/Maxwellsonleison/NanoMusic/releases"); }}
              >
                {t("updates.openReleases")}
              </button>
            </div>
          </div>

          {result?.status === "available" && (
            <div className="app-update-card" role="region" aria-label={t("updates.availableTitle")}>
              <div className="app-update-card-header">
                <strong>{t("updates.newVersionBadge", { version: `v${result.latestVersion}` })}</strong>
                {result.fileSize ? <small>{formatBytes(result.fileSize)}</small> : null}
              </div>
              {result.releaseNotes && (
                <p className="app-update-notes">{result.releaseNotes.slice(0, 600)}</p>
              )}
              {installing && progress && (
                <div className="app-update-progress" role="status">
                  <div className="app-update-progress-bar">
                    <div style={{ width: `${progress.percent ?? (progress.stage === "downloading" ? 15 : 100)}%` }} />
                  </div>
                  <small>
                    {progress.stage === "downloading"
                      ? `${t("updates.downloading")} ${progress.percent != null ? `${progress.percent}%` : formatBytes(progress.downloadedBytes)}`
                      : progress.stage === "verifying"
                        ? t("updates.verifying")
                        : t("updates.installing")}
                  </small>
                </div>
              )}
              <div className="app-update-card-actions">
                {result.canAutoInstall && result.downloadUrl ? (
                  <button
                    type="button"
                    className="primary-button compact"
                    disabled={installing}
                    onClick={() => { void handleInstall(); }}
                  >
                    {installing ? t("updates.updatingShort") : t("updates.downloadAndInstall")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="secondary-button compact"
                  onClick={() => { openRelease(result.installerUrl || result.releaseUrl); }}
                >
                  {t("updates.downloadInstaller")}
                </button>
              </div>
            </div>
          )}

          {installMessage && <p className="app-update-status" role="status">{installMessage}</p>}
          {errorMessage && <p className="app-update-error" role="alert">{errorMessage}</p>}
        </>
      )}
    </div>
  );
}
