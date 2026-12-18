import { useInterfaceImage } from "./useInterfaceImage";
import { useState, useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import PlayerIcon from "../../PlayerIcon";
import { requireDesktopFileAccess, runtimePlatform } from "../../lib/platform.ts";
import { playbackToolsEnabled, updateScope, pluginCapabilities, themeManager as manager } from "./themeManager";
import type { ManagerSnapshot, PackageEntry, Version } from "./themeManager";
import type { ThemeSettings } from "../contracts/package";
import type { PlaybackPackage } from "../../../scripts/extensions/playback/theme";
import type { PluginManifest, PluginSettingField } from "../contracts/plugin";
import { SettingsFields, themeText } from "./SettingsFields";
import { PluginUpdateReview } from "./PluginUpdateReview";
export { themeText };

const playbackUI = __NANOMUSIC_PLAYBACK_TOOLS__ ? await import("../../dev/playback/PlaybackSettings") : undefined;

// All import paths share one native staging ticket. Keep revocation controls available.
const importScope = Symbol("import");

type PackageKind = "theme" | "playback" | "lyrics" | "audio";
type PackageStatus = "archived" | "enabled" | "disabled" | "attention" | "pending" | "maintenance";

type PackageOverview = {
  entry: PackageEntry;
  manifest?: PluginManifest;
  playback?: PlaybackPackage;
  name: string;
  author?: string;
  description?: string;
  version?: string;
  kinds: PackageKind[];
  status: PackageStatus;
  displayStatus: PackageStatus;
  stopping: boolean;
};

function packageOverview(entry: PackageEntry, snapshot: ManagerSnapshot, language: string, busy: boolean): PackageOverview {
  const digest = entry.current ?? entry.candidate;
  const version = entry.versions.find(item => item.digest === digest);
  const manifest = entry.api2 && digest ? snapshot.reports[digest]?.plugin : undefined;
  const archived = !entry.api2 && (!playbackToolsEnabled ||
    entry.versions.some(v => snapshot.reports[v.digest]?.archivedFormat === 2));
  const playback = !archived && !entry.api2 && digest ? manager.playback.inventory(entry.id, digest) : undefined;
  const metadata = manifest ?? playback?.manifest;
  const contribution = playback?.manifest.contributions;
  const kinds: PackageKind[] = [];
  if (manifest?.contributions.some(item => item.type === "ui.theme") || contribution?.skins?.length) kinds.push("theme");
  if (archived || contribution?.effects?.length || contribution?.lyrics?.length) kinds.push("playback");
  if (manifest?.contributions.some(item => item.type === "source.lyrics")) kinds.push("lyrics");
  if (manifest?.contributions.some(item => item.type === "source.download")) kinds.push("audio");
  const stopping = snapshot.runtime.stopping.includes(entry.id);
  const status = archived ? "archived" : snapshot.runtime.updating.includes(entry.id) ? "maintenance"
    : stopping || entry.quarantined || entry.sourceRetry || !metadata ? "attention"
    : !entry.enabled || snapshot.state.safeMode ? "disabled"
    : !entry.api2 && (!entry.current || playback?.manifest.capabilities.required.some(capability => !version?.grants.includes(capability)))
      ? "pending" : "enabled";
  return {
    entry, manifest, playback, kinds, status, stopping,
    displayStatus: busy ? "maintenance" : status,
    name: themeText(metadata?.name, language) || entry.id,
    author: metadata?.author.name,
    description: themeText(metadata?.description, language),
    version: version?.version,
  };
}

function packageLabels(language: string) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  return {
    kinds: {
      theme: text("界面主题", "Interface theme"), playback: text("播放扩展", "Playback extension"),
      lyrics: text("歌词来源", "Lyrics source"), audio: text("音频来源", "Audio source"),
    },
    status: {
      archived: text("已归档", "Archived"),
      enabled: text("已启用", "Enabled"), disabled: text("已停用", "Disabled"),
      attention: text("需要处理", "Needs attention"), pending: text("待配置", "Needs setup"),
      maintenance: text("正在处理", "Working"),
    },
  };
}

