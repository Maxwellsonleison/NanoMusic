import type { SceneRenderScale } from "./lib/scene/sceneResolution";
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

export function MacSceneRenderSettings({ snapshot, onChange, embedded = false }: {
  snapshot: Pick<MacSettingsSnapshot, "language" | "macSceneRenderScale">;
  onChange: (scale: SceneRenderScale) => void;
  embedded?: boolean;
}) {
  const text = (zh: string, en: string) => snapshot.language === "en" ? en : zh;
  const row = (
    <label className="setting-row">
      <span>
        <strong>{text("Scene 高清渲染", "Scene High Resolution")}</strong>
        <small>{text("按播放区域逻辑尺寸乘以倍数渲染 Scene；默认跟随显示器与节能策略，更高档位会占用更多 GPU 资源。", "Multiply Scene rendering resolution by the chosen scale; Default follows your display and energy policy, while higher scales use more GPU resources.")}</small>
      </span>
      <select value={snapshot.macSceneRenderScale} onChange={event => onChange(Number(event.target.value) as SceneRenderScale)}>
        <option value={0}>{text("默认", "Default")}</option>
        <option value={2}>2×</option>
        <option value={3}>3×</option>
        <option value={4}>4×</option>
      </select>
    </label>
  );
  if (embedded) return <div className="we-scene-render">{row}</div>;
  return <section className="mac-performance-settings">
    <h2>{text("Scene 渲染", "Scene Rendering")}</h2>
    {row}
    <p className="settings-note">{text("例如播放区域为 1600 × 900：2× → 3200 × 1800，3× → 4800 × 2700，4× → 6400 × 3600。超过硬件或缓冲上限时实际分辨率会受限，繁重场景会自动降低帧率。", "For a 1600 × 900 display area: 2× → 3200 × 1800, 3× → 4800 × 2700, 4× → 6400 × 3600. Actual resolution is bounded by hardware limits and demanding scenes adapt frame rate.")}</p>
  </section>;
}

export function MacVideoCompatibilitySettings({ snapshot, onChange, embedded = false }: {
  snapshot: Pick<MacSettingsSnapshot, "language" | "macVideoCompatibilityEnabled" | "macVideoCompatibilitySummary">;
  onChange: (enabled: boolean) => void;
  embedded?: boolean;
}) {
  const text = (zh: string, en: string) => snapshot.language === "en" ? en : zh;
  const content = <>
    <label className="setting-row">
      <span>
        <strong>{text("兼容更多视频", "Extended Video Compatibility")}</strong>
        <small>{text("默认关闭并隐藏特殊格式的风险视频。开启后在后台逐个转码缓存，成功后即可选择；首次准备会占用计算资源和磁盘。", "Off by default to hide special-format risky videos. When enabled, compatible cache copies are prepared one at a time in the background; initial preparation uses CPU and disk space.")}</small>
      </span>
      <input className="setting-toggle" type="checkbox" checked={snapshot.macVideoCompatibilityEnabled} onChange={event => onChange(event.target.checked)} />
    </label>
    <div className={embedded ? "we-video-compat-status" : "mac-performance-status"} role="status">
      <p>{snapshot.macVideoCompatibilityEnabled
        ? text(`已准备 ${snapshot.macVideoCompatibilitySummary.ready} · 正在处理 ${snapshot.macVideoCompatibilitySummary.preparing} · 等待 ${snapshot.macVideoCompatibilitySummary.pending} · 失败 ${snapshot.macVideoCompatibilitySummary.failed}`, `Ready ${snapshot.macVideoCompatibilitySummary.ready} · Preparing ${snapshot.macVideoCompatibilitySummary.preparing} · Queued ${snapshot.macVideoCompatibilitySummary.pending} · Failed ${snapshot.macVideoCompatibilitySummary.failed}`)
        : text(`已屏蔽 ${snapshot.macVideoCompatibilitySummary.blocked} 个风险视频`, `${snapshot.macVideoCompatibilitySummary.blocked} risky videos hidden`)}</p>
      {snapshot.macVideoCompatibilitySummary.checking > 0 && <small>{text("正在检查视频格式…", "Checking video formats…")}</small>}
      <small>{text("关闭后停止准备并隐藏兼容视频，已生成的缓存保留供下次复用。", "Turning this off stops preparation and hides compatible videos while keeping existing cache copies for reuse.")}</small>
    </div>
  </>;
  if (embedded) {
    return <div className="we-video-compat" aria-label={text("兼容更多视频", "Extended Video Compatibility")}>{content}</div>;
  }
  return <section className="mac-performance-settings" aria-labelledby="mac-video-compatibility-heading">
    <h2 id="mac-video-compatibility-heading">{text("兼容更多视频", "Extended Video Compatibility")}</h2>
    {content}
  </section>;
}
