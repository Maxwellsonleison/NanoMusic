import { isInternalPlugin, listAvailableInternalPlugins, type InternalPluginDescriptor } from "../builtin/internalPlugins";
import { useInterfaceImage } from "./useInterfaceImage";
import { useState, useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import PlayerIcon from "../../PlayerIcon";
import { requireDesktopFileAccess, runtimePlatform } from "../../lib/platform.ts";
import { updateScope, pluginCapabilities, themeManager as manager } from "./themeManager";
import type { ManagerSnapshot, PackageEntry, Version } from "./themeManager";
import type { ThemeSettings } from "../contracts/package";
import type { PluginManifest, PluginSettingField } from "../contracts/plugin";
import { SettingsFields, themeText } from "./SettingsFields";
import { PluginUpdateReview } from "./PluginUpdateReview";
export { themeText };


// All import paths share one native staging ticket. Keep revocation controls available.
const importScope = Symbol("import");

type MenuEntry =
  | { source: "installed"; id: string; item: PackageOverview }
  | { source: "internal"; id: string; descriptor: InternalPluginDescriptor; name: string; description: string };

type StagedPackage = Awaited<ReturnType<typeof manager.inspectExtension>> & {
  bundled?: boolean;
  sourcePath?: string;
};

type ScopeFilter = "all" | "installed" | "builtin";

type PackageKind = "theme" | "playback" | "lyrics" | "audio";
type PackageStatus = "archived" | "enabled" | "disabled" | "attention" | "maintenance";

type PackageOverview = {
  entry: PackageEntry;
  manifest?: PluginManifest;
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
  const archived = !entry.api2;
  const kinds: PackageKind[] = [];
  if (manifest?.contributions.some(item => item.type === "ui.theme")) kinds.push("theme");
  if (archived) kinds.push("playback");
  if (manifest?.contributions.some(item => item.type === "source.lyrics")) kinds.push("lyrics");
  if (manifest?.contributions.some(item => item.type === "source.download")) kinds.push("audio");
  const stopping = snapshot.runtime.stopping.includes(entry.id);
  const status = archived ? "archived" : snapshot.runtime.updating.includes(entry.id) ? "maintenance"
    : stopping || entry.quarantined || entry.sourceRetry || !manifest ? "attention"
    : !entry.enabled || snapshot.state.safeMode ? "disabled"
    : "enabled";
  return {
    entry, manifest, kinds, status, stopping,
    displayStatus: busy ? "maintenance" : status,
    name: themeText(manifest?.name, language) || entry.id,
    author: manifest?.author.name,
    description: themeText(manifest?.description, language),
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
      attention: text("需要处理", "Needs attention"),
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
function PluginInstallerView({
  staged,
  existing,
  language,
  busy,
  safeMode,
  onInstall,
  onExit,
}: {
  staged: StagedPackage;
  existing?: PackageEntry;
  language: string;
  busy: boolean;
  safeMode: boolean;
  onInstall: () => void;
  onExit: () => void;
}) {
  const en = language === "en";
  const text = (zh: string, english: string) => en ? english : zh;
  const labels = packageLabels(language);
  const plugin = staged.report.plugin;
  const name = themeText(staged.package.name, language) || staged.package.id;
  const description = themeText(staged.package.description, language);
  const isUpdate = Boolean(plugin && existing?.api2 && existing.current !== staged.report.digest);
  const currentVersion = existing?.versions.find(v => v.digest === existing.current)?.version;
  const domains = plugin?.networkDomains ?? [];
  const mediaDelivery = plugin?.mediaDelivery ?? [];
  const hasSettings = Boolean(plugin?.settings?.fields.length);
  const hasPermissions = Boolean(domains.length || mediaDelivery.length || hasSettings);
  const contributions = (plugin?.contributions ?? []).map(item => ({
    id: `${item.type}:${item.id}`,
    name: themeText(item.name, language) || item.id,
    kind: (item.type === "ui.theme" ? "theme" : item.type === "source.lyrics" ? "lyrics" : "audio") as PackageKind,
  }));

  const modeTitle = staged.repair
    ? text("修复插件", "Repair Plugin")
    : isUpdate
      ? text("更新插件", "Update Plugin")
      : text("安装插件", "Install Plugin");

  const primaryLabel = busy
    ? text("正在安装…", "Installing…")
    : staged.repair
      ? text("确认修复", "Confirm repair")
      : isUpdate
        ? text("暂存更新", "Stage update")
        : staged.bundled ? text("确认安装", "Confirm install") : text("确认本地导入", "Confirm local import");

  return <section className="plugin-installer theme-import-review" aria-label={modeTitle}>
    <div className="plugin-installer-nav">
      <button type="button" className="plugin-installer-back" disabled={busy} onClick={onExit}>
        ← {text("退出安装", "Exit installer")}
      </button>
      <span className="plugin-installer-step">{modeTitle}</span>
    </div>

    <div className="plugin-installer-card">
      <header className="plugin-installer-hero">
        <span className={`plugin-installer-icon${staged.iconDataUrl ? " has-image" : ""}`} aria-hidden="true">
          {staged.iconDataUrl ? <img src={staged.iconDataUrl} alt="" /> : <PlayerIcon name="plugin" />}
        </span>
        <h2>{name}</h2>
        <p className="plugin-installer-meta">
          {isUpdate && currentVersion
            ? `v${currentVersion} → v${staged.package.version}`
            : `v${staged.package.version}`}
          {staged.package.author.name ? ` · ${staged.package.author.name}` : ""}
          {staged.package.license ? ` · ${staged.package.license}` : ""}
        </p>
        {description && <p className="plugin-installer-desc">{description}</p>}
      </header>

      <div className="plugin-installer-section">
        <h3>{text("插件信息", "Package details")}</h3>
        <dl className="plugin-installer-kv">
          <div>
            <dt>{text("插件 ID", "Package ID")}</dt>
            <dd><code className="plugin-meta-code">{staged.package.id}</code></dd>
          </div>
          <div>
            <dt>{text("安装来源", "Source")}</dt>
            <dd>
              <code className="plugin-meta-code" title={staged.sourcePath ?? undefined}>
                {staged.sourcePath ?? (staged.bundled ? text("应用内置扩展包", "Built-in extension package") : text("本地扩展包", "Local package"))}
              </code>
            </dd>
          </div>
          {contributions.length > 0 && <div>
            <dt>{text("提供能力", "Capabilities")}</dt>
            <dd>{contributions.map(item => `${item.name}（${labels.kinds[item.kind]}）`).join("、")}</dd>
          </div>}
        </dl>
      </div>

      <div className="plugin-installer-section">
        <h3>{text("权限说明", "Permissions")}</h3>
        {hasPermissions ? <ul className="plugin-installer-perms">
          {domains.length > 0 && <li>
            <strong>{text("联网访问域名", "Network domains")}</strong>
            <span>{domains.join(", ")}</span>
          </li>}
          {mediaDelivery.map(rule => <li key={rule.domain}>
            <strong>{text("媒体流传输范围", "Media delivery scope")}</strong>
            <span>{rule.domain} {text("及子域", "and subdomains")} · Referer {rule.refererOrigin}</span>
          </li>)}
          {hasSettings && <li>
            <strong>{text("配置读取", "Settings access")}</strong>
            <span>{text("仅可读取由宿主管理的本插件参数", "Can read its own host-managed settings only")}</span>
          </li>}
        </ul> : <p className="plugin-installer-clean-perm">
          {text("此插件无需联网或额外敏感权限，仅在本地受限环境中运行。", "No network or sensitive permissions required. Runs in a restricted local context.")}
        </p>}
        {staged.replacingCandidate && <p className="extension-notice" role="status">
            {text(`将替换待审核的 v${staged.replacingCandidate.version}，当前运行版本保持不变。`,
              `Replaces pending v${staged.replacingCandidate.version}. The active version stays unchanged.`)}
          </p>}
        <p className="plugin-installer-note">
          {staged.repair
            ? text("修复会恢复当前版本文件并保留已有设置与记录，完成后可重新启用。", "Repair restores package files while preserving settings and records.")
            : isUpdate
              ? text("暂存后可在插件详情中核对迁移配置并应用更新。", "After staging, review any setting changes and apply the update in plugin details.")
              : safeMode
                ? text("当前处于安全模式，安装完成后插件将暂保持停用。", "Safe mode is active; the plugin will stay disabled until you leave safe mode.")
                : text("安装后请在插件详情中启用并批准所需权限。", "Enable the plugin and approve its permissions in plugin details after installation.")}
        </p>
      </div>

      <footer className="plugin-installer-footer">
        <button type="button" className="plugin-btn-secondary" disabled={busy} onClick={onExit}>
          {text("取消", "Cancel")}
        </button>
        <button type="button" className="extension-primary plugin-installer-confirm" disabled={busy} onClick={onInstall}>
          {primaryLabel}
        </button>
      </footer>
    </div>
  </section>;
}

export default function ThemeManagerPanel({
  language,
  onClose,
  embedded = false,
}: {
  language: string;
  onClose?: () => void;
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
  const [expandedId, setExpandedId] = useState<string | null>();
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [pending, setPending] = useState<(string | symbol)[]>([]);
  const importing = pending.includes(importScope);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<PackageKind | "all">("all");
  const [statusFilter, setStatusFilter] = useState<PackageStatus | "all">("all");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [staged, setStaged] =
      useState<StagedPackage>();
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
          : [{ name: "NanoMusic extension", extensions: ["nmplugin"] }],
      });
      if (typeof path === "string") {
        setStaged(undefined);
        setStaged({ ...await manager.inspectExtension({ path }).catch(importFailure), sourcePath: path });
      }
    }, importScope);
  const storageDir = snapshot.runtime?.storageDir ?? undefined;
  const revealStorage = !android && storageDir ? () => perform(() => manager.revealStorage()) : undefined;

  const installedRows = snapshot.state.packages.map(entry => packageOverview(entry, snapshot, language, pending.includes(entry.id)));
  const availableInternal = listAvailableInternalPlugins(snapshot);
  const labels = packageLabels(language);

  const allEntries: MenuEntry[] = [
    ...installedRows.map((item): MenuEntry => ({ source: "installed", id: item.entry.id, item })),
    ...availableInternal.map((descriptor): MenuEntry => ({
      source: "internal",
      id: descriptor.id,
      descriptor,
      name: themeText(descriptor.name, language) || descriptor.id,
      description: themeText(descriptor.description, language),
    })),
  ];

  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleEntries = allEntries.filter(entry => {
    if (scopeFilter === "installed" && entry.source !== "installed") return false;
    if (scopeFilter === "builtin") {
      if (entry.source === "installed" && !isInternalPlugin(entry.id)) return false;
    }
    const kinds = entry.source === "installed" ? entry.item.kinds : entry.descriptor.kinds;
    if (kindFilter !== "all" && !kinds.includes(kindFilter)) return false;
    if (statusFilter !== "all" && (entry.source !== "installed"
      || (entry.item.status !== statusFilter && entry.item.displayStatus !== statusFilter))) return false;
    if (!normalizedQuery) return true;
    const fields = entry.source === "installed"
      ? [entry.item.name, entry.item.author, entry.item.version, entry.item.entry.id, entry.item.description]
      : [entry.name, entry.descriptor.author, entry.descriptor.version, entry.descriptor.id, entry.description];
    return fields.some(field => field?.toLocaleLowerCase().includes(normalizedQuery));
  });

  const builtinTotalCount = installedRows.filter(item => isInternalPlugin(item.entry.id)).length + availableInternal.length;
  const hasFilters = Boolean(statusFilter !== "all" || normalizedQuery || scopeFilter !== "all" || kindFilter !== "all");
  const resetFilters = () => {
    setQuery("");
    setScopeFilter("all");
    setStatusFilter("all");
    setKindFilter("all");
  };

  const stageBundled = (id: string) => {
    const item = snapshot.runtime.bundledPackages.find(pkg => pkg.id === id);
    if (!item?.action) return;
    perform(async () => {
      setStaged(undefined);
      setStaged({ ...await manager.inspectExtension({ digest: item.digest }).catch(importFailure), bundled: true });
    }, importScope);
  };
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
                if (!action || (action === "install" && isInternalPlugin(id))) return null;
                const title = themeText(name, language);
                const label = action === "install" ? text(`安装随附的${title}`, `Install bundled ${title}`)
                  : action === "repair" ? text(`修复${title}`, `Repair ${title}`)
                  : text(`审核随附更新 ${title} v${version}`, `Review bundled update ${title} v${version}`);
                return <button key={digest} disabled={importing || pending.includes(id) || snapshot.runtime.updating.includes(id)}
                  onClick={() => stageBundled(id)}>{label}</button>;
              })}
              {revealStorage && <button onClick={revealStorage} title={storageDir}>{text("扩展目录", "Storage folder")}</button>}
              {import.meta.env.DEV && <button disabled={importing} onClick={() => choose(true)}>{text("导入扩展目录", "Import folder")}</button>}
            </>}
          </div>
          <button aria-pressed={snapshot.state.safeMode} disabled={snapshot.state.safeMode && installedRows.some(item => item.stopping)} onClick={() =>
            perform(() => manager.mutate("safe", { enabled: !snapshot.state.safeMode }))
          }>{snapshot.state.safeMode ? text("退出安全模式", "Leave safe mode") : text("进入安全模式", "Enter safe mode")}</button>
        </div>
        {android && <p className="extension-notice">{text("扩展包可在桌面端导入。", "Packages can be imported in the desktop app.")}</p>}
        {snapshot.state.safeMode && <p className="extension-notice" role="status">
          {text("安全模式已开启，当前使用默认界面和播放组件。", "Safe mode is on. Default interface and playback components are in use.")}
        </p>}
        {staged && <PluginInstallerView staged={staged} language={language}
          existing={snapshot.state.packages.find(entry => entry.id === staged.package.id)}
          busy={busy || importing} safeMode={snapshot.state.safeMode}
          onExit={() => setStaged(undefined)} onInstall={() => perform(async () => {
              try {
                await manager.install(staged.ticket).catch(importFailure);
              } finally {
                // Tickets are single use, even when validation rejects an install.
                setStaged(current => current?.ticket === staged.ticket ? undefined : current);
              }
              resetFilters();
              setExpandedId(staged.package.id);
          }, importScope)} />}
        <div className="plugin-menu-shell">
          <div className="plugin-filter-bar">
            <div className="plugin-search-wrap">
              <input
                type="search"
                aria-label={text("搜索插件", "Search extensions")}
                placeholder={text("搜索名称、作者或 ID…", "Search name, author, or ID…")}
                value={query}
                onChange={event => setQuery(event.target.value)}
              />
              {query && <button type="button" className="plugin-search-clear" aria-label={text("清除搜索", "Clear search")} onClick={() => setQuery("")}>×</button>}
            </div>
            <div className="plugin-scope-tabs" role="tablist" aria-label={text("插件范围", "Plugin scope")}>
              <button type="button" role="tab" aria-selected={scopeFilter === "all"} className={scopeFilter === "all" ? "active" : ""} onClick={() => setScopeFilter("all")}>
                {text("全部", "All")} <small>{allEntries.length}</small>
              </button>
              <button type="button" role="tab" aria-selected={scopeFilter === "installed"} className={scopeFilter === "installed" ? "active" : ""} onClick={() => setScopeFilter("installed")}>
                {text("已安装", "Installed")} <small>{installedRows.length}</small>
              </button>
              {builtinTotalCount > 0 && <button type="button" role="tab" aria-selected={scopeFilter === "builtin"} className={scopeFilter === "builtin" ? "active" : ""} onClick={() => setScopeFilter("builtin")}>
                {text("内置", "Built-in")} <small>{builtinTotalCount}</small>
              </button>}
            </div>
            <select aria-label={text("按状态筛选", "Filter by status")} value={statusFilter}
              onChange={event => setStatusFilter(event.target.value as PackageStatus | "all")}>
              <option value="all">{text("全部状态", "All states")}</option>
              {Object.entries(labels.status).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <select
              className="plugin-kind-select"
              aria-label={text("按能力筛选", "Filter by capability")}
              value={kindFilter}
              onChange={event => setKindFilter(event.target.value as PackageKind | "all")}
            >
              <option value="all">{text("全部能力", "All capabilities")}</option>
              {Object.entries(labels.kinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>

          <div className="plugin-menu-panel" role="list" aria-label={text("插件列表", "Plugin list")}>
            {visibleEntries.length > 0 ? visibleEntries.map(entry => {
              const expanded = expandedId === entry.id || (expandedId === undefined
                && entry.source === "installed" && entry === visibleEntries[0]);
              if (entry.source === "internal") {
                return <InternalPluginMenuItem
                  key={entry.id}
                  descriptor={entry.descriptor}
                  name={entry.name}
                  description={entry.description}
                  expanded={expanded}
                  busy={busy || importing}
                  language={language}
                  onToggleExpand={() => setExpandedId(current => current === entry.id ? undefined : entry.id)}
                  onInstall={() => stageBundled(entry.id)}
                />;
              }
              const { item } = entry;
              return <article key={entry.id} className="plugin-menu-item" role="listitem">
                <div className="plugin-menu-row">
                  <button type="button" className="plugin-menu-main plugin-package-row" aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : entry.id)}>
                    <PackageIcon entry={item.entry} />
                    <span className="plugin-menu-copy">
                      <span className="plugin-menu-title-line">
                        <strong>{item.name}</strong>
                        <span className="plugin-menu-meta-inline">{[item.version && `v${item.version}`, item.author,
                          ...item.kinds.map(kind => labels.kinds[kind])].filter(Boolean).join(" · ")}</span>
                      </span>
                      <small>{item.description ?? item.entry.id}</small>
                    </span>
                    {item.entry.candidate && item.entry.api2 && <span className="extension-badge">{text("待审核更新", "Update to review")}</span>}
                    <PackageStatusBadge status={item.displayStatus} language={language} />
                    <PlayerIcon name="chevronDown" />
                  </button>
                </div>
                {expanded && <div className="plugin-menu-drawer" role="region" aria-label={text("插件详情", "Extension details")}>
                  {item.entry.api2
                    ? <Api2PluginCard item={item} language={language} busy={busy || pending.includes(entry.id)} perform={perform} />
                    : <ArchivedCard item={item} language={language} perform={perform} />}
                </div>}
              </article>;
            }) : <div className="plugin-menu-empty">
              <span className="plugin-card-icon" aria-hidden="true"><PlayerIcon name="plugin" /></span>
              <div>
                <strong>{hasFilters ? text("没有符合筛选条件的插件", "No matching plugins") : text("还没有安装任何插件", "No plugins installed yet")}</strong>
                <p>{hasFilters
                  ? text("试试修改关键词或切换筛选范围。", "Try a different keyword or reset the filters.")
                  : text("点击上方「导入扩展包」安装本地 .nmplugin 插件。", "Use Import package above to install a local .nmplugin package.")}</p>
                {hasFilters && <button type="button" onClick={resetFilters}>{text("重置筛选", "Reset filters")}</button>}
              </div>
            </div>}
          </div>
        </div>
        <RetiredChoices language={language} perform={perform} />
      </fieldset>
    </section>
  </div>;
}

