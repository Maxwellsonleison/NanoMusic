import { EFFECT_CANVAS_BYTES, type Glow, type ParticleLayer, type PlayerEffect } from "../../lib/playerEffects.ts";
import { playerControls, type PlayerControls } from "../../lib/playerControls.ts";
import { THEME_SKIN_DEFAULTS } from "../contracts/skinDefaults.ts";
import * as validators from "../contracts/validators.generated.ts";
import {
  THEME_LIMITS as L,
  type InspectedThemePackage,
  type SettingField,
  type SettingValue,
  type ThemeSettings,
  type ValidatedThemePackage,
} from "../contracts/theme.ts";
import type {
  ThemeManifestV1,
  ThemeVisualV1,
  ThemeSkinV1,
  ThemeLyricsV1,
  ThemeMigrationV1,
  ThemeManifestV2,
  ThemeControlSkinV2,
  ThemeEffectV2,
  ThemeLyricsV2,
} from "../contracts/theme.generated.ts";
import { rejectTheme } from "../contracts/errors.ts";

const validatedPackages = new WeakSet<object>();
const reserved = new Set(["__proto__", "constructor", "prototype"]);
const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

export function safeThemePath(path: string): string {
  if (
    typeof path !== "string" ||
    bytes(path) > 512 ||
    path.normalize("NFC") !== path ||
    /[\\:<>"|?*\u0000-\u001f\u007f-\u009f]/.test(path)
  )
    rejectTheme("path", "invalid portable path");
  const parts = path.split("/");
  if (
    parts.some(
      (part) =>
        bytes(part) > 255 ||
        !part ||
        part === "." ||
        part === ".." ||
        /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part),
    )
  )
    rejectTheme("path", "path escapes package or is not portable");
  return path;
}

function boundedValue(value: unknown, field: string, depth = 0) {
  if (depth > L.jsonDepth)
    rejectTheme(field, "JSON nesting limit exceeded", "RESOURCE_LIMIT");
  if (typeof value === "number" && !Number.isFinite(value))
    rejectTheme(field, "number must be finite");
  if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (reserved.has(key)) rejectTheme(field, "reserved object member");
      boundedValue(item, field, depth + 1);
    }
}
function parseDocument<T>(
  text: string,
  kind: keyof typeof validators,
  field: string,
): T {
  if (bytes(text) > L.jsonBytes)
    rejectTheme(field, "JSON byte limit exceeded", "RESOURCE_LIMIT");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    rejectTheme(field, "invalid JSON");
  }
  boundedValue(value, field);
  const versioned = (value && typeof value === "object" ? value : {}) as {
    schemaVersion?: unknown;
    themeFormatVersion?: unknown;
    formatVersion?: unknown;
    hostApi?: { major?: unknown; minMinor?: unknown };
    capabilities?: { required?: unknown[]; optional?: unknown[] };
  };
  if (kind === "manifest") {
    if (
      (versioned.schemaVersion !== undefined &&
        versioned.schemaVersion !== 1) ||
      (versioned.themeFormatVersion !== undefined &&
        versioned.themeFormatVersion !== 1) ||
      (versioned.hostApi?.major !== undefined &&
        versioned.hostApi.major !== 1) ||
      (typeof versioned.hostApi?.minMinor === "number" &&
        versioned.hostApi.minMinor > 0)
    )
      rejectTheme(
        field,
        "unsupported schema, format or host API version",
        "INCOMPATIBLE",
      );
    for (const list of [
      versioned.capabilities?.required,
      versioned.capabilities?.optional,
    ])
      if (
        Array.isArray(list) &&
        list.some(
          (item) =>
            typeof item === "string" &&
            ![
              "assets.read-own",
              "settings.own",
              "media.current",
              "lyrics.current",
              "audio.analysis",
              "artwork.current",
            ].includes(item),
        )
      )
        rejectTheme(field, "unknown capability", "CAPABILITY_UNAVAILABLE");
  } else if (
    versioned.formatVersion !== undefined &&
    versioned.formatVersion !== 1
  )
    rejectTheme(field, "unsupported contribution format", "INCOMPATIBLE");
  const validator = validators[kind] as ((value: unknown) => boolean) & {
    errors?: { instancePath?: string; message?: string }[] | null;
  };
  if (!validator(value)) {
    const error = (
      validator.errors as { instancePath?: string; message?: string }[] | null
    )?.[0];
    rejectTheme(
      `${field}${error?.instancePath ?? ""}`,
      error?.message ?? "invalid schema",
    );
  }
  return value as T;
}
export function validateSetting(
  field: SettingField,
  value: unknown,
): value is SettingValue {
  switch (field.type) {
    case "boolean":
      return typeof value === "boolean";
    case "color":
      return (
        typeof value === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)
      );
    case "enum":
      return typeof value === "string" && field.options.includes(value);
    case "number":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        value >= field.min &&
        value <= field.max
      );
  }
}
function freezeTree<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}
function readonlyMap<K, V>(source: Map<K, V>): ReadonlyMap<K, V> {
  return Object.freeze({
    get size() {
      return source.size;
    },
    get: (key: K) => source.get(key),
    has: (key: K) => source.has(key),
    entries: () => source.entries(),
    keys: () => source.keys(),
    values: () => source.values(),
    [Symbol.iterator]: () => source[Symbol.iterator](),
    forEach: (fn: (value: V, key: K, map: ReadonlyMap<K, V>) => void) =>
      source.forEach((value, key) => fn(value, key, readonlyMap(source))),
  });
}
export function assertValidatedTheme(pkg: ValidatedThemePackage): void {
  if (!validatedPackages.has(pkg))
    rejectTheme("package", "package was not validated by this host");
}

