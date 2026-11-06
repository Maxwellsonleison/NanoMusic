// Public Schema 3 declarations and worker DTOs for Host API 2.0.
import { readFileSync } from "node:fs";
const limits = JSON.parse(readFileSync(new URL("../../src/extensions/contracts/plugin-api2-limits.json", import.meta.url), "utf8"));
const ref = name => ({ $ref: `#/definitions/${name}` });
const object = (properties, required = Object.keys(properties)) => ({
  type: "object", properties, required, additionalProperties: false,
});
const array = (items, maxItems, minItems = 0) => ({ type: "array", items, minItems, maxItems });
const unique = (items, maxItems, minItems = 0) => ({ ...array(items, maxItems, minItems), uniqueItems: true });
const text = maxLength => ({ type: "string", minLength: 1, maxLength });
const plain = maxLength => ({
  ...text(maxLength), pattern: "^(?=[^\\u0000-\\u001f\\u007f-\\u009f]*\\S)[^\\u0000-\\u001f\\u007f-\\u009f]+$",
});
const either = (...types) => ({ anyOf: types });
const values = (...options) => ({ enum: options });
const uint = (minimum = 1) => ({ type: "integer", minimum, maximum: 4294967295 });
const boolean = { type: "boolean" };
const number = { type: "number", minimum: -1e9, maximum: 1e9 };
const nullValue = { type: "null" };
const id = { ...text(64), pattern: "^(?!constructor$|prototype$)[a-z][a-z0-9-]{0,63}$" };
const domainLabel = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const domainName = `(?:${domainLabel}\\.)+(?=[a-z0-9-]*[a-z])${domainLabel}`;
const domain = { ...text(253), pattern: `^${domainName}$` };
const file = { ...text(512), pattern: '^[^/\\\\:<>"|?*\\u0000-\\u001f][^\\\\:<>"|?*\\u0000-\\u001f]*$' };
const semver = {
  ...text(64),
  pattern: "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\\+[0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*)?$",
};
const locale = max => ({
  type: "object",
  minProperties: 1,
  maxProperties: 16,
  patternProperties: { "^[A-Za-z0-9-]{2,35}$": plain(max) },
  additionalProperties: false,
});
const format = values("m4a", "mp3", "flac", "ogg", "opus");
const schema = (title, body, definitions) => ({
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: `https://nanomusic.local/schemas/${title}.json`,
  title,
  ...body,
  definitions,
});
const setting = { id, label: locale(100) };
const contribution = { id, name: locale(100) };
const themeColor = { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" };
const themes = object({
  ...contribution,
  type: { const: "ui.theme" },
  palette: object({ accent: themeColor, base: themeColor, chrome: themeColor, panel: themeColor }),
  background: either(file, nullValue),
  font: { ...values("system", "serif"), default: "system" },
  textSize: { ...values("standard", "large"), default: "standard" },
  radius: { ...values("standard", "soft"), default: "standard" },
  spacing: { ...values("standard", "roomy"), default: "standard" },
}, ["id", "name", "type", "palette"]);
const manifest = schema("PluginManifestV3", object({
  schemaVersion: { const: 3 },
  id: { ...text(128), pattern: "^(?!org\\.nanomusic(?:\\.|$))[a-z][a-z0-9-]*(?:\\.[a-z][a-z0-9-]*)+$" },
  version: semver,
  name: locale(100),
  description: locale(1000),
  author: object({ name: plain(100) }),
  icon: file,
  license: plain(100),
  licenseFile: file,
  hostApi: object({ major: { const: 2 }, minMinor: values(0, 1) }),
  platforms: unique(values("macos", "windows"), 2, 1),
  permissions: object({
    required: unique(values("network.request", "settings.own"), 2),
    optional: { type: "array", maxItems: 0, items: false },
  }),
  settings: object({
    version: uint(),
    fields: array(ref("PluginSettingField"), 16),
    migrations: array(ref("PluginSettingsMigration"), 8),
  }, ["version", "fields"]),
  contributions: array(either(ref("InterfaceThemeContribution"), ref("LyricsSourceContribution"), ref("AudioSourceContribution")), 64, 1),
  entry: either(file, nullValue),
  networkDomains: unique(domain, 32),
  mediaDelivery: array(object({
    domain,
    refererOrigin: { ...text(262), pattern: `^https://${domainName}/$` },
  }), 8),
}, [
  "schemaVersion", "id", "version", "name", "description", "author", "icon", "license",
  "licenseFile", "hostApi", "platforms", "permissions", "settings", "contributions",
]), {
  PluginSettingField: either(
    object({ ...setting, type: { const: "boolean" }, default: boolean }),
    object({ ...setting, type: { const: "number" }, default: number, min: number, max: number }),
    object({ ...setting, type: { const: "enum" }, default: plain(64), options: unique(plain(64), 16, 1) }),
  ),
  PluginSettingsMigration: object({
    fromVersion: uint(),
    rename: array(object({ from: id, to: id }), 16),
    remove: unique(id, 16),
  }, ["fromVersion"]),
  InterfaceThemeContribution: themes,
  LyricsSourceContribution: object({
    ...contribution, type: { const: "source.lyrics" }, dataVersion: uint(),
  }),
  AudioSourceContribution: object({
    ...contribution, type: { const: "source.download" }, dataVersion: uint(),
    readableDataVersions: unique(uint(), 16), formats: unique(format, 5, 1),
  }, ["id", "name", "type", "dataVersion", "formats"]),
});

const sourceId = { sourceId: id };
const locator = { ...sourceId, sourceDataVersion: uint(), sourceData: ref("JsonValue") };
const audioLocator = { ...locator, sourceData: ref("AudioLocator") };
const forbiddenLocatorKeys = [
  "url", "token", "cookie", "password", "authorization",
  "accesstoken", "refreshtoken", "apikey", "secret", "credential", "credentials",
]
  .map(word => [...word].map(letter => `[${letter}${letter.toUpperCase()}]`).join("[-_.]*"))
  .join("|");
const sourceDataShape = name => either(nullValue, boolean, { type: "number" },
  { type: "string", pattern: "^(?!.*(?:[Hh][Tt][Tt][Pp][Ss]?|[Ff][Ii][Ll][Ee])://)[^\\u0000-\\u001f\\u007f-\\u009f]*$" },
  { type: "array", items: ref(name) },
  { type: "object", propertyNames: { pattern: `^(?![-_.]*(?:${forbiddenLocatorKeys})[-_.]*$)[A-Za-z0-9_.-]{1,64}$` },
    additionalProperties: ref(name) });
const transfer = { mediaId: plain(256), qualityId: ref("QualityId"), format: ref("AudioFormat") };
const sourceDtos = {
  ActivateInput: object({ protocol: { const: 1 }, settings: ref("SettingsSnapshot") }),
  ActivateResult: { const: true },
  DeactivateReason: { const: "complete" },
  LyricsSearchInput: object({ ...sourceId, title: { type: "string", maxLength: 512 }, artist: { type: "string", maxLength: 512 }, album: { type: "string", maxLength: 512 } }),
  LyricsSearchResult: array(ref("LyricCandidate"), 50),
  LyricsFetchInput: object(locator),
  LyricsFetchResult: object({ format: { const: "lrc" }, content: text(limits.lyricsBytes) }),
  DownloadResolveInput: object({ ...sourceId, input: text(2048), cursor: either(text(512), nullValue) }),
  DownloadResolveResult: object({ items: array(ref("AudioCandidate"), 50), nextCursor: either(text(512), nullValue) }, ["items"]),
  DownloadPrepareInput: object({ ...audioLocator, ...transfer, reason: nullValue }),
  DownloadRefreshInput: object({ ...audioLocator, ...transfer, reason: { const: "URL_EXPIRED" } }),
  DownloadStreamPlan: object({ ...transfer, streamKey: plain(256), url: { ...text(limits.networkUrlBytes), pattern: "^[Hh][Tt][Tt][Pp][Ss]://" } }),
};
const dtos = schema("PluginSourceDtos", object(Object.fromEntries(
  Object.keys(sourceDtos).map(name => [name, ref(name)]),
), []), {
  ...sourceDtos,
  SettingsSnapshot: {
    type: "object", maxProperties: 16, propertyNames: id,
    additionalProperties: either(boolean, number, plain(64)),
  },
  JsonValue: sourceDataShape("JsonValue"),
  AudioLocator: sourceDataShape("AudioLocator"),
  AudioFormat: format,
  QualityId: { ...text(64), pattern: "^[A-Za-z0-9_.-]+$" },
  AudioQuality: object({ id: ref("QualityId"), label: plain(120), format: ref("AudioFormat") }),
  AudioCandidate: object({
    mediaId: plain(256), title: plain(512), artist: { type: "string", maxLength: 512 },
    sourceData: ref("AudioLocator"), qualities: unique(ref("AudioQuality"), 8, 1),
  }, ["mediaId", "title", "sourceData", "qualities"]),
  LyricCandidate: object({
    title: plain(512), artist: { type: "string", maxLength: 512 }, album: { type: "string", maxLength: 512 },
    durationMs: either(uint(0), nullValue), sourceData: ref("JsonValue"),
  }, ["title", "sourceData"]),
});

export const pluginSchemas = { plugin3: manifest, pluginApi2: dtos };
