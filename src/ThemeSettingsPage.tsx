import { useState } from "react";
import type { SupportedLanguage } from "./i18n";
import { interfaceThemeAccent, interfaceThemeStyle } from "./extensions/adapters/controlAppearance";
import { themeManager as manager } from "./extensions/manager/themeManager";
import { themeText } from "./extensions/manager/ThemeManagerPanel";
import type { ThemeRef } from "./extensions/manager/selection";
import PlayerIcon from "./PlayerIcon";

export default function ThemeSettingsPage({ language, onManagePlugins }: {
  language: SupportedLanguage;
  onManagePlugins: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const selection = manager.selection;
  const available = (ref: ThemeRef | null) => manager.availableInterfaceTheme(ref) || manager.available(ref);
  const activeSkin = selection.enabled.skin && available(selection.skin) ? selection.skin : null;
  const themes = manager.snapshot.state.packages.flatMap(entry => {
    if (!entry.current) return [];
    if (entry.api2) {
      const manifest = manager.snapshot.reports[entry.current]?.plugin;
      return (manifest?.contributions ?? []).filter(theme => theme.type === "ui.theme").map(theme => ({
        ref: { packageId: entry.id, kind: "skin", id: theme.id } as const,
        name: themeText(theme.name, language),
        source: themeText(manifest?.name, language),
        accent: theme.palette.accent,
      }));
    }
    try {
      const pkg = manager.package(entry.current);
      return (pkg.coexistence?.manifest.contributions.skins ?? []).map(skin => ({
        ref: { packageId: entry.id, kind: "skin", id: skin.id } as const,
        name: themeText(skin.name, language),
        source: themeText(pkg.manifest.name, language),
        accent: interfaceThemeAccent(pkg.coexistence?.skins.get(skin.id)),
      }));
    } catch {
      return [];
    }
  });
  const savedSkin = themes.find(({ ref }) => ref.packageId === selection.skin?.packageId && ref.id === selection.skin.id);
  const apply = async (skin: ThemeRef | null) => {
    setBusy(true);
    setError("");
    try {
      const current = manager.selection;
      await manager.select({ ...current, skin, enabled: { ...current.enabled, skin: true }, preset: null });
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };
  return <section className="settings-page theme-settings-page">
    <header className="extension-page-header">
      <div>
        <p className="section-kicker">{text("个性化", "Personalize")}</p>
        <h1>{text("界面主题", "Interface Themes")}</h1>
        <p>{text("更换音乐库、导航和播放器控件的界面风格。", "Change the appearance of your library, navigation and player controls.")}</p>
      </div>
      <button className="secondary-button" onClick={onManagePlugins}>{text("管理主题包", "Manage theme packages")}</button>
    </header>
    {(error || manager.error) && <p className="extension-notice" role="alert">{error || manager.error}</p>}
    {selection.skin && !activeSkin && <p className="extension-notice" role="status">
      {text("当前使用默认主题。已保存的主题暂未应用", "Using the default theme. Saved theme is inactive")}
      {savedSkin ? ` · ${savedSkin.name}` : ""}
    </p>}
    <div className="interface-theme-grid" aria-busy={busy}>
      {[{ ref: null, name: text("NanoMusic 默认", "NanoMusic Default"), source: text("内置主题", "Built-in"), accent: undefined }, ...themes].map(({ ref, name, source, accent }) => {
        const active = ref ? ref.packageId === activeSkin?.packageId && ref.id === activeSkin.id : !activeSkin;
        const unavailable = ref && !available(ref);
        return <button key={ref ? `${ref.packageId}/${ref.id}` : "default"} className="interface-theme-card" style={interfaceThemeStyle(accent ?? "#a587f7")}
          aria-pressed={active} disabled={busy || manager.snapshot.readOnly || Boolean(unavailable)} onClick={() => { if (!active || !ref && selection.skin) void apply(ref); }}>
          <span className="interface-theme-preview" aria-hidden="true">
            <i /><span><i /><i /><i /></span><PlayerIcon name="play" />
          </span>
          <span className="interface-theme-caption"><span><strong>{name}</strong><small>{source}</small></span>
            {active ? <span className="extension-badge" data-state="enabled">{text("使用中", "Active")}</span>
              : unavailable ? <span className="extension-badge">{text("暂不可用", "Unavailable")}</span> : null}
          </span>
        </button>;
      })}
    </div>
    {!themes.length && <p className="extension-notice">{text("在插件管理中导入带有界面主题的扩展包，安装并启用后即可在此切换。", "Install and enable a package with an interface theme in Plugin Manager to use it here.")}</p>}
  </section>;
}
