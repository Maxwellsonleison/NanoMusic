import { useState, useSyncExternalStore } from "react";
import type { SupportedLanguage } from "./i18n";
import { interfaceThemeAccent, interfaceThemeAppearance, interfaceThemeStyle, type InterfaceAppearance } from "./extensions/adapters/controlAppearance";
import type { InterfaceTheme } from "./extensions/contracts/plugin";
import { themeManager as manager } from "./extensions/manager/themeManager";
import { themeText } from "./extensions/manager/ThemeManagerPanel";
import type { ThemeRef } from "./extensions/manager/selection";
import PlayerIcon from "./PlayerIcon";

type ThemeChoice = {
  ref: ThemeRef | null;
  name: string;
  source: string;
  accent?: string;
  theme?: InterfaceTheme;
  appearance: InterfaceAppearance;
  disabledByPlugin?: boolean;
};

const DEFAULT_PREVIEW_THEME: InterfaceTheme = {
  id: "default",
  type: "ui.theme",
  name: { "zh-CN": "NanoMusic 默认", en: "NanoMusic Default" },
  palette: {
    accent: "#8A6EE8",
    base: "#0F1014",
    chrome: "#13141A",
    panel: "#171820",
  },
};

export default function ThemeSettingsPage({ language, onManagePlugins }: {
  language: SupportedLanguage;
  onManagePlugins: () => void;
}) {
  const snapshot = useSyncExternalStore(manager.subscribe, () => manager.snapshot);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const selection = manager.selection;
  const available = (ref: ThemeRef | null) => manager.availableInterfaceTheme(ref) || manager.available(ref);
  const activeSkin = selection.enabled.skin && available(selection.skin) ? selection.skin : null;

  const themes: ThemeChoice[] = snapshot.state.packages.flatMap<ThemeChoice>(entry => {
    if (!entry.current) return [];
    if (entry.api2) {
      const manifest = snapshot.reports[entry.current]?.plugin;
      return (manifest?.contributions ?? [])
        .filter((item): item is InterfaceTheme => item.type === "ui.theme")
        .map(theme => ({
          ref: { packageId: entry.id, kind: "skin", id: theme.id } as const,
          name: themeText(theme.name, language),
          source: themeText(manifest?.name, language),
          accent: theme.palette.accent,
          theme,
          appearance: interfaceThemeAppearance(theme) ?? "dark",
          disabledByPlugin: !entry.enabled && !entry.quarantined,
        }));
    }
    try {
      const pkg = manager.package(entry.current);
      return (pkg.coexistence?.manifest.contributions.skins ?? []).map(skin => ({
        ref: { packageId: entry.id, kind: "skin", id: skin.id } as const,
        name: themeText(skin.name, language),
        source: themeText(pkg.manifest.name, language),
        accent: interfaceThemeAccent(pkg.coexistence?.skins.get(skin.id)),
        appearance: "dark" as const,
        disabledByPlugin: !entry.enabled && !entry.quarantined,
      }));
    } catch {
      return [];
    }
  });

  const savedSkin = themes.find(({ ref }) => ref?.packageId === selection.skin?.packageId && ref?.id === selection.skin?.id);

  const apply = async (skin: ThemeRef | null) => {
    setBusy(true);
    setError("");
    try {
      const current = manager.selection;
      await manager.select({ ...current, skin, enabled: { ...current.enabled, skin: true }, preset: null });
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const allChoices: ThemeChoice[] = [
    {
      ref: null,
      name: text("NanoMusic 默认", "NanoMusic Default"),
      source: text("系统内置", "Built-in"),
      accent: DEFAULT_PREVIEW_THEME.palette.accent,
      theme: DEFAULT_PREVIEW_THEME,
      appearance: "dark",
    },
    ...themes,
  ];

  return <section className="settings-page theme-settings-page">
    <header className="extension-page-header">
      <div>
        <h1>{text("界面主题", "Interface Themes")}</h1>
        <p>{text("切换应用界面的浅色、深色与配色风格；主题插件停用或卸载后自动恢复默认。", "Switch light, dark, and accent styles. Disabling or removing a theme plugin automatically restores the default.")}</p>
      </div>
      <button className="secondary-button" onClick={onManagePlugins}>{text("管理主题插件", "Manage plugins")}</button>
    </header>

    {(error || manager.error) && <p className="extension-notice" role="alert">{error || manager.error}</p>}

    {snapshot.state.safeMode && <p className="extension-notice" role="status">
      {text("当前处于安全模式，已暂时恢复默认主题。退出安全模式后可重新切换主题插件。", "Safe Mode is active. Theme plugins are paused until Safe Mode is turned off.")}
    </p>}

    {!snapshot.state.safeMode && selection.skin && !activeSkin && <p className="extension-notice" role="status">
      {text("已自动切回默认主题，先前选择的主题插件当前未启用", "Restored the default theme because the previously selected theme plugin is inactive")}
      {savedSkin ? ` · ${savedSkin.name}` : ""}
    </p>}

    <div className="interface-theme-grid" aria-busy={busy}>
      {allChoices.map(({ ref, name, source, accent, theme, appearance, disabledByPlugin }) => {
        const active = ref ? ref.packageId === activeSkin?.packageId && ref.id === activeSkin.id : !activeSkin;
        const unavailable = Boolean(ref && !available(ref));
        const modeLabel = appearance === "light" ? text("浅色", "Light") : text("深色", "Dark");
        const statusText = active
          ? text("使用中", "Active")
          : unavailable
            ? snapshot.state.safeMode
              ? text("安全模式", "Safe Mode")
              : disabledByPlugin
                ? text("已停用", "Disabled")
                : text("暂不可用", "Unavailable")
            : null;

        return <button
          key={ref ? `${ref.packageId}/${ref.id}` : "default"}
          type="button"
          className="interface-theme-card"
          style={interfaceThemeStyle(accent ?? "#8a6ee8", theme)}
          data-preview-appearance={appearance}
          aria-pressed={active}
          disabled={busy || snapshot.readOnly || unavailable}
          onClick={() => { if (!active || (!ref && selection.skin)) void apply(ref); }}
        >
          <span className="interface-theme-preview" aria-hidden="true">
            <span className="interface-preview-sidebar">
              <i className="is-active" /><i /><i />
            </span>
            <span className="interface-preview-body">
              <span className="interface-preview-hero" />
              <span className="interface-preview-rows"><i /><i /></span>
            </span>
            <span className="interface-preview-fab"><PlayerIcon name="play" /></span>
          </span>
          <span className="interface-theme-caption">
            <span className="interface-theme-caption-copy">
              <strong>{name}</strong>
              <small>{modeLabel} · {source}</small>
            </span>
            {statusText && <span className={`interface-theme-state${active ? " is-active" : ""}`}>
              {active && <i className="interface-theme-dot" aria-hidden="true" />}
              {statusText}
            </span>}
          </span>
        </button>;
      })}
    </div>

    {!themes.length && <div className="interface-theme-empty">
      <p>{text("暂未安装第三方或内置界面主题插件", "No interface theme plugins installed")}</p>
      <button className="secondary-button" onClick={onManagePlugins}>{text("前往插件管理安装", "Install in Plugin Manager")}</button>
    </div>}
  </section>;
}
