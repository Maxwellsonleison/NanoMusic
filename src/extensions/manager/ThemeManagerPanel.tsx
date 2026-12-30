import { useInterfaceImage } from "./useInterfaceImage";
import { migrateThemeSettings } from "../package/validate";
import { useState, useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import PlayerIcon from "../../PlayerIcon";
import { requireDesktopFileAccess, runtimePlatform } from "../../lib/platform.ts";
import { themeManager as manager } from "./themeManager";
import type { ManagerSnapshot, PackageEntry, Version } from "./themeManager";
import type {
  ThemeSettings,
  ThemeCapability,
  ValidatedThemePackage,
  SettingValue,
  SettingField,
} from "../contracts/theme";
import type { PluginManifest, PluginSettingField } from "../contracts/plugin";
import {
  isInternalPlugin,
  listAvailableInternalPlugins,
  type InternalPluginDescriptor,
} from "../builtin/internalPlugins";

export const themeText = (
  value: Readonly<Record<string, string>> | undefined,
  language: string,
) => value?.[language] ?? value?.en ?? Object.values(value ?? {})[0] ?? "";

type PackageKind = "theme" | "playback" | "lyrics" | "audio";
type PackageStatus = "enabled" | "disabled" | "attention" | "pending" | "maintenance";
type ScopeFilter = "all" | "installed" | "builtin";

type PackageOverview = {
  entry: PackageEntry;
  manifest?: PluginManifest;
  legacy?: ValidatedThemePackage;
  name: string;
  author?: string;
  license?: string;
  description?: string;
  version?: string;
  kinds: PackageKind[];
  contributions: { id: string; name: string; kind: PackageKind }[];
  status: PackageStatus;
  stopping: boolean;
  internal: boolean;
};

type MenuEntry =
  | { source: "installed"; id: string; item: PackageOverview }
  | { source: "internal"; id: string; descriptor: InternalPluginDescriptor; name: string; description: string };

type StagedPackage = Awaited<ReturnType<typeof manager.inspectExtension>> & {
  bundled?: boolean;
  sourcePath?: string;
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
  const contributions: { id: string; name: string; kind: PackageKind }[] = [];
  if (manifest?.contributions.some(item => item.type === "ui.theme") || contribution?.skins?.length) kinds.push("theme");
  if (contribution?.effects?.length || contribution?.lyrics?.length) kinds.push("playback");
  if (manifest?.contributions.some(item => item.type === "source.lyrics")) kinds.push("lyrics");
  if (manifest?.contributions.some(item => item.type === "source.download")) kinds.push("audio");
  for (const item of manifest?.contributions ?? []) {
    const kind: PackageKind = item.type === "ui.theme" ? "theme" : item.type === "source.lyrics" ? "lyrics" : "audio";
    contributions.push({ id: `${item.type}:${item.id}`, name: themeText(item.name, language) || item.id, kind });
  }
  for (const item of contribution?.skins ?? []) {
    contributions.push({ id: `skin:${item.id}`, name: themeText(item.name, language) || item.id, kind: "theme" });
  }
  for (const item of contribution?.effects ?? []) {
    contributions.push({ id: `effect:${item.id}`, name: themeText(item.name, language) || item.id, kind: "playback" });
  }
  for (const item of contribution?.lyrics ?? []) {
    contributions.push({ id: `lyrics:${item.id}`, name: themeText(item.name, language) || item.id, kind: "playback" });
  }
  const stopping = snapshot.runtime?.stopping?.includes(entry.id) ?? false;
  const status = snapshot.runtime?.updating?.includes(entry.id) || stopping && busy ? "maintenance"
    : stopping || entry.quarantined || entry.sourceRetry || !metadata ? "attention"
    : !entry.enabled || snapshot.state.safeMode ? "disabled"
    : !entry.api2 && (!entry.current || !legacy?.coexistence
      || legacy.manifest.capabilities.required.some(capability => !version?.grants.includes(capability)))
      ? "pending" : "enabled";
  return {
    entry, manifest, legacy, kinds, contributions, status, stopping,
    internal: isInternalPlugin(entry.id),
    name: themeText(metadata?.name, language) || entry.id,
    author: metadata?.author.name,
    license: metadata?.license,
    description: themeText(metadata?.description, language),
    version: version?.version,
  };
}

function packageLabels(language: string) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  return {
    kinds: {
      theme: text("界面主题", "Interface theme"),
      playback: text("播放扩展", "Playback extension"),
      lyrics: text("歌词来源", "Lyrics source"),
      audio: text("音频来源", "Audio source"),
    },
    status: {
      enabled: text("已启用", "Enabled"),
      disabled: text("已停用", "Disabled"),
      attention: text("需处理", "Needs attention"),
      pending: text("待配置", "Needs setup"),
      maintenance: text("处理中", "Working"),
    },
  };
}

