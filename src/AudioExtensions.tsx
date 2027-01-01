import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { DesktopBackend } from "./lib/playback/desktopBackend";

type Info = {
  manifest: { id: string; revision: number; name: string; author: string; rates: number[];
    role: "audio.backend" | "audio.processor"; lookahead: number };
  signer: string; digest: string;
};
type Registry = { items: { info: Info; enabled: boolean; attached: boolean }[]; damaged: number };
const manage = <T,>(request: object) => invoke<T>("audio_extensions", { request });

export function AudioExtensions({ desktop, en }: { desktop: DesktopBackend; en: boolean }) {
  const t = (zh: string, english: string) => en ? english : zh;
  const [registry, setRegistry] = useState<Registry>({ items: [], damaged: 0 });
  const [review, setReview] = useState<{ raw: string; info: Info }>();
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [frame, setFrame] = useState(desktop.frame);
  const [session] = useState(desktop.sessionId);
  const active = frame?.extensions;
  const [decoder, setDecoder] = useState(active?.backend ?? "");
  const [nodes, setNodes] = useState(active?.processors ?? []);
  useEffect(() => {
    if (frame?.extensionError) {
      setDecoder("");
      setNodes([]);
    }
  }, [frame?.extensionError]);
  const refresh = async () => setRegistry(await manage<Registry>({ action: "list" }));
  useEffect(() => {
    const timer = setInterval(() => setFrame(desktop.frame), 350);
    return () => clearInterval(timer);
  }, [desktop]);
  useEffect(() => {
    void refresh().catch(e => setError(String(e)));
  }, [!!active, session]);
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await job();
      await refresh();
    } catch (e) { setError(String(e)); }
    finally { setFrame(desktop.frame); setBusy(false); }
  };
  const role = (i: Info) => i.manifest.role === "audio.backend" ? t("WAV 解码器", "WAV decoder") : "DSP";
  const description = (i: Info) => <><b>{i.manifest.name} · r{i.manifest.revision} · {role(i)}</b>
    <small>{i.manifest.id} · {i.manifest.author} · {i.manifest.rates.join(" / ")} Hz · +{i.manifest.lookahead} {t("帧", "frames")}</small>
    <small>{t("签名密钥指纹", "Signing key fingerprint")} <code dir="ltr">{i.signer}</code></small></>;
  const enabled = registry.items.filter(x => x.enabled).map(x => x.info);
  const name = (digest: string) => enabled.find(i => i.digest === digest)?.manifest.name ?? digest.slice(0, 8);
  const forget = (digest: string) => {
    if (decoder === digest) setDecoder("");
    setNodes(nodes => nodes.filter(id => id !== digest));
  };
  const locked = busy || frame?.playing || frame?.failed || !session || session !== desktop.sessionId;
  const stats = active?.metrics;
  const apply = (backend: string, processors: string[]) => run(async () => {
    if (!session) return;
    await desktop.extensions(session, { action: "configure", backend: backend || null, processors });
    setDecoder(backend);
    setNodes(processors);
  });
  const mix = (amounts: number[], bypass: boolean) => session && run(() =>
    desktop.extensions(session, { action: "mix", amounts, bypass }));
  return <div className="eq-packs eq-plugins">
    <b>{t("音频插件 · 实验性", "Audio plugins · experimental")}</b>
    <small>{t("选择原生引擎并暂停后应用。仅限当前曲目，停止、换曲或切回 Web 即释放。重启后需重新启用。",
      "Select Native and pause to apply. Stop, change tracks or switch to Web to detach. Enable again after restart.")}</small>
    {error && <small role="alert">{t("操作未完成", "Action failed")} · {error}</small>}
    {!!registry.damaged && <small role="alert">{t("已隔离损坏的包", "Damaged packages ignored")} · {registry.damaged}</small>}
    {session && frame && <article>
      <b>{frame.failed ? t("输出已停止", "Output stopped") : active?.backend ? name(active.backend) : t("内置解码器", "Built-in decoder")}</b>
      {active && stats && <>
        {active.processors.map((id, i) => <label key={id}>{name(id)}
          <select disabled={busy || frame.failed} value={active.amounts[i]}
            onChange={e => mix(active.amounts.map((a, j) => i === j ? +e.target.value : a), active.bypass)}>
            {Array.from({ length: 21 }, (_, n) => <option key={n} value={n / 20}>{n * 5}%</option>)}
          </select></label>)}
        <div>
          {!!active.processors.length && <button disabled={busy || frame.failed} onClick={() => mix(active.amounts, !active.bypass)}>
            {active.bypass ? t("恢复 DSP", "Resume DSP") : t("旁路全部 DSP", "Bypass all DSP")}</button>}
          <button disabled={locked} onClick={() => apply("", [])}>{t("移除全部插件并使用内置解码", "Detach all and use built-in decoder")}</button>
        </div>
        {stats.faults.map(([id, reason]) => <small key={id} role="alert">{id} · {t("故障旁路", "Fault bypass")} · {reason}</small>)}
        <small>{stats.blocks} {t("块，最慢", "blocks · worst")} {stats.worstUs} μs · {t("迟到", "late")} {stats.late}
          {" · "}{t("旁路", "bypasses")} {stats.bypasses} · {t("欠载", "underruns")} {frame.underruns}
          {" · "}{t("队列与设备约", "buffer + device ≈")} {Math.round(active.queuedFrames * 1000 / frame.rate + frame.latencyMs)} ms</small>
      </>}
      <label>{t("候选解码器", "Candidate decoder")}
        <select disabled={locked} value={decoder} onChange={e => setDecoder(e.target.value)}>
          <option value="">{t("内置", "Built-in")}</option>
          {enabled.filter(i => i.manifest.role === "audio.backend").map(i =>
            <option key={i.digest} value={i.digest} disabled={!i.manifest.rates.includes(frame.rate)}>{i.manifest.name}</option>)}
        </select>
      </label>
      {nodes.map((id, i) => <div key={id}>{i + 1}. {name(id)}
        <button disabled={locked || !i} onClick={() => {
          const next = [...nodes];
          [next[i - 1], next[i]] = [id, next[i - 1]];
          setNodes(next);
        }}>{t("上移", "Move up")}</button>
        <button disabled={locked} onClick={() => setNodes(nodes.filter(n => n !== id))}>{t("移出", "Detach")}</button>
      </div>)}
      <div>
        <select aria-label={t("添加 DSP", "Add DSP")} value="" disabled={locked || nodes.length >= 3}
          onChange={e => setNodes([...nodes, e.target.value])}>
          <option disabled value="">{t("添加 DSP", "Add DSP")}</option>
          {enabled.filter(i => i.manifest.role === "audio.processor" && !nodes.includes(i.digest)).map(i =>
            <option key={i.digest} value={i.digest} disabled={!i.manifest.rates.includes(frame.rate)}>{i.manifest.name}</option>)}
        </select>
        <button disabled={locked} onClick={() => apply(decoder, nodes)}>{t("应用到本曲", "Apply to track")}</button>
      </div>
    </article>}
    <label>{t("检查签名包", "Review package")}
      <input type="file" accept=".nmaudio" disabled={busy} onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        setReview(undefined);
        setKey("");
        if (file) void run(async () => {
          if (file.size > 192 * 1024) throw Error("package-size");
          const raw = await file.text();
          setReview({ raw, info: await manage<Info>({ action: "review", raw }) });
        });
      }} />
    </label>
    {review && <article>{description(review.info)}
      <small>{t("请从可信渠道核对完整指纹。确认安装会在隔离进程试运行。更新会替换同名 ID 的旧版本。",
        "Verify the full fingerprint independently. Installation tests the module in a worker and replaces an older version of the same ID.")}</small>
      <label>{t("发布者指纹", "Publisher fingerprint")}<input value={key} onChange={e => setKey(e.target.value.trim())} /></label>
      <div>
        <button disabled={busy || key !== review.info.signer} onClick={() => run(async () => {
          await manage({ action: "install", raw: review.raw, digest: review.info.digest, signer: key });
          const prior = enabled.find(i => i.manifest.id === review.info.manifest.id);
          if (prior) forget(prior.digest);
          setReview(undefined);
        })}>{t("确认安装", "Confirm install")}</button>
        <button onClick={() => setReview(undefined)}>{t("取消", "Cancel")}</button>
      </div>
    </article>}
    {registry.items.map(({ info, enabled, attached }) => <article key={info.digest}>
      {description(info)}
      <small>{info.manifest.role === "audio.backend"
        ? t("应用后可读取当前 WAV 的头部及媒体块。", "Can read the current WAV header and media blocks when applied.")
        : t("应用后可处理当前曲目的立体声 PCM。", "Can process this track’s stereo PCM when applied.")}</small>
      <div>{attached ? t("使用中，请先移出并应用", "In use · detach and apply first") : <>
        <button disabled={busy} onClick={() => run(async () => {
          await manage({ action: enabled ? "disable" : "enable", digest: info.digest });
          forget(info.digest);
        })}>
          {enabled ? t("停用", "Disable") : t("本次启用", "Enable for session")}</button>
        <button disabled={busy} onClick={() => run(async () => {
          await manage({ action: "remove", digest: info.digest });
          forget(info.digest);
        })}>{t("卸载", "Uninstall")}</button>
      </>}</div>
    </article>)}
  </div>;
}
