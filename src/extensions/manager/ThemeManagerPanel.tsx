import { migrateThemeSettings } from "../package/validate";
import { useState, useEffect, useRef } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { requireDesktopFileAccess, runtimePlatform } from "../../lib/platform.ts";
import { themeManager as manager } from "./themeManager";
import type { PackageEntry, Version } from "./themeManager";
import type {
  ThemeSettings,
  ThemeCapability,
  ValidatedThemePackage,
  SettingValue,
} from "../contracts/theme";
import { emptyPluginSelection, type PluginSelectionV2 } from "./selection";
export const themeText = (
  value: Readonly<Record<string, string>> | undefined,
  language: string,
) => value?.[language] ?? value?.en ?? Object.values(value ?? {})[0] ?? "";
function capabilityLabel(capability: ThemeCapability, en: boolean) {
  const labels: Record<ThemeCapability, [string, string]> = {
    "assets.read-own": [
      "读取包内图片与视频",
      "Read this package’s images and video",
    ],
    "settings.own": ["保存本主题参数", "Save this theme’s parameters"],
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
export function ThemeFields({
  pkg,
  values,
  onChange,
  language,
}: {
  pkg: ValidatedThemePackage;
  values: ThemeSettings;
  onChange: (values: ThemeSettings) => void;
  language: string;
}) {
  return (
    <div className="theme-fields">
      {pkg.manifest.settings.fields.map((field) => (
        <label key={field.id}>
          <span>{themeText(field.label, language)}</span>
          {field.type === "boolean" ? (
            <input
              type="checkbox"
              checked={Boolean(values[field.id])}
              onChange={(e) =>
                onChange({ ...values, [field.id]: e.target.checked })
              }
            />
          ) : field.type === "enum" ? (
            <select
              value={String(values[field.id])}
              onChange={(e) =>
                onChange({ ...values, [field.id]: e.target.value })
              }
            >
              {field.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={field.type === "color" ? "color" : "number"}
              value={values[field.id] as string | number}
              min={field.type === "number" ? field.min : undefined}
              max={field.type === "number" ? field.max : undefined}
              step={field.type === "number" ? field.step : undefined}
              onChange={(e) =>
                onChange({
                  ...values,
                  [field.id]: (field.type === "number"
                    ? Number(e.target.value)
                    : e.target.value) as SettingValue,
                })
              }
            />
          )}
        </label>
      ))}
    </div>
  );
}
function VersionEditor({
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
  let pkg: ValidatedThemePackage;
  try {
    pkg = manager.package(version.digest);
  } catch (error) {
    return <p role="alert">{String(error)}</p>;
  }
  if (!pkg.coexistence)
    return (
      <section className="theme-version">
        <h4>
          {version.version} ·{" "}
          {language === "en"
            ? "Legacy format — migration required"
            : "旧格式 · 需迁移"}
        </h4>
        <p>
          {language === "en"
            ? "Installation, permissions and settings are retained. Format 1 cannot run or restore a background replacement."
            : "安装记录、授权和参数已保留。格式 1 不能运行，回退也不会恢复背景接替。"}
        </p>
        <pre>
          {JSON.stringify(
            { grants: version.grants, settings: version.settings },
            null,
            2,
          )}
        </pre>
      </section>
    );
  return (
    <EditableVersion
      key={version.digest + JSON.stringify([version.grants, version.settings])}
      pkg={pkg}
      entry={entry}
      version={version}
      language={language}
      perform={perform}
    />
  );
}
function EditableVersion({
  pkg,
  entry,
  version,
  language,
  perform,
}: {
  pkg: ValidatedThemePackage;
  entry: PackageEntry;
  version: Version;
  language: string;
  perform: (work: () => Promise<unknown>) => void;
}) {
  let initial = version.settings,
    migrationError = "";
  if (
    entry.current &&
    entry.candidate === version.digest &&
    !version.prepared
  ) {
    const old = entry.versions.find((v) => v.digest === entry.current)!;
    try {
      initial = migrateThemeSettings(pkg, old.settingsVersion, old.settings);
    } catch (error) {
      migrationError = String(error);
    }
  }
  const [grants, setGrants] = useState(version.grants),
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
              ? "Pending authorization / trial"
              : "待授权 / 试运行"}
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
            {cap}{" "}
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
      <ThemeFields
        pkg={pkg}
        values={settings}
        onChange={setSettings}
        language={language}
      />
      <div className="theme-actions">
        <button
          disabled={Boolean(migrationError) && !reset}
          onClick={() =>
            perform(() =>
              manager.configure(entry.id, version.digest, grants, settings),
            )
          }
        >
          {en ? "Save permissions & parameters" : "保存授权与参数"}
        </button>
        <button onClick={() => setSettings(pkg.defaults)}>
          {en ? "Reset fields" : "重置参数"}
        </button>
      </div>
      {migrationError && (
        <p role="alert">
          {en
            ? "No configuration migration is available. Choose new defaults explicitly or keep the current version."
            : "配置无法自动迁移。请明确选择新默认配置，或继续使用当前版本。"}
        </p>
      )}
      {entry.candidate === version.digest && entry.current && (
        <label>
          <input
            type="checkbox"
            checked={reset}
            onChange={(e) => {
              setReset(e.target.checked);
              if (e.target.checked) setSettings(pkg.defaults);
            }}
          />
          {en
            ? "Use new defaults if migration is unavailable (old snapshot retained)"
            : "使用新默认配置（迁移不可用时手动选择，旧快照保留）"}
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
            perform(() => manager.activate(entry.id, version.digest, reset))
          }
        >
          {entry.previous === version.digest
            ? en
              ? "Trial & roll back"
              : "试运行并回退"
            : en
              ? "Trial & approve version"
              : "试运行并批准版本"}
        </button>
      )}
    </section>
  );
}
export default function ThemeManagerPanel({
  language,
  onClose,
  lyricsBlocked = false,
  embedded = false,
}: {
  language: string;
  onClose: () => void;
  lyricsBlocked?: boolean;
  embedded?: boolean;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (embedded) return;
    const previous = document.activeElement;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const items = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex='0']",
        ) ?? [],
      ).filter((e) => e.getClientRects().length);
      if (!items.length) return;
      const first = items[0],
        last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("keydown", key);
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [embedded]);
  const [keepSettings, setKeepSettings] = useState<Record<string, boolean>>({});
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [staged, setStaged] =
      useState<Awaited<ReturnType<typeof manager.inspect>>>();
  const en = language === "en",
    snapshot = manager.snapshot;
  const perform = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    void work()
      .catch((e) =>
        setError(
          typeof e === "object" && e && "message" in e
            ? String(e.message)
            : String(e),
        ),
      )
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    const ticket = staged?.ticket;
    return () => {
      if (ticket) void manager.discard(ticket).catch(() => undefined);
    };
  }, [staged?.ticket]);
  const choose = (directory: boolean) =>
    perform(async () => {
      requireDesktopFileAccess();
      const path = await open({
        directory,
        multiple: false,
        filters: directory
          ? undefined
          : [{ name: "NanoMusic theme", extensions: ["nmtheme"] }],
      });
      if (typeof path === "string") setStaged(await manager.inspect(path));
    });
  const selectSlot = (kind: "skin" | "effect" | "lyrics", value: string) =>
    perform(async () => {
      const selection = manager.selection;
      const [packageId, id] = value.split("/");
      await manager.select({
        ...selection,
        [kind]: value ? { packageId, id, kind } : null,
        preset: null,
      });
    });
  return (
    <div
      className={`theme-manager-backdrop${embedded ? " is-embedded" : ""}`}
      data-no-window-drag
      onKeyDown={(e) => {
        if (!embedded && e.key === "Escape") onClose();
      }}
    >
      <section
        ref={dialogRef}
        className={`theme-manager${embedded ? " is-embedded" : ""}`}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : true}
        aria-label={en ? "Local themes" : "本地主题管理"}
      >
        <header>
          <h2>{en ? "Local themes & appearance" : "本地主题与外观"}</h2>
          {!embedded && <button onClick={onClose} autoFocus>
            {en ? "Close" : "关闭"}
          </button>}
        </header>
        <p>
          {en
            ? "Local packages only. Imports stay inactive until approved and selected. Authors and package IDs are not verified identities."
            : "仅本地主题包。导入不会自动切换主题；作者姓名与包 ID 不代表已认证身份。"}
        </p>
        {runtimePlatform() === "android" && <p>{en ? "Use the desktop app to import theme packages and folders." : "主题包和主题目录导入可在桌面端使用。"}</p>}
        {snapshot.state.safeMode && (
          <p role="alert">
            {en
              ? "Safe mode: plugins stopped. Original background and saved choices are retained."
              : "安全模式：仅停用插件，原背景和已保存选择保持不变。"}
            <button
              onClick={() =>
                perform(() => manager.mutate("safe", { enabled: false }))
              }
            >
              {en ? "Leave safe mode" : "手动退出安全模式"}
            </button>
          </p>
        )}
        {(error || manager.error) && (
          <p role="alert">{error || manager.error}</p>
        )}
        {busy && <p role="status">{en ? "Working…" : "正在处理…"}</p>}
        <fieldset disabled={busy || snapshot.readOnly}>
          <div className="theme-actions">
            {runtimePlatform() !== "android" && <>
            <button onClick={() => choose(false)}>
              {en ? "Import package" : "导入主题包"}
            </button>
            <button onClick={() => choose(true)}>
              {en ? "Import folder" : "导入主题目录"}
            </button>
            </>}
            <button
              onClick={() =>
                perform(() => manager.mutate("safe", { enabled: true }))
              }
            >
              {en ? "Enter safe mode" : "进入安全模式"}
            </button>
          </div>
          {staged && (
            <section>
              <h3>
                {themeText(staged.package.manifest.name, language)} ·{" "}
                {staged.package.manifest.version}
              </h3>
              <p>
                {staged.package.manifest.id} ·{" "}
                {staged.package.manifest.author.name}
              </p>
              <p>
                {[
                  ...staged.package.manifest.capabilities.required,
                  ...staged.package.manifest.capabilities.optional,
                ].join(" · ")}
              </p>
              <p>
                {en
                  ? "An existing ID is a manual replacement by an unverified author. Existing approved version stays active until a successful trial."
                  : "同 ID 更新属于手动替换，作者身份未经认证；试运行成功前保留原获准版本。"}
              </p>
              <button
                onClick={() =>
                  perform(async () => {
                    await manager.install(staged.ticket);
                    setStaged(undefined);
                  })
                }
              >
                {en ? "Confirm local import" : "确认本地导入"}
              </button>
              <button onClick={() => setStaged(undefined)}>
                {en ? "Cancel" : "取消"}
              </button>
            </section>
          )}
          <section>
            {lyricsBlocked && (
              <p role="status">
                {en
                  ? "Original background owns integrated lyrics. Your plugin lyrics choice is retained and suspended."
                  : "原背景拥有集成歌词；插件歌词选择已保留并暂挂，不更换背景。"}
              </p>
            )}
            <h3>
              {en ? "Appearance & current combination" : "外观与当前组合"}
            </h3>
            {(["skin", "effect", "lyrics"] as const).map((kind) => (
              <label key={kind}>
                {
                  {
                    skin: en ? "Controls" : "控件皮肤",
                    effect: en ? "Additive effects" : "附加效果",
                    lyrics: en ? "Lyrics" : "歌词",
                  }[kind]
                }
                <select
                  value={(() => {
                    const r = manager.selection[kind];
                    return r ? `${r.packageId}/${r.id}` : "";
                  })()}
                  onChange={(e) => selectSlot(kind, e.target.value)}
                >
                  <option value="">
                    {en ? "Host default / none" : "宿主默认 / 无"}
                  </option>
                  {manager.selection[kind] &&
                    !manager.available(manager.selection[kind]) && (
                      <option
                        disabled
                        value={`${manager.selection[kind]!.packageId}/${manager.selection[kind]!.id}`}
                      >
                        {manager.selection[kind]!.packageId}/
                        {manager.selection[kind]!.id} ·{" "}
                        {en
                          ? "retained, currently unavailable"
                          : "已保留，暂不可用"}
                      </option>
                    )}
                  {snapshot.state.packages.flatMap((p) => {
                    if (!p.current) return [];
                    try {
                      const pkg = manager.package(p.current);
                      if (!pkg.coexistence) return [];
                      return (
                        pkg.coexistence.manifest.contributions[
                          kind === "skin"
                            ? "skins"
                            : kind === "effect"
                              ? "effects"
                              : "lyrics"
                        ] ?? []
                      )
                        .filter((c) => {
                          const selected = manager.selection[kind];
                          return !(
                            selected?.packageId === p.id &&
                            selected.id === c.id &&
                            !manager.available(selected)
                          );
                        })
                        .map((c) => (
                          <option
                            disabled={
                              !manager.available({
                                packageId: p.id,
                                kind,
                                id: c.id,
                              })
                            }
                            key={`${p.id}/${c.id}`}
                            value={`${p.id}/${c.id}`}
                          >
                            {themeText(c.name, language)} · {p.id}
                          </option>
                        ));
                    } catch {
                      return [];
                    }
                  })}
                </select>
                <input
                  aria-label={`${en ? { skin: "Controls", effect: "Additive effects", lyrics: "Lyrics" }[kind] : { skin: "控件皮肤", effect: "附加效果", lyrics: "歌词" }[kind]} ${en ? "enabled" : "启用"}`}
                  type="checkbox"
                  checked={manager.selection.enabled[kind]}
                  onChange={(e) =>
                    perform(() =>
                      manager.select({
                        ...manager.selection,
                        enabled: {
                          ...manager.selection.enabled,
                          [kind]: e.target.checked,
                        },
                        preset: null,
                      }),
                    )
                  }
                />
                <span>{en ? "Enabled" : "启用"}</span>
              </label>
            ))}
            <p>
              {en
                ? "Presets change plugin slots only; original background and playback stay unchanged."
                : "预设只改变插件组合；原背景及播放状态保持不变。"}
            </p>
            {snapshot.state.packages.flatMap((p) => {
              if (!p.current || !p.enabled || p.quarantined) return [];
              try {
                const pkg = manager.package(p.current);
                if (!pkg.coexistence) return [];
                return (
                  pkg.coexistence.manifest.contributions.presets ?? []
                ).map((preset) => (
                  <button
                    disabled={pkg.manifest.capabilities.required.some(
                      (c) =>
                        !p.versions
                          .find((v) => v.digest === p.current)!
                          .grants.includes(c),
                    )}
                    key={`${p.id}/${preset.id}`}
                    onClick={() =>
                      perform(async () => {
                        const v = p.versions.find(
                          (v) => v.digest === p.current,
                        )!;
                        const desired: PluginSelectionV2 = {
                          ...emptyPluginSelection(),
                          effect: preset.effect
                            ? {
                                packageId: p.id,
                                kind: "effect",
                                id: preset.effect,
                              }
                            : null,
                          skin: preset.skin
                            ? { packageId: p.id, kind: "skin", id: preset.skin }
                            : null,
                          lyrics: preset.lyrics
                            ? {
                                packageId: p.id,
                                kind: "lyrics",
                                id: preset.lyrics,
                              }
                            : null,
                          preset: `${p.id}/${preset.id}`,
                        };
                        await manager.applyPreset(
                          p.id,
                          v.digest,
                          { ...v.settings, ...preset.settings },
                          desired,
                        );
                      })
                    }
                  >
                    {themeText(preset.name, language)} ·{" "}
                    {themeText(pkg.manifest.name, language)}
                  </button>
                ));
              } catch {
                return [];
              }
            })}
          </section>
          {snapshot.state.packages.map((entry) => (
            <article key={entry.id}>
              <h3>{entry.id}</h3>
              <p>
                {en ? "Source: local managed copy" : "来源：本地仓库副本"} ·{" "}
                {entry.quarantined
                  ? en
                    ? "Quarantined"
                    : "已隔离"
                  : entry.enabled
                    ? en
                      ? "Enabled"
                      : "已启用"
                    : en
                      ? "Disabled"
                      : "已停用"}{" "}
                · {en ? "Failures" : "失败"} {entry.failures}
              </p>
              {entry.lastError && <p role="status">{entry.lastError}</p>}
              <label>
                <input
                  type="checkbox"
                  checked={keepSettings[entry.id] ?? false}
                  onChange={(e) =>
                    setKeepSettings({
                      ...keepSettings,
                      [entry.id]: e.target.checked,
                    })
                  }
                />
                {en
                  ? "Retain current parameters on uninstall (permissions are removed)"
                  : "卸载时保留当前参数（不保留授权）"}
              </label>
              <div className="theme-actions">
                <button
                  onClick={() =>
                    perform(() =>
                      manager.mutate("toggle", {
                        id: entry.id,
                        enabled: !entry.enabled || entry.quarantined,
                      }),
                    )
                  }
                >
                  {entry.enabled && !entry.quarantined
                    ? en
                      ? "Disable"
                      : "停用"
                    : en
                      ? "Enable / retry"
                      : "启用 / 手动重试"}
                </button>
                <button
                  onClick={() =>
                    perform(() =>
                      manager.mutate("remove", {
                        id: entry.id,
                        keepSettings: keepSettings[entry.id] ?? false,
                      }),
                    )
                  }
                >
                  {en ? "Uninstall managed copy" : "卸载仓库副本"}
                </button>
              </div>
              {entry.versions.map((version) => (
                <VersionEditor
                  key={version.digest}
                  entry={entry}
                  version={version}
                  language={language}
                  perform={perform}
                />
              ))}
            </article>
          ))}
        </fieldset>
      </section>
    </div>
  );
}
