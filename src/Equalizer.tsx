import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { builtins, compatible, defaults, measureCurve, packChoices, type Band, type Preset } from "./lib/playback/equalizer";
import { PresetPackages } from "./PresetPackages";
import { AudioExtensions } from "./AudioExtensions";
import type { DesktopBackend } from "./lib/playback/desktopBackend";
import type { EqualizerStore } from "./lib/playback/equalizerStore";
import "./equalizer.css";

const zhNames: Record<string, string> = { flat: "平直", voice: "人声清晰", bass: "低音增强", warm: "温暖", air: "明亮" };
const hz = (n: number) => n >= 1000 ? +(n / 1000).toFixed(2) + "k" : Math.round(n);
const db = (n: number) => (n > 0 ? "+" : "") + n.toFixed(1);
const x = (frequency: number) => 40 + 630 * Math.log10(frequency / 20) / 3;
const y = (gain: number) => 89 - 6 * Math.min(12, Math.max(-12, gain));

function Parameter({ label, value, min, max, step, set, log = false }: {
  label: string; value: number; min: number; max: number; step: number; log?: boolean;
  set: (value: number, group?: object) => void;
}) {
  const group = useRef<object | undefined>(undefined);
  const [draft, setDraft] = useState<string>();
  return <div className="eq-param">
    <label>{label}
      <input type="number" min={min} max={max} step={step} value={draft ?? value}
        onChange={e => setDraft(e.currentTarget.value)}
        onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
        onBlur={e => {
          const n = e.currentTarget.valueAsNumber;
          if (e.currentTarget.validity.valid && Number.isFinite(n) && n !== value) set(n);
          setDraft(undefined);
        }} />
    </label>
    <input type="range" aria-label={label} min={log ? Math.log(min) : min} max={log ? Math.log(max) : max}
      step={log ? "any" : step} value={log ? Math.log(value) : value} aria-valuetext={String(value)}
      onPointerDown={() => { group.current = {}; }} onLostPointerCapture={() => { group.current = undefined; }}
      onKeyDown={() => { group.current = undefined; }}
      onChange={e => set(log ? Math.round(Math.exp(e.target.valueAsNumber)) : e.target.valueAsNumber, group.current)} />
  </div>;
}

type EngineProps = { desktop: DesktopBackend; allowSwitch: () => boolean; hasAudio: boolean; extensions?: boolean };
function Equalizer({ store, en, video, onOpen, onClose, ...engine }: EngineProps & {
  store: EqualizerStore; en: boolean; video: boolean; onOpen: () => void; onClose: () => void;
}) {
  const { settings, status, ready } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [open, setOpen] = useState(false);
  const title = video ? en ? "EQ unavailable for video" : "视频暂不支持均衡器" : en ? "Equalizer" : "均衡器";
  return <>
    <button className="outline-button icon-only eq-launch" title={title} aria-label={title} aria-haspopup="dialog"
      data-active={settings.enabled && status === "active"} disabled={video || !ready}
      onClick={() => { onOpen(); setOpen(true); }}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
        <path d="M5 3v8m0 6v4M12 3v3m0 6v9M19 3v10m0 6v2"/>
        <circle cx="5" cy="14" r="2.6"/><circle cx="12" cy="9" r="2.6"/><circle cx="19" cy="16" r="2.6"/>
      </svg>
    </button>
    {open && createPortal(<Editor {...engine} store={store} en={en} close={() => { setOpen(false); onClose(); }} />, document.body)}
  </>;
}

export default memo(Equalizer);

