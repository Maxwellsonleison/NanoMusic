import type { ExternalVisualResource } from "../../lib/visualLibrary";
import type { ContributionRef, VisualChoice, VisualDescriptor, VisualPreview } from "../contracts/visuals.ts";
import { BUILT_IN_THEMES, type BuiltInThemeId, type BuiltInThemeDefinition } from "./builtInThemes.ts";

export const BUILTIN_PACKAGE_ID = "org.nanomusic.builtin";
export const EXTERNAL_SOURCE_ID = "org.nanomusic.external";

export function contributionKey(ref: ContributionRef): string {
  // External ids remain opaque; encoding never changes the original resource id.
  return `pkg/${ref.packageId}/${ref.kind}/${encodeURIComponent(ref.id)}`;
}

export function createVisualRegistry(resources: readonly ExternalVisualResource[], options: {
  previews?: Readonly<Record<BuiltInThemeId, VisualPreview>>;
  fileUrl?: (path: string) => string | undefined;
} = {}): readonly VisualDescriptor[] {
  const builtin: VisualDescriptor[] = BUILT_IN_THEMES.map(theme => {
    const ref: ContributionRef = { packageId: BUILTIN_PACKAGE_ID, kind: "visual", id: theme.id };
    return {
      id: contributionKey(ref), ref, legacyId: theme.id, source: "builtin",
      builtinId: theme.id, labelKey: theme.labelKey, detail: theme.detail,
      lyricMode: theme.lyricMode, inputs: theme.inputs,
      thumbnailClass: theme.id, preview: options.previews?.[theme.id],
    };
  });
  const seen = new Set<string>();
  const external: VisualDescriptor[] = [];
  for (const resource of resources) {
    if (seen.has(resource.id)) continue;
    seen.add(resource.id);
    const ref: ContributionRef = { packageId: EXTERNAL_SOURCE_ID, kind: "visual", id: resource.id };
    const poster = resource.previewPath ? options.fileUrl?.(resource.previewPath) : undefined;
    external.push({
      id: contributionKey(ref), ref, legacyId: `external:${resource.id}`, source: "external", resource,
      detail: resource.kind === "web" ? "Wallpaper Web" : resource.kind === "scene" ? "Wallpaper Scene · Preview" : "Wallpaper Video",
      lyricMode: "integrated", thumbnailClass: "external",
      inputs: resource.kind === "video" ? ["lyrics.current", "media.current"] : ["audio.analysis", "lyrics.current", "media.current", "artwork.current"],
      preview: poster ? { poster } : undefined,
    });
  }
  return [...builtin, ...external];
}

export function findVisual(registry: readonly VisualDescriptor[], id: string): VisualDescriptor | undefined {
  return registry.find(item => item.id === id || item.legacyId === id);
}

export function visualChoices(registry: readonly VisualDescriptor[], translate: (key: BuiltInThemeDefinition["labelKey"]) => string): VisualChoice[] {
  return registry.map(item => ({
    id: item.id,
    label: item.source === "builtin" ? translate(item.labelKey) : item.resource.title,
    detail: item.detail, preview: item.preview, thumbnailClass: item.thumbnailClass,
  }));
}
