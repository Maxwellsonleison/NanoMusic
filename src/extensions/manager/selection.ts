import { isBuiltInThemeId } from "../registry/builtInThemes.ts";
export type ThemeRef = Readonly<{
  packageId: string;
  kind: "skin" | "visual" | "lyrics" | "effect";
  id: string;
}>;
export type ThemeSelectionV1 = Readonly<{
  schemaVersion: 1;
  visual: ThemeRef;
  skin: ThemeRef | null;
  lyrics: ThemeRef | null;
  automatic: boolean;
  preset: string | null;
}>;
export type PluginSelectionV2 = Readonly<{
  schemaVersion: 2;
  skin: ThemeRef | null;
  effect: ThemeRef | null;
  lyrics: ThemeRef | null;
  enabled: Readonly<{ skin: boolean; effect: boolean; lyrics: boolean }>;
  preset: string | null;
}>;
export const emptyPluginSelection = (): PluginSelectionV2 => ({
  schemaVersion: 2,
  skin: null,
  effect: null,
  lyrics: null,
  enabled: { skin: true, effect: true, lyrics: true },
  preset: null,
});
export function isPluginSelection(value: unknown): value is PluginSelectionV2 {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as PluginSelectionV2;
  if (
    Object.keys(v).sort().join(",") !==
      "effect,enabled,lyrics,preset,schemaVersion,skin" ||
    v.schemaVersion !== 2
  )
    return false;
  if (
    !v.enabled ||
    Object.keys(v.enabled).sort().join(",") !== "effect,lyrics,skin"
  )
    return false;
  for (const kind of ["skin", "effect", "lyrics"] as const) {
    if (typeof v.enabled[kind] !== "boolean") return false;
    const ref = v[kind];
    if (
      ref !== null &&
      (!ref ||
        Object.keys(ref).sort().join(",") !== "id,kind,packageId" ||
        ref.kind !== kind ||
        typeof ref.id !== "string" ||
        ["constructor", "prototype"].includes(ref.id) ||
        !/^[a-z][a-z0-9-]{0,63}$/.test(ref.id) ||
        typeof ref.packageId !== "string" ||
        ref.packageId.length > 128 ||
        !/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(ref.packageId) ||
        ref.packageId === "org.nanomusic" ||
        ref.packageId.startsWith("org.nanomusic."))
    )
      return false;
  }
  return (
    v.preset === null ||
    (typeof v.preset === "string" && v.preset.length <= 256)
  );
}
export const coreVisual = (id = "spatial"): ThemeRef => ({
  packageId: "org.nanomusic.builtin",
  kind: "visual",
  id,
});
export const refKey = (ref: ThemeRef) =>
  `pkg/${ref.packageId}/${ref.kind}/${encodeURIComponent(ref.id)}`;
export function migrateLegacyThemeSelection(
  theme: unknown,
  mode: unknown,
): ThemeSelectionV1 {
  const initial = isBuiltInThemeId(theme) ? theme : "spatial";
  const chosen =
    mode === "auto"
      ? initial
      : isBuiltInThemeId(mode) ||
          (typeof mode === "string" && mode.startsWith("external:"))
        ? mode
        : initial;
  return {
    schemaVersion: 1,
    visual:
      typeof chosen === "string" && chosen.startsWith("external:")
        ? {
            packageId: "org.nanomusic.external",
            kind: "visual",
            id: chosen.slice(9),
          }
        : coreVisual(chosen),
    skin: null,
    lyrics: null,
    automatic: mode === "auto",
    preset: null,
  };
}
export function isThemeSelection(value: unknown): value is ThemeSelectionV1 {
  if (!value || typeof value !== "object") return false;
  const v = value as ThemeSelectionV1;
  const valid = (r: unknown, kind: string) =>
    !!r &&
    typeof r === "object" &&
    (r as ThemeRef).kind === kind &&
    typeof (r as ThemeRef).packageId === "string" &&
    (r as ThemeRef).packageId.length <= 128 &&
    typeof (r as ThemeRef).id === "string" &&
    (r as ThemeRef).id.length <= 256;
  return (
    v.schemaVersion === 1 &&
    valid(v.visual, "visual") &&
    (v.skin === null || valid(v.skin, "skin")) &&
    (v.lyrics === null || valid(v.lyrics, "lyrics")) &&
    typeof v.automatic === "boolean" &&
    (v.preset === null || typeof v.preset === "string")
  );
}

/** Only the selected contribution and its package invalidate a running slot. */
export function pluginInstanceKey(
  reference: ThemeRef | null,
  available: { version: { digest: string; settings: Readonly<Record<string, unknown>>; grants: readonly string[] } } | undefined | false,
  packageGenerations: Readonly<Record<string, number>> = {},
): string | null {
  if (!reference || !available) return null;
  const { version } = available;
  return JSON.stringify([
    reference.packageId, reference.kind, reference.id, version.digest,
    Object.entries(version.settings).sort(([a], [b]) => a.localeCompare(b)),
    [...version.grants].sort(), packageGenerations[reference.packageId] ?? 0,
  ]);
}
