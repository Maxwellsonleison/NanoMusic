import { lazy, Suspense, useSyncExternalStore } from "react";
import { isTauriRuntime } from "./lib/nativeDialog";
import { runtimePlatform } from "./lib/platform";
import { useTranslation } from "./i18n";
import { themeManager } from "./extensions/manager/themeManager";
import { isBilibiliBackendMock } from "./lib/bilibili";

const PluginAudioDownloads = lazy(() => import("./PluginAudioDownloads"));
const BilibiliDownloadPluginView = lazy(() => import("./extensions/builtin/BilibiliDownloadPluginView"));

export default function DownloaderView({ language, onOpenPlugins }: { language: string; onOpenPlugins: () => void }) {
  const { t } = useTranslation(language);
  const mediaMode = useSyncExternalStore(
    themeManager.subscribe,
    () => themeManager.ready ? themeManager.snapshot.runtime?.pluginMediaAndUpdates ?? "unavailable" : "loading",
  );

  if (runtimePlatform() === "android" && !isBilibiliBackendMock()) {
    return <section className="settings-page downloader-page">
      <header><h1>{t("downloader.title")}</h1></header>
      <div className="empty-card large">
        <strong>{language === "en" ? "Downloads are unavailable on Android" : "Android 暂不支持下载缓存"}</strong>
        <span>{language === "en" ? "Use the desktop app to resolve links and save audio." : "可在桌面端解析链接并下载音频。"}</span>
      </div>
    </section>;
  }

  if (isTauriRuntime() && ["macos", "windows"].includes(runtimePlatform())) {
    if (mediaMode === "loading" || mediaMode === "unavailable") {
      return <section className="downloader-page" aria-busy={mediaMode === "loading"}>
        <h1>{t("downloader.title")}</h1>
        {mediaMode === "unavailable" && <p role="status">
          {language === "en" ? "Download services are unavailable." : "下载服务暂不可用。"}
        </p>}
      </section>;
    }
    if (mediaMode) {
      return <div className="downloader-shell">
        <Suspense fallback={null}>
          <PluginAudioDownloads language={language} onOpenPlugins={onOpenPlugins} />
        </Suspense>
      </div>;
    }
  }

  return <Suspense fallback={null}><BilibiliDownloadPluginView language={language} /></Suspense>;
}
