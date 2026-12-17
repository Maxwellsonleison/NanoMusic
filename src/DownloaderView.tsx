import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { isTauriRuntime } from "./lib/nativeDialog";
import { runtimePlatform } from "./lib/platform";
import { useTranslation } from "./i18n";
import { readPreference, writePreference } from "./lib/preferences";
import { themeManager } from "./extensions/manager/themeManager";
import {
  cancelBilibiliDownload,
  chooseBilibiliDownloadDirectory,
  isBilibiliBackendMock,
  listBilibiliDownloads,
  onBilibiliDownloadProgress,
  pauseBilibiliDownload,
  resolveBilibiliVideo,
  resumeBilibiliDownload,
  retryBilibiliDownload,
  revealBilibiliDownload,
  startBilibiliDownload,
} from "./lib/bilibili";
import type {
  BilibiliAudioQuality,
  BilibiliDownloadFormat,
  BilibiliDownloadHistoryEntry,
  BilibiliDownloadSettings,
  BilibiliDownloadTask,
  BilibiliVideoInfo,
} from "./lib/bilibili";

const PluginAudioDownloads = lazy(() => import("./PluginAudioDownloads"));

const QUALITY_OPTIONS: BilibiliAudioQuality[] = ["64k", "128k", "192k", "320k"];
const FORMAT_OPTIONS: BilibiliDownloadFormat[] = ["m4a"];
const SETTINGS_KEY = "bilibiliDownloadSettings";
const HISTORY_KEY = "bilibiliDownloadHistory";
const HISTORY_LIMIT = 50;

const DEFAULT_SETTINGS: BilibiliDownloadSettings = {
  directory: "",
  maxConcurrent: 3,
  fileNameTemplate: "{title} - {artist}",
};

function formatBytes(value?: number) {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "—";
  if (value >= 1 << 30) return `${(value / (1 << 30)).toFixed(2)} GB`;
  if (value >= 1 << 20) return `${(value / (1 << 20)).toFixed(1)} MB`;
  if (value >= 1 << 10) return `${Math.round(value / (1 << 10))} KB`;
  return `${Math.round(value)} B`;
}

function formatSpeed(value?: number) {
  return value && value > 0 ? `${formatBytes(value)}/s` : "—";
}

function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "00:00";
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${String(rest).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

function previewFileName(template: string, video: BilibiliVideoInfo, format: BilibiliDownloadFormat) {
  const firstPage = video.pages[0];
  const name = template
    .replaceAll("{title}", video.title)
    .replaceAll("{artist}", video.artist)
    .replaceAll("{page}", firstPage ? `P${firstPage.page}` : "");
  return `${name.replace(/[\\/:*?"<>|]+/g, "_").trim() || "bilibili-audio"}.${format}`;
}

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
    if (mediaMode === "plugin") return <>
      <div className="plugin-audio-controls">
        <button className="secondary-button" aria-pressed={!pluginDownloads} onClick={() => setPluginDownloads(false)}>
          {language === "en" ? "Legacy Bilibili history" : "旧版 Bilibili 记录"}
        </button>
        <button className="secondary-button" aria-pressed={pluginDownloads} onClick={() => setPluginDownloads(true)}>
          {language === "en" ? "Plugin audio downloads" : "插件音频下载"}
        </button>
      </div>
      {!pluginDownloads ? <BilibiliHistoryArchive language={language} />
        : pluginStatus !== "ready" ? unavailable(pluginStatus)
        : <Suspense fallback={null}><PluginAudioDownloads language={language} onOpenPlugins={onOpenPlugins} /></Suspense>}
    </>;
  }
  return <BilibiliDownloader language={language} />;
}

async function readBilibiliHistory() {
  const history = await readPreference<BilibiliDownloadHistoryEntry[]>(HISTORY_KEY);
  return Array.isArray(history) ? history.filter(entry => entry && typeof entry.id === "string") : [];
}

