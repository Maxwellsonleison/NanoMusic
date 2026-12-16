import { useInterfaceImage } from "./useInterfaceImage";
import { migrateThemeSettings } from "../package/validate";
import { useState, useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import PlayerIcon from "../../PlayerIcon";
import { requireDesktopFileAccess, runtimePlatform } from "../../lib/platform.ts";
import { pluginCapabilities, themeManager as manager } from "./themeManager";
import type { ManagerSnapshot, PackageEntry, Version } from "./themeManager";
import type {
  ThemeSettings,
  ThemeCapability,
  ValidatedThemePackage,
  SettingValue,
  SettingField,
} from "../contracts/theme";
import type { PluginManifest, PluginSettingField } from "../contracts/plugin";
import { emptyPluginSelection, type PluginSelectionV2 } from "./selection";
export const themeText = (
  value: Readonly<Record<string, string>> | undefined,
  language: string,
) => value?.[language] ?? value?.en ?? Object.values(value ?? {})[0] ?? "";

type PackageKind = "theme" | "playback" | "lyrics" | "audio";
type PackageStatus = "enabled" | "disabled" | "attention" | "pending" | "maintenance";

type PackageOverview = {
  entry: PackageEntry;
  manifest?: PluginManifest;
  legacy?: ValidatedThemePackage;
  name: string;
  author?: string;
  description?: string;
  version?: string;
  kinds: PackageKind[];
  status: PackageStatus;
  stopping: boolean;
};

function packageOverview(entry: PackageEntry, snapshot: ManagerSnapshot, language: string, busy: boolean): PackageOverview {
  const digest = entry.current ?? entry.candidate;
  const version = entry.versions.find(item => item.digest === digest);
  const manifest = entry.api2 && digest ? snapshot.reports[digest]?.plugin : undefined;
  let legacy: ValidatedThemePackage | undefined;
  if (!entry.api2 && digest) {
    try { legacy = manager.package(digest); } catch { /* Report the unavailable package in the list. */ }
  }
  const metadata = manifest ?? legacy?.manifest;
  const contribution = legacy?.coexistence?.manifest.contributions;
  const kinds: PackageKind[] = [];
  if (manifest?.contributions.some(item => item.type === "ui.theme") || contribution?.skins?.length) kinds.push("theme");
  if (contribution?.effects?.length || contribution?.lyrics?.length) kinds.push("playback");
  if (manifest?.contributions.some(item => item.type === "source.lyrics")) kinds.push("lyrics");
  if (manifest?.contributions.some(item => item.type === "source.download")) kinds.push("audio");
  const stopping = snapshot.runtime?.stopping?.includes(entry.id) ?? false;
  const status = snapshot.runtime?.updating?.includes(entry.id) || stopping && busy ? "maintenance"
    : stopping || entry.quarantined || entry.sourceRetry || !metadata ? "attention"
    : !entry.enabled || snapshot.state.safeMode ? "disabled"
    : !entry.api2 && (!entry.current || !legacy?.coexistence
      || legacy.manifest.capabilities.required.some(capability => !version?.grants.includes(capability)))
      ? "pending" : "enabled";
  return {
    entry, manifest, legacy, kinds, status, stopping,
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
function capabilityLabel(capability: ThemeCapability, en: boolean) {
  const labels: Record<ThemeCapability, [string, string]> = {
    "assets.read-own": [
      "读取包内图片与视频",
      "Read this package’s images and video",
    ],
    "settings.own": ["保存此扩展的参数", "Save this extension’s settings"],
    "media.current": [
      "当前歌曲信息与播放时间",
      "Current song metadata and playback time",
    ],
    "lyrics.current": ["当前歌曲歌词", "Current song lyrics"],
    "audio.analysis": [
      "当前音乐频谱与能量",
      "Current music spectrum and energy",
    ],
    "artwork.current": [
      "当前歌曲封面（暂不可用）",
      "Current artwork (unavailable)",
    ],
  };
  return labels[capability][en ? 1 : 0];
}
export function ThemeFields({
  pkg,
  values,
  onChange,
  language,
}: {
  pkg: ValidatedThemePackage;
  values: ThemeSettings;
  onChange: (values: ThemeSettings) => void;
  language: string;
}) {
  return <SettingsFields fields={pkg.manifest.settings.fields} values={values} onChange={onChange} language={language} />;
}

function SettingsFields({ fields, values, onChange, language }: {
  fields: readonly (SettingField | PluginSettingField)[];
  values: ThemeSettings;
  onChange: (values: ThemeSettings) => void;
  language: string;
}) {
  return (
    <div className="theme-fields">
      {fields.map((field) => (
        <label key={field.id}>
          <span>{themeText(field.label, language)}</span>
          {field.type === "boolean" ? (
            <input
              type="checkbox"
              checked={Boolean(values[field.id])}
              onChange={(e) =>
                onChange({ ...values, [field.id]: e.target.checked })
              }
            />
          ) : field.type === "enum" ? (
            <select
              value={String(values[field.id])}
              onChange={(e) =>
                onChange({ ...values, [field.id]: e.target.value })
              }
            >
              {field.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={field.type === "color" ? "color" : "number"}
              value={values[field.id] as string | number}
              min={field.type === "number" ? field.min : undefined}
              max={field.type === "number" ? field.max : undefined}
              step={field.type === "number" ? ("step" in field ? field.step : "any") : undefined}
              required={field.type === "number"}
              onChange={(e) =>
                onChange({
                  ...values,
                  [field.id]: (field.type === "number" && e.target.value !== ""
                    ? Number(e.target.value)
                    : e.target.value) as SettingValue,
                })
              }
            />
          )}
        </label>
      ))}
    </div>
  );
}
function VersionEditor({
  entry,
  version,
  language,
  perform,
}: {
  entry: PackageEntry;
  version: Version;
  language: string;
  perform: (work: () => Promise<unknown>) => void;
}) {
  let pkg: ValidatedThemePackage;
  try {
    pkg = manager.package(version.digest);
  } catch (error) {
    return <p role="alert">{String(error)}</p>;
  }
  if (!pkg.coexistence)
    return (
      <section className="theme-version">
        <h4>
          {version.version} ·{" "}
          {language === "en"
            ? "Legacy format — migration required"
            : "旧格式 · 需迁移"}
        </h4>
        <p>
          {language === "en"
            ? "Installation, permissions and settings are retained. Format 1 cannot run or restore a background replacement."
            : "安装记录、授权和参数已保留。格式 1 不能运行，回退也不会恢复背景接替。"}
        </p>
        <pre>
          {JSON.stringify(
            { grants: version.grants, settings: version.settings },
            null,
            2,
          )}
        </pre>
      </section>
    );
  return (
    <EditableVersion
      key={version.digest + JSON.stringify([version.grants, version.settings])}
      pkg={pkg}
      entry={entry}
      version={version}
      language={language}
      perform={perform}
    />
  );
}
function EditableVersion({
  pkg,
  entry,
  version,
  language,
  perform,
}: {
  pkg: ValidatedThemePackage;
  entry: PackageEntry;
  version: Version;
  language: string;
  perform: (work: () => Promise<unknown>) => void;
}) {
  let initial = version.settings,
    migrationError = "";
  if (
    entry.current &&
    entry.candidate === version.digest &&
    !version.prepared
  ) {
    const old = entry.versions.find((v) => v.digest === entry.current)!;
    try {
      initial = migrateThemeSettings(pkg, old.settingsVersion, old.settings);
    } catch (error) {
      migrationError = String(error);
    }
  }
  const [grants, setGrants] = useState(version.grants),
    [settings, setSettings] = useState(initial),
    [reset, setReset] = useState(false);
  const en = language === "en";
  const requested = [
    ...pkg.manifest.capabilities.required,
    ...pkg.manifest.capabilities.optional,
  ];
  return (
    <section className="theme-version">
      <h4>
        {version.version} ·{" "}
        {entry.current === version.digest
          ? en
            ? pkg.manifest.capabilities.required.some(
                (c) => !version.grants.includes(c),
              )
              ? "Current · awaiting permission"
              : "Approved current"
            : pkg.manifest.capabilities.required.some(
                  (c) => !version.grants.includes(c),
                )
              ? "当前版本 · 待授权"
              : "当前获准"
          : entry.previous === version.digest
            ? en
              ? "Previous snapshot"
              : "上一版本快照"
            : en
              ? "Pending authorization / trial"
              : "待授权 / 试运行"}
      </h4>
      <p>
        {en ? "Author (self reported)" : "作者（自述）"}：
        {pkg.manifest.author.name} · {pkg.manifest.license}
      </p>
      <fieldset>
        <legend>
          {en ? "Data access (per version)" : "数据授权（按版本保存）"}
        </legend>
        {requested.map((cap) => (
          <label key={cap}>
            <input
              type="checkbox"
              checked={grants.includes(cap)}
              disabled={cap === "artwork.current"}
              onChange={(e) =>
                setGrants(
                  e.target.checked
                    ? [...grants, cap]
                    : grants.filter((c) => c !== cap),
                )
              }
            />
            {capabilityLabel(cap, en)}{" "}
            {pkg.manifest.capabilities.required.includes(cap)
              ? en
                ? "(required)"
                : "（必需）"
              : en
                ? "(optional)"
                : "（可选）"}
          </label>
        ))}
      </fieldset>
      <ThemeFields
        pkg={pkg}
        values={settings}
        onChange={setSettings}
        language={language}
      />
      <div className="theme-actions">
        <button
          disabled={Boolean(migrationError) && !reset}
          onClick={() =>
            perform(() =>
              manager.configure(entry.id, version.digest, grants, settings),
            )
          }
        >
          {en ? "Save permissions & parameters" : "保存授权与参数"}
        </button>
        {pkg.manifest.settings.fields.length > 0 && <button onClick={() => setSettings(pkg.defaults)}>
          {en ? "Reset fields" : "重置参数"}
        </button>}
      </div>
      {migrationError && (
        <p role="alert">
          {en
            ? "No configuration migration is available. Choose new defaults explicitly or keep the current version."
            : "配置无法自动迁移。请明确选择新默认配置，或继续使用当前版本。"}
        </p>
      )}
      {entry.candidate === version.digest && entry.current && (
        <label>
          <input
            type="checkbox"
            checked={reset}
            onChange={(e) => {
              setReset(e.target.checked);
              if (e.target.checked) setSettings(pkg.defaults);
            }}
          />
          {en
            ? "Use new defaults if migration is unavailable (old snapshot retained)"
            : "使用新默认配置（迁移不可用时手动选择，旧快照保留）"}
        </label>
      )}
      {entry.current !== version.digest && (
        <button
          disabled={
            pkg.manifest.capabilities.required.some(
              (c) => !version.grants.includes(c),
            ) ||
            (Boolean(migrationError) && !reset)
          }
          onClick={() =>
            perform(() => manager.activate(entry.id, version.digest, reset))
          }
        >
          {entry.previous === version.digest
            ? en
              ? "Trial & roll back"
              : "试运行并回退"
            : en
              ? "Trial & approve version"
              : "试运行并批准版本"}
        </button>
      )}
    </section>
  );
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
  const [pendingUpdates, setPendingUpdates] = useState<string[]>([]);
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
  const perform = (work: () => Promise<unknown>, updatingId?: string) => {
    if (updatingId) setPendingUpdates(ids => [...ids, updatingId]);
    else setBusy(true);
    setError("");
    void work()
      .catch((e) =>
        setError(
          typeof e === "object" && e && "message" in e
            ? String(e.message)
            : String(e),
        ),
      )
      .finally(() => {
        if (updatingId) setPendingUpdates(ids => ids.filter(id => id !== updatingId));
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
          : [{ name: "NanoMusic extension", extensions: ["nmplugin", "nmtheme"] }],
      });
      if (typeof path === "string") setStaged(await manager.inspectExtension(path));
    });
  const rows = snapshot.state.packages.map(entry => packageOverview(entry, snapshot, language, busy));
  const labels = packageLabels(language);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visible = rows.filter(item =>
    (kindFilter === "all" || item.kinds.includes(kindFilter))
    && (statusFilter === "all" || item.status === statusFilter)
    && [item.name, item.author, item.version, item.entry.id]
      .some(field => field?.toLocaleLowerCase().includes(normalizedQuery)),
  );
  const active = visible.find(item => item.entry.id === selectedPackage) ?? visible[0];
  const resetFilters = () => {
    setQuery("");
    setKindFilter("all");
    setStatusFilter("all");
  };
  const packages = rows.flatMap(({ entry, legacy: pkg }) => entry.current && pkg?.coexistence
    ? [{ entry, pkg, contributions: pkg.coexistence.manifest.contributions }]
    : []);
  const presets = packages.flatMap(({ entry, pkg, contributions }) => {
    if (!entry.enabled || entry.quarantined) return [];
    const version = entry.versions.find(v => v.digest === entry.current)!;
    return (contributions.presets ?? []).map(preset => (
      <button key={`${entry.id}/${preset.id}`} disabled={pkg.manifest.capabilities.required.some(cap => !version.grants.includes(cap))}
        onClick={() => perform(() => {
          const desired: PluginSelectionV2 = {
            ...emptyPluginSelection(),
            skin: preset.skin ? { packageId: entry.id, kind: "skin", id: preset.skin } : null,
            effect: preset.effect ? { packageId: entry.id, kind: "effect", id: preset.effect } : null,
            lyrics: preset.lyrics ? { packageId: entry.id, kind: "lyrics", id: preset.lyrics } : null,
            preset: `${entry.id}/${preset.id}`,
          };
          return manager.applyPreset(entry.id, version.digest, { ...version.settings, ...preset.settings }, desired);
        })}>
        {themeText(preset.name, language)} · {themeText(pkg.manifest.name, language)}
      </button>
    ));
  });
  const selection = manager.selection;
  const bundledBilibili = snapshot.runtime?.bundledBilibiliPackage;
  const canInstallBundled = bundledBilibili && !snapshot.state.packages.some(entry => entry.id === bundledBilibili);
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
      {busy && <p className="extension-notice" role="status">{text("正在处理…", "Working…")}</p>}
      <fieldset className="theme-manager-controls" disabled={busy || snapshot.readOnly}>
        <div className="theme-manager-toolbar">
          <div className="theme-actions">
            {!android && <>
              <button className="extension-primary" onClick={() => choose(false)}>{text("导入扩展包", "Import package")}</button>
              {canInstallBundled && <button onClick={() => perform(async () => {
                setStaged({ ...await manager.inspectBundledBilibili(), bundled: true });
              })}>{text("安装随附的哔哩哔哩音频", "Install bundled Bilibili Audio")}</button>}
              {import.meta.env.DEV && <button onClick={() => choose(true)}>{text("导入扩展目录", "Import folder")}</button>}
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
          {"capabilities" in staged.package && <p>{[...staged.package.capabilities.required, ...staged.package.capabilities.optional]
            .map(capability => capabilityLabel(capability, en)).join(" · ")}</p>}
          {Boolean(staged.report.plugin?.networkDomains?.length) && <p>
            {text("联网域名", "Network domains")} · {staged.report.plugin?.networkDomains?.join(", ")}
          </p>}
          {Boolean(staged.report.plugin?.settings?.fields.length) && <p>
            {text("来源可读取由宿主管理的本插件设置。", "The source can read its own host-managed settings.")}
          </p>}
          {staged.report.plugin?.mediaDelivery?.map(rule => <p key={rule.domain}>
            {text("仅媒体传输", "Media transfers only")} · {rule.domain} {text("及子域", "and subdomains")} · Referer {rule.refererOrigin}
          </p>)}
          <p>{staged.repair
            ? text("修复会恢复同一版本的文件，保留设置和下载记录。完成后扩展停用，启用时需重新批准联网权限。", "Repair restores this exact version and keeps its settings and downloads. The extension stays disabled until you enable it and approve network access again.")
            : staged.report.plugin
            ? stagedUpdate
              ? text("暂存后可在插件卡片里审核权限并应用更新。", "Review permissions and apply the staged update from the plugin card.")
              : text("作者信息由作者填写。安装后可在插件管理中启用。", "Author information is self-reported. Enable the package after installation.")
            : text("作者信息由作者填写。同 ID 导入将创建待审核版本。", "Author information is self-reported. An existing ID stages a version for review.")}</p>
          <div className="theme-actions">
            <button className="extension-primary" disabled={busy} onClick={() => perform(async () => {
              try {
                await manager.install(staged.ticket);
              } catch (error) {
                if (staged.repair || typeof error === "object" && error !== null && "code" in error && error.code === "CANCELLED") {
                  setStaged(current => current?.ticket === staged.ticket ? undefined : current);
                }
                throw error;
              }
              resetFilters();
              setSelectedPackage(staged.package.id);
              setStaged(undefined);
            })}>{staged.repair ? text("确认修复", "Confirm repair")
                : stagedUpdate ? text("暂存更新", "Stage update")
                : staged.bundled ? text("确认安装", "Confirm install")
                : text("确认本地导入", "Confirm local import")}</button>
            <button disabled={busy} onClick={() => setStaged(undefined)}>{text("取消", "Cancel")}</button>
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
                    <span>{[item.version && `v${item.version}`, labels.status[item.status]].filter(Boolean).join(" · ")}</span>
                  </span>
                  {item.entry.candidate && item.entry.current && <span className="plugin-row-update"
                    aria-label={text("有待审核更新", "Update to review")} title={text("有待审核更新", "Update to review")} />}
                </button>)}
              </nav>
            </div>
            <div className="plugin-workspace-detail" role="region" aria-label={text("插件详情", "Extension details")}>
              {active ? active.entry.api2
                ? <Api2PluginCard key={active.entry.id} item={active} language={language}
                  busy={busy || pendingUpdates.includes(active.entry.id)} perform={perform} />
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
              <p>{text("导入 .nmplugin 或 .nmtheme 扩展包后，可在这里管理。", "Import a .nmplugin or .nmtheme package to manage it here.")}</p>
            </div>
          </div>}
        </section>
        <details className="extension-surface plugin-slots">
          <summary>{text("播放扩展", "Playback Extensions")}</summary>
          {lyricsBlocked && selection.lyrics && <p className="extension-notice" role="status">
            {text("当前背景自带歌词，所选歌词插件已暂挂。", "The current background supplies its own lyrics. Your lyrics plugin is suspended.")}
          </p>}
          {(["effect", "lyrics"] as const).map(kind => {
            const ref = selection[kind];
            const value = ref ? `${ref.packageId}/${ref.id}` : "";
            const retained = ref && !manager.available(ref);
            const label = kind === "effect" ? text("叠加特效", "Effect overlay") : text("歌词插件", "Lyrics plugin");
            return <div key={kind} className="plugin-slot">
              <label className="plugin-slot-choice">
                <span>{label}</span>
                <select value={value} onChange={event => {
                  const next = event.target.value;
                  const [packageId, id] = next.split("/");
                  perform(() => manager.select({
                    ...manager.selection, [kind]: next ? { packageId, id, kind } : null, preset: null,
                  }));
                }}>
                  <option value="">{kind === "lyrics" ? text("默认歌词", "Default lyrics") : text("无叠加特效", "No overlay")}</option>
                  {retained && <option disabled value={value}>{value} · {text("暂不可用", "Unavailable")}</option>}
                  {packages.flatMap(({ entry, pkg, contributions }) =>
                    (contributions[kind === "effect" ? "effects" : "lyrics"] ?? []).map(item => {
                      const key = `${entry.id}/${item.id}`;
                      if (retained && key === value) return null;
                      return <option key={key} value={key} disabled={!manager.available({ packageId: entry.id, kind, id: item.id })}>
                        {themeText(item.name, language)} · {themeText(pkg.manifest.name, language)}
                      </option>;
                    }),
                  )}
                </select>
              </label>
              <label className="plugin-slot-toggle">
                <input type="checkbox" aria-label={kind === "effect" ? text("启用叠加特效", "Enable effect overlay") : text("启用歌词插件", "Enable lyrics plugin")}
                  disabled={!ref} checked={Boolean(ref && selection.enabled[kind])} onChange={event => {
                    const checked = event.target.checked;
                    perform(() => {
                      const current = manager.selection;
                      return manager.select({ ...current, enabled: { ...current.enabled, [kind]: checked }, preset: null });
                    });
                  }} />
                {text("启用", "Enabled")}
              </label>
            </div>;
          })}
        </details>
        {presets.length > 0 && <details className="extension-surface plugin-presets">
          <summary>{text("扩展组合预设", "Extension Presets")}</summary>
          <p>{text("应用预设会一起更新界面主题、叠加特效和歌词选择。", "Applying a preset updates the interface theme, effect overlay and lyrics together.")}</p>
          <div className="theme-actions">{presets}</div>
        </details>}
      </fieldset>
    </section>
  </div>;
}

function Api2PluginCard({ item, language, busy, perform }: {
  item: PackageOverview;
  language: string;
  busy: boolean;
  perform: (work: () => Promise<unknown>, updatingId?: string) => void;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const { entry, manifest, status, stopping } = item;
  const digest = entry.current ?? undefined;
  const [approvedSource, setApprovedSource] = useState<string>();
  const [approvedUpdate, setApprovedUpdate] = useState<string>();
  const [retainedSettings, setRetainedSettings] = useState<string>();
  const [settingsReview, setSettingsReview] = useState<Awaited<ReturnType<typeof manager.reviewPluginUpdate>>>();
  const [settingsOverrides, setSettingsOverrides] = useState<ThemeSettings>({});
  const candidateDigest = entry.candidate ?? undefined;
  const revision = manager.snapshot.state.revision;
  const sourceApprovalKey = digest && JSON.stringify([digest, entry.sourceEpoch]);
  const updateApprovalKey = candidateDigest && JSON.stringify([candidateDigest, revision]);
  const candidate = candidateDigest ? manager.snapshot.reports[candidateDigest]?.plugin : undefined;
  const candidateDomains = candidate?.networkDomains ?? [];
  const candidateMedia = candidate?.mediaDelivery ?? [];
  const currentFields = manifest?.settings?.fields ?? [];
  const candidateFields = candidate?.settings?.fields ?? [];
  const needsSettingsReview = Boolean(currentFields.length || candidateFields.length);
  const preview = settingsReview && settingsReview.digest === candidateDigest
    && settingsReview.revision === revision ? settingsReview.preview : undefined;
  const currentVersion = entry.versions.find(version => version.digest === digest);
  const updating = manager.snapshot.runtime?.updating?.includes(entry.id) ?? false;
  const recoveryDeferred = manager.snapshot.runtime?.deferredRecovery?.includes(entry.id) ?? false;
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
      <PackageStatusBadge status={status} language={language} />
      {entry.enabled && <button disabled={blocked || busy} onClick={() => perform(async () => {
        setApprovedSource(undefined);
        await manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: false });
      })}>{text("停用", "Disable")}</button>}
      {(!entry.enabled || entry.sourceRetry) && <button
        disabled={blocked || busy || !manifest || sourceUnavailable || manager.snapshot.state.safeMode || needsApproval && !approved}
        onClick={() => perform(async () => {
          setApprovedSource(undefined);
          if (hasSource) await manager.mutateAtRevision("sourceEnable", revision, { id: entry.id, digest, domains, mediaDelivery });
          else await manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: true });
        })}>{attention ? text("重试", "Retry") : text("启用", "Enable")}</button>}
    </div>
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
      manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: false }))}>
      {text("放弃恢复并保持停用", "Skip recovery and keep disabled")}
    </button>}
    {candidateDigest && !candidate && !blocked && <section className="plugin-card-details">
      <p role="status">{text("无法读取候选版本。可放弃该版本并重新导入扩展包。", "The candidate could not be read. Discard it and import the package again.")}</p>
      <button disabled={busy} onClick={() => perform(() => manager.mutateAtRevision("pluginDiscardUpdate", revision, {
        id: entry.id, digest: candidateDigest,
      }))}>{text("放弃候选版本", "Discard candidate")}</button>
    </section>}
    {candidate && !blocked && <details key={candidateDigest} className="plugin-card-details" open>
      <summary>{text("待审核更新", "Update to review")} · v{candidate.version}</summary>
      <p>{themeText(candidate.description, language)}</p>
      <p>{updatesAvailable
        ? text("应用时会暂停此插件的活动与下载。更新后可手动继续兼容的任务。", "Applying pauses this plugin's activity and downloads. Continue compatible tasks manually after the update.")
        : text("当前版本无法应用扩展更新。", "This build cannot apply extension updates.")}</p>
      {updatesAvailable && needsSettingsReview && candidateDigest && !preview && <button disabled={busy} onClick={() => perform(async () => {
        setSettingsReview(await manager.reviewPluginUpdate(entry.id, candidateDigest));
        setSettingsOverrides({});
      })}>{text("预览配置迁移", "Preview settings migration")}</button>}
      {preview && <>
        {preview.removed.length > 0 && <p>{text("新版将移除的设置", "Settings removed by this update")} · {
          preview.removed.map(id => themeText(currentFields.find(field => field.id === id)?.label, language) || id).join(", ")
        }</p>}
        {candidateFields.length > preview.conflicts.length && <fieldset disabled>
          <legend>{text("迁移后的配置", "Migrated settings")}</legend>
          <SettingsFields fields={candidateFields.filter(field => !preview.conflicts.includes(field.id))}
            values={preview.values} onChange={() => undefined} language={language} />
        </fieldset>}
        {preview.conflicts.length > 0 && <fieldset disabled={busy}>
          <legend>{text("请选择新版配置值", "Choose values for the new version")}</legend>
          <SettingsFields fields={candidateFields.filter(field => preview.conflicts.includes(field.id))}
            values={{ ...preview.values, ...settingsOverrides }}
            onChange={values => setSettingsOverrides(Object.fromEntries(preview.conflicts.map(id => [id, values[id]])))}
            language={language} />
          <p>{text("应用更新时会确认以上选择。", "Applying the update confirms these choices.")}</p>
        </fieldset>}
      </>}
      {Boolean(candidateDomains.length || candidateMedia.length) && <label className="plugin-network-approval">
        <input type="checkbox" checked={approvedUpdate === updateApprovalKey}
          disabled={busy || !updatesAvailable || manager.snapshot.state.safeMode}
          onChange={event => setApprovedUpdate(event.target.checked ? updateApprovalKey : undefined)} />
        {text("批准候选版本的联网范围", "Approve the candidate's network scopes")}
      </label>}
      {candidateDomains.map(domain => <p key={domain}>
        {text("API 域名", "API domain")} · {domain} {domains.includes(domain) ? "" : text("（新增）", "(new)")}
      </p>)}
      {candidateMedia.map(rule => <p key={rule.domain}>
        {text("仅媒体传输", "Media transfers only")} · {rule.domain} {text("及子域", "and subdomains")} · Referer {rule.refererOrigin}
        {mediaDelivery.some(current => current.domain === rule.domain && current.refererOrigin === rule.refererOrigin)
          ? "" : text("（新增或变更）", "(new or changed)")}
      </p>)}
      <div className="theme-actions">
        <button className="extension-primary" disabled={busy || !updatesAvailable || manager.snapshot.state.safeMode
          || needsSettingsReview && !preview
          || Boolean(candidateDomains.length || candidateMedia.length) && approvedUpdate !== updateApprovalKey}
          onClick={() => perform(async () => {
            setApprovedUpdate(undefined);
            await manager.mutateAtRevision("pluginUpdate", revision, {
              id: entry.id, digest: candidateDigest, domains: candidateDomains, mediaDelivery: candidateMedia,
              settingsOverrides: preview ? Object.fromEntries(preview.conflicts.map(id => [id, settingsOverrides[id] ?? preview.values[id]])) : {},
            });
          }, entry.id)}>{text("应用更新", "Apply update")}</button>
        <button disabled={busy} onClick={() => perform(() => manager.mutateAtRevision("pluginDiscardUpdate", revision, {
          id: entry.id, digest: candidateDigest,
        }))}>{text("放弃候选版本", "Discard candidate")}</button>
      </div>
    </details>}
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
      <button onClick={() => perform(() => manager.mutate("toggle", { id: entry.id, enabled: !entry.enabled || entry.quarantined }))}>
        {entry.quarantined ? text("重试", "Retry") : entry.enabled ? text("停用", "Disable") : text("启用", "Enable")}
      </button>
    </div>
    {item.description && <p className="plugin-card-description">{item.description}</p>}
    {entry.lastError && <p className="extension-notice" role="status">{entry.lastError}</p>}
    <details className="plugin-card-details" open={!entry.current || Boolean(entry.candidate)}>
      <summary>{text("权限、参数与版本", "Permissions, Settings & Versions")}
        {entry.candidate && <span className="extension-badge" data-state="pending">{text("待审核版本", "Version to review")}</span>}
      </summary>
      <p className="plugin-package-id">{entry.id}{entry.failures > 0 && ` · ${text("失败次数", "Failures")} ${entry.failures}`}</p>
      {entry.versions.map(version => <VersionEditor key={version.digest} entry={entry} version={version} language={language} perform={perform} />)}
      <div className="plugin-uninstall">
        <label><input type="checkbox" checked={keepSettings} onChange={event => onKeepSettings(event.target.checked)} />
          {text("卸载时仅保留参数", "Keep only settings on uninstall")}
        </label>
        <button className="extension-danger" onClick={() => perform(() => manager.mutate("remove", { id: entry.id, keepSettings }))}>
          {text("卸载扩展", "Uninstall extension")}
        </button>
      </div>
    </details>
  </article>;
}