function PackageIcon({ entry }: { entry: PackageEntry }) {
  const icon = useInterfaceImage(entry.api2 ? entry.id : undefined, entry.current ?? undefined);
  return <span className="plugin-card-icon" aria-hidden="true">
    {icon ? <img src={icon} alt="" /> : <PlayerIcon name="plugin" />}
  </span>;
}

function PackageStatusBadge({ status, language }: { status: PackageStatus; language: string }) {
  return <span className="extension-badge" data-state={status}>{packageLabels(language).status[status]}</span>;
}

function PackageTitle({ item, language }: { item: PackageOverview; language: string }) {
  const labels = packageLabels(language);
  return <div className="plugin-card-title">
    <h4>{item.name}</h4>
    <p>{[item.version && `v${item.version}`, item.author, ...item.kinds.map(kind => labels.kinds[kind])].filter(Boolean).join(" · ")}</p>
  </div>;
}
export default function ThemeManagerPanel({
  language,
  onClose,
  lyricsBlocked = false,
  embedded = false,
}: {
  language: string;
  onClose?: () => void;
  lyricsBlocked?: boolean;
  embedded?: boolean;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (embedded) return;
    const previous = document.activeElement;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,[tabindex='0']",
        ) ?? [],
      ).filter((e) => e.getClientRects().length);
      if (!items.length) return;
      const first = items[0],
        last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [embedded]);
  const [keepSettings, setKeepSettings] = useState<Record<string, boolean>>({});
  const [selectedPackage, setSelectedPackage] = useState<string>();
  const [pending, setPending] = useState<(string | symbol)[]>([]);
  const importing = pending.includes(importScope);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<PackageKind | "all">("all");
  const [statusFilter, setStatusFilter] = useState<PackageStatus | "all">("all");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [staged, setStaged] =
      useState<Awaited<ReturnType<typeof manager.inspectExtension>> & { bundled?: boolean }>();
  const en = language === "en",
    snapshot = manager.snapshot;
  const text = (zh: string, english: string) => en ? english : zh;
  const android = runtimePlatform() === "android";
  const message = (error: unknown) =>
    typeof error === "object" && error && "message" in error ? String(error.message) : String(error);
  const importFailure = (error: unknown): never => {
    const versionConflict = typeof error === "object" && error && "code" in error && error.code === "VERSION_CONFLICT";
    const action = versionConflict
      ? text("请检查包 ID 和版本号，修改包内容后须提升版本号再导入。", "Check the package ID and bump the version for changed content before importing again.")
      : text("请重新选择扩展包。", "Select the package again.");
    throw new Error(message(error) + " " + action);
  };
  const perform = (work: () => Promise<unknown>, scope?: string | symbol) => {
    if (scope) setPending(ids => [...ids, scope]);
    else setBusy(true);
    setError("");
    void work()
      .catch(error => setError(message(error)))
      .finally(() => {
        if (scope) setPending(ids => ids.filter(id => id !== scope));
        else setBusy(false);
      });
  };
  useEffect(() => {
    const ticket = staged?.ticket;
    if (!ticket) return;
    return () => { void manager.discard(ticket).catch(() => undefined); };
  }, [staged?.ticket]);
  useEffect(() => {
    const ticket = staged?.ticket;
    if (!ticket) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<string>("plugin-stage-expired", ({ payload }) => {
      if (disposed || payload !== ticket) return;
      setStaged(current => current?.ticket === ticket ? undefined : current);
      setError(en ? "The import preview expired. Open the extension again." : "导入预览已过期，请重新打开扩展包。");
    }).then(stop => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [staged?.ticket, en]);
  const choose = (directory: boolean) =>
    perform(async () => {
      requireDesktopFileAccess();
      const path = await open({
        directory,
        multiple: false,
        filters: directory
          ? undefined
          : [{ name: "NanoMusic extension", extensions: playbackToolsEnabled ? ["nmplugin", "nmtheme"] : ["nmplugin"] }],
      });
      if (typeof path === "string") {
        setStaged(undefined);
        setStaged(await manager.inspectExtension({ path }).catch(importFailure));
      }
    }, importScope);
  const rows = snapshot.state.packages.map(entry =>
    packageOverview(entry, snapshot, language, pending.includes(entry.id)));
  const labels = packageLabels(language);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = rows.filter(item =>
    (kindFilter === "all" || item.kinds.includes(kindFilter))
    // Keep a filtered package mounted while its preview is being calculated.
    && (statusFilter === "all" || item.status === statusFilter || item.displayStatus === statusFilter)
    && [item.name, item.author, item.version, item.entry.id]
      .some(field => field?.toLocaleLowerCase().includes(normalizedQuery)),
  );
  const active = visible.find(item => item.entry.id === selectedPackage) ?? visible[0];
  const resetFilters = () => {
    setQuery("");
    setKindFilter("all");
    setStatusFilter("all");
  };
  const stagedUpdate = staged?.report.plugin && snapshot.state.packages.some(entry =>
    entry.api2 && entry.id === staged.package.id && entry.current !== staged.report.digest);
  return <div className={`theme-manager-backdrop${embedded ? " is-embedded" : ""}`} data-no-window-drag
    onKeyDown={event => { if (!embedded && event.key === "Escape") onClose?.(); }}>
    <section ref={dialogRef} className={`theme-manager${embedded ? " is-embedded" : ""}`}
      role={embedded ? "region" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={text("插件管理", "Plugin Manager")}>
      <header className="extension-page-header">
        <div>
          <p className="section-kicker">{text("本地扩展", "Local Extensions")}</p>
          {embedded ? <h1>{text("插件管理", "Plugin Manager")}</h1> : <h2>{text("插件管理", "Plugin Manager")}</h2>}
          <p>{text("安装扩展包，管理各版本的权限、参数和启用状态。", "Install extension packages and manage permissions, settings and versions.")}</p>
        </div>
        {!embedded && <button onClick={onClose} autoFocus>{text("关闭", "Close")}</button>}
      </header>
      {(error || manager.error) && <p className="extension-notice" role="alert">{error || manager.error}</p>}
      {manager.error && <button onClick={() => perform(() => manager.initialize())}>
        {text("重新加载插件仓库", "Retry loading extensions")}
      </button>}
      {(busy || importing) && <p className="extension-notice" role="status">{text("正在处理…", "Working…")}</p>}
      <fieldset className="theme-manager-controls" disabled={busy || snapshot.readOnly || Boolean(manager.error)}>
        <div className="theme-manager-toolbar">
          <div className="theme-actions">
            {!android && <>
              <button className="extension-primary" disabled={importing} onClick={() => choose(false)}>{text("导入扩展包", "Import package")}</button>
              {snapshot.runtime.bundledPackages.map(({ id, name, digest, version, action }) => {
                if (!action) return null;
                const title = themeText(name, language);
                const label = action === "install" ? text(`安装随附的${title}`, `Install bundled ${title}`)
                  : action === "repair" ? text(`修复${title}`, `Repair ${title}`)
                  : text(`审核随附更新 ${title} v${version}`, `Review bundled update ${title} v${version}`);
                return <button key={digest} disabled={importing || pending.includes(id) || snapshot.runtime.updating.includes(id)}
                  onClick={() => perform(async () => {
                    setStaged(undefined);
                    setStaged({ ...await manager.inspectExtension({ digest }).catch(importFailure), bundled: true });
                  }, importScope)}>{label}</button>;
              })}
              {import.meta.env.DEV && <button disabled={importing} onClick={() => choose(true)}>{text("导入扩展目录", "Import folder")}</button>}
            </>}
          </div>
          <button aria-pressed={snapshot.state.safeMode} disabled={snapshot.state.safeMode && rows.some(item => item.stopping)} onClick={() =>
            perform(() => manager.mutate("safe", { enabled: !snapshot.state.safeMode }))
          }>{snapshot.state.safeMode ? text("退出安全模式", "Leave safe mode") : text("进入安全模式", "Enter safe mode")}</button>
        </div>
        {android && <p className="extension-notice">{text("扩展包可在桌面端导入。", "Packages can be imported in the desktop app.")}</p>}
        {snapshot.state.safeMode && <p className="extension-notice" role="status">
          {text("安全模式已开启，当前使用默认界面和播放组件。", "Safe mode is on. Default interface and playback components are in use.")}
        </p>}
        {staged && <section className="extension-surface theme-import-review">
          <p className="section-kicker">{text("审核导入", "Review Import")}</p>
          <h3>{themeText(staged.package.name, language)} · v{staged.package.version}</h3>
          <p>{staged.package.id} · {staged.package.author.name}</p>
          <p>{themeText(staged.package.description, language)}</p>
          {playbackUI && "capabilities" in staged.package && <p>{[...staged.package.capabilities.required, ...staged.package.capabilities.optional]
            .map(capability => playbackUI.capabilityLabel(capability, en)).join(" · ")}</p>}
          {Boolean(staged.report.plugin?.networkDomains?.length) && <p>
            {text("联网域名", "Network domains")} · {staged.report.plugin?.networkDomains?.join(", ")}
          </p>}
          {Boolean(staged.report.plugin?.settings?.fields.length) && <p>
            {text("来源可读取由宿主管理的本插件设置。", "The source can read its own host-managed settings.")}
          </p>}
          {staged.report.plugin?.mediaDelivery?.map(rule => <p key={rule.domain}>
            {text("仅媒体传输", "Media transfers only")} · {rule.domain} {text("及子域", "and subdomains")} · Referer {rule.refererOrigin}
          </p>)}
          {staged.replacingCandidate && <p className="extension-notice" role="status">
            {text(`将替换待审核的 v${staged.replacingCandidate.version}，当前运行版本保持不变。`,
              `Replaces pending v${staged.replacingCandidate.version}. The active version stays unchanged.`)}
          </p>}
          <p>{staged.repair
            ? text("修复会恢复同一版本的文件，保留设置和下载记录。完成后扩展停用，启用时需重新批准联网权限。", "Repair restores this exact version and keeps its settings and downloads. The extension stays disabled until you enable it and approve network access again.")
            : staged.report.plugin
            ? stagedUpdate
              ? text("暂存后可在插件卡片里审核权限并应用更新。", "Review permissions and apply the staged update from the plugin card.")
              : text("作者信息由作者填写。安装后可在插件管理中启用。", "Author information is self-reported. Enable the package after installation.")
            : text("作者信息由作者填写。同 ID 导入将创建待审核版本。", "Author information is self-reported. An existing ID stages a version for review.")}</p>
          <div className="theme-actions">
            <button className="extension-primary" disabled={busy || importing} onClick={() => perform(async () => {
              try {
                await manager.install(staged.ticket).catch(importFailure);
              } finally {
                // Tickets are single use, even when validation rejects an install.
                setStaged(current => current?.ticket === staged.ticket ? undefined : current);
              }
              resetFilters();
              setSelectedPackage(staged.package.id);
            }, importScope)}>{staged.repair ? text("确认修复", "Confirm repair")
                : stagedUpdate ? text("暂存更新", "Stage update")
                : staged.bundled ? text("确认安装", "Confirm install")
                : text("确认本地导入", "Confirm local import")}</button>
            <button disabled={busy || importing} onClick={() => setStaged(undefined)}>{text("取消", "Cancel")}</button>
          </div>
        </section>}
        <section className="plugin-packages">
          <div className="plugin-list-heading">
            <h3>{text("已安装", "Installed packages")}</h3>
            <span className="extension-badge" role="status">{visible.length} / {rows.length}</span>
          </div>
          {rows.length ? <div className="plugin-workspace">
            <div className="extension-surface plugin-browser">
              <input type="search" aria-label={text("搜索插件", "Search extensions")}
                placeholder={text("搜索名称、作者或 ID", "Search name, author or ID")}
                value={query} onChange={event => setQuery(event.target.value)} />
              <div className="plugin-browser-filters">
                <select aria-label={text("按能力筛选", "Filter by capability")} value={kindFilter}
                  onChange={event => setKindFilter(event.target.value as PackageKind | "all")}>
                  <option value="all">{text("全部能力", "All capabilities")}</option>
                  {Object.entries(labels.kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                <select aria-label={text("按状态筛选", "Filter by status")} value={statusFilter}
                  onChange={event => setStatusFilter(event.target.value as PackageStatus | "all")}>
                  <option value="all">{text("全部状态", "All states")}</option>
                  {Object.entries(labels.status).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <nav aria-label={text("已安装插件列表", "Installed extension list")} className="plugin-browser-list">
                {visible.map(item => <button key={item.entry.id} className="plugin-package-row"
                  aria-current={item === active ? "true" : undefined} onClick={() => setSelectedPackage(item.entry.id)}>
                  <PackageIcon entry={item.entry} />
                  <span className="plugin-row-label">
                    <strong>{item.name}</strong>
                    <span>{[item.version && `v${item.version}`, labels.status[item.displayStatus]].filter(Boolean).join(" · ")}</span>
                  </span>
                  {item.status !== "archived" && item.entry.candidate && item.entry.current && <span className="plugin-row-update"
                    aria-label={text("有待审核更新", "Update to review")} title={text("有待审核更新", "Update to review")} />}
                </button>)}
              </nav>
            </div>
            <div className="plugin-workspace-detail" role="region" aria-label={text("插件详情", "Extension details")}>
              {active ? active.entry.api2
                ? <Api2PluginCard key={active.entry.id} item={active} language={language}
                  busy={busy || pending.includes(active.entry.id)} perform={perform} />
                : active.status === "archived" || !playbackToolsEnabled
                ? <ArchivedCard key={active.entry.id} item={active} language={language} perform={perform} />
                : <PackageCard key={active.entry.id} item={active} language={language} perform={perform}
                  keepSettings={keepSettings[active.entry.id] ?? false}
                  onKeepSettings={value => setKeepSettings(current => ({ ...current, [active.entry.id]: value }))} />
                : <div className="extension-surface plugin-empty">
                  <span aria-hidden="true"><PlayerIcon name="plugin" /></span>
                  <div><strong>{text("没有符合筛选条件的插件", "No matching extensions")}</strong>
                    <p>{text("可以修改搜索词或清除筛选。", "Try a different search or clear the filters.")}</p>
                    <button onClick={resetFilters}>{text("清除筛选", "Clear filters")}</button>
                  </div>
                </div>}
            </div>
          </div> : <div className="extension-surface plugin-empty">
            <span aria-hidden="true"><PlayerIcon name="plugin" /></span>
            <div><strong>{text("还没有安装扩展", "No extensions installed")}</strong>
              <p>{text("导入 .nmplugin 扩展包后，可在这里管理。", "Import a .nmplugin package to manage it here.")}</p>
            </div>
          </div>}
        </section>
        {playbackUI
          ? <playbackUI.PlaybackSettings rows={rows} language={language} lyricsBlocked={lyricsBlocked} perform={perform} />
          : <RetiredChoices language={language} perform={perform} />}
      </fieldset>
    </section>
  </div>;
}

function Api2PluginCard({ item, language, busy, perform }: {
  item: PackageOverview;
  language: string;
  busy: boolean;
  perform: (work: () => Promise<unknown>, packageId?: string) => void;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const { entry, manifest, status, stopping } = item;
  const digest = entry.current ?? undefined;
  const [approvedSource, setApprovedSource] = useState<string>();
  const [retainedSettings, setRetainedSettings] = useState<string>();
  const candidateDigest = entry.candidate ?? undefined;
  const revision = manager.snapshot.state.revision;
  const sourceApprovalKey = digest && JSON.stringify([digest, entry.sourceEpoch, manager.snapshot.state.safeMode]);
  useEffect(() => { setApprovedSource(undefined); }, [sourceApprovalKey]);
  const candidate = candidateDigest ? manager.snapshot.reports[candidateDigest]?.plugin : undefined;
  const currentFields = manifest?.settings?.fields ?? [];
  const currentVersion = entry.versions.find(version => version.digest === digest);
  const updating = manager.snapshot.runtime.updating.includes(entry.id);
  const recoveryDeferred = manager.snapshot.runtime.deferredRecovery.includes(entry.id);
  const blocked = updating || stopping;
  const hasAudio = item.kinds.includes("audio");
  const hasSource = item.kinds.includes("lyrics") || hasAudio;
  const capabilities = pluginCapabilities(manager.snapshot);
  const sourceUnavailable = hasAudio && !capabilities.audioSources;
  const candidateHasAudio = candidate?.contributions.some(item => item.type === "source.download");
  const updatesAvailable = capabilities.updates && (capabilities.audioSources || (!hasAudio && !candidateHasAudio));
  const domains = manifest?.networkDomains ?? [];
  const mediaDelivery = manifest?.mediaDelivery ?? [];
  const needsApproval = Boolean(hasSource && (!entry.enabled || entry.sourceRetry) && (domains.length || mediaDelivery.length));
  const approved = approvedSource !== undefined && approvedSource === sourceApprovalKey;
  const attention = status === "attention";
  return <article className="extension-surface plugin-package">
    <div className="plugin-card-heading">
      <PackageIcon entry={entry} />
      <PackageTitle item={item} language={language} />
      <PackageStatusBadge status={item.displayStatus} language={language} />
      {entry.enabled && <button disabled={blocked || busy} onClick={() => perform(async () => {
        setApprovedSource(undefined);
        await manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: false });
      }, entry.id)}>{text("停用", "Disable")}</button>}
      {(!entry.enabled || entry.sourceRetry) && <button
        disabled={blocked || busy || !digest || !manifest || sourceUnavailable || manager.snapshot.state.safeMode || needsApproval && !approved}
        onClick={() => perform(async () => {
          setApprovedSource(undefined);
          if (hasSource && digest) await manager.mutateAtRevision("sourceEnable", revision, { id: entry.id, digest, domains, mediaDelivery });
          else await manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: true });
        }, entry.id)}>{attention ? text("重试", "Retry") : text("启用", "Enable")}</button>}
    </div>
    {entry.sourceRetry && manager.selection.enabled.skin && manager.selection.skin?.packageId === entry.id &&
      manager.availableInterfaceTheme(manager.selection.skin) && <p className="extension-notice">
        {text("界面主题使用中，来源需要重试。", "Interface theme active. Retry the source separately.")}
      </p>}
    {item.description && <p className="plugin-card-description">{item.description}</p>}
    {(sourceUnavailable || recoveryDeferred) && <p className="extension-notice" role="status">
      {recoveryDeferred
        ? text("旧版本的恢复记录已保留。请使用支持插件下载的版本继续恢复。", "Recovery is saved. Open a build with plugin downloads to finish restoring the previous version.")
        : text("当前版本无法运行此扩展的来源功能。", "This build cannot run this extension’s sources.")}
    </p>}
    {manifest && <section className="plugin-permissions">
      <h5>{text("权限", "Permissions")}</h5>
      {domains.length ? <p>{text("联网域名", "Network domains")} · <strong>{domains.join(", ")}</strong></p> : null}
      {mediaDelivery.map(rule => <p key={rule.domain}>
        {text("仅媒体传输", "Media transfers only")} · {rule.domain} {text("及子域", "and subdomains")} · Referer {rule.refererOrigin}
      </p>)}
      {currentFields.length ? <p>{text("读取本插件的宿主管理设置", "Read this extension's host-managed settings")}</p> : null}
      {!domains.length && !currentFields.length && <p>{text("此扩展无需额外权限。", "This extension requires no additional permissions.")}</p>}
      {needsApproval && !sourceUnavailable && <label className="plugin-network-approval">
        <input type="checkbox" checked={approved} disabled={busy || blocked || manager.snapshot.state.safeMode}
          onChange={event => setApprovedSource(event.target.checked ? sourceApprovalKey : undefined)} />
        {mediaDelivery.length
          ? text("批准上述解析域名和媒体传输范围", "Approve the listed lookup domains and media scopes")
          : hasAudio
            ? text("允许向上述域名发送解析所需的信息", "Allow this source to send lookup data to the listed domains")
            : text("允许搜索时向上述域名发送歌曲名、艺术家和专辑", "Allow song title, artist and album to be sent to the listed domains")}
      </label>}
    </section>}
    {entry.lastError && <p className="extension-notice" role="status">{entry.lastError}</p>}
    {entry.quarantined && <p className="extension-notice">
      {text("如果扩展包文件已损坏，可以重新导入原版本修复。", "If the package files are damaged, import the original version again to repair it.")}
    </p>}
    {currentVersion && currentFields.length > 0 && <PluginSettingsEditor key={currentVersion.digest}
      entry={entry} version={currentVersion} fields={currentFields} disabled={entry.enabled || blocked}
      busy={busy} perform={perform} language={language} />}
    {stopping && <p className="extension-notice" role="status">
      {text("权限已撤销，正在等待原生任务停止。", "Access has been revoked. Waiting for native work to stop.")}
    </p>}
    {blocked && !recoveryDeferred && <button onClick={() => perform(() => manager.mutate("snapshot"))}>
      {text("刷新维护状态", "Refresh maintenance status")}
    </button>}
    {recoveryDeferred && <button disabled={busy || stopping} onClick={() => perform(() =>
      manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: false }), entry.id)}>
      {text("放弃恢复并保持停用", "Skip recovery and keep disabled")}
    </button>}
    {candidateDigest && !candidate && !blocked && <section className="plugin-card-details">
      <p role="status">{text("无法读取候选版本。可放弃该版本并重新导入扩展包。", "The candidate could not be read. Discard it and import the package again.")}</p>
      <button disabled={busy} onClick={() => perform(() => manager.mutateAtRevision("pluginDiscardUpdate", revision, {
        id: entry.id, digest: candidateDigest,
      }))}>{text("放弃候选版本", "Discard candidate")}</button>
    </section>}
    {candidate && candidateDigest && !blocked && <PluginUpdateReview
      key={updateScope(manager.snapshot, entry)} id={entry.id} digest={candidateDigest}
      current={manifest} candidate={candidate} updatesAvailable={updatesAvailable}
      language={language} busy={busy} perform={perform} />}
    <details className="plugin-card-details">
      <summary>{text("扩展包详情", "Package details")}</summary>
      <p className="plugin-package-id">{entry.id}</p>
      {hasAudio && <p>{text("卸载会撤销此扩展的权限，已建下载任务和已保存文件会保留。", "Uninstalling revokes this extension’s access. Existing download tasks and saved files are kept.")}</p>}
      <div className="plugin-uninstall">
        {currentFields.length > 0 && digest && <label>
          <input type="checkbox" checked={retainedSettings === sourceApprovalKey} disabled={entry.enabled || blocked || busy}
            onChange={event => setRetainedSettings(event.target.checked ? sourceApprovalKey : undefined)} />
          {text("保留参数供同一版本重装时恢复", "Keep settings for reinstalling this exact package")}
        </label>}
        <button className="extension-danger" disabled={entry.enabled || blocked || busy} onClick={() => perform(() => manager.mutateAtRevision("remove", revision, {
          id: entry.id,
          keepSettings: Boolean(sourceApprovalKey && retainedSettings === sourceApprovalKey),
        }))}>
          {text("卸载扩展", "Uninstall extension")}
        </button>
      </div>
    </details>
  </article>;
}

