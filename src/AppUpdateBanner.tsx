import { useEffect, useState } from "react";
import { useTranslation } from "./i18n";
import PlayerIcon from "./PlayerIcon";
import {
  dismissUpdateVersion,
  formatBytes,
  installAppUpdate,
  openReleaseUrl,
  subscribeUpdateProgress,
  type UpdateCheckResult,
  type UpdateProgressEvent,
} from "./lib/appUpdater";

type Props = {
  language: string;
  update: UpdateCheckResult;
  onDismiss: () => void;
  onOpenSettings: () => void;
};

export default function AppUpdateBanner({ language, update, onDismiss, onOpenSettings }: Props) {
  const { t } = useTranslation(language);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgressEvent>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!installing) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void subscribeUpdateProgress((event) => {
      if (!disposed) setProgress(event);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    });
    return () => { disposed = true; stop?.(); };
  }, [installing]);

  const version = update.latestVersion ?? "";
  const handleInstall = async () => {
    if (!update.downloadUrl || !version || installing) return;
    setProgress(undefined);
    setInstalling(true);
    setError(undefined);
    try {
      const installed = await installAppUpdate(update.downloadUrl, version, update.sha256);
      if (!["restarting", "launching-installer"].includes(installed.action)) setInstalling(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setInstalling(false);
    }
  };

  const handleDismiss = () => {
    if (version) void dismissUpdateVersion(version).catch(() => undefined);
    onDismiss();
  };

  return (
    <aside className="app-update-banner" role="status" aria-label={t("updates.availableTitle")}>
      <div className="app-update-banner-copy">
        <strong>{t("updates.newVersionBadge", { version: `v${version}` })}</strong>
        <small>
          {installing && progress
            ? progress.stage === "downloading"
              ? `${t("updates.downloading")} ${progress.percent != null ? `${progress.percent}%` : formatBytes(progress.downloadedBytes)}`
              : progress.stage === "verifying"
                ? t("updates.verifying")
                : t("updates.installing")
            : error || t(update.canAutoInstall ? "updates.bannerHint" : "updates.manual")}
        </small>
      </div>
      <div className="app-update-banner-actions">
        {update.canAutoInstall && update.downloadUrl ? (
          <button type="button" className="primary-button compact" disabled={installing} onClick={() => { void handleInstall(); }}>
            {installing ? t("updates.updatingShort") : t("updates.updateNow")}
          </button>
        ) : (
          <button type="button" className="primary-button compact" onClick={() => { void openReleaseUrl(update.installerUrl || update.releaseUrl).catch(() => setError(t("updates.openFailed"))); }}>
            {t("updates.downloadInstaller")}
          </button>
        )}
        <button type="button" className="secondary-button compact" disabled={installing} onClick={onOpenSettings}>
          {t("updates.details")}
        </button>
        <button type="button" className="app-update-banner-close" disabled={installing} aria-label={t("updates.dismiss")} title={t("updates.dismiss")} onClick={handleDismiss}>
          <PlayerIcon name="close" />
        </button>
      </div>
    </aside>
  );
}
