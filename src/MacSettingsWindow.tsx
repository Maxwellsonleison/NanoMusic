import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { emitTo, listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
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
    { id:"visual",icon:"album",title:text("视觉资源", "Visuals"),description:text("视觉目录与场景素材", "Visual libraries and scene assets") },
    { id:"network",icon:"folder",title:text("联网资料", "Online Metadata"),description:text("歌手资料与服务设置", "Artist information and services") },
    { id:"about",icon:"home",title:text("关于", "About"),description:"NanoMusic" },
  ];
  const selected = sections.find(item => item.id === section)!;
  return <main className="player-shell is-macos mac-settings-window" data-section={section}>
    <nav className="mac-settings-sidebar" aria-label={text("设置分类", "Settings categories")}><strong>{text("设置", "Settings")}</strong>{sections.map(item => <button key={item.id} aria-current={item.id === section ? "page" : undefined} className={item.id === section ? "active" : ""} onClick={() => setSection(item.id)}><MacIcon name={item.icon}/>{item.title}</button>)}<small>{text("修改会立即应用到播放器", "Changes apply to the player immediately")}</small></nav>
    <div ref={content} className="mac-settings-content"><header><h1>{selected.title}</h1><p>{selected.description}</p></header>{error && <p className="mac-settings-error" role="alert">{error}</p>}{busy && <p role="status">{text("正在处理…", "Working…")}</p>}
      {snapshot && section === "general" && <section className="mac-performance-settings" aria-labelledby="mac-performance-heading">
        <h2 id="mac-performance-heading">{text("性能与系统", "Performance & System")}</h2>
        <label className="setting-row"><span><strong>{text("视觉渲染", "Visual Rendering")}</strong><small>{text("自动随系统低电量模式调整；隐藏窗口后保留音乐播放", "Auto follows Low Power Mode; music continues when the window hides")}</small></span><select value={snapshot.macRenderMode} onChange={event => preference("macRenderMode", event.target.value)}><option value="auto">{text("自动", "Auto")}</option><option value="quality">{text("高画质", "High Quality")}</option><option value="energy">{text("节能", "Energy Saver")}</option></select></label>
        <div className="mac-performance-status" role="status">
          <p>{snapshot.macVisualPolicy?.reducedMotion ? text("静态歌词 · 减少动态效果", "Static lyrics · reduced motion") : snapshot.macVisualPolicy?.active ? text(`视觉刷新上限 ${snapshot.macVisualPolicy.fps} 帧／秒 · ${snapshot.macVisualPolicy.pixelRatio}× 像素比`, `Up to ${snapshot.macVisualPolicy.fps} fps · ${snapshot.macVisualPolicy.pixelRatio}× resolution`) : text("视觉渲染已暂停，音乐播放不受影响", "Visual rendering is suspended; music playback is unaffected")}</p>
          <small>{snapshot.macVisualSystem.reduceMotion ? text("系统减少动态效果：已开启", "System Reduce Motion: on") : text("系统减少动态效果：已关闭", "System Reduce Motion: off")} · {snapshot.macVisualSystem.lowPower ? text("系统低电量模式：已开启", "System Low Power Mode: on") : text("系统低电量模式：已关闭", "System Low Power Mode: off")}</small>
        </div>
      </section>}
      {snapshot && section === "visual" && <section className="mac-performance-settings" aria-labelledby="mac-video-compatibility-heading">
        <h2 id="mac-video-compatibility-heading">{text("视频兼容处理", "Video Compatibility")}</h2>
        <label className="setting-row"><span><strong>{text("允许后台准备兼容视频", "Prepare Compatible Videos in Background")}</strong><small>{text("默认关闭并隐藏已识别的风险视频。开启后逐个准备缓存，成功后才可选择；首次准备会占用计算资源和磁盘。", "Off by default: known risky videos stay hidden. When enabled, cache copies are prepared one at a time and become selectable after success. Preparation uses processing power and disk space.")}</small></span><input type="checkbox" checked={snapshot.macVideoCompatibilityEnabled} onChange={event => preference("macVideoCompatibilityEnabled", event.target.checked)} /></label>
        <div className="mac-performance-status" role="status"><p>{snapshot.macVideoCompatibilityEnabled
          ? text(`已准备 ${snapshot.macVideoCompatibilitySummary.ready} · 正在处理 ${snapshot.macVideoCompatibilitySummary.preparing} · 等待 ${snapshot.macVideoCompatibilitySummary.pending} · 失败 ${snapshot.macVideoCompatibilitySummary.failed}`, `Ready ${snapshot.macVideoCompatibilitySummary.ready} · Preparing ${snapshot.macVideoCompatibilitySummary.preparing} · Queued ${snapshot.macVideoCompatibilitySummary.pending} · Failed ${snapshot.macVideoCompatibilitySummary.failed}`)
          : text(`已屏蔽 ${snapshot.macVideoCompatibilitySummary.blocked} 个风险视频`, `${snapshot.macVideoCompatibilitySummary.blocked} risky videos hidden`)}</p>
          {snapshot.macVideoCompatibilitySummary.checking > 0 && <small>{text("正在检查视频格式…", "Checking video formats…")}</small>}
          <small>{text("关闭后停止准备并隐藏兼容视频，已生成的缓存保留供下次复用。音乐与 Scene 渲染不受此开关影响。", "Turning this off cancels preparation and hides compatible videos. Existing cache copies remain for reuse. Music and Scene rendering are unaffected.")}</small>
        </div>
      </section>}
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
