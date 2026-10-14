import type { MacSettingsSnapshot } from "./lib/macSettingsProtocol";
import type { MacRenderMode } from "./lib/macVisualPolicy";

export function MacPerformanceSettings({ snapshot, onChange }: {
  snapshot: Pick<MacSettingsSnapshot, "language" | "macRenderMode" | "macVisualSystem" | "macVisualPolicy">;
  onChange: (mode: MacRenderMode) => void;
}) {
  const text = (zh: string, en: string) => snapshot.language === "en" ? en : zh;
  return <section className="mac-performance-settings" aria-labelledby="mac-performance-heading">
        <h2 id="mac-performance-heading">{text("性能与系统", "Performance & System")}</h2>
        <label className="setting-row"><span><strong>{text("视觉渲染", "Visual Rendering")}</strong><small>{text("自动随系统低电量模式调整；隐藏窗口后保留音乐播放", "Auto follows Low Power Mode; music continues when the window hides")}</small></span><select value={snapshot.macRenderMode} onChange={event => onChange(event.target.value as MacRenderMode)}><option value="auto">{text("自动", "Auto")}</option><option value="quality">{text("高画质", "High Quality")}</option><option value="energy">{text("节能", "Energy Saver")}</option></select></label>
        <div className="mac-performance-status" role="status">
          <p>{snapshot.macVisualPolicy?.reducedMotion ? text("静态歌词 · 减少动态效果", "Static lyrics · reduced motion") : snapshot.macVisualPolicy?.active ? text(`视觉刷新上限 ${snapshot.macVisualPolicy.fps} 帧／秒 · ${snapshot.macVisualPolicy.pixelRatio}× 像素比`, `Up to ${snapshot.macVisualPolicy.fps} fps · ${snapshot.macVisualPolicy.pixelRatio}× resolution`) : text("视觉渲染已暂停，音乐播放不受影响", "Visual rendering is suspended; music playback is unaffected")}</p>
          <small>{snapshot.macVisualSystem.reduceMotion ? text("系统减少动态效果：已开启", "System Reduce Motion: on") : text("系统减少动态效果：已关闭", "System Reduce Motion: off")} · {snapshot.macVisualSystem.lowPower ? text("系统低电量模式：已开启", "System Low Power Mode: on") : text("系统低电量模式：已关闭", "System Low Power Mode: off")}</small>
        </div>
      </section>;
}

export function MacVideoCompatibilitySettings({ snapshot, onChange }: {
  snapshot: Pick<MacSettingsSnapshot, "language" | "macVideoCompatibilityEnabled" | "macVideoCompatibilitySummary">;
  onChange: (enabled: boolean) => void;
}) {
  const text = (zh: string, en: string) => snapshot.language === "en" ? en : zh;
  return <section className="mac-performance-settings" aria-labelledby="mac-video-compatibility-heading">
        <h2 id="mac-video-compatibility-heading">{text("视频兼容处理", "Video Compatibility")}</h2>
        <label className="setting-row"><span><strong>{text("允许后台准备兼容视频", "Prepare Compatible Videos in Background")}</strong><small>{text("默认关闭并隐藏已识别的风险视频。开启后逐个准备缓存，成功后才可选择；首次准备会占用计算资源和磁盘。", "Off by default: known risky videos stay hidden. When enabled, cache copies are prepared one at a time and become selectable after success. Preparation uses processing power and disk space.")}</small></span><input type="checkbox" checked={snapshot.macVideoCompatibilityEnabled} onChange={event => onChange(event.target.checked)} /></label>
        <div className="mac-performance-status" role="status"><p>{snapshot.macVideoCompatibilityEnabled
          ? text(`已准备 ${snapshot.macVideoCompatibilitySummary.ready} · 正在处理 ${snapshot.macVideoCompatibilitySummary.preparing} · 等待 ${snapshot.macVideoCompatibilitySummary.pending} · 失败 ${snapshot.macVideoCompatibilitySummary.failed}`, `Ready ${snapshot.macVideoCompatibilitySummary.ready} · Preparing ${snapshot.macVideoCompatibilitySummary.preparing} · Queued ${snapshot.macVideoCompatibilitySummary.pending} · Failed ${snapshot.macVideoCompatibilitySummary.failed}`)
          : text(`已屏蔽 ${snapshot.macVideoCompatibilitySummary.blocked} 个风险视频`, `${snapshot.macVideoCompatibilitySummary.blocked} risky videos hidden`)}</p>
          {snapshot.macVideoCompatibilitySummary.checking > 0 && <small>{text("正在检查视频格式…", "Checking video formats…")}</small>}
          <small>{text("关闭后停止准备并隐藏兼容视频，已生成的缓存保留供下次复用。音乐与 Scene 渲染不受此开关影响。", "Turning this off cancels preparation and hides compatible videos. Existing cache copies remain for reuse. Music and Scene rendering are unaffected.")}</small>
        </div>
      </section>;
}
