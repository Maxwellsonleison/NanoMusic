import { useState } from "react";
import type { PluginManifest } from "../contracts/plugin";
import type { ThemeSettings } from "../contracts/package";
import { SettingsFields, themeText } from "./SettingsFields";
import type { ContributionContract, UpdateReview } from "./pluginClient";
import { themeManager as manager } from "./themeManager";

type Rule = NonNullable<PluginManifest["mediaDelivery"]>[number];
const sameRule = (a: Rule, b: Rule) => a.domain === b.domain && a.refererOrigin === b.refererOrigin;

function ImpactSummary({ impact, language }: { impact: UpdateReview["impact"]; language: string }) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const { current, candidate, contributions } = impact;
  const transition = (before: string, after: string) => before === after ? after : before + " → " + after;
  const methods = (names: string[]) => names.map(name => "network." + name).join(", ") || text("无", "None");
  const describe = (contract: ContributionContract) => [
    contract.dataVersion && text("数据版本 ", "Data version ") + contract.dataVersion,
    contract.readableDataVersions.length && text("兼读版本 ", "Also reads ") + contract.readableDataVersions.join(", "),
    contract.formats.join(", "),
  ].filter(Boolean).join(" · ");
  const kinds = {
    "ui.theme": text("界面主题", "Interface theme"),
    "source.lyrics": text("歌词来源", "Lyrics source"),
    "source.download": text("音频来源", "Audio source"),
  };
  return <section className="plugin-update-impact">
    <h4>{text("升级影响", "Update impact")} · v{current.version} → v{candidate.version}</h4>
    <p>{text("作者自报", "Self-reported author")} · {transition(current.author, candidate.author)}</p>
    <p>Host API · {transition(current.hostApi, candidate.hostApi)}</p>
    <p>{text("授权后可用的网络方法", "Network methods after approval")} · {
      transition(methods(current.networkMethods), methods(candidate.networkMethods))
    }</p>
    {!!contributions.length && <ul>{contributions.map(({ kind, id, before, after }) =>
      <li key={kind + "/" + id}>
        <strong>{!before ? text("新增", "Added") : !after ? text("移除", "Removed") : text("变更", "Changed")}</strong>
        {" "}{kinds[kind]} · {id}
        {kind !== "ui.theme" && <div>{[before, after].filter(value => value !== null).map(describe).join(" → ")}</div>}
      </li>
    )}</ul>}
  </section>;
}

