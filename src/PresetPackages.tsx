import { useState, useSyncExternalStore } from "react";
import { compatible, maxPackBytes, packKey, validPack, type PresetPack } from "./lib/playback/equalizer";
import type { EqualizerStore } from "./lib/playback/equalizerStore";

export function PresetPackages({ store, en }: { store: EqualizerStore; en: boolean }) {
  const { settings, rate, installing } = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [candidate, review] = useState<PresetPack>();
  const [message, report] = useState("");
  const t = (zh: string, english: string) => en ? english : zh;
  const packs = settings.packages ?? [];
  const previous = packs.find(p => p.manifest.id === candidate?.id);
  const errors = {
    active: t("请先选择其他预设再升级", "Switch to another preset before upgrading"),
    revision: t("只接受更高的修订号", "A newer revision is required"),
    storage: t("保存失败，原设置未变", "Save failed. Previous settings retained."),
    limit: t("最多安装 32 个预设包", "Maximum of 32 packs"),
    invalid: t("格式或参数无效", "Invalid manifest or parameters"),
    busy: t("请稍后再试", "Try again shortly"),
    missing: t("找不到预设包", "Pack not found"),
  };
  const read = async (file: File) => {
    report(""); review(undefined);
    if (file.size > maxPackBytes) return report(t("预设包超过 64 KiB", "Pack exceeds 64 KiB"));
    try {
      const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()));
      if (!validPack(value)) return report(errors.invalid);
      review(value);
    } catch { report(errors.invalid); }
  };
  const change = async (action: Parameters<EqualizerStore["manage"]>[0], pack: PresetPack) => {
    const result = await store.manage(action, pack.id, pack);
    report(result === "ok" ? "" : errors[result]);
    if (result === "ok") review(undefined);
  };
  const presets = (pack: PresetPack) => pack.presets.map(p => p.name + " (" + p.id + ")" +
    (rate && !compatible(p, rate) ? t(" · 采样率不兼容", " · unsupported rate") : "")).join(" / ");
  return <div className="eq-packs">
    <label>{t("导入本地预设包", "Import local preset pack")}
      <input type="file" accept=".json,.nmeq" disabled={installing} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void read(file);
      }} />
    </label>
    <small>{t("仅包含 EQ 参数。安装后需启用，再从预设列表选用。", "EQ parameters only. Enable after installing, then select in Preset.")}</small>
    {message && <span role="alert" className="eq-alert">{message}</span>}
    {candidate && <article>
      <b>{candidate.name} · {candidate.author}</b>
      <small>{candidate.id} · {previous && "r" + previous.manifest.revision + " → "}r{candidate.revision}</small>
      <span>{presets(candidate)}</span>
      <div><button disabled={installing} onClick={() => void change("install", candidate)}>
        {previous ? t("升级并停用", "Upgrade and disable") : t("安装", "Install")}</button>
        <button onClick={() => { review(undefined); report(""); }}>{t("取消", "Cancel")}</button></div>
    </article>}
    {!candidate && packs.map(({ manifest, enabled }) => <article key={manifest.id}>
      <b>{manifest.name} · {manifest.author}</b>
      <small>{manifest.id} · r{manifest.revision}</small>
      <span>{presets(manifest)}</span>
      {settings.preset.id.startsWith(packKey(manifest)) && <span className="eq-alert">
        {t("正在使用，停用或卸载将恢复平直", "In use. Disabling or removing restores Flat.")}</span>}
      <div><button disabled={installing} onClick={() => void change(enabled ? "disable" : "enable", manifest)}>
        {enabled ? t("停用", "Disable") : t("启用", "Enable")}</button>
        <button disabled={installing} onClick={() => void change("remove", manifest)}>{t("卸载", "Remove")}</button></div>
    </article>)}
  </div>;
}