function PluginSettingsEditor({ entry, version, fields, disabled, busy, perform, language }: {
  entry: PackageEntry;
  version: Version;
  fields: readonly PluginSettingField[];
  disabled: boolean;
  busy: boolean;
  perform: (work: () => Promise<unknown>) => void;
  language: string;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const [draft, setDraft] = useState<{ epoch: number | undefined; settings: ThemeSettings }>();
  const settings = draft && draft.epoch === entry.sourceEpoch ? draft.settings : undefined;
  const revision = manager.snapshot.state.revision;
  return <details className="plugin-card-details">
    <summary>{text("来源设置", "Source settings")}</summary>
    {disabled && <p>{text("停用来源后可编辑。", "Disable the source to edit its settings.")}</p>}
    <form onSubmit={event => {
      event.preventDefault();
      if (disabled || busy || !settings) return;
      perform(async () => {
        await manager.mutateAtRevision("pluginSettings", revision, { id: entry.id, digest: version.digest, settings });
        setDraft(undefined);
      });
    }}>
      <fieldset disabled={disabled || busy}>
        <SettingsFields fields={fields} values={settings ?? version.settings}
          onChange={values => setDraft({ epoch: entry.sourceEpoch, settings: values })} language={language} />
        <button type="submit" disabled={!settings}>{text("保存设置", "Save settings")}</button>
      </fieldset>
    </form>
  </details>;
}

type ArchiveActions = { language: string; perform: (work: () => Promise<unknown>) => void };

function ArchivedCard({ item, language, perform }: ArchiveActions & { item: PackageOverview }) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const { entry } = item;
  const [confirmed, setConfirmed] = useState(false);
  const revision = manager.snapshot.state.revision;
  return <article className="extension-surface plugin-package plugin-archive">
    <div className="plugin-card-heading">
      <PackageIcon entry={entry} />
      <PackageTitle item={item} language={language} />
      <PackageStatusBadge status="archived" language={language} />
    </div>
    <p>{text("旧播放包已停用，当前使用宿主播放组件。配置和原选择已在本机备份，恢复副本不会自动启用旧包。",
      "This playback package is disabled. Settings and previous choices are backed up locally. Restoring a copy keeps the package disabled.")}</p>
    <ul>{entry.versions.map(version => {
      const format = manager.snapshot.reports[version.digest]?.archivedFormat;
      const role = version.digest === entry.current ? text("原版本", "Previously active")
        : version.digest === entry.candidate ? text("候选版本", "Candidate") : text("历史版本", "Previous");
      return <li key={version.digest}>{role} · v{version.version} · {format ? text("格式 ", "Format ") + format : text("格式未知", "Unknown format")}</li>;
    })}</ul>
    <div className="plugin-uninstall">
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        {text("卸载会同时删除此包的本机配置和选择备份", "Uninstalling also deletes this package’s local settings and selection backup")}
      </label>
      <button className="extension-danger" disabled={!confirmed}
        onClick={() => perform(() => manager.mutate("remove", { id: entry.id, revision }))}>
        {text("卸载扩展", "Uninstall extension")}
      </button>
    </div>
  </article>;
}

