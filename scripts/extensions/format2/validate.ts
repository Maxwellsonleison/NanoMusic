import { EFFECT_CANVAS_BYTES, type Glow, type ParticleLayer, type PlayerEffect } from "../../../src/lib/playerEffects.ts";
import { playerControls, type PlayerControls } from "../../../src/lib/playerControls.ts";
import * as validators from "./contracts/validators.generated.ts";
import type { InspectedThemePackage, PlaybackPackage } from "../playback/theme.ts";
import type {
  ThemeManifestV2, ThemeControlSkinV2, ThemeEffectV2, ThemeLyricsV2,
} from "./contracts/theme.generated.ts";
import { rejectTheme } from "../playback/errors.ts";
import {
  checkLayers, checkReference, contrastRatio, freezeTree, inspectDocuments, packageValidation, readonlyMap,
} from "../playback/documents.ts";

export { resolveThemeValue } from "../playback/documents.ts";
const { finish, validateThemeSettings, migrateThemeSettings } = packageValidation<PlaybackPackage>();
export { validateThemeSettings, migrateThemeSettings };

export function validateThemePackage(
  input: InspectedThemePackage,
  platform?: "macos" | "windows",
): PlaybackPackage {
  if (input.archivedFormat || input.plugin)
    rejectTheme("format", "format 2 required", "INCOMPATIBLE");
  const { manifest, document, need, checkStyle, metadata } =
    inspectDocuments<ThemeManifestV2>(input, platform, 2, validators.manifest2);
  let estimatedRenderBytes = 0;
  const skins = new Map<string, PlayerControls>(),
    effects = new Map<string, PlayerEffect>(),
    lyrics = new Map<string, ThemeLyricsV2>();
  for (const entry of manifest.contributions.skins ?? []) {
    const skin = document<ThemeControlSkinV2>(entry.file, validators.skin2);
    for (const value of Object.values(skin.controls)) {
      if (
        value &&
        contrastRatio(
          value.foreground ?? "#FFFFFF",
          value.background ?? "#242437",
        ) < 3
      )
        rejectTheme(entry.file, "control foreground contrast too low");
      if (
        value?.focus &&
        contrastRatio(value.focus, value.background ?? "#242437") < 3
      )
        rejectTheme(entry.file, "control focus contrast too low");
    }
    skins.set(entry.id, freezeTree(playerControls(skin.controls)));
  }
  for (const entry of manifest.contributions.effects ?? []) {
    const effect = document<ThemeEffectV2>(entry.file, validators.effect2);
    checkLayers(effect.layers, entry.file);
    const display = playerEffect(effect);
    effects.set(entry.id, display);
    if (display.particles.length) estimatedRenderBytes = EFFECT_CANVAS_BYTES;
  }
  for (const entry of manifest.contributions.lyrics ?? []) {
    const lyric = document<ThemeLyricsV2>(entry.file, validators.lyrics2);
    need("lyrics.current", entry.file);
    checkStyle(lyric.style, entry.file);
    lyrics.set(entry.id, freezeTree(lyric));
  }
  for (const preset of manifest.contributions.presets ?? []) {
    checkReference(preset.id, "skin", preset.skin, skins);
    checkReference(preset.id, "effect", preset.effect, effects);
    checkReference(preset.id, "lyrics", preset.lyrics, lyrics);
  }
  return finish(Object.freeze({
    ...metadata,
    manifest: freezeTree(manifest),
    estimatedRenderBytes,
    skins: readonlyMap(skins),
    effects: readonlyMap(effects),
    lyrics: readonlyMap(lyrics),
  }));
}

// Project the validated format-2 document onto the two built-in templates.
function playerEffect(effect: ThemeEffectV2): PlayerEffect {
  const glows: Glow[] = [];
  const particles: ParticleLayer[] = [];
  for (const layer of effect.layers) {
    const [x, y, width, height] = layer.rect ??
      (layer.type === "glow" ? [0.25, 0.2, 0.5, 0.5] : [0, 0, 1, 1]);
    const display: Glow = {
      id: layer.id, color: layer.color, opacity: layer.opacity ?? 1,
      rect: [x, y, width, height],
    };
    if (layer.type === "glow") glows.push(display);
    else particles.push({ ...display, count: layer.count, speed: layer.speed ?? 0.4 });
  }
  return freezeTree({ glows, particles });
}
