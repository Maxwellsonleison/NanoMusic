import { useState } from "react";
import BrowseOverlay from "./BrowseOverlay";
import EffectPicker from "./EffectPicker";
import { runtimePlatform } from "./lib/platform";
import type { SupportedLanguage } from "./i18n";
import ThemeManagerPanel from "./extensions/manager/ThemeManagerPanel";
import SceneProjectSettings from "./themes/SceneProjectSettings";
import type { VisualChoice } from "./extensions/contracts/visuals";
import type { ExternalVisualResource } from "./lib/visualLibrary";

export default function ThemeSettingsPage({ language, visualMode, choices, resource, lyricsBlocked, onVisualMode }: {
  language: SupportedLanguage; visualMode: string; choices: readonly VisualChoice[]; resource?: ExternalVisualResource;
  lyricsBlocked: boolean; onVisualMode: (mode: string) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const android = runtimePlatform() === "android";
  const closePicker = () => setPickerOpen(false);
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  return <section className="settings-page theme-settings-page">
    <header><p className="section-kicker">{text("全局外观", "Global Appearance")}</p><h1>{text("主题与插件", "Themes & Plugins")}</h1>
      <p>{text("在这里统一设置背景、Scene 属性与插件。选择自动保存，对播放器全局生效。", "Configure backgrounds, scene properties and plugins here. Choices are saved and apply throughout the player.")}</p></header>
    <section className="settings-group"><h2>{text("播放背景", "Playback Background")}</h2>
      <label className="setting-row"><span><strong>{text("视觉主题", "Visual Theme")}</strong><small>{text("选择内置主题或已导入的视觉资源", "Choose a built-in theme or an imported visual")}</small></span>
        {android ? <button className="secondary-button theme-picker-trigger" onClick={() => setPickerOpen(true)} aria-haspopup="dialog" aria-expanded={pickerOpen}>
          {choices.find(choice => choice.id === visualMode)?.label ?? text("自动", "Auto")}
        </button> : <select aria-label={text("视觉主题", "Visual Theme")} value={visualMode} onChange={event => onVisualMode(event.target.value)}>
          <option value="auto">{text("自动", "Auto")}</option>
          {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
        </select>}
      </label>
    </section>
    {pickerOpen && <BrowseOverlay onClose={closePicker}>
      <div className="queue-backdrop" aria-hidden="true" onClick={closePicker} />
      <div className="theme-settings-picker">
        <EffectPicker open themes={[{ id: "auto", label: text("自动", "Auto"), detail: "", thumbnailClass: "" }, ...choices]} theme={visualMode}
          title={text("视觉主题", "Visual Theme")} language={language} reduceMotion={false} previewsActive={false} onSelect={onVisualMode} onClose={closePicker} />
      </div>
    </BrowseOverlay>}
    <SceneProjectSettings resource={resource} language={language} />
    <ThemeManagerPanel language={language} lyricsBlocked={lyricsBlocked} embedded onClose={() => {}} />
  </section>;
}
