import { SCENE_DIAGNOSTICS_ENABLED } from "./lib/scene/sceneDiagnostics";
import { interfaceThemeStyle } from "./extensions/adapters/interfaceThemeStyle";
import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { emitTo, listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { MacPerformanceSettings, MacSceneRenderSettings, MacVideoCompatibilitySettings } from "./MacSystemSettings";
import { Settings } from "./BrowseViews";
import MacIcon, { type MacIconName } from "./MacIcon";
import { chooseAndScanVisualDirectory } from "./lib/visualLibrary";
import type { MacPreferenceKey, MacSettingsCommand, MacSettingsSnapshot } from "./lib/macSettingsProtocol";

export default function MacSettingsWindow() {
  const [snapshot, setSnapshot] = useState<MacSettingsSnapshot>();
  const [version, setVersion] = useState<string>();
  const [section, setSection] = useState("general");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const received = useRef(false);
  useEffect(() => {
    let disposed = false;
    const stops: (() => void)[] = [];
    const add = (stop: () => void) => { if (disposed) stop(); else stops.push(stop); };
    void getVersion().then(setVersion);
    void (async () => {
      add(await listen<MacSettingsSnapshot>("nanomusic://settings-state", event => { received.current = true; setSnapshot(event.payload); }));
      add(await listen<string>("nanomusic://settings-error", event => setError(event.payload)));
      add(await listen<string>("nanomusic://menu-control", event => {
        if (event.payload !== "select-all") return;
        const field = document.activeElement;
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.select();
        else document.execCommand("selectAll");
      }));
      if (!disposed) await emitTo("main", "nanomusic://settings-request");
    })().catch(error => setError(String(error)));
    const retry = window.setInterval(() => { if (!disposed && !received.current) void emitTo("main", "nanomusic://settings-request").catch(() => undefined); }, 750);
    return () => { disposed = true; stops.forEach(stop => stop()); window.clearInterval(retry); };
  }, []);
  useEffect(() => { content.current?.scrollTo(0, 0); }, [section]);
  const en = snapshot?.language === "en";
  const text = (zh: string, english: string) => en ? english : zh;
  const send = (command: MacSettingsCommand) => { setError(""); return emitTo("main", "nanomusic://settings-command", command).catch(error => setError(String(error))); };
  const preference = (key: MacPreferenceKey, value: string | boolean | number | null) => {
    setSnapshot(current => current ? { ...current, [key]: value } : current);
    void send({ action: "preference", key, value });
  };
  const perform = async (action: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await action(); } catch (error) { setError(String(error)); } finally { setBusy(false); }
  };
  const sections: { id: string; icon: MacIconName; title: string; description: string }[] = [
    { id:"general",icon:"settings",title:text("通用与播放", "General & Playback"),description:text("外观、播放与语言", "Appearance, playback and language") },
    { id:"library",icon:"music",title:text("音乐库", "Music Library"),description:text("管理本地音乐文件夹", "Manage local music folders") },
    { id:"visual",icon:"album",title:text("播放特效", "Playback Visuals"),description:text("播放背景与视觉资源目录", "Playback visuals and resource folders") },
    ...(SCENE_DIAGNOSTICS_ENABLED ? [{ id: "scene", icon: "settings" as const, title: text("Scene 调试", "Scene Debugging"), description: text("渲染参数与场景素材", "Render settings and scene assets") }] : []),
    { id:"network",icon:"folder",title:text("联网资料", "Online Metadata"),description:text("歌手资料与服务设置", "Artist information and services") },
    { id:"about",icon:"home",title:text("关于", "About"),description:"NanoMusic" },
  ];
  const selected = sections.find(item => item.id === section)!;
  return <main className="player-shell is-macos mac-settings-window" data-section={section} style={interfaceThemeStyle(snapshot?.themeAccent, snapshot?.interfaceTheme)} data-interface-font={snapshot?.interfaceTheme?.font} data-interface-text={snapshot?.interfaceTheme?.textSize} data-interface-radius={snapshot?.interfaceTheme?.radius} data-interface-spacing={snapshot?.interfaceTheme?.spacing} data-interface-theme={snapshot?.themeAccent ? true : undefined}>
    <nav className="mac-settings-sidebar" aria-label={text("设置分类", "Settings categories")}><strong>{text("设置", "Settings")}</strong>{sections.map(item => <button key={item.id} aria-current={item.id === section ? "page" : undefined} className={item.id === section ? "active" : ""} onClick={() => setSection(item.id)}><MacIcon name={item.icon}/>{item.title}</button>)}<small>{text("修改会立即应用到播放器", "Changes apply to the player immediately")}</small></nav>
    <div ref={content} className="mac-settings-content"><header><h1>{selected.title}</h1><p>{selected.description}</p></header>{error && <p className="mac-settings-error" role="alert">{error}</p>}{busy && <p role="status">{text("正在处理…", "Working…")}</p>}
      {snapshot && section === "general" && <MacPerformanceSettings snapshot={snapshot} onChange={value => preference("macRenderMode", value)} />}
      {snapshot && section === "general" && <div className="mac-extension-links">
        <button className="secondary-button" onClick={() => { void send({ action: "open-extension-page", page: "themes" }); }}>{text("界面主题", "Interface Themes")}</button>
        <button className="secondary-button" onClick={() => { void send({ action: "open-extension-page", page: "plugins" }); }}>{text("插件管理", "Plugin Manager")}</button>
      </div>}
      {SCENE_DIAGNOSTICS_ENABLED && snapshot && section === "scene" && <MacSceneRenderSettings snapshot={snapshot} onChange={value => preference("macSceneRenderScale", value)} />}
      {snapshot && section === "visual" && <MacVideoCompatibilitySettings snapshot={snapshot} onChange={value => preference("macVideoCompatibilityEnabled", value)} />}
      {snapshot ? <Settings {...snapshot} macLayout macAppVersion={version}
        onVisualMode={value => preference("visualMode",value)} onReduceMotion={value => preference("reduceMotion",value)} onSceneAudioIntensity={value => preference("sceneAudioIntensity",value)} onArtistImageOnline={value => preference("artistImageOnline",value)} onLastFmApiKey={value => preference("lastFmApiKey",value)} onFanartApiKey={value => preference("fanartApiKey",value)} onHideDelay={value => preference("hideDelay",value)} onSleepTimer={value => preference("sleepTimerMinutes",value)} onLanguage={value => preference("language",value)}
        onAddLibraryFolder={() => { void perform(async () => { const path = await open({directory:true,multiple:false,title:text("选择音乐目录", "Choose Music Folder")}); if (path && !Array.isArray(path)) await send({action:"import-paths",paths:[path]}); }); }}
        onSyncLibrary={() => { void send({action:"sync-library"}); }} onRemoveLibraryFolder={path => { void send({action:"remove-library",path}); }}
        onAddVisualLibrary={kinds => { void perform(async () => { const saved = await chooseAndScanVisualDirectory(text("选择视觉目录", "Choose Visual Folder"), kinds); if (saved) await send({action:"reload-visuals"}); }); }}
        onSyncVisualLibraries={kinds => { void send({action:"sync-visuals",kinds}); }} onRemoveVisualLibrary={path => { void send({action:"remove-visuals",path}); }} onAcceptExternalDisclaimer={() => preference("externalDisclaimerAccepted",true)}
      /> : <p role="status">{text("正在读取播放器设置…", "Loading player settings…")}</p>}
    </div>
  </main>;
}
