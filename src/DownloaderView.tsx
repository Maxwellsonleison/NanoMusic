import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { isTauriRuntime } from "./lib/nativeDialog";
import { runtimePlatform } from "./lib/platform";
import { useTranslation } from "./i18n";
import { themeManager } from "./extensions/manager/themeManager";
import { isBilibiliBackendMock } from "./lib/bilibili";

const PluginAudioDownloads = lazy(() => import("./PluginAudioDownloads"));
const BilibiliHistoryArchive = lazy(() => import("./extensions/builtin/BilibiliDownloadPluginView").then(mod => ({ default: mod.BilibiliHistoryArchive })));
const BilibiliDownloadPluginView = lazy(() => import("./extensions/builtin/BilibiliDownloadPluginView"));

export default function DownloaderView({ language, onOpenPlugins }: { language: string; onOpenPlugins: () => void }) {
  const { t } = useTranslation(language);
  const [pluginDownloads, setPluginDownloads] = useState(true);
  const mediaMode = useSyncExternalStore(
    themeManager.subscribe,
    () => themeManager.downloadMode,
  );
  const pluginStatus = useSyncExternalStore(
    themeManager.subscribe,
    () => themeManager.pluginStoreStatus,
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
    const unavailable = (status: "loading" | "unavailable") =>
      <section className="downloader-page" aria-busy={status === "loading"}>
        <h1>{t("downloader.title")}</h1>
        {status === "unavailable" && <><p role="status">
          {language === "en" ? "Download services are unavailable." : "下载服务暂不可用。"}
        </p>
        <button className="secondary-button" onClick={() => void themeManager.initialize()}>
          {language === "en" ? "Retry" : "重试"}
        </button></>}
      </section>;
    if (mediaMode === "loading" || mediaMode === "unavailable") return unavailable(mediaMode);
    if (mediaMode === "plugin") return <div className="downloader-shell">
      <div className="plugin-audio-controls">
        <button className="secondary-button" aria-pressed={!pluginDownloads} onClick={() => setPluginDownloads(false)}>
          {language === "en" ? "Legacy Bilibili history" : "旧版 Bilibili 记录"}
        </button>
        <button className="secondary-button" aria-pressed={pluginDownloads} onClick={() => setPluginDownloads(true)}>
          {language === "en" ? "Plugin audio downloads" : "插件音频下载"}
        </button>
      </div>
      {!pluginDownloads ? <Suspense fallback={null}><BilibiliHistoryArchive language={language} /></Suspense>
        : pluginStatus !== "ready" ? unavailable(pluginStatus)
        : <Suspense fallback={null}><PluginAudioDownloads language={language} onOpenPlugins={onOpenPlugins} /></Suspense>}
    </div>;
  }

  return <Suspense fallback={null}><BilibiliDownloadPluginView language={language} /></Suspense>;
}