// Older uninstalls could leave orphaned choices with no package to archive.
function RetiredChoices({ language, perform }: ArchiveActions) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  return (["effect", "lyrics"] as const).map(kind => {
    const ref = manager.selection[kind];
    if (!ref) return null;
    return <p className="extension-notice" key={kind}>{ref.packageId} / {ref.id}{" "}
      <button onClick={() => perform(() => manager.clearRetiredChoice(kind, ref))}>
        {kind === "effect" ? text("清除旧特效选择", "Clear old effect") : text("清除旧歌词选择", "Clear old lyrics")}
      </button>
    </p>;
  });
}

function PackageCard({ item, language, perform, keepSettings, onKeepSettings }: {
  item: PackageOverview;
  language: string;
  perform: (work: () => Promise<unknown>) => void;
  keepSettings: boolean;
  onKeepSettings: (value: boolean) => void;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const { entry, status } = item;
  return <article className="extension-surface plugin-package">
    <div className="plugin-card-heading">
      <PackageIcon entry={entry} />
      <PackageTitle item={item} language={language} />
      <PackageStatusBadge status={status} language={language} />
      {entry.current && item.playback && <button onClick={() => perform(() => manager.mutate("toggle", { id: entry.id, enabled: !entry.enabled || entry.quarantined }))}>
        {entry.quarantined ? text("重试", "Retry") : entry.enabled ? text("停用", "Disable") : text("启用", "Enable")}
      </button>}
    </div>
    {item.description && <p className="plugin-card-description">{item.description}</p>}
    {entry.lastError && <p className="extension-notice" role="status">{entry.lastError}</p>}
    <details className="plugin-card-details" open={!item.playback || !entry.current || Boolean(entry.candidate)}>
      <summary>{text("权限、参数与版本", "Permissions, Settings & Versions")}
        {entry.candidate && !manager.snapshot.reports[entry.candidate]?.archivedFormat && <span className="extension-badge" data-state="pending">{text("待审核版本", "Version to review")}</span>}
      </summary>
      <p className="plugin-package-id">{entry.id}{entry.failures > 0 && ` · ${text("失败次数", "Failures")} ${entry.failures}`}</p>
      {playbackUI && entry.versions.map(version => <playbackUI.VersionEditor key={version.digest} entry={entry} version={version} language={language} perform={perform} />)}
      <div className="plugin-uninstall">
        {item.playback && <label><input type="checkbox" checked={keepSettings} onChange={event => onKeepSettings(event.target.checked)} />
          {text("卸载时仅保留参数", "Keep only settings on uninstall")}
        </label>}
        <button className="extension-danger" onClick={() => perform(() => manager.mutate("remove", { id: entry.id, keepSettings: !!item.playback && keepSettings }))}>
          {text("卸载扩展", "Uninstall extension")}
        </button>
      </div>
    </details>
  </article>;
}
