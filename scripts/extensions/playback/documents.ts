// Both inspectors share inventory, settings and migration rules. Each supplies its own schemas.
import { migration as migrationSchema } from "./contracts/validators.generated.ts";
import {
  THEME_LIMITS as L, THEME_CAPABILITIES, type InspectedThemePackage, type PackageMetadata,
  type ThemeCapability, type SettingField, type SettingValue, type ThemeSettings,
} from "./theme.ts";
import type { ThemeMigrationV1 } from "./contracts/theme.generated.ts";
import type { ThemeManifestV2, ThemeLyricsV2 } from "../format2/contracts/theme.generated.ts";
import { rejectTheme } from "./errors.ts";

type Validator = ((value: unknown) => boolean) & {
  errors?: { instancePath?: string; message?: string }[] | null;
};
type ManifestFields = Pick<ThemeManifestV2, "id" | "settings" | "platforms" | "capabilities" | "licenseFile" | "migrations"> & {
  contributions: {
    presets?: { id: string; settings: ThemeSettings }[];
    [kind: string]: { id: string }[] | undefined;
  };
};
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
  validator: Validator,
  field: string,
  format: number,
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
  if (field === "manifest.json") {
    if (
      (versioned.schemaVersion !== undefined &&
        versioned.schemaVersion !== format) ||
      (versioned.themeFormatVersion !== undefined &&
        versioned.themeFormatVersion !== format) ||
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
            !(THEME_CAPABILITIES as readonly string[]).includes(item),
        )
      )
        rejectTheme(field, "unknown capability", "CAPABILITY_UNAVAILABLE");
  } else if (
    versioned.formatVersion !== undefined &&
    versioned.formatVersion !== format
  )
    rejectTheme(field, "unsupported contribution format", "INCOMPATIBLE");
  if (!validator(value)) {
    const error = validator.errors?.[0];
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
export function freezeTree<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeTree);
    Object.freeze(value);
  }
  return value;
}
export function readonlyMap<K, V>(source: Map<K, V>): ReadonlyMap<K, V> {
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
export function resolveThemeValue<T extends string | number>(
  value: T | { setting: string },
  settings: ThemeSettings,
): T {
  return (typeof value === "object" ? settings[value.setting] : value) as T;
}
export function colorChannels(color: string): number[] {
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
// Both formats share a single inventory, manifest and settings validation pass.
export function inspectDocuments<M extends ManifestFields>(
  input: InspectedThemePackage, platform: "macos" | "windows" | undefined,
  format: number, manifestValidator: Validator,
) {
  const files = validateInventory(input);
  const document = <T>(path: string, validator: Validator, version = format): T => {
    safeThemePath(path);
    const file = files.get(path);
    if (
      !file ||
      file.mime !== "application/json" ||
      file.text === undefined ||
      bytes(file.text) !== file.size
    )
      rejectTheme(path, "missing JSON document", "INVALID_REFERENCE");
    return parseDocument<T>(file.text, validator, path, version);
  };
  const manifest = document<M>("manifest.json", manifestValidator);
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
  const need = (capability: ThemeCapability, field: string) => {
    if (!capabilities.has(capability))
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
  const checkStyle = (style: ThemeLyricsV2["style"], path: string) => {
    binding(style.color, "color", path);
    binding(style.contextColor, "color", path);
    binding(style.fontSize, "number", path, 16, 80);
    binding(style.lineHeight, "number", path, 1, 2);
  };
  let count = 0;

  for (const [kind, contributions] of Object.entries(manifest.contributions)) {
    const ids = new Set<string>();
    for (const entry of contributions ?? []) {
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
  for (const preset of manifest.contributions.presets ?? []) {
    for (const [key, value] of Object.entries(preset.settings))
      if (!fields.has(key) || !validateSetting(fields.get(key)!, value))
        rejectTheme(`presets/${preset.id}/${key}`, "invalid setting");
  }
  if (files.get(safeThemePath(manifest.licenseFile))?.mime !== "text/plain")
    rejectTheme("licenseFile", "plain-text license missing");
  const migrations: ThemeMigrationV1[] = [],
    migrationSources = new Set<number>();
  for (const ref of manifest.migrations ?? []) {
    const migration = document<ThemeMigrationV1>(ref.file, migrationSchema, 1);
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
  const metadata = {
    digest: input.digest,
    files: readonlyMap(files),
    migrations: Object.freeze(migrations),
    defaults: Object.freeze(defaults),
  };
  return { manifest, metadata, document, need, binding, checkStyle };
}

export const checkLayers = (layers: readonly { id: string; rect?: number[] }[], path: string) => {
  const ids = new Set<string>();
  for (const { id, rect } of layers) {
    if (ids.has(id)) rejectTheme(path, "duplicate layer id");
    ids.add(id);
    if (rect && (rect[2] <= 0 || rect[3] <= 0 ||
        rect[0] + rect[2] > 1.000000001 || rect[1] + rect[3] > 1.000000001))
      rejectTheme(path, "rect exceeds canvas");
  }
};
export const checkReference = (preset: string, kind: string, id: string | undefined,
  items: ReadonlyMap<string, unknown>) => {
  if (id && !items.has(id))
    rejectTheme(`presets/${preset}`, `missing same-package ${kind}`, "INVALID_REFERENCE");
};

// A package is only eligible for migration in the inspector that validated it.
export function packageValidation<T extends PackageMetadata & { manifest: ManifestFields }>(
  validateStyle?: (pkg: T, values: ThemeSettings) => void,
) {
  const validatedPackages = new WeakSet<T>();
  function assertValidatedTheme(pkg: T): void {
    if (!validatedPackages.has(pkg))
      rejectTheme("package", "package was not validated by this host");
  }

  function validateThemeSettings(
    pkg: T,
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
    validateStyle?.(pkg, values);
    return values;
  }

  function migrateThemeSettings(
    pkg: T,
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

  function finish(pkg: T): T {
    if (pkg.estimatedRenderBytes > L.renderBytes)
      rejectTheme(
        "resources",
        "estimated render resource budget exceeded",
        "RESOURCE_LIMIT",
      );
    validatedPackages.add(pkg);
    validateThemeSettings(pkg, pkg.defaults);
    for (const preset of pkg.manifest.contributions.presets ?? [])
      validateThemeSettings(pkg, preset.settings);
    return pkg;
  }

  return { finish, validateThemeSettings, migrateThemeSettings };
}
