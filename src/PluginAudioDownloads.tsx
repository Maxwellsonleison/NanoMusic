import { invoke } from "@tauri-apps/api/core";
import { readPreference, writePreference } from "./lib/preferences";
import type { Item, Task, Review, ContinueResult } from "./extensions/manager/pluginClient";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePluginQuery, queryHasCurrentScope } from "./extensions/manager/usePluginQuery";
import { taskAvailability, type TaskBlock, sourceCatalog, pluginSourceScope, themeManager, type PluginQuery } from "./extensions/manager/themeManager";
import limits from "./extensions/contracts/plugin-api2-limits.json";

const request = themeManager.plugins.request;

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
  const sources = sourceCatalog(snapshot, "source.download", language);
  const [sourceKey, setSourceKey] = useState("");
  const source = sources.find(entry => entry.key === sourceKey);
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

  const [review, setReview] = useState<Review & { operationId: string; itemIds: string[] }>();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [speeds, setSpeeds] = useState<Record<string, number>>({});
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone?: "info" | "error" | "success" }>();

  const speedSamples = useRef(new Map<string, { bytes: number; at: number }>());
  const seenCompletedRef = useRef<Set<string> | null>(null);
  const refreshTasks = useRef<(() => Promise<void>) | undefined>(undefined);
  const [checkedTasks, setCheckedTasks] = useState<Set<string>>(new Set());
  const [continueResults, setContinueResults] = useState<ContinueResult[]>([]);
  const [discardChoice, setDiscardChoice] = useState<{ task: Task; keepFiles: boolean }>();
  const [imported, setImported] = useState<Set<string>>(new Set());
  const importOperations = useRef(new Map<string, string>());
  const { query, cancel, begin } = usePluginQuery("audioCancel", () => {
    clear();
    setNotice({ text: t("解析结果已过期，请重新解析。", "These results have expired. Resolve the link again.") });
  });
  const taskRows = useMemo(() => tasks.map(task => {
    const { action, blocked } = taskAvailability(snapshot, task);
    return { task, action, blocked, resumable: action === "continue" || action === "save" };
  }), [snapshot, tasks]);
  const recoveryAvailable = !recovery || taskRows.some(({ task, action }) =>
    task.id === recovery.id && task.sourceDigest === recovery.sourceDigest && action === "reparse");
  const selectedTasks = taskRows.filter(row => row.resumable && checkedTasks.has(row.task.id));
  const activeTasks = tasks.filter(task => ["queued", "preparing", "transferring"].includes(task.state));
  const resumableTasks = taskRows.filter(row => row.resumable);
  const completedCount = tasks.filter(task => task.state === "completed").length;
  const selectionLocked = busy || Boolean(review);

  const selectedCount = items.filter(item => selectedIds.has(item.id)).length;
  const maxSelectable = Math.min(items.length, limits.downloadBatch);
  const allSelected = maxSelectable > 0 && selectedCount >= maxSelectable;

  // Auto-dismiss transient info/success notices so the layout stays quiet.
  useEffect(() => {
    if (!notice || notice.tone === "error") return;
    const timer = window.setTimeout(() => setNotice(undefined), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!recoveryAvailable || (query.current && !queryHasCurrentScope(query.current))) {
      setRecovery(undefined);
      clear();
      setNotice({ text: t("音频来源已变更，请重新解析。", "The source changed. Resolve the link again.") });
    }
    if (sourceKey && !source) setSourceKey("");
  }, [snapshot, sourceKey, Boolean(source), recoveryAvailable, language]);
  useEffect(() => {
    // A selection must not silently reappear after disabling and re-enabling a source.
    setCheckedTasks(previous => {
      if (!previous.size) return previous;
      const retained = taskRows.filter(({ task, resumable }) => resumable && previous.has(task.id));
      return retained.length === previous.size ? previous : new Set(retained.map(({ task }) => task.id));
    });
  }, [taskRows]);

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
        const result = await request("audioDefaultDirectory", {});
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

  function publishTasks(next: Task[]) {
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
  }

  useEffect(() => {
    // An action can finish while the previous page snapshot is in flight.
    // Only the latest read may publish rows or schedule the next poll.
    let generation = 0;
    let timer: number | undefined;
    const poll = async () => {
      window.clearTimeout(timer);
      const read = ++generation;
      let delay = 2000;
      try {
        const next = await request("audioTasks", { offset });
        if (read !== generation) return;
        publishTasks(next);
        delay = next.some(task => ACTIVE_STATES.has(task.state)) ? 380 : 1400;
      } catch (error) {
        if (read === generation) setNotice({ text: messageOf(error), tone: "error" });
      } finally {
        if (read === generation) timer = window.setTimeout(poll, delay);
      }
    };
    refreshTasks.current = poll;
    void poll();
    return () => {
      generation++;
      refreshTasks.current = undefined;
      window.clearTimeout(timer);
    };
  }, [offset]);

  function clear() {
    const stopped = cancel();
    setItems([]);
    setReview(undefined);
    setHasMore(false);
    setSelectedIds(new Set());
    setQualities({});
    setQueuedItems(new Set());
    setBusy(false);
    setResolving(false);
    setDownloadingItemId(null);
    return stopped;
  }

  async function perform(work: (current: () => boolean) => Promise<void>, activeQuery?: PluginQuery) {
    const { current, latest } = begin(activeQuery);
    setBusy(true);
    setNotice(undefined);
    try {
      await work(current);
    } catch (error) {
      if (current()) setNotice({ text: messageOf(error), tone: "error" });
      void themeManager.refreshSources().catch(() => undefined);
    } finally {
      if (latest()) {
        setBusy(false);
        setResolving(false);
        setDownloadingItemId(null);
      }
    }
  }

  function performTask(work: (current: () => boolean) => Promise<void>) {
    return perform(async current => {
      await work(current);
      if (current()) await refreshTasks.current?.();
    });
  }

  async function pickDownloadFolder(): Promise<string | undefined> {
    try {
      const result = await request("audioPickDirectory", { english: language === "en" });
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
      const fallback = await request("audioDefaultDirectory", {});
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
    if (!packageId || !scope || !recoveryAvailable || !input.trim() || selectionLocked) return;
    const active = more ? query.current : { id: crypto.randomUUID(), packageId, scope };
    if (!active || !queryHasCurrentScope(active)) return;
    const stopped = more ? undefined : clear();
    setResolving(true);
    return perform(async current => {
      if (stopped) await stopped;
      if (!current()) return;
      query.current = active;
      const token = active.id;
      if (!more && !recovery && !source) return;
      const result = more ? await request("audioNext", { query: token })
        : recovery ? await request("audioRecover", { query: token, id: recovery.id, input })
        : await request("audioResolve", { query: token, package: packageId, source: source!.id, input });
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
    if (!active || !queryHasCurrentScope(active) || !targetItems.length || selectionLocked) return;
    const bounded = targetItems.slice(0, limits.downloadBatch);
    const selections = bounded.map(item => ({
      itemId: item.id,
      qualityId: qualities[item.id] ?? item.qualities[0].id,
      ...(namingRule.mode === "raw" ? {} : { filename: applyNamingRule(item.title, namingRule).stem }),
    }));
    if (singleItemId) setDownloadingItemId(singleItemId);
    return perform(async current => {
      const targetDir = await ensureDownloadDirectory();
      if (!targetDir || !current()) return;
      let plan: Review;
      try {
        plan = await request("audioPropose", {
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
            text: t("此磁盘格式不支持安全保存音频，请选择其他下载目录。",
              "This disk format cannot safely save the audio. Choose another download folder."),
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

      if (current()) setReview({ ...plan, operationId: crypto.randomUUID(), itemIds: bounded.map(item => item.id) });
    }, active);
  }

  function confirm() {
    const active = query.current;
    if (!review || !active || !queryHasCurrentScope(active)) return;
    return perform(async current => {
      let ids: string[];
      try {
        ids = await request("audioConfirm", { operationId: review.operationId, proof: review.proof });
      } catch (error) {
        if (!current()) return;
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        if (code === "REVIEW_EXPIRED" || code === "RESTART_REQUIRED") {
          setReview(undefined);
          setNotice({ text: code === "REVIEW_EXPIRED"
            ? t("下载审核已失效，请重新选择目录并审核。", "The download review expired. Choose a folder and review again.")
            : t("下载目录已变更，请重新选择并审核。", "The download folder changed. Choose it again and review."), tone: "error" });
          return;
        }
        if (code === "CANCELLED") {
          clear();
          setNotice({ text: t("解析已失效，请重新解析。", "These results are no longer valid. Resolve the link again."), tone: "error" });
          void themeManager.refreshSources().catch(() => undefined);
          return;
        }
        if (typeof code !== "string") {
          setNotice({ text: t("未收到下载确认回执，请再次点击「确认并开始」重试。", "The download receipt was not received. Select Confirm and start again."), tone: "error" });
          return;
        }
        throw error;
      }
      if (!current()) return;
      if (recovery) {
        clear();
        setRecovery(undefined);
      } else {
        setReview(undefined);
        setQueuedItems(prev => new Set([...prev, ...review.itemIds]));
        setSelectedIds(prev => new Set([...prev].filter(id => !review.itemIds.includes(id))));
      }
      if (offset === 0) void refreshTasks.current?.();
      pageTasks(0);
      setNotice({ text: t(`已创建 ${ids.length} 项下载任务`, `Queued ${ids.length} download tasks`), tone: "success" });
    }, active);
  }

  function dismissReview() {
    const active = query.current;
    if (!review || !active || !queryHasCurrentScope(active)) return;
    return perform(async current => {
      await request("audioDismissReview", { proof: review.proof });
      if (current()) setReview(undefined);
    }, active);
  }

  function startRecovery(task: Task) {
    clear();
    setSourceKey("");
    setRecovery(task);
    setInput("");
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function continueSelected(rows = selectedTasks) {
    return performTask(async current => {
      const results = await request("audioContinueBatch", { ids: rows.map(({ task }) => task.id) });
      if (current()) {
        setContinueResults(results);
        setCheckedTasks(new Set());
      }
    });
  }

  function pageTasks(next: number) {
    setCheckedTasks(new Set());
    setContinueResults([]);
    setDiscardChoice(undefined);
    setOffset(next);
  }

  function pauseAllActive() {
    if (!activeTasks.length || busy) return;
    return perform(async () => {
      await Promise.allSettled(activeTasks.map(task => request("audioPause", { id: task.id })));
      void refreshTasks.current?.();
    });
  }

  function discardTask() {
    if (!discardChoice) return;
    const { task, keepFiles } = discardChoice;
    return performTask(async current => {
      try {
        await request("audioDiscard", { id: task.id, keepFiles });
        if (current()) {
          setCheckedTasks(previous => {
            const next = new Set(previous);
            next.delete(task.id);
            return next;
          });
          setNotice({ text: t("已移除下载任务。", "Download task removed."), tone: "success" });
        }
      } finally {
        if (current()) setDiscardChoice(undefined);
      }
    });
  }

  function importAudio(task: Task) {
    const operationId = importOperations.current.get(task.id) ?? crypto.randomUUID();
    importOperations.current.set(task.id, operationId);
    return perform(async current => {
      try {
        await request("audioImport", { id: task.id, operationId });
      } catch (error) {
        if (error && typeof error === "object" && "code" in error && typeof error.code === "string") throw error;
        if (current()) setNotice({ text: t("未收到入库回执，请再次点击「加入音乐库」重试。",
          "The library import receipt was not received. Select Add to library again."), tone: "error" });
        return;
      }
      window.dispatchEvent(new Event("nanomusic:audio-imported"));
      if (current()) setImported(previous => new Set(previous).add(task.id));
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
          pageTasks(0);
        }
        void refreshTasks.current?.();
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
    stopping: t("正在停止", "Stopping"),
    paused: t("已暂停", "Paused"),
    publishing: t("正在保存", "Saving"),
    completed: t("已完成", "Completed"),
    attention: t("需要处理", "Needs attention"),
  };
  const blockReason: Record<TaskBlock, string> = {
    uninstalled: t("来源已卸载", "Source uninstalled"),
    readOnly: t("插件仓库只读", "Extension storage is read-only"),
    disabled: t("来源已停用", "Source disabled"),
    safe: t("安全模式下来源不可用", "Sources unavailable in safe mode"),
    quarantined: t("来源已隔离", "Source quarantined"),
    retry: t("来源需要重试", "Source needs retry"),
    stopping: t("来源正在停止", "Source stopping"),
    updating: t("来源正在维护", "Source under maintenance"),
    permission: t("请重新批准来源权限", "Review source permissions again"),
    unavailable: t("无法读取来源，请检查插件", "Source unavailable. Check the extension"),
    unsupported: t("此构建不支持音频来源", "Audio sources unavailable in this build"),
    removed: t("当前版本已移除原来源，请另行发起下载", "Source removed in this version. Start a new download"),
    checking: t("正在检查任务兼容性", "Checking task compatibility"),
  };
  const reasonLabel: Record<string, string> = {
    APP_RESTART: t("应用重启", "App restarted"),
    USER_PAUSED: t("手动暂停", "Paused by user"),
    SOURCE_REVOKED: t("此前因来源停用或撤权暂停", "Paused when access was revoked"),
    SOURCE_UPDATING: t("来源更新时暂停", "Paused for source update"),
    SAFE_MODE: t("进入安全模式时暂停", "Paused when safe mode started"),
    RESTART_REQUIRED: t("资源或下载目录已变更，请重新确认下载", "The resource or destination changed. Confirm a new download."),
    PUBLICATION_CONFLICT: t("保存冲突。请检查下载目录后重试，或保留文件并移除记录", "Saving stopped. Check the download folder and retry, or remove the record and keep the files."),
    PUBLICATION_PENDING: t("文件已下载，等待保存", "Downloaded and ready to save"),
    MEDIA_EXPIRED: t("来源地址已失效", "Media address expired"),
    MEDIA_TEMPORARY: t("媒体传输暂时不可用", "Media transfer temporarily unavailable"),
    MEDIA_RETRY_WAIT: t("媒体传输暂时不可用，等待自动重试", "Waiting to retry after a temporary transfer failure"),
    AUTH_REQUIRED: t("来源要求登录，请检查来源状态后再继续", "The source requires sign-in. Check its status before continuing."),
    DISK_FULL: t("磁盘空间不足", "Insufficient disk space"),
    DISCARD_PENDING: t("正在清理临时文件", "Removing temporary files"),
    DISCARD_BLOCKED: t("临时文件清理未完成", "Temporary file cleanup needs attention"),
  };

  const faultedSource = !sources.length
    ? snapshot.state.packages.find(entry =>
      entry.api2 && (entry.quarantined || entry.sourceRetry) && entry.current
      && snapshot.reports[entry.current]?.plugin?.contributions.some(item => item.type === "source.download"),
    )
    : undefined;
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
          disabled={selectionLocked}
          aria-expanded={namingOpen && !selectionLocked}
          onClick={() => setNamingOpen(open => !open)}
        >
          {t(`命名：${namingSummary}`, `Name: ${namingSummary}`)}
        </button>
        <div className="plugin-audio-dir-bar">
          <span className="plugin-audio-dir-label">{t("保存至", "Save to")}</span>
          <code className="plugin-audio-dir-path" title={downloadDir || t("默认下载目录", "Default download folder")}>
            {downloadDir ? compactPath(downloadDir) : t("默认目录", "Default folder")}
          </code>
          <button className="secondary-button plugin-audio-btn" disabled={selectionLocked} onClick={() => void pickDownloadFolder()}>
            {t("更改", "Change")}
          </button>
          {downloadDir && <button className="secondary-button plugin-audio-btn" onClick={() => void request("audioOpenDirectory", { path: downloadDir }).catch(err => setNotice({ text: messageOf(err), tone: "error" }))}>
            {t("打开", "Open")}
          </button>}
        </div>
      </div>
    </header>

    <section className="extension-surface plugin-audio-panel">
      {namingOpen && !selectionLocked && <div className="plugin-audio-naming-panel">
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
          {t("退出重新解析", "Exit recovery")}
        </button>
      </div>}

      {sources.length || recovery ? <div className="plugin-audio-composer">
        {!recovery && <select className="plugin-audio-source-select" aria-label={t("音频来源", "Audio source")} value={source?.key ?? ""}
          onChange={event => { clear(); setSourceKey(event.target.value); }}>
          <option value="">{t("请选择来源", "Choose a source")}</option>
          {sources.map(entry => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
        </select>}
        <div className="plugin-audio-input-wrap">
          <input
            ref={inputRef}
            aria-label={t("媒体链接或编号", "Media link or ID")}
            value={input}
            maxLength={2048}
            onChange={event => {
              clear();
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
          disabled={selectionLocked || !scope || !input.trim()}
          onClick={() => void resolve(false)}
        >
          {resolving ? t("解析中…", "Resolving…") : t("解析", "Resolve")}
        </button>
      </div> : <div className="plugin-audio-empty-source">
        <p>{faultedSource?.lastError
          ? t(`音频来源已暂停：${faultedSource.lastError}`, `Audio source paused: ${faultedSource.lastError}`)
          : t("尚未启用音频来源插件，请先在插件管理中启用。", "No audio source enabled. Enable one in Plugin Manager.")}</p>
        <div className="plugin-audio-row-actions">
          <button className="secondary-button plugin-audio-btn" onClick={onOpenPlugins}>
            {t("打开插件管理", "Open Plugin Manager")}
          </button>
        </div>
      </div>}

      {items.length > 0 && <div className="plugin-audio-results">
        <div className="plugin-audio-results-bar">
          <label className="plugin-audio-select-all">
            <input type="checkbox" checked={allSelected} disabled={selectionLocked} onChange={toggleSelectAll} />
            <span>
              {items.length > limits.downloadBatch
                ? t(`全选前 ${limits.downloadBatch} 首（共 ${items.length} 首）`, `Select first ${limits.downloadBatch} of ${items.length}`)
                : t(`全选（共 ${items.length} 首）`, `Select all (${items.length})`)}
            </span>
          </label>
          <div className="plugin-audio-results-actions">
            {hasMore && <button className="secondary-button plugin-audio-btn" disabled={selectionLocked} onClick={() => void resolve(true)}>
              {t("加载更多", "Load more")}
            </button>}
            <button
              className="primary-button plugin-audio-btn"
              disabled={selectionLocked || selectedCount === 0}
              onClick={() => void startDownload(items.filter(item => selectedIds.has(item.id)))}
            >
              {selectedCount > 0
                ? t(`选择目录并审核 (${selectedCount})`, `Choose folder and review (${selectedCount})`)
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
            return <div key={item.id} className={`plugin-audio-result-row plugin-audio-row${checked ? " is-selected" : ""}`}>
              <label className="plugin-audio-row-main">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={selectionLocked || atLimit}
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
                  disabled={selectionLocked}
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
                  disabled={selectionLocked}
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

      {review && <section className="plugin-audio-review">
        <h3>{t("确认下载", "Confirm download")}</h3><p>{review.directory}</p>
        <ul>{review.items.map((item, index) => <li key={index}>{item.title} · {item.quality.label} · {item.quality.format}</li>)}</ul>
        <div className="plugin-audio-controls">
          <button className="secondary-button" disabled={busy} onClick={() => void dismissReview()}>{t("返回修改", "Back to edit")}</button>
          <button className="primary-button" disabled={busy} onClick={() => void confirm()}>{t("确认并开始", "Confirm and start")}</button>
        </div>
      </section>}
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
          {resumableTasks.length > 0 && <button className="secondary-button plugin-audio-btn" disabled={busy} onClick={() => void continueSelected(resumableTasks)}>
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

      {selectedTasks.length > 0 && <button className="secondary-button" disabled={busy}
        onClick={() => void continueSelected()}>{t("继续选中任务", "Continue selected tasks")} · {selectedTasks.length}</button>}
      {continueResults.length > 0 && <div role="status">
        <p>{t("已受理", "Accepted")} · {continueResults.filter(result => result.accepted).length} / {continueResults.length}</p>
        {continueResults.filter(result => !result.accepted).map(result => <p key={result.id}>
          {tasks.find(task => task.id === result.id)?.title ?? result.id} · {result.error?.message}
        </p>)}
      </div>}
      {discardChoice && <section className="plugin-audio-review">
        <h3>{t("确认移除任务", "Confirm task removal")} · {discardChoice.task.title}</h3>
        <p>{discardChoice.keepFiles
          ? t("仅移除此任务记录，现有文件留在下载目录。", "Remove the task record and keep files in the download folder.")
          : t("移除任务记录，并删除宿主能验证归属的临时文件。", "Remove the task and delete temporary files the app can verify belong to it.")}</p>
        <button className="primary-button" disabled={busy} onClick={() => void discardTask()}>{t("确认移除", "Remove task")}</button>
        <button className="secondary-button" disabled={busy} onClick={() => setDiscardChoice(undefined)}>{t("取消移除", "Cancel removal")}</button>
      </section>}
      {taskRows.length > 0 ? <div className="plugin-audio-task-list">
        {taskRows.map(({ task, action, blocked, resumable }) => {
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
          const noteText = blocked
            ? blockReason[blocked] + (blocked === "removed" ? ` (${task.sourceId})` : "")
            : action === "reparse" ? t("需重新解析并确认", "Resolve again and confirm")
            : task.reason ? (reasonLabel[task.reason] ?? task.reason) : "";
          const dotTone = isCompleted ? "done" : isAttention ? "warn" : isActive ? "active" : "paused";

          const displayTitle = task.filename ? task.filename.replace(/\.[^.]+$/, "") : task.title;
          return <div className={`plugin-audio-task plugin-audio-row is-${task.state}`} key={task.id}>
            <div className="plugin-audio-task-main">
              {resumable && <input type="checkbox" checked={checkedTasks.has(task.id)}
                disabled={busy} aria-label={t(`选择暂停任务 ${task.title}`, `Select paused task ${task.title}`)}
                onChange={event => {
                  const checked = event.target.checked;
                  setCheckedTasks(previous => {
                    const next = new Set(previous);
                    if (checked) next.add(task.id); else next.delete(task.id);
                    return next;
                  });
                }} />}
              <div className="plugin-audio-task-info">
                <strong className="plugin-audio-task-title" title={task.filename ? `${task.filename}\n${task.title}` : task.title}>{displayTitle}</strong>
                <div className="plugin-audio-task-meta">
                  <span className={`plugin-audio-state-inline is-${dotTone}`}>
                    <i className="plugin-audio-dot" aria-hidden="true" />
                    {statusLabel[task.state] ?? task.state}
                  </span>
                  <span>{task.quality.label} · {task.quality.format.toUpperCase()}</span>
                  {task.replacementFor && <span>{t("重新确认的下载", "Reconfirmed download")}</span>}
                  {sizeText && <span>{sizeText}</span>}
                  {speedText && <span className="plugin-audio-speed">{speedText}</span>}
                  {noteText && <span className={isAttention || blocked ? "plugin-audio-meta-warn" : ""}>{noteText}</span>}
                </div>
              </div>

              <div className="plugin-audio-row-actions">
                {blocked && blocked !== "checking" && blocked !== "removed" &&
                  <button className="secondary-button plugin-audio-btn" onClick={onOpenPlugins}>{t("管理来源", "Manage source")}</button>}
                {["queued", "preparing", "transferring"].includes(task.state) && <button className="secondary-button plugin-audio-btn" disabled={busy}
                  onClick={() => void performTask(() => request("audioPause", { id: task.id }))}>{t("暂停", "Pause")}</button>}
                {(resumable || action === "retrySave") && <button className="secondary-button plugin-audio-btn" disabled={busy}
                  onClick={() => void performTask(() => request("audioContinue", { id: task.id }))}>
                  {action === "retrySave" ? t("重试保存", "Retry saving")
                    : action === "save" ? t("继续保存", "Resume saving") : t("继续", "Continue")}
                </button>}
                {action === "reparse" && <button className="secondary-button plugin-audio-btn" disabled={busy}
                  onClick={() => startRecovery(task)}>{t("重新解析", "Resolve again")}</button>}
                {task.discardable && <button className="secondary-button plugin-audio-btn" disabled={busy}
                  onClick={() => setDiscardChoice({ task, keepFiles: false })}>{task.reason === "DISCARD_BLOCKED"
                    ? t("重试清理", "Retry cleanup") : t("移除暂停任务", "Remove paused task")}</button>}
                {task.state === "attention" && ["DISCARD_BLOCKED", "PUBLICATION_CONFLICT"].includes(task.reason ?? "") && <button className="secondary-button plugin-audio-btn" disabled={busy}
                  onClick={() => setDiscardChoice({ task, keepFiles: true })}>{t("只移除记录", "Remove record only")}</button>}
                {task.state === "completed" && task.savedPath && <button className="secondary-button plugin-audio-btn" disabled={busy || imported.has(task.id)}
                  onClick={() => void importAudio(task)}>{imported.has(task.id) ? t("已入库", "Imported") : t("加入音乐库", "Add to library")}</button>}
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
        {offset > 0 && <button className="secondary-button plugin-audio-btn" onClick={() => pageTasks(offset - 64)}>{t("上一页", "Previous")}</button>}
        {tasks.length === 64 && <button className="secondary-button plugin-audio-btn" onClick={() => pageTasks(offset + 64)}>{t("下一页", "Next")}</button>}
      </div>}
    </section>
  </section>;
}