export function resolveThemeValue<T extends string | number>(
  value: T | { setting: string },
  settings: ThemeSettings,
): T {
  return (typeof value === "object" ? settings[value.setting] : value) as T;
}
function colorChannels(color: string): number[] {
  const values = [1, 3, 5].map(
    (offset) => parseInt(color.slice(offset, offset + 2), 16) / 255,
  );
  return [
    ...values,
    color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1,
  ];
}
export function contrastRatio(foreground: string, background: string): number {
  const fg = colorChannels(foreground),
    bg = colorChannels(background);
  const luminance = (channels: number[]) =>
    channels
      .slice(0, 3)
      .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, index) => sum + v * [0.2126, 0.7152, 0.0722][index], 0);
  const combined = fg
    .slice(0, 3)
    .map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
  const a = luminance(combined),
    b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}
export function validateThemeSettings(
  pkg: ValidatedThemePackage,
  overrides: ThemeSettings,
): ThemeSettings {
  assertValidatedTheme(pkg);
  if (bytes(JSON.stringify(overrides)) > L.settingsBytes)
    rejectTheme("settings", "settings byte limit exceeded", "RESOURCE_LIMIT");
  const fields = new Map(
    pkg.manifest.settings.fields.map((field) => [field.id, field]),
  );
  for (const [id, value] of Object.entries(overrides))
    if (!fields.has(id) || !validateSetting(fields.get(id)!, value))
      rejectTheme(`settings/${id}`, "unknown setting or invalid value");
  const values = Object.freeze({ ...pkg.defaults, ...overrides });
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
  return values;
}

export function validateThemePackage(
  input: InspectedThemePackage,
  platform?: "macos" | "windows",
): ValidatedThemePackage {
  const text = input?.files?.find((f) => f.path === "manifest.json")?.text;
  if (typeof text === "string" && bytes(text) <= L.jsonBytes) {
    let version: unknown;
    try {
      version = JSON.parse(text).schemaVersion;
    } catch {
      /* V1 validator reports malformed input */
    }
    if (version === 2) return validateCoexistencePackage(input, platform);
  }
  return validateThemePackageV1(input, platform);
}