function BilibiliHistoryArchive({ language }: { language: string }) {
  const { t } = useTranslation(language);
  const [history, setHistory] = useState<BilibiliDownloadHistoryEntry[]>([]);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let disposed = false;
    void readBilibiliHistory().then(entries => {
      if (!disposed) setHistory(entries);
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, []);
  return <section className="downloader-page">
    <header><h1>{language === "en" ? "Legacy Bilibili history" : "旧版 Bilibili 记录"}</h1>
      <p>{language === "en" ? "Use Plugin audio downloads for new downloads." : "新下载请使用「插件音频下载」。"}</p>
    </header>
    <BilibiliHistory language={language} history={history} onReveal={path => {
      void revealBilibiliDownload(path).catch(() => setNotice(t("downloader.revealFailed")));
    }} />
    {notice && <p role="status">{notice}</p>}
  </section>;
}

function BilibiliHistory({ language, history, onReveal, onClear }: {
  language: string;
  history: BilibiliDownloadHistoryEntry[];
  onReveal: (path: string) => void;
  onClear?: () => void;
}) {
  const { t } = useTranslation(language);
  const formatTime = (ms: number) => new Date(ms).toLocaleString(language === "en" ? "en-US" : "zh-CN", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
  return <>
    <div className="downloader-section-heading">
      <h2>{t("downloader.history")}</h2>
      {history.length > 0 && onClear && <span className="downloader-queue-actions">
        <button onClick={onClear}>{t("downloader.historyClear")}</button>
      </span>}
    </div>
    {history.length ? <div className="downloader-card downloader-history">
      {history.map((entry) => <div className="downloader-history-row" key={entry.id}>
        <span className="downloader-history-meta">
          <strong>{entry.title}</strong>
          <small>{entry.artist} · {t(`downloader.quality.${entry.quality}`)} · {entry.format.toUpperCase()} · {formatTime(entry.completedAtMs)}</small>
        </span>
        {entry.savedPath && <button className="downloader-history-reveal" onClick={() => onReveal(entry.savedPath!)}>{t("downloader.action.reveal")}</button>}
      </div>)}
    </div> : <div className="downloader-empty"><strong>{t("downloader.historyEmpty")}</strong></div>}
  </>;
}

function BilibiliDownloader({ language }: { language: string }) {
  const { t } = useTranslation(language);
  const mock = isBilibiliBackendMock();

  const [input, setInput] = useState("");
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState("");
  const [video, setVideo] = useState<BilibiliVideoInfo>();
  const [selectedCids, setSelectedCids] = useState<Set<number>>(new Set());
  const [quality, setQuality] = useState<BilibiliAudioQuality>("192k");
  const [format, setFormat] = useState<BilibiliDownloadFormat>("m4a");
  const [tasks, setTasks] = useState<BilibiliDownloadTask[]>([]);
  const [settings, setSettings] = useState<BilibiliDownloadSettings>(DEFAULT_SETTINGS);
  const [history, setHistory] = useState<BilibiliDownloadHistoryEntry[]>([]);
  const [notice, setNotice] = useState("");

  // 偏好与历史恢复
  useEffect(() => {
    let disposed = false;
    void Promise.all([
      readPreference<BilibiliDownloadSettings>(SETTINGS_KEY),
      readBilibiliHistory(),
    ]).then(([savedSettings, savedHistory]) => {
      if (disposed) return;
      if (savedSettings) setSettings({ ...DEFAULT_SETTINGS, ...savedSettings });
      setHistory(savedHistory);
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, []);

  // 挂载时同步后端队列（后端未就绪时静默失败，仅影响 Tauri 环境）
  useEffect(() => {
    let disposed = false;
    void listBilibiliDownloads().then((records) => {
      if (!disposed && records.length) setTasks((current) => {
        const known = new Set(current.map((task) => task.id));
        return [...current, ...records.filter((record) => !known.has(record.id))];
      });
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, []);

  // 下载进度事件订阅
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onBilibiliDownloadProgress((event) => {
      setTasks((current) => current.map((task) => {
        if (task.id !== event.id) return task;
        const next: BilibiliDownloadTask = { ...task, ...event };
        if (event.status === "completed" && task.status !== "completed") {
          const entry: BilibiliDownloadHistoryEntry = {
            id: next.id,
            title: next.title,
            artist: next.artist,
            quality: next.quality,
            format: next.format,
            savedPath: next.savedPath,
            completedAtMs: Date.now(),
          };
          setHistory((items) => {
            const updated = [entry, ...items.filter((item) => item.id !== entry.id)].slice(0, HISTORY_LIMIT);
            void writePreference(HISTORY_KEY, updated);
            return updated;
          });
        }
        return next;
      }));
    }).then((dispose) => { unlisten = dispose; }).catch(() => undefined);
    return () => { unlisten?.(); };
  }, []);

  // 通知自动消散
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const updateSettings = (patch: Partial<BilibiliDownloadSettings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      void writePreference(SETTINGS_KEY, next);
      return next;
    });
  };

  const patchTask = (id: string, patch: Partial<BilibiliDownloadTask>) => {
    setTasks((current) => current.map((task) => task.id === id ? { ...task, ...patch } : task));
  };

  const resolveLink = async () => {
    const value = input.trim();
    if (!value || resolving) return;
    setResolving(true);
    setResolveError("");
    setVideo(undefined);
    try {
      const info = await resolveBilibiliVideo(value);
      setVideo(info);
      setSelectedCids(new Set(info.pages.map((page) => page.cid)));
    } catch {
      setResolveError(t("downloader.resolveFailed"));
    } finally {
      setResolving(false);
    }
  };

  const pasteFromClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setInput(text.trim());
    } catch {
      setNotice(t("downloader.resolveFailed"));
    }
  };

  const togglePage = (cid: number) => {
    setSelectedCids((current) => {
      const next = new Set(current);
      if (next.has(cid)) next.delete(cid); else next.add(cid);
      return next;
    });
  };

  const invertPages = () => {
    if (!video) return;
    setSelectedCids((current) => {
      const next = new Set<number>();
      for (const page of video.pages) if (!current.has(page.cid)) next.add(page.cid);
      return next;
    });
  };

  const enqueueSelected = () => {
    if (!video) return;
    const pages = video.pages.filter((page) => selectedCids.has(page.cid));
    if (!pages.length) return;
    const activeKeys = new Set(
      tasks
        .filter((task) => task.status === "queued" || task.status === "downloading" || task.status === "paused")
        .map((task) => `${task.bvid}:${task.cid}`),
    );
    const fresh: BilibiliDownloadTask[] = [];
    for (const page of pages) {
      if (activeKeys.has(`${video.bvid}:${page.cid}`)) continue;
      fresh.push({
        id: crypto.randomUUID(),
        bvid: video.bvid,
        cid: page.cid,
        page: page.page,
        title: video.pages.length > 1 && page.title !== video.title ? `${video.title} - ${page.title}` : video.title,
        artist: video.artist,
        coverUrl: video.coverUrl || undefined,
        duration: page.duration,
        quality,
        format,
        status: "queued",
        progress: 0,
        speedBps: 0,
        downloadedBytes: 0,
        createdAtMs: Date.now(),
      });
    }
    if (!fresh.length) {
      setNotice(t("downloader.duplicateSkipped", { count: pages.length }));
      return;
    }
    setTasks((current) => [...current, ...fresh]);
    for (const task of fresh) {
      void startBilibiliDownload(task, settings).catch((error: unknown) => {
        patchTask(task.id, { status: "failed", error: error instanceof Error ? error.message : String(error ?? "") });
      });
    }
    setNotice(t("downloader.enqueued", { count: fresh.length }));
  };

  const pauseTask = (task: BilibiliDownloadTask) => {
    patchTask(task.id, { status: "paused", speedBps: 0 });
    void pauseBilibiliDownload(task.id).catch(() => undefined);
  };

  const resumeTask = (task: BilibiliDownloadTask) => {
    patchTask(task.id, { status: "downloading" });
    void resumeBilibiliDownload(task.id).catch(() => patchTask(task.id, { status: "paused" }));
  };

  const cancelTask = (task: BilibiliDownloadTask) => {
    patchTask(task.id, { status: "canceled", speedBps: 0 });
    void cancelBilibiliDownload(task.id).catch(() => undefined);
  };

  const retryTask = (task: BilibiliDownloadTask) => {
    patchTask(task.id, { status: "downloading", progress: 0, downloadedBytes: 0, error: undefined });
    void retryBilibiliDownload(task.id).catch((error: unknown) => {
      patchTask(task.id, { status: "failed", error: error instanceof Error ? error.message : String(error ?? "") });
    });
  };

  const removeTask = (task: BilibiliDownloadTask) => {
    if (task.status === "queued" || task.status === "downloading" || task.status === "paused") {
      void cancelBilibiliDownload(task.id).catch(() => undefined);
    }
    setTasks((current) => current.filter((item) => item.id !== task.id));
  };

  const revealTask = (path?: string) => {
    if (!path) return;
    void revealBilibiliDownload(path).catch(() => setNotice(t("downloader.revealFailed")));
  };

  const startAll = () => {
    for (const task of tasks) {
      if (task.status === "paused" || task.status === "queued") resumeTask(task);
    }
  };

  const pauseAll = () => {
    for (const task of tasks) {
      if (task.status === "downloading") pauseTask(task);
    }
  };

  const clearFinished = () => {
    setTasks((current) => current.filter((task) => task.status !== "completed" && task.status !== "canceled"));
  };

  const clearHistory = () => {
    setHistory([]);
    void writePreference(HISTORY_KEY, []);
    setNotice(t("downloader.historyCleared"));
  };

  const chooseDirectory = async () => {
    try {
      const selected = await chooseBilibiliDownloadDirectory(t("downloader.chooseDirectoryTitle"));
      if (selected) updateSettings({ directory: selected });
    } catch {
      setNotice(t("downloader.directoryFailed"));
    }
  };

  const activeCount = tasks.filter((task) => task.status === "downloading" || task.status === "queued").length;
  const finishedCount = tasks.filter((task) => task.status === "completed" || task.status === "canceled").length;

  return <section className="downloader-page">
    <header className="downloader-hero">
      <div className="downloader-hero-title">
        <p className="section-kicker">{t("downloader.kicker")}</p>
        <h1>{t("downloader.title")}</h1>
        <p className="downloader-subtitle">{t("downloader.subtitle")}</p>
      </div>
      {mock && <div className="downloader-preview-banner" role="note">
        <strong>{t("downloader.previewBadge")}</strong>
        <span>{t("downloader.previewHint")}</span>
      </div>}
    </header>

    <div className="downloader-card downloader-resolve">
      <div className="downloader-input-row">
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") void resolveLink(); }}
          placeholder={t("downloader.inputPlaceholder")}
          aria-label={t("downloader.inputPlaceholder")}
        />
        <button className="secondary-button" onClick={() => { void pasteFromClipboard(); }}>{t("downloader.paste")}</button>
        <button className="primary-button downloader-resolve-button" disabled={!input.trim() || resolving} onClick={() => { void resolveLink(); }}>
          {resolving ? t("downloader.resolving") : t("downloader.resolve")}
        </button>
      </div>
      <p className="downloader-hint">{t("downloader.inputHint")}</p>
      {resolveError && <p className="downloader-error" role="alert">{resolveError}</p>}
    </div>

    {video && <div className="downloader-card downloader-video-card">
      <div className="downloader-video">
        <span className="downloader-video-cover" aria-hidden="true">
          {video.coverUrl ? <img src={video.coverUrl} alt="" /> : <i>▶</i>}
        </span>
        <div className="downloader-video-meta">
          <strong>{video.title}</strong>
          <small>{video.artist} · {video.bvid} · {formatClock(video.duration)} · {t("downloader.pageCount", { count: video.pages.length })}</small>
        </div>
      </div>

      {video.pages.length > 1 && <div className="downloader-pages-block">
        <div className="downloader-block-heading">
          <span>{t("downloader.pagesSelected", { count: selectedCids.size, total: video.pages.length })}</span>
          <span className="downloader-block-actions">
            <button onClick={() => setSelectedCids(new Set(video.pages.map((page) => page.cid)))}>{t("downloader.selectAll")}</button>
            <button onClick={invertPages}>{t("downloader.selectInvert")}</button>
          </span>
        </div>
        <div className="downloader-pages">
          {video.pages.map((page) => <label key={page.cid} className={selectedCids.has(page.cid) ? "downloader-page-item selected" : "downloader-page-item"}>
            <input type="checkbox" checked={selectedCids.has(page.cid)} onChange={() => togglePage(page.cid)} />
            <span className="downloader-page-index">P{page.page}</span>
            <span className="downloader-page-title">{page.title}</span>
            <span className="downloader-page-duration">{formatClock(page.duration)}</span>
          </label>)}
        </div>
      </div>}

      <div className="downloader-options">
        <div className="downloader-option-group">
          <span className="downloader-option-label">{t("downloader.quality")}</span>
          <div className="downloader-chips">
            {QUALITY_OPTIONS.map((option) => <button key={option} className={quality === option ? "downloader-chip active" : "downloader-chip"} onClick={() => setQuality(option)}>{t(`downloader.quality.${option}`)}</button>)}
          </div>
          <small className="downloader-option-hint">{t("downloader.qualityVipHint")}</small>
        </div>
        <div className="downloader-option-group">
          <span className="downloader-option-label">{t("downloader.format")}</span>
          <div className="downloader-chips">
            {FORMAT_OPTIONS.map((option) => <button key={option} className={format === option ? "downloader-chip active" : "downloader-chip"} onClick={() => setFormat(option)}>{t(`downloader.format.${option}`)}</button>)}
          </div>
          <small className="downloader-option-hint">{previewFileName(settings.fileNameTemplate, video, format)}</small>
        </div>
      </div>

      <footer className="downloader-video-footer">
        <button className="primary-button" disabled={!selectedCids.size} onClick={enqueueSelected}>{t("downloader.enqueue", { count: selectedCids.size })}</button>
      </footer>
    </div>}

    <div className="downloader-section-heading">
      <h2>{t("downloader.queue")}{tasks.length > 0 && <span className="downloader-count">{t("downloader.queueCount", { count: tasks.length })}</span>}</h2>
      {tasks.length > 0 && <span className="downloader-queue-actions">
        <button onClick={startAll} disabled={!tasks.some((task) => task.status === "paused" || task.status === "queued")}>{t("downloader.startAll")}</button>
        <button onClick={pauseAll} disabled={!tasks.some((task) => task.status === "downloading")}>{t("downloader.pauseAll")}</button>
        <button onClick={clearFinished} disabled={!finishedCount}>{t("downloader.clearFinished")}</button>
      </span>}
    </div>
    {tasks.length ? <div className="downloader-card downloader-queue">
      {tasks.map((task) => <div className={`downloader-task status-${task.status}`} key={task.id}>
        <span className="downloader-task-cover" aria-hidden="true">{task.coverUrl ? <img src={task.coverUrl} alt="" /> : "♫"}</span>
        <span className="downloader-task-meta">
          <span className="downloader-task-title">
            <strong>{task.title}</strong>
            <i className={`downloader-status-badge badge-${task.status}`}>{t(`downloader.status.${task.status}`)}</i>
          </span>
          <small>{task.artist} · {t(`downloader.quality.${task.quality}`)} · {task.format.toUpperCase()} · {formatClock(task.duration)}</small>
          {task.error && <small className="downloader-task-error">{task.error}</small>}
        </span>
        <span className="downloader-task-progress">
          <span className="downloader-progress-track"><span className="downloader-progress-fill" style={{ width: `${Math.round(task.progress * 100)}%` }} /></span>
          <span className="downloader-progress-stats">
            <b>{Math.round(task.progress * 100)}%</b>
            <span>{task.status === "downloading" ? formatSpeed(task.speedBps) : t(`downloader.status.${task.status}`)}</span>
            <span>{formatBytes(task.downloadedBytes)} / {formatBytes(task.totalBytes)}</span>
          </span>
        </span>
        <span className="downloader-task-actions">
          {task.status === "downloading" && <button onClick={() => pauseTask(task)}>{t("downloader.action.pause")}</button>}
          {task.status === "paused" && <button onClick={() => resumeTask(task)}>{t("downloader.action.resume")}</button>}
          {(task.status === "downloading" || task.status === "paused" || task.status === "queued") && <button onClick={() => cancelTask(task)}>{t("downloader.action.cancel")}</button>}
          {(task.status === "failed" || task.status === "canceled") && <button onClick={() => retryTask(task)}>{t("downloader.action.retry")}</button>}
          {task.status === "completed" && task.savedPath && <button onClick={() => revealTask(task.savedPath)}>{t("downloader.action.reveal")}</button>}
          {(task.status === "completed" || task.status === "failed" || task.status === "canceled") && <button onClick={() => removeTask(task)}>{t("downloader.action.remove")}</button>}
        </span>
      </div>)}
    </div> : <div className="downloader-empty"><strong>{t("downloader.queueEmpty")}</strong></div>}

    <div className="downloader-section-heading"><h2>{t("downloader.settings")}</h2></div>
    <div className="downloader-card downloader-settings">
      <div className="setting-row">
        <span><strong>{t("downloader.directory")}</strong><small>{settings.directory || t("downloader.directoryUnset")}</small></span>
        <button className="secondary-button" onClick={() => { void chooseDirectory(); }}>{t("downloader.chooseDirectory")}</button>
      </div>
      <label className="setting-row">
        <span><strong>{t("downloader.maxConcurrent")}</strong><small>{t("downloader.maxConcurrentDesc")}</small></span>
        <select value={settings.maxConcurrent} onChange={(event) => updateSettings({ maxConcurrent: Number(event.target.value) })}>
          {[1, 2, 3, 4, 5].map((count) => <option key={count} value={count}>{t("downloader.maxConcurrentUnit", { count })}</option>)}
        </select>
      </label>
      <div className="setting-row downloader-template-row">
        <span><strong>{t("downloader.fileNameTemplate")}</strong><small>{t("downloader.fileNameTemplateHint")}</small></span>
        <input value={settings.fileNameTemplate} onChange={(event) => updateSettings({ fileNameTemplate: event.target.value })} spellCheck={false} />
      </div>
    </div>

    <BilibiliHistory language={language} history={history} onReveal={revealTask} onClear={clearHistory} />

    {activeCount > 0 && <div className="downloader-live-dot" aria-hidden="true" />}
    {notice && <p className="downloader-notice" role="status">{notice}</p>}
  </section>;
}
