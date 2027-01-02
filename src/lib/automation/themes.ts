import { themeManager as manager } from "../../extensions/manager/themeManager";
import { themeText } from "../../extensions/manager/SettingsFields";
import type { ThemeRef } from "../../extensions/manager/selection";
import { fail, text, type Context, type Data, type Job, type References } from "./actions";

export async function themes(job: Job, refs: References, ctx: Context, language: string): Promise<Data> {
  const { name, args: a } = job;
  if (name !== "list_themes" && name !== "set_theme") fail("UNSUPPORTED");
  await ctx.claim();
  if (manager.pluginStoreStatus !== "ready") fail("HOST_NOT_READY");
  const { state, runtime, reports } = manager.snapshot;
  const version = state.revision;
  const revision = refs.ref("themes", [runtime.sessionId, version]);
  const verify = () => {
    if (!ctx.valid()) fail("REVOKED");
    if (manager.snapshot.state.revision !== version || manager.snapshot.runtime.sessionId !== runtime.sessionId)
      fail("REVISION_CONFLICT");
    if (manager.snapshot.readOnly || state.safeMode) fail("BUSY");
  };
  const installed = state.packages.filter(
    (p) => p.api2 && p.enabled && !p.quarantined && p.current && reports[p.current]?.plugin,
  );
  const choices: { ref: ThemeRef | null; name: string }[] = [{ ref: null, name: "NanoMusic" }];
  for (const entry of installed) {
    const manifest = reports[entry.current!].plugin!;
    for (const c of manifest.contributions) {
      if (c.type !== "ui.theme") continue;
      const ref = { kind: "skin", packageId: entry.id, id: c.id } as const;
      if (manager.availableInterfaceTheme(ref)) choices.push({ ref, name: text(themeText(c.name, language)) });
    }
  }
  const skin = manager.selection.skin;
  const selected =
    choices.find((c) => c.ref && c.ref.packageId === skin?.packageId && c.ref.id === skin?.id) ?? choices[0];
  const token = (ref: ThemeRef | null) => refs.ref("theme", ref);
  if (name === "list_themes")
    return refs.page(job, choices, revision, (c) => ({
      themeId: token(c.ref),
      name: c.name,
      selected: c === selected,
    }));
  refs.check(a.expectedRevision, revision);
  verify();
  const target = choices.find((c) => token(c.ref) === a.themeId) ?? fail("NOT_FOUND");
  await manager.chooseInterfaceTheme(target.ref, version);
  const skinNow = manager.selection.skin;
  if (skinNow?.packageId !== target.ref?.packageId || skinNow?.id !== target.ref?.id) fail("OUTCOME_UNKNOWN");
  return { selected: true };
}
