import type { Item, Task, Review, ContinueResult } from "./extensions/manager/pluginClient";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePluginQuery, queryHasCurrentScope } from "./extensions/manager/usePluginQuery";
import { taskAvailability, type TaskBlock, sourceCatalog, pluginSourceScope, themeManager, type PluginQuery } from "./extensions/manager/themeManager";
import limits from "./extensions/contracts/plugin-api2-limits.json";

const request = themeManager.plugins.request;

function messageOf(error: unknown) {
  return error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
}

export default function PluginAudioDownloads({ language, onOpenPlugins }: { language: string; onOpenPlugins: () => void }) {
  const t = (zh: string, en: string) => language === "en" ? en : zh;
  const snapshot = useSyncExternalStore(themeManager.subscribe, () => themeManager.snapshot);
  const sources = sourceCatalog(snapshot, "source.download", language);
  const [sourceKey, setSourceKey] = useState("");
  const source = sources.find(entry => entry.key === sourceKey);
  const [input, setInput] = useState("");
  const [recovery, setRecovery] = useState<Task>();
  const packageId = recovery?.packageId ?? source?.package;
  const scope = pluginSourceScope(snapshot, packageId);
  const inputRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [review, setReview] = useState<(Review & { operationId: string })>();
  const [tasks, setTasks] = useState<Task[]>([]);
  const refreshTasks = useRef<(() => Promise<void>) | undefined>(undefined);
  const [checkedTasks, setCheckedTasks] = useState<Set<string>>(new Set());
  const [continueResults, setContinueResults] = useState<ContinueResult[]>([]);
  const [discardChoice, setDiscardChoice] = useState<{ task: Task; keepFiles: boolean }>();
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [imported, setImported] = useState<Set<string>>(new Set());
  const importOperations = useRef(new Map<string, string>());
  const { query, cancel, begin } = usePluginQuery("audioCancel", () => {
    clear();
    setNotice(t("解析结果已过期，请重新解析。", "These results have expired. Resolve the link again."));
  });
  const taskRows = useMemo(() => tasks.map(task => {
    const { action, blocked } = taskAvailability(snapshot, task);
    return { task, action, blocked, resumable: action === "continue" || action === "save" };
  }), [snapshot, tasks]);
  const recoveryAvailable = !recovery || taskRows.some(({ task, action }) =>
    task.id === recovery.id && task.sourceDigest === recovery.sourceDigest && action === "reparse");
  const selected = Object.entries(choices).map(([itemId, qualityId]) => ({ itemId, qualityId }));
  const selectionLocked = busy || Boolean(review);
  const selectedTasks = taskRows.filter(row => row.resumable && checkedTasks.has(row.task.id));

  useEffect(() => {
    if (!recoveryAvailable || (query.current && !queryHasCurrentScope(query.current))) {
      setRecovery(undefined);
      clear();
      setNotice(language === "en" ? "The source changed. Resolve the link again." : "音频来源已变更，请重新解析。");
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
  useEffect(() => {
    // An action can finish while the previous page snapshot is in flight.
    // Only the latest read may publish rows or schedule the next poll.
    let generation = 0;
    let timer: number | undefined;
    const poll = async () => {
      window.clearTimeout(timer);
      const read = ++generation;
      try {
        const next = await request("audioTasks", { offset });
        if (read === generation) setTasks(next);
      } catch (error) {
        if (read === generation) setNotice(messageOf(error));
      } finally {
        if (read === generation) timer = window.setTimeout(poll, 900);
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
    setHasMore(false);
    setChoices({});
    setReview(undefined);
    setBusy(false);
    return stopped;
  }

  async function perform(work: (current: () => boolean) => Promise<void>, activeQuery?: PluginQuery) {
    const { current, latest } = begin(activeQuery);
    setBusy(true);
    setNotice("");
    try {
      await work(current);
    } catch (error) {
      if (current()) setNotice(messageOf(error));
      void themeManager.refreshSources().catch(() => undefined);
    } finally {
      if (latest()) setBusy(false);
    }
  }

  function performTask(work: (current: () => boolean) => Promise<void>) {
    return perform(async current => {
      await work(current);
      if (current()) await refreshTasks.current?.();
    });
  }

  function resolve(more: boolean) {
    if (!packageId || !scope || !recoveryAvailable || !input.trim()) return;
    const active = more ? query.current : { id: crypto.randomUUID(), packageId, scope };
    if (!active || !queryHasCurrentScope(active)) return;
    const stopped = more ? undefined : clear();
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
        if (!result.items.length) setNotice(recovery
          ? t("当前结果没有原任务的音轨。请核对链接或加载更多条目。", "The original track is absent from these results. Check the link or load more items.")
          : t("该来源没有返回可下载的音频。", "This source returned no downloadable audio."));
      }
    }, active);
  }

  function propose() {
    const active = query.current;
    if (!active || !queryHasCurrentScope(active)) return;
    return perform(async current => {
      try {
        const plan = await request("audioPropose", { query: active.id, selections: selected, english: language === "en" });
        if (current()) setReview({ ...plan, operationId: crypto.randomUUID() });
      } catch (error) {
        if (!error || typeof error !== "object" || !("code" in error) || error.code !== "UNSUPPORTED_DOWNLOAD_VOLUME") throw error;
        if (current()) setNotice(t("此磁盘格式不支持安全保存音频，请选择其他下载目录。",
          "This disk format cannot safely save the audio. Choose another download folder."));
      }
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
          setNotice(code === "REVIEW_EXPIRED"
            ? t("下载审核已失效，请重新选择目录并审核。", "The download review expired. Choose a folder and review again.")
            : t("下载目录已变更，请重新选择并审核。", "The download folder changed. Choose it again and review."));
          return;
        }
        if (code === "CANCELLED") {
          clear();
          setNotice(t("解析已失效，请重新解析。", "These results are no longer valid. Resolve the link again."));
          void themeManager.refreshSources().catch(() => undefined);
          return;
        }
        if (typeof code !== "string") {
          setNotice(t("未收到下载确认回执，请再次点击「确认并开始」重试。", "The download receipt was not received. Select Confirm and start again."));
          return;
        }
        throw error;
      }
      if (current()) {
        clear();
        setRecovery(undefined);
        if (offset === 0) void refreshTasks.current?.();
        setOffset(0);
        setNotice(t(`已创建 ${ids.length} 项下载任务`, `Queued ${ids.length} download tasks`));
      }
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

  function continueSelected() {
    return performTask(async current => {
      const results = await request("audioContinueBatch", { ids: selectedTasks.map(({ task }) => task.id) });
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
          setNotice(t("已移除下载任务。", "Download task removed."));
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
        if (current()) setNotice(t("未收到入库回执，请再次点击「加入音乐库」重试。",
          "The library import receipt was not received. Select Add to library again."));
        return;
      }
      window.dispatchEvent(new Event("nanomusic:audio-imported"));
      if (current()) setImported(previous => new Set(previous).add(task.id));
    });
  }

  const status: Record<string, string> = {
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
  const reason: Record<string, string> = {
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

  return <section className="downloader-page plugin-audio-page">
    <header><h1>{t("插件音频下载", "Plugin audio downloads")}</h1>
      <p>{t("选择已启用的音频来源，解析并确认要保存的条目。", "Choose an enabled source, resolve a link, and confirm the tracks to save.")}</p></header>
    <section className="extension-surface plugin-audio-box">
      {recovery && <div className="plugin-audio-controls">
        <p>{t("重新解析", "Resolve again")} · {recovery.title} · {t("请重新输入原链接或编号。确认后创建新任务并保留旧进度。", "Enter the original link or ID. Confirmation creates a new task and preserves the old progress.")}</p>
        <button className="secondary-button" onClick={() => { clear(); setRecovery(undefined); setInput(""); }}>{t("退出重新解析", "Exit recovery")}</button>
      </div>}
      {sources.length || recovery ? <div className="plugin-audio-controls">
        {!recovery && <label>{t("音频来源", "Audio source")} <select value={source?.key ?? ""} onChange={event => { clear(); setSourceKey(event.target.value); }}>
          <option value="">{t("请选择来源", "Choose a source")}</option>
          {sources.map(entry => <option key={entry.key} value={entry.key}>{entry.name}</option>)}
        </select></label>}
        <input ref={inputRef} aria-label={t("媒体链接或编号", "Media link or ID")} value={input} maxLength={2048}
          onChange={event => { clear(); setInput(event.target.value); }} placeholder={t("粘贴链接或输入编号", "Paste a link or enter an ID")} />
        <button className="primary-button" disabled={busy || !scope || !input.trim()} onClick={() => void resolve(false)}>{t("解析", "Resolve")}</button>
      </div> : <div className="plugin-audio-controls">
        <p>{t("请先在插件管理中安装并启用一个音频来源。", "Install and enable an audio source in Plugin Manager.")}</p>
        <button className="secondary-button" onClick={onOpenPlugins}>{t("打开插件管理", "Open Plugin Manager")}</button>
      </div>}
      {items.length > 0 && <p>{t(
        `解析结果自查询开始保留 ${limits.queryTtlSecs / 60} 分钟。`,
        `Results are kept for ${limits.queryTtlSecs / 60} minutes from the start of the lookup.`,
      )}</p>}
      {items.map(item => <div key={item.id} className="plugin-audio-row">
        <label><input type="checkbox" checked={Boolean(choices[item.id])}
          disabled={selectionLocked || !choices[item.id] && selected.length >= limits.downloadBatch} onChange={event => {
            const next = { ...choices };
            if (event.target.checked) next[item.id] = item.qualities[0].id;
            else delete next[item.id];
            setChoices(next);
          }} /> {item.title} {item.artist && `· ${item.artist}`}</label>
        <select aria-label={t("音质", "Quality")} value={choices[item.id] ?? item.qualities[0].id} disabled={!choices[item.id] || selectionLocked}
          onChange={event => setChoices({ ...choices, [item.id]: event.target.value })}>
          {item.qualities.map(quality => <option key={quality.id} value={quality.id}>{quality.label} · {quality.format}</option>)}
        </select>
      </div>)}
      <div className="plugin-audio-controls">
        {items.length > 0 && <button className="secondary-button" disabled={selectionLocked}
          onClick={() => {
            const bounded = items.slice(0, limits.downloadBatch);
            setChoices(Object.fromEntries(bounded.map(item => [item.id, choices[item.id] ?? item.qualities[0].id])));
          }}>{items.length > limits.downloadBatch
            ? t(`选择前 ${limits.downloadBatch} 项`, `Select first ${limits.downloadBatch}`)
            : t("全选已解析条目", "Select all resolved items")}</button>}
        {hasMore && <button className="secondary-button" disabled={selectionLocked} onClick={() => void resolve(true)}>{t("加载更多", "Load more")}</button>}
        {items.length > 0 && <button className="secondary-button" disabled={selectionLocked || !selected.length} onClick={() => void propose()}>{t("选择目录并审核", "Choose folder and review")} · {selected.length}</button>}
      </div>
      {review && <section className="plugin-audio-review">
        <h3>{t("确认下载", "Confirm download")}</h3><p>{review.directory}</p>
        <ul>{review.items.map((item, index) => <li key={index}>{item.title} · {item.quality.label} · {item.quality.format}</li>)}</ul>
        <div className="plugin-audio-controls">
          <button className="secondary-button" disabled={busy} onClick={() => void dismissReview()}>{t("返回修改", "Back to edit")}</button>
          <button className="primary-button" disabled={busy} onClick={() => void confirm()}>{t("确认并开始", "Confirm and start")}</button>
        </div>
      </section>}
      {notice && <p role="status">{notice}</p>}
    </section>
    <section className="extension-surface plugin-audio-box">
      <h2>{t("下载任务", "Download tasks")}</h2>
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
      {taskRows.map(({ task, action, blocked, resumable }) => <div className="plugin-audio-row" key={task.id}>
        <div>{resumable && <input type="checkbox" checked={checkedTasks.has(task.id)}
          disabled={busy} aria-label={t(`选择暂停任务 ${task.title}`, `Select paused task ${task.title}`)}
          onChange={event => {
            const checked = event.target.checked;
            setCheckedTasks(previous => {
              const next = new Set(previous);
              if (checked) next.add(task.id); else next.delete(task.id);
              return next;
            });
          }} />}
        <strong>{task.title}</strong><p>{status[task.state] ?? task.state} · {task.quality.label}
          {task.replacementFor && ` · ${t("重新确认的下载", "Reconfirmed download")}`}
          {task.total ? ` · ${Math.floor(100 * task.downloaded / task.total)}%` : ""}
          {blocked && ` · ${blockReason[blocked]}${blocked === "removed" ? " (" + task.sourceId + ")" : ""}`}
          {task.reason && task.reason !== "INCOMPATIBLE" && (!blocked || !["SOURCE_REVOKED", "SAFE_MODE", "SOURCE_UPDATING"].includes(task.reason)) &&
            ` · ${reason[task.reason] ?? task.reason}`}
          {action === "reparse" && task.reason !== "RESTART_REQUIRED" &&
            ` · ${t("需重新解析并确认", "Resolve again and confirm")}`}</p></div>
        {blocked && blocked !== "checking" && blocked !== "removed" &&
          <button className="secondary-button" onClick={onOpenPlugins}>{t("管理来源", "Manage source")}</button>}
        {["queued", "preparing", "transferring"].includes(task.state) && <button className="secondary-button" disabled={busy}
          onClick={() => void performTask(() => request("audioPause", { id: task.id }))}>{t("暂停", "Pause")}</button>}
        {(resumable || action === "retrySave") && <button className="secondary-button" disabled={busy}
          onClick={() => void performTask(() => request("audioContinue", { id: task.id }))}>
          {action === "retrySave" ? t("重试保存", "Retry saving")
            : action === "save" ? t("继续保存", "Resume saving") : t("继续", "Continue")}
        </button>}
        {action === "reparse" && <button className="secondary-button" disabled={busy}
          onClick={() => startRecovery(task)}>{t("重新解析", "Resolve again")}</button>}
        {task.discardable && <button className="secondary-button" disabled={busy}
          onClick={() => setDiscardChoice({ task, keepFiles: false })}>{task.reason === "DISCARD_BLOCKED"
            ? t("重试清理", "Retry cleanup") : t("移除暂停任务", "Remove paused task")}</button>}
        {task.state === "attention" && ["DISCARD_BLOCKED", "PUBLICATION_CONFLICT"].includes(task.reason ?? "") && <button className="secondary-button" disabled={busy}
          onClick={() => setDiscardChoice({ task, keepFiles: true })}>{t("只移除记录", "Remove record only")}</button>}
        {task.state === "completed" && task.savedPath && <button className="secondary-button" disabled={busy || imported.has(task.id)}
          onClick={() => void importAudio(task)}>{imported.has(task.id) ? t("已入库", "Imported") : t("加入音乐库", "Add to library")}</button>}
      </div>)}
      {!tasks.length && <p>{t("暂无下载任务", "No download tasks")}</p>}
      <div className="plugin-audio-controls">
        {offset > 0 && <button className="secondary-button" onClick={() => pageTasks(offset - 64)}>{t("上一页", "Previous")}</button>}
        {tasks.length === 64 && <button className="secondary-button" onClick={() => pageTasks(offset + 64)}>{t("下一页", "Next")}</button>}
      </div>
    </section>
  </section>;
}
