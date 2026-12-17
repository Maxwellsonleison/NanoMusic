// Offline inspection only. The application never imports the retired schemas.
import { THEME_SKIN_DEFAULTS } from "./skinDefaults.ts";
import * as validators from "./contracts/validators.generated.ts";
import type { ThemeManifestV1, ThemeSkinV1, ThemeVisualV1, ThemeLyricsV1 } from "./contracts/theme.generated.ts";
import {
  THEME_LIMITS as L, type InspectedThemePackage, type PackageMetadata, type ThemeSettings,
} from "../../../src/extensions/contracts/theme.ts";
import { rejectTheme } from "../../../src/extensions/contracts/errors.ts";
import {
  checkLayers, checkReference, colorChannels, contrastRatio, freezeTree, inspectDocuments,
  packageValidation, readonlyMap, resolveThemeValue, safeThemePath,
} from "../../../src/extensions/package/documents.ts";

type InspectedLegacyTheme = PackageMetadata & Readonly<{
  manifest: ThemeManifestV1;
  skins: ReadonlyMap<string, ThemeSkinV1>;
  visuals: ReadonlyMap<string, ThemeVisualV1>;
  lyrics: ReadonlyMap<string, ThemeLyricsV1>;
}>;

function checkSkinContrast(pkg: InspectedLegacyTheme, values: ThemeSettings) {
  for (const [id, skin] of pkg.skins) {
    const tokens = skin.tokens;
    const resolveColor = (
      key:
        | "surface.base"
        | "surface.raised"
        | "text.primary"
        | "text.secondary"
        | "accent.primary",
      fallback: string,
    ) => (tokens[key] ? resolveThemeValue(tokens[key], values) : fallback);
    const backgrounds = [
      resolveColor("surface.base", THEME_SKIN_DEFAULTS["surface.base"]),
      resolveColor("surface.raised", THEME_SKIN_DEFAULTS["surface.raised"]),
    ];
    if (backgrounds.some((color) => colorChannels(color)[3] !== 1))
      rejectTheme(`skins/${id}`, "base and raised surfaces must be opaque");
    for (const key of [
      "text.primary",
      "text.secondary",
      "accent.primary",
    ] as const) {
      const value = resolveColor(key, THEME_SKIN_DEFAULTS[key]);
      if (
        backgrounds.some(
          (background) =>
            contrastRatio(value, background) <
            (key === "accent.primary" ? 3 : 4.5),
        )
      )
        rejectTheme(`skins/${id}/${key}`, "insufficient foreground contrast");
    }
  }
}

const { finish, validateThemeSettings, migrateThemeSettings } =
  packageValidation<InspectedLegacyTheme>(checkSkinContrast);
export { validateThemeSettings, migrateThemeSettings };

export function inspectLegacyTheme(
  input: InspectedThemePackage, platform?: "macos" | "windows",
): InspectedLegacyTheme {
  const { manifest, document, need, binding, checkStyle, metadata } =
    inspectDocuments<ThemeManifestV1>(input, platform, 1, validators.manifest);
  const checkLegacyStyle = (style: ThemeLyricsV1["style"], path: string) => {
    checkStyle(style, path);
    binding(style.backgroundOpacity, "number", path, 0, 0.85);
  };
  const { files } = metadata;
  let estimatedRenderBytes = 0;
  const skins = new Map<string, ThemeSkinV1>(),
    visuals = new Map<string, ThemeVisualV1>(),
    lyrics = new Map<string, ThemeLyricsV1>();
  const asset = (path: string, mimePrefix: string) => {
    safeThemePath(path);
    const file = files.get(path);
    need("assets.read-own", path);
    if (!file || !file.mime.startsWith(mimePrefix))
      rejectTheme(
        path,
        "missing asset or incorrect media type",
        "INVALID_REFERENCE",
      );
    return file;
  };
  for (const entry of manifest.contributions.skins ?? []) {
    const skin = document<ThemeSkinV1>(entry.file, validators.skin);
    for (const [key, value] of Object.entries(skin.tokens))
      binding(
        value,
        key === "radius.scale" || key === "font.scale" ? "number" : "color",
        entry.file,
        key === "font.scale" ? 0.9 : 0,
        key === "font.scale" ? 1.2 : key === "radius.scale" ? 24 : Infinity,
      );
    skins.set(entry.id, freezeTree(skin));
  }
  for (const entry of manifest.contributions.lyrics ?? []) {
    need("lyrics.current", entry.file);
    const lyric = document<ThemeLyricsV1>(entry.file, validators.lyrics);
    checkLegacyStyle(lyric.style, entry.file);
    lyrics.set(entry.id, freezeTree(lyric));
  }
  for (const entry of manifest.contributions.visuals ?? []) {
    const referencedImages = new Set<string>();
    let canvasCount = 0;
    if (entry.poster) {
      asset(entry.poster, "image/");
      referencedImages.add(entry.poster);
    }
    if (entry.fallback === "poster" && !entry.poster)
      rejectTheme(entry.file, "poster fallback requires an image");
    const visual = document<ThemeVisualV1>(entry.file, validators.visual);
    checkLayers(visual.layers, entry.file);
    let videos = 0,
      lyricNodes = 0;
    for (const layer of visual.layers) {
      binding(layer.opacity, "number", entry.file, 0, 1);
      if ("color" in layer) binding(layer.color, "color", entry.file);
      if (layer.type === "image") {
        asset(layer.asset, "image/");
        referencedImages.add(layer.asset);
      }
      if (layer.type === "video") {
        asset(layer.asset, "video/");
        videos++;
        need("media.current", entry.file);
      }
      if (layer.type === "waveform" || layer.type === "spectrum-bars") {
        canvasCount++;
        need("audio.analysis", entry.file);
      }
      if (layer.type === "waveform")
        binding(layer.lineWidth, "number", entry.file, 1, 8);
      if (layer.type === "lyrics-template") {
        lyricNodes++;
        need("lyrics.current", entry.file);
        checkLegacyStyle(layer.style, entry.file);
      }
    }
    if (
      videos > L.videos ||
      lyricNodes !== (entry.lyricMode === "integrated" ? 1 : 0)
    )
      rejectTheme(entry.file, "video limit or lyric ownership mismatch");
    let budget = canvasCount * 1920 * 1080 * 4 + videos * 1920 * 1080 * 4 * 3;
    for (const path of referencedImages) {
      const file = files.get(path)!;
      budget += (file.width ?? Infinity) * (file.height ?? Infinity) * 4;
    }
    estimatedRenderBytes = Math.max(estimatedRenderBytes, budget);
    visuals.set(entry.id, freezeTree(visual));
  }
  for (const preset of manifest.contributions.presets ?? []) {
    checkReference(preset.id, "skin", preset.skin, skins);
    checkReference(preset.id, "visual", preset.visual, visuals);
    checkReference(preset.id, "lyrics", preset.lyrics, lyrics);
    const visual = manifest.contributions.visuals?.find(entry => entry.id === preset.visual);
    if (visual?.lyricMode === "integrated" && preset.lyrics)
      rejectTheme(`presets/${preset.id}`, "integrated visual already owns lyrics");
  }
  return finish(Object.freeze({
    ...metadata,
    manifest: freezeTree(manifest),
    estimatedRenderBytes,
    skins: readonlyMap(skins), visuals: readonlyMap(visuals), lyrics: readonlyMap(lyrics),
  }));
}