function Editor({ store, en, close, desktop, hasAudio, allowSwitch, extensions }: EngineProps & { store: EqualizerStore; en: boolean; close: () => void }) {
  const [lab, setLab] = useState(false);
  const [confirmWeb, setConfirmWeb] = useState<string>();
  const route = useSyncExternalStore(desktop.subscribe, desktop.getSnapshot);
  const { settings, status, rate, storageError, canUndo } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { preset, saved, enabled, analysis } = settings;
  const ref = useRef<HTMLDialogElement>(null);
  const [index, select] = useState(5);
  const [name, setName] = useState<string>();
  const drag = useRef<{ index: number; frame?: number; apply?: () => void } | undefined>(undefined);
  const t = (zh: string, english: string) => en ? english : zh;
  const [packagesOpen, setPackagesOpen] = useState(false);
  const choices = [...builtins, ...saved, ...packChoices(settings.packages)];
  const band = preset.bands[index];
  const valid = !rate || compatible(preset, rate);
  const { curve, peak, recommended } = useMemo(() => measureCurve(preset, valid && rate || 48000), [preset, rate, valid]);
  const line = curve.map(p => x(p.frequency).toFixed(2) + "," + y(p.gain).toFixed(2)).join(" ");
  const edit = (patch: Partial<Preset>, group?: object) => store.change({ preset: { ...preset, ...patch, id: "custom", name: "Custom" } }, group);
  const update = (patch: Partial<Band>, group?: object, position = index) =>
    edit({ bands: preset.bands.map((b, i) => i === position ? { ...b, ...patch } : b) }, group);
  const finish = () => {
    const current = drag.current;
    if (current?.frame !== undefined) { cancelAnimationFrame(current.frame); current.apply?.(); }
    drag.current = undefined;
  };
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => { finish(); dialog.close(); };
  }, []);

  const save = () => {
    if (!name?.trim()) return;
    const copy = { ...preset, id: "user-" + crypto.randomUUID(), name: name.trim() };
    store.change({ preset: copy, saved: [...saved, copy] });
    setName(undefined);
  };
  const message = status === "video" ? t("视频播放中，EQ 已旁路", "Video · EQ bypassed")
    : !valid ? t("频率超出当前采样率范围，已旁路。请降低频率或关闭该段。", "Above Nyquist · bypassed. Lower the frequency or disable the band.")
    : status === "failed" ? t("音效初始化失败，已旁路", "EQ failed · bypassed")
    : !enabled ? t("旁路 · 原声", "Bypassed")
    : status === "pending" ? t("播放音频时生效", "Waiting for audio")
    : status === "active" ? t("峰值保护已开启", "Peak protection on") : t("平直 · 直通", "Flat · direct");
  return <dialog className="eq-editor" aria-labelledby="eq-title" ref={ref}
    onMouseDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}
    onCancel={e => { e.preventDefault(); close(); }} onClick={e => { if (e.target === ref.current) close(); }}>
    <section>
      <header>
        <h2 id="eq-title">{t("均衡器", "Equalizer")}</h2>
        {rate && <small>{rate / 1000} kHz</small>}
        {desktop.available && <select className="eq-engine" aria-label={t("播放引擎", "Playback engine")}
          title={t("原生引擎仅用于支持的本地音频，其他文件沿用 Web。", "Native for supported local audio. Other files use Web.")}
          disabled={!hasAudio || route.switching || status === "video" || !allowSwitch()} value={route.preferred}
          onChange={e => {
            if (e.target.value === "web" && desktop.frame?.extensions) setConfirmWeb(desktop.sessionId);
            else void desktop.switchEngine(e.target.value === "native" ? "native" : "web", allowSwitch);
          }}>
          <option value="web">{t("Web · 默认", "Web · default")}</option>
          <option value="native">{t("原生 · 实验性（可回退 Web）", "Native · experimental, Web fallback")}</option>
        </select>}
        <button role="switch" className="eq-power" aria-checked={enabled} aria-label={t("启用均衡器", "Enable equalizer")}
          disabled={status === "video"} onClick={() => store.change({ enabled: !enabled })}>EQ <i /></button>
        <button className="eq-close" aria-label={t("关闭", "Close")} onClick={close}>×</button>
      </header>
      {confirmWeb && desktop.sessionId === confirmWeb && <div className="eq-tools">
        <small>{t("切回 Web 将释放本曲的音频插件。", "Switching to Web detaches this track’s plugins.")}</small>
        <button onClick={() => { setConfirmWeb(undefined); void desktop.switchEngine("web", allowSwitch); }}>{t("切回 Web", "Switch to Web")}</button>
        <button onClick={() => setConfirmWeb(undefined)}>{t("取消", "Cancel")}</button>
      </div>}
      {desktop.frame?.extensionError && <small role="alert">{desktop.frame.failed ? t("插件供帧中断", "Plugin stream stopped")
        : t("音频插件已释放，按播放键用内置解码器继续", "Audio plugins detached. Press Play to resume with the built-in decoder")} · {desktop.frame.extensionError}</small>}
      {desktop.available && (route.switching || route.error || route.engine !== route.preferred) &&
        <small role="status" className="eq-alert">{route.switching ? t("正在切换播放引擎…", "Switching engine…")
          : route.error === "device" ? t("输出已停止，请切回 Web", "Output stopped. Switch to Web.")
          : route.error === "failed" ? t("引擎切换未完成", "Engine change failed")
          : t("当前音频使用 Web 播放", "Current audio uses Web")}</small>}
      <div className="eq-tools">
        {name === undefined ? <>
          <select aria-label={t("预设", "Preset")} value={preset.id}
            onChange={e => store.change({ preset: choices.find(p => p.id === e.target.value)! })}>
            {preset.id === "custom" && <option value="custom">{t("自定义", "Custom")}</option>}
            {choices.map(p => <option key={p.id} value={p.id} disabled={!!rate && p.id.startsWith("pack:") && !compatible(p, rate)}>
              {p.id.startsWith("pack:") ? p.name + " · " + p.id.slice(5) : en ? p.name : zhNames[p.id] ?? p.name}
            </option>)}
          </select>
          <button onClick={() => setName("")}>{t("另存为", "Save as")}</button>
          <button aria-expanded={packagesOpen} onClick={() => setPackagesOpen(!packagesOpen)}>{t("预设包", "Packs")}</button>
          {extensions && <button aria-expanded={lab} onClick={() => setLab(!lab)}>{t("音频插件", "Audio plugins")}</button>}
          {preset.id.startsWith("user-") && <button onClick={() =>
            store.change({ saved: saved.filter(p => p.id !== preset.id), preset: { ...preset, id: "custom" } })}>{t("删除", "Delete")}</button>}
          <button className="eq-undo" disabled={!canUndo} onClick={() => store.undo()}>{t("撤销", "Undo")}</button>
          <button onClick={() => store.change({ ...defaults, saved })}>{t("恢复默认", "Reset")}</button>
        </> : <>
          <input autoFocus aria-label={t("预设名称", "Preset name")} placeholder={t("预设名称", "Preset name")} maxLength={40}
            value={name} onChange={e => setName(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) save(); }} />
          <button disabled={!name.trim()} onClick={save}>{t("保存", "Save")}</button>
          <button onClick={() => setName(undefined)}>{t("取消", "Cancel")}</button>
        </>}
      </div>
      {packagesOpen && <PresetPackages store={store} en={en} />}
      {extensions && lab && <AudioExtensions key={desktop.sessionId ?? "web"} desktop={desktop} en={en} />}
      <svg className="eq-plot" viewBox="0 0 700 190" aria-label={t("频段增益与合成曲线，前级前", "Band gains and combined response before preamp")}>
        <defs><linearGradient id="eq-fill" x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".35"/><stop offset="1" stopColor="currentColor" stopOpacity=".02"/>
        </linearGradient></defs>
        {[-12, -6, 0, 6, 12].map(n => <g key={n}><path d={"M40 " + y(n) + "h630"} stroke={n ? "#ffffff12" : "#ffffff45"} />
          <text x="28" textAnchor="end" y={y(n) + 4}>{n > 0 ? "+" + n : n}</text></g>)}
        {[20,50,100,200,500,1000,2000,5000,10000,20000].map(f => <g key={f}>
          <path d={"M" + x(f) + " 17v144"} stroke="#ffffff10" /><text x={x(f)} y="180">{hz(f)}</text></g>)}
        <polygon points={"40,161 " + line + " 670,161"} fill="url(#eq-fill)"/>
        <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2.25" />
        {preset.bands.map((b, i) => <g key={i} transform={"translate(" + x(b.frequency) + " " + y(b.gain) + ")"}
          opacity={b.enabled ? 1 : .4} style={{ cursor: "grab" }}
          onPointerDown={e => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            select(i);
            drag.current = { index: i };
          }}
          onPointerMove={e => {
            const current = drag.current;
            if (!current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const matrix = e.currentTarget.ownerSVGElement!.getScreenCTM()!;
            const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
            const frequency = Math.round(20 * 1000 ** Math.min(1, Math.max(0, (point.x - 40) / 630)));
            const gain = Math.round(Math.max(-12, Math.min(12, (89 - point.y) / 6)) * 10) / 10;
            current.apply = () => update({ frequency, gain }, current, current.index);
            current.frame ??= requestAnimationFrame(() => { current.frame = undefined; current.apply?.(); });
          }} onLostPointerCapture={finish}>
          <circle r="13" fill={i === index ? "#ac94ff44" : "transparent"}/>
          <circle r={i === index ? 7 : 5} stroke={i === index ? "white" : "currentColor"} strokeWidth="2" fill={i === index ? "currentColor" : "#191924"}/>
        </g>)}
      </svg>
      <div className="eq-bands">{preset.bands.map((b, i) =>
        <button key={i} aria-pressed={index === i} onClick={() => select(i)} title={b.frequency + " Hz"}>
          {hz(b.frequency)}<small>{b.enabled ? db(b.gain) : t("关", "Off")}</small>
        </button>)}</div>
      <div className="eq-band">
        <div>
          <label><input type="checkbox" checked={band.enabled} onChange={e => update({ enabled: e.target.checked })} />
            {t("频段 ", "Band ")}{index + 1}</label>
          <select aria-label={t("滤波类型", "Filter type")} value={band.type} onChange={e => update({ type: e.target.value as Band["type"] })}>
            <option value="peaking">{t("峰值", "Peak")}</option><option value="lowshelf">{t("低架", "Low shelf")}</option>
            <option value="highshelf">{t("高架", "High shelf")}</option>
          </select>
        </div>
        <Parameter key={"freq" + index} label={t("频率 Hz", "Freq Hz")} min={20} max={20000} step={1} value={band.frequency} log set={(frequency, g) => update({ frequency }, g)} />
        <Parameter key={"gain" + index} label={t("增益 dB", "Gain dB")} min={-12} max={12} step={.1} value={band.gain} set={(gain, g) => update({ gain }, g)} />
        {band.type === "peaking" && <Parameter key={"q" + index} label="Q" min={.1} max={12} step={.1} value={band.q} set={(q, g) => update({ q }, g)} />}
      </div>
      <div className="eq-output">
        <Parameter label={t("前级 dB", "Preamp dB")} min={-24} max={0} step={.1} value={preset.preamp} set={(preamp, g) => edit({ preamp }, g)} />
        <div>
          <span className={peak + preset.preamp > .01 ? "eq-alert" : ""}>{t("预计峰值增益 ", "Est. peak gain ")}{db(peak + preset.preamp)} dB</span>
          <button disabled={!valid || recommended === preset.preamp} onClick={() => edit({ preamp: Math.max(-24, recommended) })}>
            {recommended < -24 ? t("余量不足 · 设为 −24", "Risk · set −24") : t("应用建议 ", "Apply ") + db(recommended)} dB
          </button>
        </div>
        <label>{t("可视化取样", "Visualizer")}
          <select value={analysis} onChange={e => store.change({ analysis: e.target.value as "pre" | "post" })}>
            <option value="pre">{t("处理前", "Before EQ")}</option>
            <option value="post">{t("处理后", "After EQ")}</option>
          </select>
        </label>
      </div>
      <footer role="status" className={!valid || status === "failed" ? "eq-alert" : ""}>{message}
        {storageError && <span className="eq-alert">{t("无法读取或保存设置", "Could not load or save settings")}</span>}
      </footer>
    </section>
  </dialog>;
}