function PackageIcon({ entry }: { entry: PackageEntry }) {
  const icon = useInterfaceImage(entry.api2 ? entry.id : undefined, entry.current ?? undefined);
  return <span className={`plugin-card-icon${icon ? " has-image" : ""}`} aria-hidden="true">
    {icon ? <img src={icon} alt="" /> : <PlayerIcon name="plugin" />}
  </span>;
}

function capabilityLabel(capability: ThemeCapability, en: boolean) {
  const labels: Record<ThemeCapability, [string, string]> = {
    "assets.read-own": ["读取包内图片与视频", "Read this package’s images and video"],
    "settings.own": ["保存此扩展的参数", "Save this extension’s settings"],
    "media.current": ["当前歌曲信息与播放时间", "Current song metadata and playback time"],
    "lyrics.current": ["当前歌曲歌词", "Current song lyrics"],
    "audio.analysis": ["当前音乐频谱与能量", "Current music spectrum and energy"],
    "artwork.current": ["当前歌曲封面（暂不可用）", "Current artwork (unavailable)"],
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
              onChange={(e) => onChange({ ...values, [field.id]: e.target.checked })}
            />
          ) : field.type === "enum" ? (
            <select
              value={String(values[field.id])}
              onChange={(e) => onChange({ ...values, [field.id]: e.target.value })}
            >
              {field.options.map((option) => (
                <option key={option} value={option}>{option}</option>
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
        <h4>{version.version} · {language === "en" ? "Legacy format — migration required" : "旧格式 · 需迁移"}</h4>
        <p>{language === "en"
          ? "Installation, permissions and settings are retained. Format 1 cannot run or restore a background replacement."
          : "安装记录、授权和参数已保留。格式 1 不能运行，回退也不会恢复背景接替。"}</p>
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
  if (entry.current && entry.candidate === version.digest && !version.prepared) {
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
  const requested = [...pkg.manifest.capabilities.required, ...pkg.manifest.capabilities.optional];
  return (
    <section className="theme-version">
      <h4>
        v{version.version} ·{" "}
        {entry.current === version.digest
          ? en ? "Current" : "当前版本"
          : entry.previous === version.digest
            ? en ? "Previous snapshot" : "上一版本快照"
            : en ? "Pending review" : "待审核版本"}
      </h4>
      <fieldset>
        <legend>{en ? "Data access (per version)" : "数据授权（按版本保存）"}</legend>
        {requested.map((cap) => (
          <label key={cap}>
            <input
              type="checkbox"
              checked={grants.includes(cap)}
              disabled={cap === "artwork.current"}
              onChange={(e) =>
                setGrants(e.target.checked ? [...grants, cap] : grants.filter((c) => c !== cap))
              }
            />
            {capabilityLabel(cap, en)}{" "}
            {pkg.manifest.capabilities.required.includes(cap)
              ? en ? "(required)" : "（必需）"
              : en ? "(optional)" : "（可选）"}
          </label>
        ))}
      </fieldset>
      <ThemeFields pkg={pkg} values={settings} onChange={setSettings} language={language} />
      <div className="theme-actions">
        <button
          disabled={Boolean(migrationError) && !reset}
          onClick={() => perform(() => manager.configure(entry.id, version.digest, grants, settings))}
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
          {en ? "Use new defaults if migration is unavailable" : "使用新默认配置（旧快照保留）"}
        </label>
      )}
      {entry.current !== version.digest && (
        <button
          disabled={
            pkg.manifest.capabilities.required.some((c) => !version.grants.includes(c)) ||
            (Boolean(migrationError) && !reset)
          }
          onClick={() => perform(() => manager.activate(entry.id, version.digest, reset))}
        >
          {entry.previous === version.digest
            ? en ? "Trial & roll back" : "试运行并回退"
            : en ? "Trial & approve version" : "试运行并批准版本"}
        </button>
      )}
    </section>
  );
}

/** Dedicated mobile-installer-style view: icon, details, one-time permissions, install or exit. */
function PluginInstallerView({
  staged,
  existing,
  language,
  busy,
  error,
  safeMode,
  onInstall,
  onExit,
}: {
  staged: StagedPackage;
  existing?: PackageEntry;
  language: string;
  busy: boolean;
  error: string;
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
  const legacyCaps = "capabilities" in staged.package
    ? [...staged.package.capabilities.required, ...staged.package.capabilities.optional]
    : [];
  const hasPermissions = Boolean(domains.length || mediaDelivery.length || hasSettings || legacyCaps.length);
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
        : hasPermissions
          ? text("授权并安装", "Authorize & install")
          : text("立即安装", "Install now");

  return <section className="plugin-installer" aria-label={modeTitle}>
    <div className="plugin-installer-nav">
      <button type="button" className="plugin-installer-back" disabled={busy} onClick={onExit}>
        ← {text("退出安装", "Exit installer")}
      </button>
      <span className="plugin-installer-step">{modeTitle}</span>
    </div>

    {error && <p className="extension-notice" role="alert">{error}</p>}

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
          {legacyCaps.map(cap => <li key={cap}>
            <strong>{capabilityLabel(cap, en)}</strong>
            <span>{("capabilities" in staged.package && staged.package.capabilities.required.includes(cap))
              ? text("必需权限", "Required")
              : text("可选权限", "Optional")}</span>
          </li>)}
        </ul> : <p className="plugin-installer-clean-perm">
          {text("此插件无需联网或额外敏感权限，仅在本地受限环境中运行。", "No network or sensitive permissions required. Runs in a restricted local context.")}
        </p>}
        <p className="plugin-installer-note">
          {staged.repair
            ? text("修复会恢复当前版本文件并保留已有设置与记录，完成后可重新启用。", "Repair restores package files while preserving settings and records.")
            : isUpdate
              ? text("暂存后可在插件详情中核对迁移配置并应用更新。", "After staging, review any setting changes and apply the update in plugin details.")
              : safeMode
                ? text("当前处于安全模式，安装完成后插件将暂保持停用。", "Safe mode is active; the plugin will stay disabled until you leave safe mode.")
                : text("点击下方安装即同意上述权限并直接启用，无需再次重复授权。", "Installing grants the listed permissions and activates this plugin immediately—no second approval needed.")}
        </p>
      </div>

      <footer className="plugin-installer-footer">
        <button type="button" className="plugin-btn-secondary" disabled={busy} onClick={onExit}>
          {text("退出安装", "Cancel")}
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
      const first = items[0], last = items[items.length - 1];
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

  const [expandedId, setExpandedId] = useState<string>();
  const [uninstallConfirmId, setUninstallConfirmId] = useState<string>();
  const [keepSettings, setKeepSettings] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>("all");
  const [kindFilter, setKindFilter] = useState<PackageKind | "all">("all");
  const [error, setError] = useState("");
  const [statusNotice, setStatusNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [staged, setStaged] = useState<StagedPackage>();

  const en = language === "en";
  const snapshot = manager.snapshot;
  const text = (zh: string, english: string) => en ? english : zh;
  const android = runtimePlatform() === "android";

  useEffect(() => {
    if (!statusNotice) return;
    const timer = window.setTimeout(() => setStatusNotice(""), 4200);
    return () => window.clearTimeout(timer);
  }, [statusNotice]);

  const perform = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    void work()
      .catch((e) =>
        setError(typeof e === "object" && e && "message" in e ? String(e.message) : String(e)),
      )
      .finally(() => setBusy(false));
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
    return () => { disposed = true; unlisten?.(); };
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
      if (typeof path === "string") setStaged({ ...await manager.inspectExtension(path), sourcePath: path });
    });

  const stageInternal = (descriptor: InternalPluginDescriptor) =>
    perform(async () => {
      setStaged({ ...await descriptor.inspect(), bundled: true });
    });

  const storageDir = snapshot.runtime?.storageDir ?? undefined;
  const revealStorage = !android && storageDir ? () => perform(() => manager.revealStorage()) : undefined;

  const installedRows = snapshot.state.packages.map(entry => packageOverview(entry, snapshot, language, busy));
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
      if (entry.source === "installed" && !entry.item.internal) return false;
    }
    const kinds = entry.source === "installed" ? entry.item.kinds : entry.descriptor.kinds;
    if (kindFilter !== "all" && !kinds.includes(kindFilter)) return false;
    if (!normalizedQuery) return true;
    const fields = entry.source === "installed"
      ? [entry.item.name, entry.item.author, entry.item.version, entry.item.entry.id, entry.item.description]
      : [entry.name, entry.descriptor.author, entry.descriptor.version, entry.descriptor.id, entry.description];
    return fields.some(field => field?.toLocaleLowerCase().includes(normalizedQuery));
  });

  const enabledCount = installedRows.filter(item => item.status === "enabled").length;
  const builtinTotalCount = installedRows.filter(item => item.internal).length + availableInternal.length;
  const hasFilters = Boolean(normalizedQuery || scopeFilter !== "all" || kindFilter !== "all");
  const resetFilters = () => {
    setQuery("");
    setScopeFilter("all");
    setKindFilter("all");
  };

  const completeStagedInstall = (current: StagedPackage) =>
    perform(async () => {
      const existing = snapshot.state.packages.find(entry => entry.id === current.package.id);
      const isUpdate = Boolean(current.report.plugin && existing?.api2 && existing.current !== current.report.digest);
      let afterInstall: ManagerSnapshot;
      try {
        afterInstall = await manager.install(current.ticket);
      } catch (err) {
        if (current.repair || typeof err === "object" && err !== null && "code" in err && err.code === "CANCELLED") {
          setStaged(prev => prev?.ticket === current.ticket ? undefined : prev);
        }
        throw err;
      }

      const installedName = themeText(current.package.name, language) || current.package.id;
      let autoEnabled = false;
      if (!current.repair && !isUpdate && !afterInstall.state.safeMode) {
        const entry = afterInstall.state.packages.find(item => item.id === current.package.id);
        const plugin = current.report.plugin;
        if (entry?.api2 && entry.current && plugin && !entry.enabled) {
          const hasSource = plugin.contributions.some(item => item.type === "source.lyrics" || item.type === "source.download");
          try {
            if (hasSource) {
              await manager.mutateAtRevision("sourceEnable", afterInstall.state.revision, {
                id: entry.id,
                digest: entry.current,
                domains: plugin.networkDomains ?? [],
                mediaDelivery: plugin.mediaDelivery ?? [],
              });
            } else {
              await manager.mutateAtRevision("toggle", afterInstall.state.revision, {
                id: entry.id,
                enabled: true,
              });
            }
            autoEnabled = true;
          } catch {
            // Installation succeeded; if activation fails, user can inspect the error in the plugin list.
          }
        }
      }

      resetFilters();
      setStaged(undefined);
      setExpandedId(isUpdate ? current.package.id : undefined);
      setStatusNotice(
        current.repair
          ? text(`已修复「${installedName}」`, `Repaired “${installedName}”`)
          : isUpdate
            ? text(`已暂存「${installedName}」更新，请在下方详情中应用`, `Staged update for “${installedName}”. Review and apply below.`)
            : autoEnabled
              ? text(`已安装并启用「${installedName}」`, `Installed and enabled “${installedName}”`)
              : text(`已安装「${installedName}」`, `Installed “${installedName}”`),
      );
    });

  const uninstallPackage = (entry: PackageEntry, retain: boolean) =>
    perform(async () => {
      if (entry.api2) {
        let revision = manager.snapshot.state.revision;
        if (entry.enabled) {
          const afterDisable = await manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: false });
          if (afterDisable.runtime?.stopping?.includes(entry.id)) {
            setUninstallConfirmId(undefined);
            setExpandedId(entry.id);
            return;
          }
          revision = afterDisable.state.revision;
        }
        await manager.mutateAtRevision("remove", revision, { id: entry.id, keepSettings: retain });
      } else {
        await manager.mutate("remove", { id: entry.id, keepSettings: retain });
      }
      setUninstallConfirmId(undefined);
      setExpandedId(current => current === entry.id ? undefined : current);
    });

  // Dedicated mobile-app-installer-style view when installing/updating/repairing a plugin.
  if (staged) {
    const existing = snapshot.state.packages.find(entry => entry.id === staged.package.id);
    return <div className={`theme-manager-backdrop${embedded ? " is-embedded" : ""}`} data-no-window-drag
      onKeyDown={event => { if (event.key === "Escape" && !busy) { setStaged(undefined); setError(""); } }}>
      <section ref={dialogRef} className={`theme-manager plugin-manager-shell${embedded ? " is-embedded" : ""}`}
        role={embedded ? "region" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={text("插件安装器", "Plugin Installer")}>
        <PluginInstallerView
          staged={staged}
          existing={existing}
          language={language}
          busy={busy}
          error={error}
          safeMode={snapshot.state.safeMode}
          onInstall={() => completeStagedInstall(staged)}
          onExit={() => { setStaged(undefined); setError(""); }}
        />
      </section>
    </div>;
  }

  return <div className={`theme-manager-backdrop${embedded ? " is-embedded" : ""}`} data-no-window-drag
    onKeyDown={event => { if (!embedded && event.key === "Escape") onClose?.(); }}>
    <section ref={dialogRef} className={`theme-manager plugin-manager-shell${embedded ? " is-embedded" : ""}`}
      role={embedded ? "region" : "dialog"} aria-modal={embedded ? undefined : true} aria-label={text("插件管理", "Plugin Manager")}>

      <header className="plugin-manager-top">
        <div className="plugin-manager-heading">
          {embedded ? <h1>{text("插件管理", "Plugin Manager")}</h1> : <h2>{text("插件管理", "Plugin Manager")}</h2>}
          <span className="plugin-manager-summary">
            {installedRows.length > 0
              ? text(`已安装 ${installedRows.length} 个 · 已启用 ${enabledCount} 个`, `${installedRows.length} installed · ${enabledCount} enabled`)
              : text("安装与管理本地及内置扩展插件", "Install and manage local and built-in plugins")}
          </span>
        </div>

        <fieldset className="plugin-top-actions theme-manager-toolbar" disabled={busy || snapshot.readOnly}>
          {!android && <>
            <button type="button" className="extension-primary" onClick={() => choose(false)}>
              {text("导入扩展包", "Import package")}
            </button>
            {import.meta.env.DEV && <button type="button" onClick={() => choose(true)}>
              {text("导入目录", "Import folder")}
            </button>}
            {revealStorage && <button type="button" onClick={revealStorage} title={storageDir}>
              {text("扩展目录", "Storage folder")}
            </button>}
          </>}
          <button
            type="button"
            className={snapshot.state.safeMode ? "plugin-safe-active" : undefined}
            aria-pressed={snapshot.state.safeMode}
            disabled={snapshot.state.safeMode && installedRows.some(item => item.stopping)}
            onClick={() => perform(() => manager.mutate("safe", { enabled: !snapshot.state.safeMode }))}
          >
            {snapshot.state.safeMode ? text("退出安全模式", "Leave safe mode") : text("安全模式", "Safe mode")}
          </button>
          {!embedded && <button type="button" onClick={onClose} autoFocus>{text("关闭", "Close")}</button>}
        </fieldset>
      </header>

      {(error || manager.error) && <p className="extension-notice" role="alert">{error || manager.error}</p>}
      {statusNotice && !error && <p className="extension-notice plugin-success-notice" role="status">{statusNotice}</p>}
      {busy && <p className="extension-notice" role="status">{text("正在处理…", "Working…")}</p>}
      {android && <p className="extension-notice">{text("扩展包可在桌面端导入。", "Packages can be imported in the desktop app.")}</p>}
      {snapshot.state.safeMode && <p className="extension-notice" role="status">
        {text("安全模式已开启，所有扩展已暂停生效。", "Safe mode is on. All extensions are paused.")}
      </p>}

      <fieldset className="plugin-menu-shell" disabled={busy || snapshot.readOnly}>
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
            const expanded = expandedId === entry.id;
            if (entry.source === "internal") {
              return <InternalPluginMenuItem
                key={entry.id}
                descriptor={entry.descriptor}
                name={entry.name}
                description={entry.description}
                expanded={expanded}
                busy={busy}
                language={language}
                onToggleExpand={() => setExpandedId(current => current === entry.id ? undefined : entry.id)}
                onInstall={() => stageInternal(entry.descriptor)}
              />;
            }
            return <InstalledPluginMenuItem
              key={entry.id}
              item={entry.item}
              expanded={expanded}
              confirmingUninstall={uninstallConfirmId === entry.id}
              keepSettings={keepSettings[entry.id] ?? false}
              busy={busy}
              language={language}
              storageDir={storageDir}
              onRevealStorage={revealStorage}
              onImportPackage={!android ? () => choose(false) : undefined}
              onToggleExpand={() => setExpandedId(current => current === entry.id ? undefined : entry.id)}
              onRequestUninstall={() => setUninstallConfirmId(current => current === entry.id ? undefined : entry.id)}
              onCancelUninstall={() => setUninstallConfirmId(undefined)}
              onKeepSettings={value => setKeepSettings(current => ({ ...current, [entry.id]: value }))}
              onConfirmUninstall={() => uninstallPackage(entry.item.entry, keepSettings[entry.id] ?? false)}
              perform={perform}
            />;
          }) : <div className="plugin-menu-empty">
            <span className="plugin-card-icon" aria-hidden="true"><PlayerIcon name="plugin" /></span>
            <div>
              <strong>{hasFilters ? text("没有符合筛选条件的插件", "No matching plugins") : text("还没有安装任何插件", "No plugins installed yet")}</strong>
              <p>{hasFilters
                ? text("试试修改关键词或切换筛选范围。", "Try a different keyword or reset the filters.")
                : text("点击上方「导入扩展包」安装本地 .nmplugin 或 .nmtheme 插件。", "Use Import package above to install a local .nmplugin or .nmtheme package.")}</p>
              {hasFilters && <button type="button" onClick={resetFilters}>{text("重置筛选", "Reset filters")}</button>}
            </div>
          </div>}
        </div>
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
        <button type="button" className="extension-primary plugin-row-btn" disabled={busy} onClick={onInstall}>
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

