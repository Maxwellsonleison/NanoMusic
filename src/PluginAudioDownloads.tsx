import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { listenForPluginQueryExpiry, pluginSourceScope, queryHasCurrentScope, themeManager, type PluginQuery } from "./extensions/manager/themeManager";
import limits from "./extensions/contracts/plugin-api2-limits.json";
import { readPreference, writePreference } from "./lib/preferences";

type Quality = { id: string; label: string; format: string };
type Item = { id: string; title: string; artist: string; qualities: Quality[] };
type Review = { proof: string; directory: string; items: { title: string; artist: string; quality: Quality }[] };
type Task = {
  id: string;
  title: string;
  artist?: string;
  filename?: string;
  quality: Quality;
  state: string;
  reason?: string;
  downloaded: number;
  total?: number;
  directory?: string;
  savedPath?: string;
  replacementFor?: string | null;
  discardable?: boolean;
  packageId?: string;
  sourceMissing?: boolean;
};
type ContinueResult = { id: string; accepted: boolean; error?: { code: string; message: string } };
type NamingMode = "raw" | "episode" | "regex";
type NamingRule = {
  mode: NamingMode;
  pattern: string;
  replacement: string;
};

const DOWNLOAD_DIR_KEY = "pluginAudioDownloadDir";
const NAMING_RULE_KEY = "pluginAudioNamingRule";
const DEFAULT_NAMING_RULE: NamingRule = {
  mode: "raw",
  pattern: "·\\s*(?:\\d+[.\\s、_\\-]*)?(.+)$",
  replacement: "",
};
const SAMPLE_ANTHOLOGY_TITLE = "【任然歌曲全集】最神秘的歌者任然 最高音质 144首音乐合集 · 001. 任然-飞鸟和蝉";
const ACTIVE_STATES = new Set(["queued", "preparing", "transferring", "stopping", "publishing"]);

function sanitizeFilenamePreview(raw: string) {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  return cleaned || "Audio";
}

