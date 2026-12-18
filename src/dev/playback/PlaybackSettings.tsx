import { useState } from "react";
import { themeManager as manager, type PackageEntry, type Version } from "../../extensions/manager/themeManager";
import { THEME_CAPABILITIES, type PlaybackPackage, type ThemeCapability } from "../../../scripts/extensions/playback/theme";
import { SettingsFields, themeText } from "../../extensions/manager/SettingsFields";

export function capabilityLabel(capability: ThemeCapability, en: boolean) {
  const labels: Record<ThemeCapability, [string, string]> = {
    "assets.read-own": [
      "读取包内图片与视频",
      "Read this package’s images and video",
    ],
    "settings.own": ["保存此扩展的参数", "Save this extension’s settings"],
    "media.current": [
      "当前歌曲信息与播放时间",
      "Current song metadata and playback time",
    ],
    "lyrics.current": ["当前歌曲歌词", "Current song lyrics"],
    "audio.analysis": [
      "当前音乐频谱与能量",
      "Current music spectrum and energy",
    ],
    "artwork.current": [
      "当前歌曲封面（暂不可用）",
      "Current artwork (unavailable)",
    ],
  };
  return labels[capability][en ? 1 : 0];
}
export function VersionEditor({
  entry,
  version,
  language,
  perform,
}: {
  entry: PackageEntry;
  version: Version;
  language: string;
  perform: (work: () => Promise<unknown>) => void;
}) {
  if (manager.snapshot.reports[version.digest]?.archivedFormat === 1)
    return (
      <section className="theme-version">
        <h4>
          {version.version} ·{" "}
          {language === "en"
            ? "Format 1 · read only"
            : "格式 1 · 只读"}
        </h4>
        <p>
          {language === "en"
            ? "Installation, permissions and settings are retained. Format 1 cannot run or restore a background replacement."
            : "安装记录、授权和参数已保留。格式 1 不能运行，回退也不会恢复背景接替。"}
        </p>
      </section>
    );
  const pkg = manager.playback.inventory(entry.id, version.digest);
  if (!pkg) return <p role="alert">{version.version} · {language === "en"
    ? "Version unavailable. You can still uninstall this package."
    : "版本不可用，仍可卸载此扩展。"}</p>;
  let draft;
  try {
    draft = manager.playback.draft(entry.id, version.digest);
  } catch (error) {
    return <p role="alert">{String(error)}</p>;
  }
  return (
    <EditableVersion
      key={version.digest + JSON.stringify([entry.current, version.prepared, version.grants, draft])}
      draft={draft}
      pkg={pkg}
      entry={entry}
      version={version}
      language={language}
      perform={perform}
    />
  );
}
function EditableVersion({
  draft,
  pkg,
  entry,
  version,
  language,
  perform,
}: {
  draft: ReturnType<typeof manager.playback.draft>;
  pkg: PlaybackPackage;
  entry: PackageEntry;
  version: Version;
  language: string;
  perform: (work: () => Promise<unknown>) => void;
}) {
  const { settings: initial, resetReason: migrationError } = draft;
  const [grants, setGrants] = useState(() => THEME_CAPABILITIES.filter(cap => version.grants.includes(cap))),
    [settings, setSettings] = useState(initial),
    [reset, setReset] = useState(false);
  const en = language === "en";
  const requested = [
    ...pkg.manifest.capabilities.required,
    ...pkg.manifest.capabilities.optional,
  ];
  return (
    <section className="theme-version">
      <h4>
        {version.version} ·{" "}
        {entry.current === version.digest
          ? en
            ? pkg.manifest.capabilities.required.some(
                (c) => !version.grants.includes(c),
              )
              ? "Current · awaiting permission"
              : "Approved current"
            : pkg.manifest.capabilities.required.some(
                  (c) => !version.grants.includes(c),
                )
              ? "当前版本 · 待授权"
              : "当前获准"
          : entry.previous === version.digest
            ? en
              ? "Previous snapshot"
              : "上一版本快照"
            : en
              ? "Pending approval"
              : "待批准"}
      </h4>
      <p>
        {en ? "Author (self reported)" : "作者（自述）"}：
        {pkg.manifest.author.name} · {pkg.manifest.license}
      </p>
      <fieldset>
        <legend>
          {en ? "Data access (per version)" : "数据授权（按版本保存）"}
        </legend>
        {requested.map((cap) => (
          <label key={cap}>
            <input
              type="checkbox"
              checked={grants.includes(cap)}
              disabled={cap === "artwork.current"}
              onChange={(e) =>
                setGrants(
                  e.target.checked
                    ? [...grants, cap]
                    : grants.filter((c) => c !== cap),
                )
              }
            />
            {capabilityLabel(cap, en)}{" "}
            {pkg.manifest.capabilities.required.includes(cap)
              ? en
                ? "(required)"
                : "（必需）"
              : en
                ? "(optional)"
                : "（可选）"}
          </label>
        ))}
      </fieldset>
      <SettingsFields
        fields={pkg.manifest.settings.fields}
        values={settings}
        onChange={setSettings}
        language={language}
      />
      <div className="theme-actions">
        <button
          disabled={Boolean(migrationError) && !reset}
          onClick={() =>
            perform(async () =>
              manager.playback.configure(entry.id, version.digest, grants, settings),
            )
          }
        >
          {en ? "Save permissions & parameters" : "保存授权与参数"}
        </button>
        {pkg.manifest.settings.fields.length > 0 && <button onClick={() => setSettings(pkg.defaults)}>
          {en ? "Reset fields" : "重置参数"}
        </button>}
      </div>
      {migrationError && (
        <p role="alert">
          {en
            ? "No configuration migration is available. Choose new defaults explicitly or keep the current version."
            : "配置无法自动迁移。请明确选择新默认配置，或继续使用当前版本。"}
        </p>
      )}
      {entry.candidate === version.digest && entry.current && !version.prepared && (
        <label>
          <input
            type="checkbox"
            checked={reset}
            onChange={(e) => {
              setReset(e.target.checked);
              setSettings(e.target.checked ? pkg.defaults : initial);
            }}
          />
          {en
            ? "Use new defaults (keep the current snapshot)"
            : "使用新默认配置（保留当前版本快照）"}
        </label>
      )}
      {entry.current !== version.digest && (
        <button
          disabled={
            pkg.manifest.capabilities.required.some(
              (c) => !version.grants.includes(c),
            ) ||
            (Boolean(migrationError) && !reset)
          }
          onClick={() =>
            perform(() => manager.playback.activate(entry.id, version.digest, reset))
          }
        >
          {entry.previous === version.digest
            ? en
              ? "Validate & roll back"
              : "校验并回退"
            : en
              ? "Validate & approve version"
              : "校验并批准版本"}
        </button>
      )}
    </section>
  );
}