function InstalledPluginMenuItem({
  item,
  expanded,
  confirmingUninstall,
  keepSettings,
  busy,
  language,
  storageDir,
  onRevealStorage,
  onImportPackage,
  onToggleExpand,
  onRequestUninstall,
  onCancelUninstall,
  onKeepSettings,
  onConfirmUninstall,
  perform,
}: {
  item: PackageOverview;
  expanded: boolean;
  confirmingUninstall: boolean;
  keepSettings: boolean;
  busy: boolean;
  language: string;
  storageDir?: string;
  onRevealStorage?: () => void;
  onImportPackage?: () => void;
  onToggleExpand: () => void;
  onRequestUninstall: () => void;
  onCancelUninstall: () => void;
  onKeepSettings: (value: boolean) => void;
  onConfirmUninstall: () => void;
  perform: (work: () => Promise<unknown>) => void;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const labels = packageLabels(language);
  const { entry, manifest, status, stopping } = item;
  const digest = entry.current ?? undefined;
  const candidateDigest = entry.candidate ?? undefined;
  const revision = manager.snapshot.state.revision;
  const [approvedUpdate, setApprovedUpdate] = useState<string>();
  const [settingsReview, setSettingsReview] = useState<Awaited<ReturnType<typeof manager.reviewPluginUpdate>>>();
  const [settingsOverrides, setSettingsOverrides] = useState<ThemeSettings>({});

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
  const updatesAvailable = manager.snapshot.runtime?.pluginMediaAndUpdates === true;
  const sourceUnavailable = hasAudio && !updatesAvailable;
  const domains = manifest?.networkDomains ?? [];
  const mediaDelivery = manifest?.mediaDelivery ?? [];
  const hasPendingUpdate = Boolean(entry.candidate && entry.current);

  // One-click enable/disable without forcing duplicate permission prompts for already-installed plugins.
  const handleToggleEnabled = () => {
    if (!entry.api2) {
      perform(() => manager.mutate("toggle", { id: entry.id, enabled: !entry.enabled || entry.quarantined }));
      return;
    }
    if (entry.enabled && !entry.sourceRetry) {
      perform(() => manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: false }));
      return;
    }
    perform(async () => {
      if (hasSource) await manager.mutateAtRevision("sourceEnable", revision, { id: entry.id, digest, domains, mediaDelivery });
      else await manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: true });
    });
  };

  const toggleDisabled = entry.api2
    ? blocked || busy || ((!entry.enabled || entry.sourceRetry) && (!manifest || sourceUnavailable || manager.snapshot.state.safeMode))
    : busy;

  const metaLine = [
    item.version && `v${item.version}`,
    item.internal && text("内置", "Built-in"),
    ...item.kinds.map(kind => labels.kinds[kind]),
  ].filter(Boolean).join(" · ");

  return <article className={`plugin-menu-item${expanded ? " is-expanded" : ""}${confirmingUninstall ? " is-confirming" : ""}`} role="listitem">
    <div className="plugin-menu-row">
      <button type="button" className="plugin-menu-main" aria-expanded={expanded} onClick={onToggleExpand}>
        <PackageIcon entry={entry} />
        <span className="plugin-menu-copy">
          <span className="plugin-menu-title-line">
            <strong>{item.name}</strong>
            {metaLine && <span className="plugin-menu-meta-inline">{metaLine}</span>}
            {hasPendingUpdate && <span className="plugin-row-update" aria-label={text("有待审核更新", "Update to review")} title={text("有待审核更新", "Update to review")} />}
          </span>
          <small>{item.description || [item.author, entry.id].filter(Boolean).join(" · ")}</small>
        </span>
      </button>

      <div className="plugin-menu-actions">
        <span className="plugin-status-dot" data-state={status}>{labels.status[status]}</span>
        <button
          type="button"
          className={`plugin-row-btn${!entry.enabled && !toggleDisabled ? " plugin-row-enable" : ""}`}
          disabled={toggleDisabled}
          onClick={handleToggleEnabled}
        >
          {entry.enabled && !entry.sourceRetry
            ? text("禁用", "Disable")
            : status === "attention" ? text("重试", "Retry") : text("启用", "Enable")}
        </button>
        <button
          type="button"
          className="plugin-row-btn plugin-row-uninstall"
          disabled={blocked || busy}
          aria-expanded={confirmingUninstall}
          onClick={onRequestUninstall}
        >
          {text("卸载", "Uninstall")}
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

    {status === "attention" && entry.lastError && !confirmingUninstall && <div className="plugin-inline-fault" role="alert">
      <strong>{entry.lastError}</strong>
      {entry.lastError.includes("未获批准的目标") && <span>
        {text(
          "若开启了代理 / TUN 虚拟网卡（Fake-IP 如 198.18.x.x），安全策略会拦截非公网 IP，请将相关域名（如 bilivideo.com）设为直连后再点击「重试」。",
          "If a proxy or TUN Fake-IP (e.g. 198.18.x.x) is active, non-public IPs are blocked for security. Set the plugin’s media domains (such as bilivideo.com) to Direct and click Retry.",
        )}
      </span>}
    </div>}

    {confirmingUninstall && <div className="plugin-uninstall-confirm" role="region" aria-label={text("确认卸载", "Confirm uninstall")}>
      <div className="plugin-uninstall-copy">
        <strong>{text(`确定卸载「${item.name}」？`, `Uninstall “${item.name}”?`)}</strong>
        <p>{[
          entry.enabled ? text("将自动停用并撤销插件权限。", "The plugin will be disabled and its access revoked.") : text("将从扩展仓库中移除此插件。", "This package will be removed from the repository."),
          hasAudio ? text("已下载的本地文件与任务记录会保留。", "Downloaded files and task records are kept.") : "",
          item.internal ? text("内置插件卸载后仍可随时在「内置」中重新安装。", "You can reinstall this built-in plugin anytime from the Built-in tab.") : "",
        ].filter(Boolean).join(" ")}</p>
        {((entry.api2 && currentFields.length > 0 && digest) || !entry.api2) && <label className="plugin-uninstall-retain">
          <input type="checkbox" checked={keepSettings} onChange={event => onKeepSettings(event.target.checked)} />
          {text("保留参数供重装时恢复", "Keep settings for reinstalling")}
        </label>}
      </div>
      <div className="plugin-uninstall-actions">
        <button type="button" disabled={busy} onClick={onCancelUninstall}>{text("取消", "Cancel")}</button>
        <button type="button" className="extension-danger" disabled={blocked || busy} onClick={onConfirmUninstall}>
          {text("确认卸载", "Confirm uninstall")}
        </button>
      </div>
    </div>}

    {expanded && <div className="plugin-menu-drawer">
      {item.description && <p className="plugin-drawer-desc">{item.description}</p>}

      {(sourceUnavailable || recoveryDeferred) && <p className="extension-notice" role="status">
        {recoveryDeferred
          ? text("旧版本的恢复记录已保留。请使用支持插件下载的版本继续恢复。", "Recovery is saved. Open a build with plugin downloads to finish restoring the previous version.")
          : text("当前版本无法运行此扩展的来源功能。", "This build cannot run this extension’s sources.")}
      </p>}
      {entry.lastError && <p className="extension-notice" role="status">{entry.lastError}</p>}
      {entry.quarantined && <p className="extension-notice">
        {text("扩展包文件可能已损坏，可重新导入原版本修复。", "Package files may be damaged. Import the original version again to repair it.")}
      </p>}
      {stopping && <p className="extension-notice" role="status">
        {text("权限已撤销，正在等待后台任务停止。", "Access revoked. Waiting for background work to stop.")}
      </p>}

      <dl className="plugin-meta-grid">
        <div><dt>{text("插件 ID", "Package ID")}</dt><dd><code className="plugin-meta-code">{entry.id}</code></dd></div>
        <div><dt>{text("版本与格式", "Version & Format")}</dt><dd>{[item.version && `v${item.version}`, entry.api2 ? "API 2.0" : text("经典扩展", "Legacy")].filter(Boolean).join(" · ")}</dd></div>
        {item.author && <div><dt>{text("作者", "Author")}</dt><dd>{item.author}</dd></div>}
        {item.license && <div><dt>{text("许可证", "License")}</dt><dd>{item.license}</dd></div>}
        {storageDir && <div className="plugin-meta-wide">
          <dt>{text("托管位置", "Install path")}</dt>
          <dd className="plugin-meta-path-row">
            <code className="plugin-meta-code" title={storageDir}>{storageDir}</code>
            {onRevealStorage && <button type="button" className="plugin-inline-link" onClick={onRevealStorage}>{text("打开目录", "Open folder")}</button>}
          </dd>
        </div>}
      </dl>

      {item.contributions.length > 0 && <section className="plugin-contributions">
        <h5>{text("提供的内容", "Included capabilities")}</h5>
        <ul>
          {item.contributions.map(contribution => <li key={contribution.id}>
            <strong>{contribution.name}</strong>
            <span>{labels.kinds[contribution.kind]}</span>
          </li>)}
        </ul>
      </section>}

      {entry.api2 && manifest && <section className="plugin-permissions">
        <h5>{text("已授予权限", "Permissions")}</h5>
        {domains.length ? <p>{text("联网域名", "Network domains")} · <strong>{domains.join(", ")}</strong></p> : null}
        {mediaDelivery.map(rule => <p key={rule.domain}>
          {text("仅媒体传输", "Media transfers only")} · {rule.domain} {text("及子域", "and subdomains")} · Referer {rule.refererOrigin}
        </p>)}
        {currentFields.length ? <p>{text("读取本插件的宿主管理设置", "Read this extension’s host-managed settings")}</p> : null}
        {!domains.length && !currentFields.length && <p>{text("此扩展无需额外权限。", "This extension requires no additional permissions.")}</p>}
      </section>}

      {entry.api2 && currentVersion && currentFields.length > 0 && <PluginSettingsEditor key={currentVersion.digest}
        entry={entry} version={currentVersion} fields={currentFields} disabled={entry.enabled || blocked}
        busy={busy} perform={perform} language={language} />}

      {blocked && !recoveryDeferred && <div className="theme-actions plugin-drawer-actions">
        <button type="button" onClick={() => perform(() => manager.mutate("snapshot"))}>
          {text("刷新状态", "Refresh status")}
        </button>
      </div>}
      {recoveryDeferred && <div className="theme-actions plugin-drawer-actions">
        <button type="button" disabled={busy || stopping} onClick={() => perform(() =>
          manager.mutateAtRevision("toggle", revision, { id: entry.id, enabled: false }))}>
          {text("放弃恢复并保持停用", "Skip recovery and keep disabled")}
        </button>
      </div>}

      {entry.api2 && candidateDigest && !candidate && !blocked && <section className="plugin-card-details">
        <p role="status">{text("无法读取候选版本，可放弃后重新导入。", "Candidate version unreadable. Discard and re-import.")}</p>
        <button type="button" disabled={busy} onClick={() => perform(() => manager.mutateAtRevision("pluginDiscardUpdate", revision, {
          id: entry.id, digest: candidateDigest,
        }))}>{text("放弃候选版本", "Discard candidate")}</button>
      </section>}

      {entry.api2 && candidate && !blocked && <section className="plugin-card-details">
        <h5>{text("待审核更新", "Update to review")} · v{candidate.version}</h5>
        <p>{themeText(candidate.description, language)}</p>
        {updatesAvailable && needsSettingsReview && candidateDigest && !preview && <button type="button" disabled={busy} onClick={() => perform(async () => {
          setSettingsReview(await manager.reviewPluginUpdate(entry.id, candidateDigest));
          setSettingsOverrides({});
        })}>{text("预览配置迁移", "Preview settings migration")}</button>}
        {preview && <>
          {preview.removed.length > 0 && <p>{text("新版将移除的设置", "Settings removed")} · {
            preview.removed.map(id => themeText(currentFields.find(field => field.id === id)?.label, language) || id).join(", ")
          }</p>}
          {preview.conflicts.length > 0 && <fieldset disabled={busy}>
            <legend>{text("请选择新版配置值", "Choose values for the new version")}</legend>
            <SettingsFields fields={candidateFields.filter(field => preview.conflicts.includes(field.id))}
              values={{ ...preview.values, ...settingsOverrides }}
              onChange={values => setSettingsOverrides(Object.fromEntries(preview.conflicts.map(id => [id, values[id]])))}
              language={language} />
          </fieldset>}
        </>}
        {Boolean(candidateDomains.length || candidateMedia.length) && <label className="plugin-network-approval">
          <input type="checkbox" checked={approvedUpdate === updateApprovalKey}
            disabled={busy || !updatesAvailable || manager.snapshot.state.safeMode}
            onChange={event => setApprovedUpdate(event.target.checked ? updateApprovalKey : undefined)} />
          {text("批准候选版本的联网范围", "Approve the candidate's network scopes")}
        </label>}
        <div className="theme-actions plugin-drawer-actions">
          <button type="button" className="extension-primary" disabled={busy || !updatesAvailable || manager.snapshot.state.safeMode
            || needsSettingsReview && !preview
            || Boolean(candidateDomains.length || candidateMedia.length) && approvedUpdate !== updateApprovalKey}
            onClick={() => perform(async () => {
              setApprovedUpdate(undefined);
              await manager.mutateAtRevision("pluginUpdate", revision, {
                id: entry.id, digest: candidateDigest, domains: candidateDomains, mediaDelivery: candidateMedia,
                settingsOverrides: preview ? Object.fromEntries(preview.conflicts.map(id => [id, settingsOverrides[id] ?? preview.values[id]])) : {},
              });
            })}>{text("应用更新", "Apply update")}</button>
          <button type="button" disabled={busy} onClick={() => perform(() => manager.mutateAtRevision("pluginDiscardUpdate", revision, {
            id: entry.id, digest: candidateDigest,
          }))}>{text("放弃候选版本", "Discard candidate")}</button>
        </div>
      </section>}

      {!entry.api2 && entry.versions.map(version => <VersionEditor key={version.digest} entry={entry} version={version} language={language} perform={perform} />)}

      {onImportPackage && <div className="plugin-drawer-footer">
        <button type="button" disabled={busy || blocked} onClick={onImportPackage}>
          {text("导入更新或修复包", "Import update or repair")}
        </button>
      </div>}
    </div>}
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
  return <section className="plugin-card-details">
    <h5>{text("插件参数", "Plugin settings")}</h5>
    {disabled && <p className="plugin-settings-note">{text("禁用插件后可编辑参数。", "Disable the plugin to edit its settings.")}</p>}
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
  </section>;
}