export function PluginUpdateReview({ id, digest, current, candidate, updatesAvailable, language, busy, perform }: {
  id: string;
  digest: string;
  current?: PluginManifest;
  candidate: PluginManifest;
  updatesAvailable: boolean;
  language: string;
  busy: boolean;
  perform: (work: () => Promise<unknown>, updatingId?: string) => void;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const [preview, setPreview] = useState<UpdateReview>();
  const [approved, setApproved] = useState(false);
  const [settingsOverrides, setSettingsOverrides] = useState<ThemeSettings>({});
  const revision = manager.snapshot.state.revision;
  const domains = current?.networkDomains ?? [];
  const mediaDelivery = current?.mediaDelivery ?? [];
  const currentFields = current?.settings?.fields ?? [];
  const candidateFields = candidate.settings?.fields ?? [];
  const candidateDomains = candidate.networkDomains ?? [];
  const candidateMedia = candidate.mediaDelivery ?? [];

  const canApply = !busy && updatesAvailable && !manager.snapshot.state.safeMode && preview
    && (!(candidateDomains.length || candidateMedia.length) || approved);

  function apply() {
    if (!canApply || !preview) return;
    perform(async () => {
      try {
        await manager.applyPluginUpdate({
          id, digest, revision, reviewId: preview.reviewId, domains: candidateDomains, mediaDelivery: candidateMedia,
          settingsOverrides: Object.fromEntries(preview.conflicts.map(field => [field, settingsOverrides[field] ?? preview.values[field]])),
        });
      } catch (error) {
        // A concurrent edit in another package may only change the
        // repository revision. Recheck the impact without resubmitting.
        if (typeof error === "object" && error && "field" in error && error.field === "revision") {
          const latest = await manager.plugins.request("pluginUpdateSettings", {
            id, digest, revision: manager.snapshot.state.revision,
          }).catch(() => undefined);
          if (latest?.reviewId === preview.reviewId) {
            throw Error(text("升级影响未变，请再次确认应用更新。", "Impact is unchanged. Confirm the update again."));
          }
        }
        setApproved(false);
        setPreview(undefined);
        setSettingsOverrides({});
        if (typeof error === "object" && error && "code" in error && error.code === "REVISION_CONFLICT") {
          throw Error(text("升级影响已变化，请重新预览并确认。", "Update impact changed. Review and confirm again."));
        }
        throw error;
      }
    }, id);
  }

  return <details className="plugin-card-details" open>
    <summary>{text("待审核更新", "Update to review")} · v{candidate.version}</summary>
    <p>{themeText(candidate.description, language)}</p>
    <p>{updatesAvailable
      ? text("应用时会暂停此插件的活动与下载。更新后可手动继续兼容的任务。", "Applying pauses this plugin's activity and downloads. Continue compatible tasks manually after the update.")
      : text("当前版本无法应用扩展更新。", "This build cannot apply extension updates.")}</p>
    {updatesAvailable && !preview && <button disabled={busy || manager.snapshot.state.safeMode}
      onClick={() => perform(async () => {
        const result = await manager.plugins.request("pluginUpdateSettings", { id, digest, revision });
        if (!result.reviewId || !result.tasks || !result.impact) throw Error(text("宿主未提供升级影响，请更新应用。", "Update the app to review this upgrade."));
        setPreview(result);
      }, id)}>{text("预览升级影响", "Preview update impact")}</button>}
    <form onSubmit={event => { event.preventDefault(); apply(); }}>
      {preview && <>
        <ImpactSummary impact={preview.impact} language={language} />
        <p role="status">{text(
          `将暂停 ${preview.tasks.active} 个活动任务。预计可继续 ${preview.tasks.resumable} 个，需重新解析 ${preview.tasks.reparse} 个，失去原来源 ${preview.tasks.missingSource} 个。`,
          `${preview.tasks.active} active tasks will pause. Expected to resume ${preview.tasks.resumable}, reparse ${preview.tasks.reparse}, source removed ${preview.tasks.missingSource}.`,
        )}</p>
        {preview.tasks.missingSourceIds.length > 0 && <p className="extension-notice">
          {text("以下来源的旧任务将保留记录和进度，无法继续或重新解析。可另行发起下载。", "These tasks keep their progress but cannot resume or reparse. Start a new download.")}
          {" "}{preview.tasks.missingSourceIds.join(", ")}
        </p>}
        {preview.removedSkin && <p className="extension-notice">
          {text("当前界面主题将被移除，回退到内置界面", "Selected theme removed. The built-in interface will be used")} · {preview.removedSkin}
        </p>}
        {preview.removed.length > 0 && <p>{text("新版将移除的设置", "Settings removed by this update")} · {
          preview.removed.map(id => themeText(currentFields.find(field => field.id === id)?.label, language) || id).join(", ")
        }</p>}
        {candidateFields.length > preview.conflicts.length && <fieldset disabled>
          <legend>{text("迁移后的配置", "Migrated settings")}</legend>
          <SettingsFields fields={candidateFields.filter(field => !preview.conflicts.includes(field.id))}
            values={preview.values} onChange={() => undefined} language={language} />
        </fieldset>}
        {preview.conflicts.length > 0 && <fieldset disabled={busy}>
          <legend>{text("请选择新版配置值", "Choose values for the new version")}</legend>
          <SettingsFields fields={candidateFields.filter(field => preview.conflicts.includes(field.id))}
            values={{ ...preview.values, ...settingsOverrides }}
            onChange={values => setSettingsOverrides(Object.fromEntries(preview.conflicts.map(id => [id, values[id]])))}
            language={language} />
          <p>{text("应用更新时会确认以上选择。", "Applying the update confirms these choices.")}</p>
        </fieldset>}
      </>}
      {Boolean(candidateDomains.length || candidateMedia.length) && <label className="plugin-network-approval">
        <input type="checkbox" checked={approved}
          disabled={busy || !preview || manager.snapshot.state.safeMode}
          onChange={event => setApproved(event.target.checked)} />
        {text("批准候选版本的联网范围", "Approve the candidate's network scopes")}
      </label>}
      {domains.filter(domain => !candidateDomains.includes(domain)).map(domain =>
        <p key={domain}>{text("移除 API 域名", "Removed API domain")} · {domain}</p>)}
      {mediaDelivery.filter(rule => !candidateMedia.some(next => sameRule(rule, next))).map(rule =>
        <p key={rule.domain}>{text("移除媒体传输范围", "Removed media scope")} · {rule.domain} · Referer {rule.refererOrigin}</p>)}
      {Boolean(currentFields.length) !== Boolean(candidateFields.length) && <p>{candidateFields.length
        ? text("新增读取本插件设置的权限", "Adds access to this extension’s settings")
        : text("移除读取本插件设置的权限", "Removes access to this extension’s settings")}</p>}
      {candidateDomains.map(domain => <p key={domain}>
        {text("API 域名", "API domain")} · {domain} {domains.includes(domain) ? "" : text("（新增）", "(new)")}
      </p>)}
      {candidateMedia.map(rule => <p key={rule.domain}>
        {text("仅媒体传输", "Media transfers only")} · {rule.domain} {text("及子域", "and subdomains")} · Referer {rule.refererOrigin}
        {mediaDelivery.some(current => sameRule(current, rule))
          ? "" : text("（新增或变更）", "(new or changed)")}
      </p>)}
      <div className="theme-actions">
        <button className="extension-primary" disabled={!canApply} type="submit">{text("应用更新", "Apply update")}</button>
        <button type="button" disabled={busy} onClick={() => perform(() => manager.mutateAtRevision("pluginDiscardUpdate", revision, {
          id, digest,
        }))}>{text("放弃候选版本", "Discard candidate")}</button>
      </div>
    </form>
  </details>;
}