function InternalPluginMenuItem({
  descriptor,
  name,
  description,
  expanded,
  busy,
  language,
  onToggleExpand,
  onInstall,
}: {
  descriptor: InternalPluginDescriptor;
  name: string;
  description: string;
  expanded: boolean;
  busy: boolean;
  language: string;
  onToggleExpand: () => void;
  onInstall: () => void;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const labels = packageLabels(language);
  const metaLine = [`v${descriptor.version}`, text("内置", "Built-in"), ...descriptor.kinds.map(kind => labels.kinds[kind])].join(" · ");
  return <article className={`plugin-menu-item${expanded ? " is-expanded" : ""}`} role="listitem">
    <div className="plugin-menu-row">
      <button type="button" className="plugin-menu-main" aria-expanded={expanded} onClick={onToggleExpand}>
        <span className="plugin-card-icon has-image" aria-hidden="true">
          <img src={descriptor.iconUrl} alt="" />
        </span>
        <span className="plugin-menu-copy">
          <span className="plugin-menu-title-line">
            <strong>{name}</strong>
            <span className="plugin-menu-meta-inline">{metaLine}</span>
          </span>
          <small>{description}</small>
        </span>
      </button>
      <div className="plugin-menu-actions">
        <span className="plugin-status-dot" data-state="uninstalled">{text("未安装", "Not installed")}</span>
        <button type="button" className="extension-primary plugin-row-btn" disabled={busy} onClick={onInstall}
          aria-label={text(`安装随附的${name}`, `Install bundled ${name}`)}>
          {text("安装", "Install")}
        </button>
        <button
          type="button"
          className={`plugin-expand-btn${expanded ? " is-open" : ""}`}
          aria-expanded={expanded}
          aria-label={expanded ? text("收起详情", "Collapse details") : text("展开详情", "Expand details")}
          onClick={onToggleExpand}
        >
          <PlayerIcon name="chevronDown" />
        </button>
      </div>
    </div>
    {expanded && <div className="plugin-menu-drawer">
      <p className="plugin-drawer-desc">{description}</p>
      <dl className="plugin-meta-grid">
        <div><dt>{text("插件 ID", "Package ID")}</dt><dd><code className="plugin-meta-code">{descriptor.id}</code></dd></div>
        <div><dt>{text("版本与来源", "Version & Source")}</dt><dd>v{descriptor.version} · {text("内置插件", "Built-in plugin")}</dd></div>
        <div><dt>{text("作者", "Author")}</dt><dd>{descriptor.author}</dd></div>
        <div><dt>{text("许可证", "License")}</dt><dd>{descriptor.license}</dd></div>
      </dl>
    </div>}
  </article>;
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