// Retain format 1 only as an offline compatibility parser; production gates require coexistence.
function validateInventory(input: InspectedThemePackage) {
  if (
    !input ||
    !/^[a-f0-9]{64}$/.test(input.digest) ||
    !Array.isArray(input.files) ||
    input.files.length > L.fileCount
  )
    rejectTheme("package", "invalid inventory or file limit", "RESOURCE_LIMIT");
  const files = new Map<string, InspectedThemePackage["files"][number]>(),
    folded = new Set<string>();
  let total = 0,
    decodedImages = 0;
  for (const file of input.files) {
    safeThemePath(file.path);
    if (folded.has(file.path.toLowerCase()))
      rejectTheme(file.path, "duplicate or case-conflicting path");
    folded.add(file.path.toLowerCase());
    files.set(file.path, Object.freeze({ ...file }));
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      file.size > L.fileBytes ||
      !/^[a-f0-9]{64}$/.test(file.hash)
    )
      rejectTheme(file.path, "invalid resource metadata", "RESOURCE_LIMIT");
    if (/^(image|video)\//.test(file.mime)) {
      const maxWidth = file.mime.startsWith("image/")
        ? L.imageSide
        : L.videoWidth;
      const maxHeight = file.mime.startsWith("image/")
        ? L.imageSide
        : L.videoHeight;
      if (
        !Number.isInteger(file.width) ||
        !Number.isInteger(file.height) ||
        file.width! < 1 ||
        file.height! < 1 ||
        file.width! > maxWidth ||
        file.height! > maxHeight ||
        (file.mime.startsWith("video/") &&
          (!Number.isFinite(file.fps) ||
            file.fps! <= 0 ||
            file.fps! > L.videoFps))
      )
        rejectTheme(
          file.path,
          "invalid decoded resource dimensions or frame rate",
          "RESOURCE_LIMIT",
        );
    }
    if (file.mime.startsWith("image/")) {
      decodedImages += file.width! * file.height! * 4;
      if (decodedImages > L.inspectionDecodedBytes)
        rejectTheme(
          file.path,
          "package image decode budget exceeded",
          "RESOURCE_LIMIT",
        );
    }
    total += file.size;
    if (total > L.expandedBytes)
      rejectTheme("package", "expanded byte limit", "RESOURCE_LIMIT");
  }
  return files;
}
function validateThemePackageV1(
  input: InspectedThemePackage,
  platform?: "macos" | "windows",
): ValidatedThemePackage {
  const files = validateInventory(input);
  const document = <T>(path: string, kind: keyof typeof validators): T => {
    safeThemePath(path);
    const file = files.get(path);
    if (
      !file ||
      file.mime !== "application/json" ||
      file.text === undefined ||
      bytes(file.text) !== file.size
    )
      rejectTheme(path, "missing JSON document", "INVALID_REFERENCE");
    return parseDocument<T>(file.text, kind, path);
  };
  const manifest = document<ThemeManifestV1>("manifest.json", "manifest");
  if (
    manifest.id === "org.nanomusic" ||
    manifest.id.startsWith("org.nanomusic.")
  )
    rejectTheme("id", "host namespace is reserved");
  if (platform && !manifest.platforms.includes(platform))
    rejectTheme("platforms", "platform is not supported", "INCOMPATIBLE");
  const capabilities = new Set([
    ...manifest.capabilities.required,
    ...manifest.capabilities.optional,
  ]);
  if (
    manifest.capabilities.required.some((capability) =>
      manifest.capabilities.optional.includes(capability),
    )
  )
    rejectTheme("capabilities", "required and optional overlap");
  if (manifest.capabilities.required.includes("artwork.current"))
    rejectTheme("capabilities", "artwork.current must be optional");
  const need = (capability: string, field: string) => {
    if (!capabilities.has(capability as never))
      rejectTheme(
        field,
        `undeclared capability ${capability}`,
        "CAPABILITY_UNAVAILABLE",
      );
  };
  const fields = new Map<string, SettingField>();
  const defaults: Record<string, SettingValue> = Object.create(null);
  for (const field of manifest.settings.fields) {
    if (
      fields.has(field.id) ||
      !validateSetting(field, field.default) ||
      (field.type === "number" &&
        (!(field.min <= field.max) ||
          (field.step > field.max - field.min && field.max !== field.min)))
    )
      rejectTheme(`settings/${field.id}`, "invalid field, bounds, or default");
    fields.set(field.id, field);
    defaults[field.id] = field.default;
  }
  if (fields.size) need("settings.own", "settings");
  const binding = (
    value: unknown,
    type: "number" | "color",
    field: string,
    min = -Infinity,
    max = Infinity,
  ) => {
    if (value && typeof value === "object" && "setting" in value) {
      const id = (value as { setting: string }).setting,
        definition = fields.get(id);
      if (!definition || definition.type !== type)
        rejectTheme(
          field,
          "setting binding has an incompatible type",
          "INVALID_REFERENCE",
        );
      if (
        definition.type === "number" &&
        (definition.min < min || definition.max > max)
      )
        rejectTheme(field, "setting range exceeds node bounds");
      need("settings.own", field);
    }
  };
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
  const checkStyle = (style: ThemeLyricsV1["style"], path: string) => {
    binding(style.color, "color", path);
    binding(style.contextColor, "color", path);
    binding(style.fontSize, "number", path, 16, 80);
    binding(style.lineHeight, "number", path, 1, 2);
    binding(style.backgroundOpacity, "number", path, 0, 0.85);
  };
  const skins = new Map<string, ThemeSkinV1>(),
    visuals = new Map<string, ThemeVisualV1>(),
    lyrics = new Map<string, ThemeLyricsV1>();
  let count = 0;
  let estimatedRenderBytes = 0;
  for (const [kind, contributions] of Object.entries(manifest.contributions)) {
    const ids = new Set<string>();
    for (const entry of contributions) {
      if (ids.has(entry.id))
        rejectTheme(
          `contributions/${kind}/${entry.id}`,
          "duplicate contribution",
        );
      ids.add(entry.id);
      count++;
    }
  }
  if (!count || count > L.contributions)
    rejectTheme(
      "contributions",
      "contribution count out of bounds",
      "RESOURCE_LIMIT",
    );
  for (const entry of manifest.contributions.skins ?? []) {
    const skin = document<ThemeSkinV1>(entry.file, "skin");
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
    const lyric = document<ThemeLyricsV1>(entry.file, "lyrics");
    checkStyle(lyric.style, entry.file);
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
    const visual = document<ThemeVisualV1>(entry.file, "visual");
    const nodeIds = new Set<string>();
    let videos = 0,
      lyricNodes = 0;
    for (const layer of visual.layers) {
      if (nodeIds.has(layer.id)) rejectTheme(entry.file, "duplicate layer id");
      nodeIds.add(layer.id);
      if (
        layer.rect &&
        (layer.rect[2] <= 0 ||
          layer.rect[3] <= 0 ||
          layer.rect[0] + layer.rect[2] > 1.000000001 ||
          layer.rect[1] + layer.rect[3] > 1.000000001)
      )
        rejectTheme(entry.file, "rect exceeds canvas");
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
        checkStyle(layer.style, entry.file);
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
    for (const [key, target] of [
      ["skin", skins],
      ["visual", visuals],
      ["lyrics", lyrics],
    ] as const) {
      if (preset[key] && !target.has(preset[key]!))
        rejectTheme(
          `presets/${preset.id}`,
          `missing same-package ${key}`,
          "INVALID_REFERENCE",
        );
    }
    const visual = manifest.contributions.visuals?.find(
      (entry) => entry.id === preset.visual,
    );
    if (visual?.lyricMode === "integrated" && preset.lyrics)
      rejectTheme(
        `presets/${preset.id}`,
        "integrated visual already owns lyrics",
      );
    for (const [key, value] of Object.entries(preset.settings))
      if (!fields.has(key) || !validateSetting(fields.get(key)!, value))
        rejectTheme(`presets/${preset.id}/${key}`, "invalid setting");
  }
  if (files.get(safeThemePath(manifest.licenseFile))?.mime !== "text/plain")
    rejectTheme("licenseFile", "plain-text license missing");
  const migrations: ThemeMigrationV1[] = [],
    migrationSources = new Set<number>();
  for (const ref of manifest.migrations ?? []) {
    const migration = document<ThemeMigrationV1>(ref.file, "migration");
    if (
      migration.fromVersion !== ref.fromVersion ||
      migration.toVersion !== ref.toVersion ||
      ref.fromVersion >= ref.toVersion ||
      ref.toVersion > manifest.settings.version ||
      migrationSources.has(ref.fromVersion)
    )
      rejectTheme(ref.file, "invalid migration chain");
    migrationSources.add(ref.fromVersion);
    for (const operation of migration.operations)
      if (
        operation.op === "set-default" &&
        (!fields.has(operation.key) ||
          !validateSetting(fields.get(operation.key)!, operation.value))
      )
        rejectTheme(ref.file, "invalid migration default");
    migrations.push(freezeTree(migration));
  }
  if (estimatedRenderBytes > L.renderBytes)
    rejectTheme(
      "resources",
      "estimated render resource budget exceeded",
      "RESOURCE_LIMIT",
    );
  const pkg: ValidatedThemePackage = Object.freeze({
    digest: input.digest,
    manifest: freezeTree(manifest),
    files: readonlyMap(files),
    skins: readonlyMap(skins),
    visuals: readonlyMap(visuals),
    lyrics: readonlyMap(lyrics),
    migrations: Object.freeze(migrations),
    defaults: Object.freeze(defaults),
    estimatedRenderBytes,
  });
  validatedPackages.add(pkg);
  validateThemeSettings(pkg, defaults);
  for (const preset of manifest.contributions.presets ?? [])
    validateThemeSettings(pkg, preset.settings);
  return pkg;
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

function validateCoexistencePackage(
  input: InspectedThemePackage,
  platform?: "macos" | "windows",
): ValidatedThemePackage {
  validateInventory(input);
  const replacements = new Map<string, string>();
  const document = <T>(
    file: string,
    kind: "manifest2" | "skin2" | "effect2" | "lyrics2",
  ): T => {
    const meta = input.files.find((f) => f.path === file);
    if (
      !meta?.text ||
      meta.mime !== "application/json" ||
      bytes(meta.text) !== meta.size ||
      bytes(meta.text) > L.jsonBytes
    )
      rejectTheme(file, "missing or oversized JSON", "RESOURCE_LIMIT");
    let value: unknown;
    try {
      value = JSON.parse(meta.text);
    } catch {
      rejectTheme(file, "invalid JSON");
    }
    boundedValue(value, file);
    if (!validators[kind](value)) rejectTheme(file, `invalid ${kind} document`);
    return value as T;
  };
  const manifest = document<ThemeManifestV2>("manifest.json", "manifest2");
  const skins = new Map<string, PlayerControls>(),
    effects = new Map<string, PlayerEffect>(),
    lyrics = new Map<string, ThemeLyricsV2>();
  let effectBudget = 0;
  for (const entry of manifest.contributions.skins ?? []) {
    const skin = document<ThemeControlSkinV2>(entry.file, "skin2");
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
    replacements.set(
      entry.file,
      JSON.stringify({
        formatVersion: 1,
        tokens: { "surface.base": "#101018" },
      }),
    );
  }
  for (const entry of manifest.contributions.effects ?? []) {
    const effect = document<ThemeEffectV2>(entry.file, "effect2");
    const display = playerEffect(effect);
    effects.set(entry.id, display);
    if (display.particles.length) effectBudget = EFFECT_CANVAS_BYTES;
    replacements.set(
      entry.file,
      JSON.stringify({
        formatVersion: 1,
        layers: effect.layers.map((l) => ({
          id: l.id,
          type: "solid",
          color: l.color,
          ...(l.rect ? { rect: l.rect } : {}),
          ...(l.opacity === undefined ? {} : { opacity: l.opacity }),
        })),
      }),
    );
  }
  for (const entry of manifest.contributions.lyrics ?? []) {
    const lyric = document<ThemeLyricsV2>(entry.file, "lyrics2");
    lyrics.set(entry.id, freezeTree(lyric));
    replacements.set(
      entry.file,
      JSON.stringify({ ...lyric, formatVersion: 1 }),
    );
  }
  const c = manifest.contributions;
  replacements.set(
    "manifest.json",
    JSON.stringify({
      ...manifest,
      schemaVersion: 1,
      themeFormatVersion: 1,
      contributions: {
        ...(c.skins ? { skins: c.skins } : {}),
        ...(c.effects
          ? {
              visuals: c.effects.map((e) => ({
                ...e,
                lyricMode: "host",
                fallback: "core",
              })),
            }
          : {}),
        ...(c.lyrics ? { lyrics: c.lyrics } : {}),
        ...(c.presets
          ? {
              presets: c.presets.map(({ effect, ...p }) => ({
                ...p,
                ...(effect ? { visual: effect } : {}),
              })),
            }
          : {}),
      },
    }),
  );
  // Reuse path, reference, capability, setting and aggregate-limit validation;
  // the normalized V1 representation is private and never offered for activation.
  const normalized = {
    ...input,
    files: input.files.map((f) =>
      replacements.has(f.path)
        ? {
            ...f,
            text: replacements.get(f.path)!,
            size: bytes(replacements.get(f.path)!),
          }
        : f,
    ),
  };
  const base = validateThemePackageV1(normalized, platform);
  const pkg = Object.freeze({
    ...base,
    files: readonlyMap(
      new Map(input.files.map((f) => [f.path, Object.freeze({ ...f })])),
    ),
    estimatedRenderBytes: Math.max(base.estimatedRenderBytes, effectBudget),
    coexistence: Object.freeze({
      manifest: freezeTree(manifest),
      skins: readonlyMap(skins),
      effects: readonlyMap(effects),
      lyrics: readonlyMap(lyrics),
    }),
  });
  validatedPackages.add(pkg);
  return pkg;
}

export function migrateThemeSettings(
  pkg: ValidatedThemePackage,
  fromVersion: number,
  values: ThemeSettings,
): ThemeSettings {
  assertValidatedTheme(pkg);
  let version = fromVersion;
  const result = { ...values };
  let steps = 0;
  while (version !== pkg.manifest.settings.version) {
    const migration = pkg.migrations.find(
      (item) => item.fromVersion === version,
    );
    if (!migration || ++steps > 16)
      rejectTheme("settings", "no compatible migration chain", "INCOMPATIBLE");
    for (const operation of migration.operations) {
      if (operation.op === "rename") {
        if (Object.hasOwn(result, operation.from)) {
          if (Object.hasOwn(result, operation.to))
            rejectTheme("migration", "rename would overwrite a value");
          result[operation.to] = result[operation.from];
          delete result[operation.from];
        }
      } else if (operation.op === "remove") delete result[operation.key];
      else if (!Object.hasOwn(result, operation.key))
        result[operation.key] = operation.value;
    }
    version = migration.toVersion;
  }
  return validateThemeSettings(pkg, result);
}
