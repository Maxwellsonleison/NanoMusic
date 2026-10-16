import type { BuiltInVisualDescriptor, LegacyVisualMode, VisualDescriptor } from "../contracts/visuals.ts";
import { isBuiltInThemeId, type BuiltInThemeId } from "./builtInThemes.ts";
import { findVisual } from "./visualRegistry.ts";

export type ResolvedVisualSelection = Readonly<{
  visual: VisualDescriptor;
  staticLyrics: boolean;
  standaloneLyrics: boolean;
  // Keep the existing viewport remount policy for built-ins.
  layerKey: string;
  // External loads are scoped to identity, not to media progress or cache updates.
  instanceKey: string;
}>;

export function resolveVisualSelection(registry: readonly VisualDescriptor[], options: {
  theme: BuiltInThemeId;
  externalId?: string;
  reduceMotion: boolean;
  macReducedMotion: boolean;
  viewportVersion: number;
}): ResolvedVisualSelection {
  const fallback = findVisual(registry, "spatial") as BuiltInVisualDescriptor | undefined;
  if (!fallback) throw new Error("Visual registry must include the core spatial fallback");
  const selected = options.externalId ? findVisual(registry, `external:${options.externalId}`) : undefined;
  const visual = !options.reduceMotion && selected
    ? selected
    : findVisual(registry, options.reduceMotion ? "wave" : options.theme) ?? fallback;
  return {
    visual,
    staticLyrics: options.macReducedMotion,
    // Preserve the old external-selection suppression even during non-Mac
    // reduce-motion: P1 records this behavior rather than silently changing it.
    standaloneLyrics: !options.macReducedMotion && !selected && visual.lyricMode === "host",
    layerKey: selected ? "external" : `builtin-${options.viewportVersion}`,
    instanceKey: visual.source === "external"
      ? JSON.stringify([visual.id, visual.resource.kind, visual.resource.entryPath, visual.resource.projectDirectory])
      : visual.id,
  };
}

export function restoreLegacyVisualPreferences(theme: unknown, mode: unknown): { theme: BuiltInThemeId; mode: LegacyVisualMode } {
  // Keep the two old preference keys independent until the P3 storage migration.
  return {
    theme: isBuiltInThemeId(theme) ? theme : "spatial",
    mode: mode === "auto" || isBuiltInThemeId(mode) || typeof mode === "string" && mode.startsWith("external:")
      ? mode as LegacyVisualMode : "spatial",
  };
}

export function chooseAutomaticVisual(registry: readonly VisualDescriptor[], currentId: string, random: () => number = Math.random): VisualDescriptor | undefined {
  const candidates = registry.filter(item => item.id !== currentId && item.legacyId !== currentId);
  const source = candidates.length ? candidates : registry;
  if (!source.length) return undefined;
  const value = random();
  const index = Math.min(source.length - 1, Math.max(0, Math.floor((Number.isFinite(value) ? value : 0) * source.length)));
  return source[index];
}