function applyNamingRule(title: string, rule: NamingRule): { stem: string; error?: string } {
  const trimmed = title.trim();
  if (!trimmed) return { stem: "Audio" };
  if (rule.mode === "raw") {
    return { stem: sanitizeFilenamePreview(trimmed) };
  }
  if (rule.mode === "episode") {
    const segments = trimmed.split(/\s*[·•]\s*/).filter(Boolean);
    const tail = segments.length > 1 ? segments[segments.length - 1] : trimmed;
    const stripped = tail.replace(/^(?:(?:[Pp]\d+|第\s*\d+\s*[集话期Pp]?|\d{1,4})\s*[.、_\-：:\s]+)+/, "").trim();
    return { stem: sanitizeFilenamePreview(stripped || tail || trimmed) };
  }
  const pattern = rule.pattern.trim();
  if (!pattern) {
    return { stem: sanitizeFilenamePreview(trimmed) };
  }
  try {
    const regex = new RegExp(pattern);
    const match = regex.exec(trimmed);
    if (!match) {
      return { stem: sanitizeFilenamePreview(trimmed) };
    }
    const replacement = rule.replacement.trim();
    let extracted: string;
    if (replacement) {
      extracted = replacement.replace(/\$(\d+|&)/g, (_, token: string) => {
        if (token === "&") return match[0] ?? "";
        const index = Number(token);
        return Number.isFinite(index) ? (match[index] ?? "") : "";
      });
    } else {
      extracted = match[1] ?? match[0] ?? trimmed;
    }
    return { stem: sanitizeFilenamePreview(extracted.trim() || trimmed) };
  } catch (error) {
    return {
      stem: sanitizeFilenamePreview(trimmed),
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function needsRecovery(task: Task) {
  return !task.sourceMissing && task.state === "paused" && ["RESTART_REQUIRED", "INCOMPATIBLE"].includes(task.reason ?? "");
}

function canContinue(task: Task) {
  return task.state === "paused" && task.reason !== "RESTART_REQUIRED"
    && (!task.sourceMissing || task.reason === "PUBLICATION_PENDING");
}

function request<T>(op: string, values: Record<string, unknown> = {}) {
  return invoke<T>("theme_repository", { request: { op, ...values } });
}

function messageOf(error: unknown) {
  return error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
}

function codeOf(error: unknown) {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function formatBytes(value?: number) {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "";
  if (value >= 1 << 30) return `${(value / (1 << 30)).toFixed(2)} GB`;
  if (value >= 1 << 20) return `${(value / (1 << 20)).toFixed(1)} MB`;
  if (value >= 1 << 10) return `${Math.round(value / (1 << 10))} KB`;
  return `${Math.round(value)} B`;
}

function formatSpeed(bps?: number) {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return "";
  return `${formatBytes(bps)}/s`;
}

function compactPath(path: string) {
  if (!path) return "";
  const normalized = path.replace(/^\/Users\/[^/]+/, "~").replace(/^C:\\Users\\[^\\]+/i, "~");
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return normalized;
  return `${parts[0]}/…/${parts.slice(-2).join("/")}`;
}

export default function PluginAudioDownloads({ language, onOpenPlugins }: { language: string; onOpenPlugins: () => void }) {
  const t = (zh: string, en: string) => language === "en" ? en : zh;
  const snapshot = useSyncExternalStore(themeManager.subscribe, () => themeManager.snapshot);
  const sources = snapshot.state.safeMode || snapshot.readOnly ? [] : snapshot.state.packages.flatMap(entry => {
    if (!entry.enabled || entry.sourceRetry || entry.quarantined || !entry.current) return [];
    return (snapshot.reports[entry.current]?.plugin?.contributions ?? []).flatMap(source =>
      source.type === "source.download" ? [{
        key: `${entry.id}/${source.id}`, package: entry.id, id: source.id,
        name: source.name[language] ?? source.name.en ?? Object.values(source.name)[0] ?? source.id,
      }] : []);
  });

  const [sourceKey, setSourceKey] = useState("");
  const source = sources.find(entry => entry.key === sourceKey) ?? sources[0];
  const [downloadDir, setDownloadDir] = useState("");
  const [namingRule, setNamingRule] = useState<NamingRule>(DEFAULT_NAMING_RULE);
  const [namingOpen, setNamingOpen] = useState(false);
  const [input, setInput] = useState("");
  const [recovery, setRecovery] = useState<Task>();
  const packageId = recovery?.packageId ?? source?.package;
  const scope = pluginSourceScope(snapshot, packageId);
  const inputRef = useRef<HTMLInputElement>(null);

  const [items, setItems] = useState<Item[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [qualities, setQualities] = useState<Record<string, string>>({});
  const [queuedItems, setQueuedItems] = useState<Set<string>>(new Set());
  const [downloadingItemId, setDownloadingItemId] = useState<string | null>(null);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [speeds, setSpeeds] = useState<Record<string, number>>({});
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone?: "info" | "error" | "success" }>();

  const speedSamples = useRef(new Map<string, { bytes: number; at: number }>());
  const seenCompletedRef = useRef<Set<string> | null>(null);
  const query = useRef<PluginQuery | undefined>(undefined);
  const cancellation = useRef<Promise<void>>(Promise.resolve());
  const revision = useRef(0);
  const pollNowRef = useRef<() => void>(() => undefined);

  const installed = new Set(snapshot.state.packages.filter(entry => entry.api2).map(entry => entry.id));
  const taskRows = tasks.map(task => ({ ...task, sourceMissing: !!task.packageId && !installed.has(task.packageId) }));
  const activeTasks = taskRows.filter(task => ["queued", "preparing", "transferring"].includes(task.state));
  const resumableTasks = taskRows.filter(canContinue);
  const completedCount = taskRows.filter(task => task.state === "completed").length;

  const selectedCount = items.filter(item => selectedIds.has(item.id)).length;
  const maxSelectable = Math.min(items.length, limits.downloadBatch);
  const allSelected = maxSelectable > 0 && selectedCount >= maxSelectable;

  // Auto-dismiss transient info/success notices so the layout stays quiet.
  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const timer = window.setTimeout(() => setNotice(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Keep sourceKey synced with available sources automatically.
  useEffect(() => {
    if (!sources.length) {
      if (sourceKey) setSourceKey("");
      return;
    }
    if (!sourceKey || !sources.some(entry => entry.key === sourceKey)) {
      setSourceKey(sources[0].key);
    }
  }, [sources, sourceKey]);

  // Load saved download directory, naming rule, or initialize OS default folder once.
  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const savedRule = await readPreference<NamingRule>(NAMING_RULE_KEY);
        if (!disposed && savedRule && ["raw", "episode", "regex"].includes(savedRule.mode)) {
          setNamingRule({
            mode: savedRule.mode,
            pattern: typeof savedRule.pattern === "string" ? savedRule.pattern : DEFAULT_NAMING_RULE.pattern,
            replacement: typeof savedRule.replacement === "string" ? savedRule.replacement : "",
          });
        }
      } catch {
        // Ignore preference read errors.
      }
      try {
        const saved = await readPreference<string>(DOWNLOAD_DIR_KEY);
        if (!disposed && typeof saved === "string" && saved.trim()) {
          setDownloadDir(saved.trim());
          return;
        }
      } catch {
        // Fall back to default directory below.
      }
      try {
        const result = await request<{ directory?: string }>("audioDefaultDirectory");
        if (!disposed && result?.directory) {
          setDownloadDir(result.directory);
        }
      } catch {
        // Non-desktop or unavailable; picker will be prompted on first download.
      }
    })();
    return () => { disposed = true; };
  }, []);

  function updateNamingRule(patch: Partial<NamingRule>) {
    setNamingRule(prev => {
      const next = { ...prev, ...patch };
      void writePreference(NAMING_RULE_KEY, next).catch(() => undefined);
      return next;
    });
  }

  function cancel() {
    revision.current += 1;
    const current = query.current;
    query.current = undefined;
    if (current) cancellation.current = request<void>("audioCancel", { query: current.id }).catch(() => undefined);
    return cancellation.current;
  }

  useEffect(() => () => { void cancel(); }, []);

  useEffect(() => {
    if (query.current && !queryHasCurrentScope(query.current)) {
      clear();
      setNotice({
        text: t("音频来源状态已变化，请重新解析链接。", "Audio source changed. Resolve the link again."),
        tone: "info",
      });
    }
  }, [snapshot, language]);

  // Adaptive polling for live task progress, speed estimation, and auto library sync on completion.
  const refreshTasks = useCallback(async () => {
    const next = await request<Task[]>("audioTasks", { offset });
    const now = Date.now();
    const nextSpeeds: Record<string, number> = {};
    const liveIds = new Set<string>();
    const currentCompleted = new Set<string>();

    for (const task of next) {
      if (task.state === "completed") {
        currentCompleted.add(task.id);
      }
      if (task.state === "transferring") {
        liveIds.add(task.id);
        const prev = speedSamples.current.get(task.id);
        if (prev && now > prev.at && task.downloaded >= prev.bytes) {
          const dt = (now - prev.at) / 1000;
          const delta = task.downloaded - prev.bytes;
          if (dt >= 0.2 && delta > 0) {
            nextSpeeds[task.id] = delta / dt;
          }
        }
        speedSamples.current.set(task.id, { bytes: task.downloaded, at: now });
      }
    }
    for (const key of Array.from(speedSamples.current.keys())) {
      if (!liveIds.has(key)) speedSamples.current.delete(key);
    }

    if (seenCompletedRef.current === null) {
      seenCompletedRef.current = currentCompleted;
    } else {
      let hasNewlyCompleted = false;
      for (const id of currentCompleted) {
        if (!seenCompletedRef.current.has(id)) {
          seenCompletedRef.current.add(id);
          hasNewlyCompleted = true;
        }
      }
      if (hasNewlyCompleted) {
        window.dispatchEvent(new Event("nanomusic:library-sync-requested"));
      }
    }

    setTasks(next);
    setSpeeds(nextSpeeds);
    return next;
  }, [offset]);

  useEffect(() => {
    let closed = false;
    let timer: number | undefined;
    const scheduleNext = (list: Task[]) => {
      if (closed) return;
      const hasActive = list.some(task => ACTIVE_STATES.has(task.state));
      timer = window.setTimeout(() => void runPoll(), hasActive ? 380 : 1400);
    };
    const runPoll = async () => {
      window.clearTimeout(timer);
      try {
        const next = await refreshTasks();
        scheduleNext(next);
      } catch (error) {
        if (!closed) {
          setNotice({ text: messageOf(error), tone: "error" });
          timer = window.setTimeout(() => void runPoll(), 2000);
        }
      }
    };
    pollNowRef.current = () => { void runPoll(); };
    void runPoll();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      pollNowRef.current = () => undefined;
    };
  }, [refreshTasks]);

  function clear() {
    const stopped = cancel();
    setItems([]);
    setHasMore(false);
    setSelectedIds(new Set());
    setQualities({});
    setQueuedItems(new Set());
    setBusy(false);
    setResolving(false);
    setDownloadingItemId(null);
    return stopped;
  }

  useEffect(() => listenForPluginQueryExpiry(token => {
    if (query.current?.id !== token) return;
    query.current = undefined;
    clear();
    setNotice({
      text: t("解析结果已过期，请重新解析。", "These results have expired. Resolve the link again."),
      tone: "info",
    });
  }), [language]);

  async function perform(work: (current: () => boolean) => Promise<void>, activeQuery?: PluginQuery) {
    const id = ++revision.current;
    const current = () => revision.current === id && (!activeQuery || queryHasCurrentScope(activeQuery));
    setBusy(true);
    setNotice(undefined);
    try {
      await work(current);
    } catch (error) {
      if (current()) setNotice({ text: messageOf(error), tone: "error" });
      void themeManager.mutate("snapshot").catch(() => undefined);
    } finally {
      if (revision.current === id) {
        setBusy(false);
        setResolving(false);
        setDownloadingItemId(null);
      }
    }
  }

  async function pickDownloadFolder(): Promise<string | undefined> {
    try {
      const result = await request<{ directory?: string } | null>("audioPickDirectory", { english: language === "en" });
      if (result?.directory) {
        setDownloadDir(result.directory);
        await writePreference(DOWNLOAD_DIR_KEY, result.directory).catch(() => undefined);
        return result.directory;
      }
    } catch (error) {
      setNotice({ text: messageOf(error), tone: "error" });
    }
    return undefined;
  }

  async function ensureDownloadDirectory(): Promise<string | undefined> {
    if (downloadDir.trim()) return downloadDir.trim();
    try {
      const fallback = await request<{ directory?: string }>("audioDefaultDirectory");
      if (fallback?.directory) {
        setDownloadDir(fallback.directory);
        return fallback.directory;
      }
    } catch {
      // Fall through to folder picker.
    }
    return pickDownloadFolder();
  }

  function resolve(more: boolean) {
    if (!packageId || !scope || !input.trim() || busy) return;
    const active = more ? query.current : { id: crypto.randomUUID(), packageId, scope };
    if (!active || !queryHasCurrentScope(active)) return;
    const stopped = more ? undefined : clear();
    setResolving(true);
    return perform(async current => {
      if (stopped) await stopped;
      if (!current()) return;
      query.current = active;
      const token = active.id;
      const op = more ? "audioNext" : recovery ? "audioRecover" : "audioResolve";
      const args = more ? { query: token } : recovery
        ? { query: token, id: recovery.id, input: input.trim() }
        : { query: token, package: source?.package, source: source?.id, input: input.trim() };
      const result = await request<{ items: Item[]; hasMore: boolean }>(op, args);
      void themeManager.mutate("snapshot").catch(() => undefined);
      if (current()) {
        setItems(result.items);
        setHasMore(result.hasMore);
        setQualities(prev => {
          const next = { ...prev };
          for (const item of result.items) {
            if (!next[item.id] && item.qualities[0]) {
              next[item.id] = item.qualities[0].id;
            }
          }
          return next;
        });
        if (!more && result.items.length === 1) {
          setSelectedIds(new Set([result.items[0].id]));
        }
        if (!result.items.length) {
          setNotice({
            text: recovery
              ? t("未在结果中找到原音轨，请检查链接或加载更多。", "Original track not found in these results. Check the link or load more.")
              : t("未解析到可下载的音轨，请检查链接是否正确。", "No downloadable audio found. Check the link and try again."),
            tone: "info",
          });
        }
      }
    }, active);
  }

  function startDownload(targetItems: Item[], singleItemId?: string) {
    const active = query.current;
    if (!active || !queryHasCurrentScope(active) || !targetItems.length || busy) return;
    const bounded = targetItems.slice(0, limits.downloadBatch);
    const selections = bounded.map(item => ({
      itemId: item.id,
      qualityId: qualities[item.id] ?? item.qualities[0].id,
      filename: applyNamingRule(item.title, namingRule).stem,
    }));
    if (singleItemId) setDownloadingItemId(singleItemId);
    return perform(async current => {
      const targetDir = await ensureDownloadDirectory();
      if (!targetDir) return;
      let plan: Review;
      try {
        plan = await request<Review>("audioPropose", {
          query: active.id,
          selections,
          english: language === "en",
          directory: targetDir,
        });
      } catch (error) {
        if (!current()) return;
        const code = codeOf(error);
        if (code === "UNSUPPORTED_DOWNLOAD_VOLUME") {
          setNotice({
            text: t("当前保存目录所在磁盘格式不支持安全下载，请点击「更改」换一个本地文件夹。",
              "The selected folder's filesystem is unsupported. Click Change to pick another local folder."),
            tone: "error",
          });
          return;
        }
        if (code === "CANCELLED") {
          clear();
          setNotice({ text: t("解析已过期，请重新解析链接。", "Results expired. Resolve the link again."), tone: "info" });
          return;
        }
        throw error;
      }

      if (!current()) return;
      const operationId = crypto.randomUUID();
      try {
        const ids = await request<string[]>("audioConfirm", { operationId, proof: plan.proof });
        if (!current()) return;
        if (recovery) {
          clear();
          setRecovery(undefined);
        } else {
          const downloadedIds = new Set(bounded.map(item => item.id));
          setQueuedItems(prev => {
            const next = new Set(prev);
            for (const id of downloadedIds) next.add(id);
            return next;
          });
          setSelectedIds(prev => {
            const next = new Set(prev);
            for (const id of downloadedIds) next.delete(id);
            return next;
          });
        }
        setOffset(0);
        setNotice({
          text: ids.length === 1
            ? t(`已加入下载：${bounded[0].title}`, `Queued: ${bounded[0].title}`)
            : t(`已开始下载 ${ids.length} 首音频`, `Started ${ids.length} downloads`),
          tone: "success",
        });
        pollNowRef.current();
      } catch (error) {
        if (!current()) return;
        const code = codeOf(error);
        if (code === "CANCELLED") {
          clear();
          setNotice({ text: t("解析已过期，请重新解析链接。", "Results expired. Resolve the link again."), tone: "info" });
          return;
        }
        throw error;
      }
    }, active);
  }

  function startRecovery(task: Task) {
    clear();
    setRecovery(task);
    setInput("");
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function continueAllPaused() {
    if (!resumableTasks.length || busy) return;
    return perform(async current => {
      const results = await request<ContinueResult[]>("audioContinueBatch", { ids: resumableTasks.map(task => task.id) });
      if (!current()) return;
      const accepted = results.filter(result => result.accepted).length;
      const failed = results.filter(result => !result.accepted);
      if (failed.length) {
        const firstReason = failed[0].error?.message ?? t("部分任务无法继续", "Some tasks could not resume");
        setNotice({
          text: accepted > 0
            ? t(`已继续 ${accepted} 个任务，${failed.length} 个失败：${firstReason}`,
              `Resumed ${accepted} tasks; ${failed.length} failed: ${firstReason}`)
            : firstReason,
          tone: "error",
        });
      }
      pollNowRef.current();
    });
  }

  function pauseAllActive() {
    if (!activeTasks.length || busy) return;
    return perform(async () => {
      await Promise.allSettled(activeTasks.map(task => request("audioPause", { id: task.id })));
      pollNowRef.current();
    });
  }

  function discardTask(task: Task, keepFiles: boolean) {
    return perform(async current => {
      await request("audioDiscard", { id: task.id, keepFiles });
      if (current()) pollNowRef.current();
    });
  }

  function clearCompleted(taskId?: string) {
    return perform(async current => {
      await request("audioClearCompleted", taskId ? { id: taskId } : {});
      if (current()) {
        if (taskId) {
          seenCompletedRef.current?.delete(taskId);
        } else {
          seenCompletedRef.current?.clear();
          setOffset(0);
        }
        pollNowRef.current();
      }
    });
  }

  async function revealSavedFile(savedPath: string) {
    try {
      await invoke("reveal_bilibili_download", { path: savedPath });
    } catch (error) {
      setNotice({ text: messageOf(error), tone: "error" });
    }
  }

  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.slice(0, limits.downloadBatch).map(item => item.id)));
    }
  }

  const statusLabel: Record<string, string> = {
    queued: t("排队中", "Queued"),
    preparing: t("准备中", "Preparing"),
    transferring: t("下载中", "Downloading"),
    stopping: t("正在暂停", "Pausing"),
    paused: t("已暂停", "Paused"),
    publishing: t("正在保存", "Saving"),
    completed: t("已完成", "Completed"),
    attention: t("需处理", "Needs attention"),
  };

  const reasonLabel: Record<string, string> = {
    APP_RESTART: t("上次退出时中断", "Interrupted on restart"),
    USER_PAUSED: t("手动暂停", "Paused"),
    SOURCE_REVOKED: t("插件来源已停用", "Source disabled"),
    SOURCE_UPDATING: t("插件更新中暂停", "Paused for plugin update"),
    SAFE_MODE: t("安全模式已暂停", "Paused in Safe Mode"),
    RESTART_REQUIRED: t("资源或目录已变更，需重新解析", "Resource changed, resolve again"),
    INCOMPATIBLE: t("音轨数据已过期，需重新解析", "Locator expired, resolve again"),
    PUBLICATION_CONFLICT: t("目标文件已存在，请重试保存或仅移除记录", "File conflict; retry save or remove record"),
    PUBLICATION_PENDING: t("已下载完成，等待保存", "Downloaded, ready to save"),
    MEDIA_EXPIRED: t("下载地址已过期，点击继续刷新", "Link expired, click Resume to refresh"),
    MEDIA_TEMPORARY: t("网络波动，点击继续重试", "Network hiccup, click Resume"),
    MEDIA_RETRY_WAIT: t("网络波动，正在自动重试…", "Retrying automatically…"),
    AUTH_REQUIRED: t("该内容需要来源登录权限", "Source sign-in required"),
    DISK_FULL: t("磁盘空间不足", "Disk full"),
    DISCARD_PENDING: t("正在清理临时文件…", "Cleaning up…"),
    DISCARD_BLOCKED: t("临时文件无法自动删除", "Could not clean temp file"),
  };

  const faultedSource = !sources.length
    ? snapshot.state.packages.find(entry =>
      entry.api2 && (entry.quarantined || entry.sourceRetry) && entry.current
      && snapshot.reports[entry.current]?.plugin?.contributions.some(item => item.type === "source.download"),
    )
    : undefined;
  const faultManifest = faultedSource?.current ? snapshot.reports[faultedSource.current]?.plugin : undefined;

  const previewSample = items[0]?.title ?? SAMPLE_ANTHOLOGY_TITLE;
  const previewExt = items[0]?.qualities[0]?.format ?? "m4a";
  const namingPreview = applyNamingRule(previewSample, namingRule);
  const namingSummary = namingRule.mode === "episode"
    ? t("提取分集名", "Episode name")
    : namingRule.mode === "regex"
      ? t("自定义正则", "Custom regex")
      : t("原标题", "Original title");

  return <section className="downloader-page plugin-audio-page">
    <header className="plugin-audio-header">
      <div className="plugin-audio-header-copy">
        <h1>{t("下载缓存", "Downloads")}</h1>
        <p>{t("下载至曲库文件夹后将自动刷新播放列表", "Downloads saved into library folders automatically appear in your library")}</p>
      </div>
      <div className="plugin-audio-header-tools">
        <button
          type="button"
          className={`secondary-button plugin-audio-btn${namingOpen || namingRule.mode !== "raw" ? " is-active-tool" : ""}`}
          aria-expanded={namingOpen}
          onClick={() => setNamingOpen(open => !open)}
        >
          {t(`命名：${namingSummary}`, `Name: ${namingSummary}`)}
        </button>
        <div className="plugin-audio-dir-bar">
          <span className="plugin-audio-dir-label">{t("保存至", "Save to")}</span>
          <code className="plugin-audio-dir-path" title={downloadDir || t("默认下载目录", "Default download folder")}>
            {downloadDir ? compactPath(downloadDir) : t("默认目录", "Default folder")}
          </code>
          <button className="secondary-button plugin-audio-btn" disabled={busy} onClick={() => void pickDownloadFolder()}>
            {t("更改", "Change")}
          </button>
          {downloadDir && <button className="secondary-button plugin-audio-btn" onClick={() => void request("audioOpenDirectory", { path: downloadDir }).catch(err => setNotice({ text: messageOf(err), tone: "error" }))}>
            {t("打开", "Open")}
          </button>}
        </div>
      </div>
    </header>

    <section className="extension-surface plugin-audio-panel">
      {namingOpen && <div className="plugin-audio-naming-panel">
        <div className="plugin-audio-naming-top">
          <span className="plugin-audio-naming-label">{t("文件命名规则", "Filename rule")}</span>
          <div className="plugin-audio-segment" role="group" aria-label={t("命名模式", "Naming mode")}>
            {([
              ["raw", t("原标题", "Original")],
              ["episode", t("提取分集歌名", "Episode name")],
              ["regex", t("自定义正则", "Regex")],
            ] as const).map(([mode, label]) => <button
              key={mode}
              type="button"
              className={`plugin-audio-seg-btn${namingRule.mode === mode ? " is-active" : ""}`}
              onClick={() => updateNamingRule({ mode })}
            >{label}</button>)}
          </div>
        </div>
        {namingRule.mode === "regex" && <div className="plugin-audio-regex-row">
          <input
            aria-label={t("正则表达式", "Regular expression")}
            value={namingRule.pattern}
            onChange={event => updateNamingRule({ pattern: event.target.value })}
            placeholder={t("正则表达式（默认取第 1 个捕获组，无捕获组则取全匹配）", "Regex (uses capture group 1, or full match)")}
          />
          <input
            className="plugin-audio-regex-replace"
            aria-label={t("替换模板（可选）", "Replacement template (optional)")}
            value={namingRule.replacement}
            onChange={event => updateNamingRule({ replacement: event.target.value })}
            placeholder={t("替换模板，如 $1（可选）", "Template e.g. $1 (optional)")}
          />
          <button
            type="button"
            className="secondary-button plugin-audio-btn"
            onClick={() => updateNamingRule({ pattern: "·\\s*(?:\\d+[.\\s、_\\-]*)?(.+)$", replacement: "" })}
          >{t("分集号后歌名", "After episode #")}</button>
        </div>}
        <div className="plugin-audio-naming-preview">
          {namingPreview.error
            ? <span className="plugin-audio-meta-warn">{t(`正则语法错误：${namingPreview.error}`, `Invalid regex: ${namingPreview.error}`)}</span>
            : <>
              <span>{t("落盘预览", "Output")}</span>
              <code>{namingPreview.stem}.{previewExt}</code>
            </>}
        </div>
      </div>}
      {recovery && <div className="plugin-audio-recovery">
        <p><strong>{t("重新解析", "Resolve again")}</strong> · {recovery.title}</p>
        <button className="secondary-button plugin-audio-btn" onClick={() => { clear(); setRecovery(undefined); setInput(""); }}>
          {t("取消", "Cancel")}
        </button>
      </div>}

      {sources.length || recovery ? <div className="plugin-audio-composer">
        {!recovery && (sources.length === 1
          ? <span className="plugin-audio-source-pill" title={t("当前音频来源插件", "Active audio source plugin")}>{source?.name}</span>
          : <select className="plugin-audio-source-select" aria-label={t("音频来源", "Audio source")} value={source?.key ?? ""}
              onChange={event => { clear(); setSourceKey(event.target.value); }}>
              {sources.map(entry => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
            </select>)}
        <div className="plugin-audio-input-wrap">
          <input
            ref={inputRef}
            aria-label={t("媒体链接或编号", "Media link or ID")}
            value={input}
            maxLength={2048}
            onChange={event => {
              if (items.length) clear();
              setInput(event.target.value);
            }}
            onKeyDown={event => {
              if (event.key === "Enter") {
                event.preventDefault();
                void resolve(false);
              }
            }}
            placeholder={t("粘贴视频链接、BV 号或分享链接，按回车解析", "Paste a video link, BV ID, or share URL and press Enter")}
          />
          {input && !resolving && <button
            type="button"
            className="plugin-audio-clear-btn"
            aria-label={t("清空输入", "Clear input")}
            onClick={() => { clear(); setInput(""); inputRef.current?.focus(); }}
          >×</button>}
        </div>
        <button
          className="primary-button plugin-audio-btn plugin-audio-resolve-btn"
          disabled={busy || !scope || !input.trim()}
          onClick={() => void resolve(false)}
        >
          {resolving ? t("解析中…", "Resolving…") : t("解析", "Resolve")}
        </button>
      </div> : <div className="plugin-audio-empty-source">
        <p>{faultedSource?.lastError
          ? t(`音频来源已暂停：${faultedSource.lastError}`, `Audio source paused: ${faultedSource.lastError}`)
          : t("尚未启用音频来源插件，请先在插件管理中启用。", "No audio source enabled. Enable one in Plugin Manager.")}</p>
        <div className="plugin-audio-row-actions">
          {faultedSource && faultManifest && faultedSource.current && <button
            className="primary-button plugin-audio-btn"
            disabled={busy || snapshot.state.safeMode}
            onClick={() => {
              setBusy(true);
              setNotice(undefined);
              void themeManager.mutateAtRevision("sourceEnable", snapshot.state.revision, {
                id: faultedSource.id,
                digest: faultedSource.current,
                domains: faultManifest.networkDomains ?? [],
                mediaDelivery: faultManifest.mediaDelivery ?? [],
              }).then(() => {
                setNotice({ text: t("音频来源已重新启用", "Audio source re-enabled"), tone: "success" });
              }).catch(error => setNotice({ text: messageOf(error), tone: "error" })).finally(() => setBusy(false));
            }}
          >{t("重新启用来源", "Re-enable source")}</button>}
          <button className="secondary-button plugin-audio-btn" onClick={onOpenPlugins}>
            {t("插件管理", "Plugin Manager")}
          </button>
        </div>
      </div>}

      {items.length > 0 && <div className="plugin-audio-results">
        <div className="plugin-audio-results-bar">
          <label className="plugin-audio-select-all">
            <input type="checkbox" checked={allSelected} disabled={busy} onChange={toggleSelectAll} />
            <span>
              {items.length > limits.downloadBatch
                ? t(`全选前 ${limits.downloadBatch} 首（共 ${items.length} 首）`, `Select first ${limits.downloadBatch} of ${items.length}`)
                : t(`全选（共 ${items.length} 首）`, `Select all (${items.length})`)}
            </span>
          </label>
          <div className="plugin-audio-results-actions">
            {hasMore && <button className="secondary-button plugin-audio-btn" disabled={busy} onClick={() => void resolve(true)}>
              {t("加载更多", "Load more")}
            </button>}
            <button
              className="primary-button plugin-audio-btn"
              disabled={busy || selectedCount === 0}
              onClick={() => void startDownload(items.filter(item => selectedIds.has(item.id)))}
            >
              {selectedCount > 0
                ? t(`下载所选 (${selectedCount})`, `Download (${selectedCount})`)
                : t("下载所选", "Download")}
            </button>
          </div>
        </div>

        <div className="plugin-audio-results-list">
          {items.map((item, index) => {
            const checked = selectedIds.has(item.id);
            const alreadyQueued = queuedItems.has(item.id);
            const activeQuality = qualities[item.id] ?? item.qualities[0].id;
            const activeFormat = item.qualities.find(q => q.id === activeQuality)?.format ?? item.qualities[0].format;
            const extractedStem = namingRule.mode !== "raw" ? applyNamingRule(item.title, namingRule).stem : "";
            const showFilenamePreview = Boolean(extractedStem) && extractedStem !== sanitizeFilenamePreview(item.title);
            const atLimit = !checked && selectedCount >= limits.downloadBatch;
            return <div key={item.id} className={`plugin-audio-result-row${checked ? " is-selected" : ""}`}>
              <label className="plugin-audio-row-main">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy || atLimit}
                  onChange={event => {
                    setSelectedIds(prev => {
                      const next = new Set(prev);
                      if (event.target.checked) next.add(item.id);
                      else next.delete(item.id);
                      return next;
                    });
                  }}
                />
                <span className="plugin-audio-index">{index + 1}</span>
                <span className="plugin-audio-title-wrap">
                  <strong title={item.title}>{item.title}</strong>
                  {showFilenamePreview
                    ? <small className="plugin-audio-file-preview">{t("保存为", "Save as")}: {extractedStem}.{activeFormat}</small>
                    : item.artist && <small>{item.artist}</small>}
                </span>
              </label>
              <div className="plugin-audio-result-controls">
                <select
                  aria-label={t("音质", "Quality")}
                  value={activeQuality}
                  disabled={busy}
                  onChange={event => {
                    const value = event.target.value;
                    setQualities(prev => ({ ...prev, [item.id]: value }));
                    if (!checked && selectedCount < limits.downloadBatch) {
                      setSelectedIds(prev => new Set(prev).add(item.id));
                    }
                  }}
                >
                  {item.qualities.map(quality => <option key={quality.id} value={quality.id}>
                    {quality.label} · {quality.format.toUpperCase()}
                  </option>)}
                </select>
                <button
                  className="secondary-button plugin-audio-btn"
                  disabled={busy}
                  onClick={() => void startDownload([item], item.id)}
                >
                  {downloadingItemId === item.id
                    ? t("创建中…", "Starting…")
                    : alreadyQueued
                      ? t("再下一次", "Again")
                      : t("下载", "Download")}
                </button>
              </div>
            </div>;
          })}
        </div>
      </div>}

      {notice && <div className={`plugin-audio-toast${notice.tone ? ` is-${notice.tone}` : ""}`} role="status">
        <span>{notice.text}</span>
        {notice.tone === "error" && <button
          type="button"
          className="plugin-audio-toast-close"
          aria-label={t("关闭提示", "Dismiss")}
          onClick={() => setNotice(undefined)}
        >×</button>}
      </div>}
    </section>

    <section className="extension-surface plugin-audio-panel">
      <div className="plugin-audio-section-head">
        <div className="plugin-audio-section-title">
          <h2>{t("下载队列", "Download queue")}</h2>
          {taskRows.length > 0 && <span className="plugin-audio-count">
            {activeTasks.length > 0
              ? t(`进行中 ${activeTasks.length} · 已完成 ${completedCount}`,
                `${activeTasks.length} active · ${completedCount} done`)
              : t(`共 ${taskRows.length} 项`, `${taskRows.length} items`)}
          </span>}
        </div>
        <div className="plugin-audio-row-actions">
          {resumableTasks.length > 0 && <button className="secondary-button plugin-audio-btn" disabled={busy} onClick={() => void continueAllPaused()}>
            {t(`全部继续 (${resumableTasks.length})`, `Resume all (${resumableTasks.length})`)}
          </button>}
          {activeTasks.length > 0 && <button className="secondary-button plugin-audio-btn" disabled={busy} onClick={() => void pauseAllActive()}>
            {t("全部暂停", "Pause all")}
          </button>}
          {completedCount > 0 && <button
            className="secondary-button plugin-audio-btn plugin-audio-ghost-btn"
            disabled={busy}
            onClick={() => void clearCompleted()}
          >
            {t("清除已完成", "Clear completed")}
          </button>}
        </div>
      </div>

      {taskRows.length > 0 ? <div className="plugin-audio-task-list">
        {taskRows.map(task => {
          const isActive = ["queued", "preparing", "transferring", "publishing"].includes(task.state);
          const isCompleted = task.state === "completed";
          const isPaused = task.state === "paused" || task.state === "stopping";
          const isAttention = task.state === "attention";
          const pct = isCompleted
            ? 100
            : task.total && task.total > 0
              ? Math.min(100, Math.max(0, Math.round((task.downloaded / task.total) * 100)))
              : undefined;
          const indeterminate = !isCompleted && (task.state === "preparing" || task.state === "publishing" || (task.state === "transferring" && pct === undefined));
          const speedText = task.state === "transferring" ? formatSpeed(speeds[task.id]) : "";
          const sizeText = task.total
            ? (isCompleted ? formatBytes(task.total) : `${formatBytes(task.downloaded)} / ${formatBytes(task.total)}`)
            : task.downloaded > 0 ? formatBytes(task.downloaded) : "";
          const noteText = task.sourceMissing && !isCompleted
            ? t("插件已卸载", "Plugin uninstalled")
            : task.reason && !(task.state === "paused" && task.reason === "USER_PAUSED")
              ? (reasonLabel[task.reason] ?? task.reason)
              : "";
          const dotTone = isCompleted ? "done" : isAttention ? "warn" : isActive ? "active" : "paused";

          const displayTitle = task.filename ? task.filename.replace(/\.[^.]+$/, "") : task.title;
          return <div className={`plugin-audio-task is-${task.state}`} key={task.id}>
            <div className="plugin-audio-task-main">
              <div className="plugin-audio-task-info">
                <strong className="plugin-audio-task-title" title={task.filename ? `${task.filename}\n${task.title}` : task.title}>{displayTitle}</strong>
                <div className="plugin-audio-task-meta">
                  <span className={`plugin-audio-state-inline is-${dotTone}`}>
                    <i className="plugin-audio-dot" aria-hidden="true" />
                    {statusLabel[task.state] ?? task.state}
                  </span>
                  <span>{task.quality.label} · {task.quality.format.toUpperCase()}</span>
                  {sizeText && <span>{sizeText}</span>}
                  {speedText && <span className="plugin-audio-speed">{speedText}</span>}
                  {noteText && <span className={isAttention || task.sourceMissing ? "plugin-audio-meta-warn" : ""}>{noteText}</span>}
                </div>
              </div>

              <div className="plugin-audio-row-actions">
                {["queued", "preparing", "transferring"].includes(task.state) && <button
                  className="secondary-button plugin-audio-btn"
                  disabled={busy}
                  onClick={() => void perform(async () => { await request("audioPause", { id: task.id }); pollNowRef.current(); })}
                >{t("暂停", "Pause")}</button>}
                {canContinue(task) && <button
                  className="secondary-button plugin-audio-btn"
                  disabled={busy}
                  onClick={() => void perform(async () => { await request("audioContinue", { id: task.id }); pollNowRef.current(); })}
                >{t("继续", "Resume")}</button>}
                {isAttention && task.reason === "PUBLICATION_CONFLICT" && <button
                  className="secondary-button plugin-audio-btn"
                  disabled={busy}
                  onClick={() => void perform(async () => { await request("audioContinue", { id: task.id }); pollNowRef.current(); })}
                >{t("重试保存", "Retry save")}</button>}
                {needsRecovery(task) && <button
                  className="secondary-button plugin-audio-btn"
                  disabled={busy}
                  onClick={() => startRecovery(task)}
                >{t("重新解析", "Resolve again")}</button>}
                {isCompleted && task.savedPath && <button
                  className="secondary-button plugin-audio-btn"
                  onClick={() => void revealSavedFile(task.savedPath!)}
                >{t("打开位置", "Show in folder")}</button>}
                {isCompleted && <button
                  className="secondary-button plugin-audio-btn plugin-audio-icon-btn"
                  disabled={busy}
                  title={t("清除此条记录（保留本地文件）", "Clear record (keeps file)")}
                  aria-label={t(`清除记录 ${task.title}`, `Clear record ${task.title}`)}
                  onClick={() => void clearCompleted(task.id)}
                >×</button>}
                {task.discardable && <button
                  className="secondary-button plugin-audio-btn plugin-audio-ghost-btn"
                  disabled={busy}
                  onClick={() => void discardTask(task, false)}
                >{task.reason === "DISCARD_BLOCKED" ? t("重试清理", "Retry") : t("移除", "Remove")}</button>}
                {isAttention && ["DISCARD_BLOCKED", "PUBLICATION_CONFLICT"].includes(task.reason ?? "") && <button
                  className="secondary-button plugin-audio-btn plugin-audio-ghost-btn"
                  disabled={busy}
                  onClick={() => void discardTask(task, true)}
                >{t("仅移除记录", "Remove record")}</button>}
              </div>
            </div>

            {!isCompleted && <div className="plugin-audio-progress-row">
              <div
                className="plugin-audio-progress-track"
                role="progressbar"
                aria-label={task.title}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct ?? 0}
              >
                <div
                  className={`plugin-audio-progress-fill${indeterminate ? " is-indeterminate" : ""}${isPaused ? " is-paused" : ""}${isAttention ? " is-warn" : ""}`}
                  style={indeterminate ? undefined : { width: `${pct ?? 0}%` }}
                />
              </div>
              <span className="plugin-audio-progress-pct">{pct !== undefined ? `${pct}%` : "…"}</span>
            </div>}
          </div>;
        })}
      </div> : <div className="plugin-audio-empty-state">
        <p>{t("暂无下载任务", "No download tasks")}</p>
        <span>{t("在上方粘贴链接解析并选择音轨即可开始下载", "Paste a link above to resolve and download tracks")}</span>
      </div>}

      {(offset > 0 || tasks.length === 64) && <div className="plugin-audio-pager">
        {offset > 0 && <button className="secondary-button plugin-audio-btn" onClick={() => setOffset(offset - 64)}>{t("上一页", "Previous")}</button>}
        {tasks.length === 64 && <button className="secondary-button plugin-audio-btn" onClick={() => setOffset(offset + 64)}>{t("下一页", "Next")}</button>}
      </div>}
    </section>
  </section>;
}