export function PlaybackSettings({ rows, language, lyricsBlocked, perform }: {
  rows: { entry: PackageEntry; playback?: PlaybackPackage }[];
  language: string;
  lyricsBlocked: boolean;
  perform: (work: () => Promise<unknown>) => void;
}) {
  const text = (zh: string, en: string) => language === "en" ? en : zh;
  const packages = rows.flatMap(({ entry, playback: pkg }) => entry.current && pkg
    ? [{ entry, pkg, contributions: pkg.manifest.contributions }]
    : []);
  const presets = packages.flatMap(({ entry, pkg, contributions }) => {
    if (!entry.enabled || entry.quarantined) return [];
    const digest = entry.current!;
    return (contributions.presets ?? []).map(preset => (
      <button key={`${entry.id}/${preset.id}`}
        disabled={!manager.playback.canApplyPreset(entry.id, digest, preset.id)}
        onClick={() => perform(() => manager.playback.applyPreset(entry.id, digest, preset.id))}>
        {themeText(preset.name, language)} · {themeText(pkg.manifest.name, language)}
      </button>
    ));
  });
  const selection = manager.selection;
  return <>
    {(selection.effect || selection.lyrics || packages.some(({ contributions }) =>
      contributions.effects?.length || contributions.lyrics?.length)) &&
    <details className="extension-surface plugin-slots">
      <summary>{text("播放扩展", "Playback Extensions")}</summary>
      {lyricsBlocked && selection.lyrics && <p className="extension-notice" role="status">
        {text("当前背景自带歌词，所选歌词插件已暂挂。", "The current background supplies its own lyrics. Your lyrics plugin is suspended.")}
      </p>}
      {(["effect", "lyrics"] as const).map(kind => {
        const ref = selection[kind];
        const value = ref ? `${ref.packageId}/${ref.id}` : "";
        const retained = ref && !manager.available(ref);
        const label = kind === "effect" ? text("叠加特效", "Effect overlay") : text("歌词插件", "Lyrics plugin");
        return <div key={kind} className="plugin-slot">
          <label className="plugin-slot-choice">
            <span>{label}</span>
            <select value={value} onChange={event => {
              const next = event.target.value;
              const [packageId, id] = next.split("/");
              perform(() => manager.playback.chooseSlot(kind, next ? { packageId, id, kind } : null));
            }}>
              <option value="">{kind === "lyrics" ? text("默认歌词", "Default lyrics") : text("无叠加特效", "No overlay")}</option>
              {retained && <option disabled value={value}>{value} · {text("暂不可用", "Unavailable")}</option>}
              {packages.flatMap(({ entry, pkg, contributions }) =>
                (contributions[kind === "effect" ? "effects" : "lyrics"] ?? []).map(item => {
                  const key = `${entry.id}/${item.id}`;
                  if (retained && key === value) return null;
                  return <option key={key} value={key} disabled={!manager.available({ packageId: entry.id, kind, id: item.id })}>
                    {themeText(item.name, language)} · {themeText(pkg.manifest.name, language)}
                  </option>;
                }),
              )}
            </select>
          </label>
          <label className="plugin-slot-toggle">
            <input type="checkbox" aria-label={kind === "effect" ? text("启用叠加特效", "Enable effect overlay") : text("启用歌词插件", "Enable lyrics plugin")}
              disabled={!ref} checked={Boolean(ref && selection.enabled[kind])} onChange={event => {
                const checked = event.target.checked;
                perform(() => manager.playback.setSlotEnabled(kind, checked));
              }} />
            {text("启用", "Enabled")}
          </label>
        </div>;
      })}
    </details>}
    {presets.length > 0 && <details className="extension-surface plugin-presets">
      <summary>{text("扩展组合预设", "Extension Presets")}</summary>
      <p>{text("预设会一起更新界面主题、叠加特效和歌词选择，保留各项开关。未包含的项目恢复默认。", "Presets replace the theme, effect and lyrics selections while keeping each switch unchanged. Omitted selections return to their defaults.")}</p>
      <div className="theme-actions">{presets}</div>
    </details>}
  </>;
}
