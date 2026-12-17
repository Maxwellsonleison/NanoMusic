// Canonical schema source. Checked-in JSON schemas and TypeScript are generated together.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import Ajv from "ajv";
import standaloneCode from "ajv/dist/standalone/index.js";
import { compile } from "json-schema-to-typescript";
import { pluginSchemas } from "./plugin-contracts.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url));
const out = path.join(root, "src/extensions/contracts");
const limits = JSON.parse(
  await readFile(path.join(out, "limits.json"), "utf8"),
);
const check = process.argv.includes("--check");
const str = (maxLength = 256) => ({ type: "string", minLength: 1, maxLength });
const obj = (properties, required = Object.keys(properties)) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const arr = (items, maxItems, minItems = 0) => ({
  type: "array",
  items,
  minItems,
  maxItems,
});
const ref = (name) => ({ $ref: `#/definitions/${name}` });
const id = {
  ...str(64),
  pattern: "^(?!constructor$|prototype$)[a-z][a-z0-9-]{0,63}$",
};
const color = { ...str(9), pattern: "^#[0-9A-Fa-f]{6}([0-9A-Fa-f]{2})?$" };
const filePath = { ...str(512), pattern: "^[^\\\\:\\u0000-\\u001f]+$" };
const locale = {
  type: "object",
  minProperties: 1,
  maxProperties: 16,
  patternProperties: { "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$": str(512) },
  additionalProperties: false,
};
const settingRef = obj({ setting: id });
const scalar = (type, lo, hi) => ({
  anyOf: [{ type, minimum: lo, maximum: hi }, ref("SettingRef")],
});
const colorValue = { anyOf: [ref("Color"), ref("SettingRef")] };
const family = { enum: ["system", "sans", "serif", "mono"] };
const capabilities = [
  "assets.read-own",
  "settings.own",
  "media.current",
  "lyrics.current",
  "audio.analysis",
  "artwork.current",
];
const style = obj(
  {
    color: colorValue,
    contextColor: colorValue,
    fontSize: scalar("number", 16, 80),
    fontFamily: family,
    fontWeight: { enum: [400, 500, 600, 700] },
    lineHeight: scalar("number", 1, 2),
    contextLines: { type: "integer", minimum: 0, maximum: 2 },
    transition: { enum: ["none", "fade", "slide"] },
    backgroundOpacity: scalar("number", 0, 0.85),
  },
  [],
);
const commonField = { id, label: ref("Locale") };
const field = {
  oneOf: [
    obj({
      ...commonField,
      type: { const: "boolean" },
      default: { type: "boolean" },
    }),
    obj({
      ...commonField,
      type: { const: "number" },
      default: { type: "number" },
      min: { type: "number" },
      max: { type: "number" },
      step: { type: "number", exclusiveMinimum: 0 },
    }),
    obj({
      ...commonField,
      type: { const: "enum" },
      default: str(128),
      options: { ...arr(str(128), limits.enumOptions, 1), uniqueItems: true },
    }),
    obj({ ...commonField, type: { const: "color" }, default: ref("Color") }),
  ],
};
const contribution = (extras) =>
  obj({ id, name: ref("Locale"), file: ref("FilePath"), ...extras });
const definitions = {
  Locale: locale,
  LocalId: id,
  Color: color,
  FilePath: filePath,
  SettingRef: settingRef,
  LyricStyle: style,
  SettingField: field,
};
const base = (title, body) => ({
  $schema: "http://json-schema.org/draft-07/schema#",
  $id: `https://nanomusic.local/schemas/${title}.json`,
  title,
  ...body,
  definitions,
});
const manifest = base(
  "ThemeManifestV1",
  obj(
    {
      schemaVersion: { const: 1 },
      themeFormatVersion: { const: 1 },
      id: { ...str(128), pattern: "^[a-z][a-z0-9-]*(\\.[a-z][a-z0-9-]*)+$" },
      version: {
        ...str(64),
        pattern: "^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$",
      },
      name: ref("Locale"),
      description: ref("Locale"),
      author: obj({ name: str(128) }),
      license: str(128),
      licenseFile: ref("FilePath"),
      platforms: {
        ...arr({ enum: ["macos", "windows"] }, 2, 1),
        uniqueItems: true,
      },
      hostApi: obj({
        major: { const: 1 },
        minMinor: { type: "integer", minimum: 0, maximum: 0 },
      }),
      capabilities: obj({
        required: { ...arr({ enum: capabilities }, 6), uniqueItems: true },
        optional: { ...arr({ enum: capabilities }, 6), uniqueItems: true },
      }),
      settings: obj({
        version: { type: "integer", minimum: 1, maximum: 1000000 },
        fields: arr(ref("SettingField"), limits.settingFields),
      }),
      contributions: obj(
        {
          skins: arr(contribution({}), 64),
          visuals: arr(
            contribution({
              poster: ref("FilePath"),
              lyricMode: { enum: ["host", "integrated"] },
              fallback: { enum: ["poster", "core"] },
            }),
            64,
          ),
          lyrics: arr(contribution({}), 64),
          presets: arr(
            obj(
              {
                id,
                name: ref("Locale"),
                skin: id,
                visual: id,
                lyrics: id,
                settings: {
                  type: "object",
                  maxProperties: limits.settingFields,
                  additionalProperties: {
                    type: ["boolean", "number", "string"],
                  },
                },
              },
              ["id", "name", "settings"],
            ),
            64,
          ),
        },
        [],
      ),
      migrations: arr(
        obj({
          fromVersion: { type: "integer", minimum: 1 },
          toVersion: { type: "integer", minimum: 2 },
          file: ref("FilePath"),
        }),
        16,
      ),
    },
    [
      "schemaVersion",
      "themeFormatVersion",
      "id",
      "version",
      "name",
      "description",
      "author",
      "license",
      "licenseFile",
      "platforms",
      "hostApi",
      "capabilities",
      "settings",
      "contributions",
    ],
  ),
);
// Poster is optional only when fallback is core; semantic validation enforces this relation.
manifest.properties.contributions.properties.visuals.items.required = [
  "id",
  "name",
  "file",
  "lyricMode",
  "fallback",
];
const tokens = {
  "surface.base": colorValue,
  "surface.raised": colorValue,
  "text.primary": colorValue,
  "text.secondary": colorValue,
  "accent.primary": colorValue,
  "border.subtle": colorValue,
  "radius.scale": scalar("number", 0, 24),
  "spacing.scale": { enum: ["compact", "normal", "relaxed"] },
  "font.family": family,
  "font.scale": scalar("number", 0.9, 1.2),
};
const skin = base(
  "ThemeSkinV1",
  obj({
    formatVersion: { const: 1 },
    tokens: { ...obj(tokens, []), minProperties: 1 },
  }),
);
const lyrics = base(
  "ThemeLyricsV1",
  obj({
    formatVersion: { const: 1 },
    template: { enum: ["centered-v1", "bottom-v1"] },
    style: ref("LyricStyle"),
  }),
);
const layerCommon = {
  id,
  rect: {
    type: "array",
    items: { type: "number", minimum: 0, maximum: 1 },
    minItems: 4,
    maxItems: 4,
  },
  opacity: scalar("number", 0, 1),
};
const layer = (type, extra = {}, required = []) =>
  obj({ ...layerCommon, type: { const: type }, ...extra }, [
    "id",
    "type",
    ...required,
  ]);
const layers = {
  oneOf: [
    layer("solid", { color: colorValue }, ["color"]),
    layer(
      "image",
      { asset: ref("FilePath"), fit: { enum: ["cover", "contain"] } },
      ["asset"],
    ),
    layer(
      "video",
      { asset: ref("FilePath"), fit: { enum: ["cover", "contain"] } },
      ["asset"],
    ),
    layer(
      "waveform",
      { color: colorValue, lineWidth: scalar("number", 1, 8) },
      ["color"],
    ),
    layer(
      "spectrum-bars",
      { color: colorValue, bars: { type: "integer", minimum: 8, maximum: 64 } },
      ["color"],
    ),
    layer(
      "lyrics-template",
      {
        template: { enum: ["centered-v1", "bottom-v1"] },
        style: ref("LyricStyle"),
      },
      ["template", "style"],
    ),
  ],
};
const visual = base(
  "ThemeVisualV1",
  obj({ formatVersion: { const: 1 }, layers: arr(layers, limits.layers, 1) }),
);
const migration = base(
  "ThemeMigrationV1",
  obj({
    formatVersion: { const: 1 },
    fromVersion: { type: "integer", minimum: 1 },
    toVersion: { type: "integer", minimum: 2 },
    operations: arr(
      {
        oneOf: [
          obj({ op: { const: "rename" }, from: id, to: id }),
          obj({ op: { const: "remove" }, key: id }),
          obj({
            op: { const: "set-default" },
            key: id,
            value: { type: ["boolean", "number", "string"] },
          }),
        ],
      },
      32,
    ),
  }),
);
// Format 1 stays byte-compatible for offline inspection/migration only.
const manifest2 = structuredClone(manifest);
manifest2.$id = "https://nanomusic.local/schemas/ThemeManifestV2.json";
manifest2.title = "ThemeManifestV2";
manifest2.properties.schemaVersion.const = 2;
manifest2.properties.themeFormatVersion.const = 2;
const contributions2 = manifest2.properties.contributions.properties;
delete contributions2.visuals;
contributions2.effects = arr(contribution({}), limits.contributions);
const preset2 = contributions2.presets.items.properties;
delete preset2.visual;
preset2.effect = id;
const opaqueColor = { ...str(7), pattern: "^#[0-9A-Fa-f]{6}$" };
const controlStyle = obj(
  {
    foreground: opaqueColor,
    background: opaqueColor,
    border: opaqueColor,
    focus: opaqueColor,
    accent: opaqueColor,
    track: opaqueColor,
    motion: { enum: ["none", "fade", "glow"] },
  },
  [],
);
const skin2 = base(
  "ThemeControlSkinV2",
  obj({
    formatVersion: { const: 2 },
    controls: {
      ...obj(
        Object.fromEntries(
          ["play", "pause", "previous", "next", "progress", "volume"].map(
            (role) => [role, controlStyle],
          ),
        ),
        [],
      ),
      minProperties: 1,
    },
  }),
);
const effectCommon = {
  id,
  rect: layerCommon.rect,
  opacity: { type: "number", minimum: 0, maximum: 1 },
  color: opaqueColor,
};
const effect2 = base(
  "ThemeEffectV2",
  obj({
    formatVersion: { const: 2 },
    layers: arr(
      {
        oneOf: [
          obj({ ...effectCommon, type: { const: "glow" } }, [
            "id",
            "type",
            "color",
          ]),
          obj(
            {
              ...effectCommon,
              type: { const: "particles" },
              count: { type: "integer", minimum: 1, maximum: 64 },
              speed: { type: "number", minimum: 0, maximum: 2 },
            },
            ["id", "type", "color", "count"],
          ),
        ],
      },
      limits.layers,
      1,
    ),
  }),
);
const lyrics2 = structuredClone(lyrics);
lyrics2.$id = "https://nanomusic.local/schemas/ThemeLyricsV2.json";
lyrics2.title = "ThemeLyricsV2";
lyrics2.properties.formatVersion.const = 2;
delete lyrics2.definitions.LyricStyle.properties.backgroundOpacity;
// Keep the retired schemas and their AJV module outside the application graph.
const offline = path.join(root, "scripts/extensions/format1/contracts");
const legacySchemas = { manifest, skin, visual, lyrics };
const schemas = {
  migration,
  manifest2,
  skin2,
  effect2,
  lyrics2,
};
// Avoid carrying unrelated format-1 definitions in the playback contracts.
// Follow transitive local references so nested settings and lyric bindings stay intact.
for (const schema of Object.values(schemas)) {
  const { definitions, ...document } = schema;
  const used = new Set();
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.$ref?.startsWith("#/definitions/")) {
      const name = node.$ref.slice("#/definitions/".length);
      if (used.has(name)) return;
      used.add(name);
      visit(definitions[name]);
    }
    for (const value of Object.values(node)) visit(value);
  }
  visit(document);
  schema.definitions = Object.fromEntries(Object.entries(definitions).filter(([name]) => used.has(name)));
}

for (const [destination, group] of [[out, schemas], [offline, legacySchemas]]) {
  await generate(destination, group);
}

async function generate(out, schemas) {
  await mkdir(path.join(out, "schemas"), { recursive: true });
  let generated =
    "// Generated by scripts/extensions/generate-contracts.mjs. Do not edit.\n";
  for (const [name, schema] of Object.entries(out === offline ? schemas : { ...schemas, ...pluginSchemas })) {
    const text = JSON.stringify(schema, null, 2) + "\n";
    const filename = path.join(out, "schemas", `${name}.schema.json`);
    if (check) {
      if ((await readFile(filename, "utf8")) !== text)
        throw Error(`Schema drift: ${name}`);
    } else await writeFile(filename, text);
    // Definitions are namespaced per generated module to avoid duplicated symbol names.
    const ts = await compile(schema, schema.title, {
      bannerComment: "",
      additionalProperties: false,
      unreachableDefinitions: false,
      ignoreMinAndMaxItems: true,
      style: { singleQuote: false },
    });
    const target = path.join(out, `${name}.generated.ts`);
    if (check) {
      if ((await readFile(target, "utf8")) !== ts)
        throw Error(`Type drift: ${name}`);
    } else await writeFile(target, ts);
    if (name in schemas)
      generated += `export type { ${schema.title} } from './${name}.generated.ts';\n`;
  }
  if (check) {
    if (
      (await readFile(path.join(out, "theme.generated.ts"), "utf8")) !== generated
    )
      throw Error("Type index drift");
  } else await writeFile(path.join(out, "theme.generated.ts"), generated);
  const ajv = new Ajv({
    strict: true,
    allowUnionTypes: true,
    code: { source: true, esm: true },
  });
  const refs = {};
  for (const [name, schema] of Object.entries(schemas)) {
    ajv.addSchema(schema, name);
    refs[name] = name;
  }
  let validatorCode = standaloneCode(ajv, refs);
  validatorCode =
    '// @ts-nocheck\n// Generated offline; no eval or Function constructor in the theme host.\nimport ucs2runtime from "ajv/dist/runtime/ucs2length.js";\nimport equalRuntime from "ajv/dist/runtime/equal.js";\nconst ucs2length = typeof ucs2runtime === "function" ? ucs2runtime : ucs2runtime.default;\nconst equal = typeof equalRuntime === "function" ? equalRuntime : equalRuntime.default;\n' +
    validatorCode
      .replaceAll('require("ajv/dist/runtime/ucs2length").default', "ucs2length")
      .replaceAll('require("ajv/dist/runtime/equal").default', "equal");
  const validatorFile = path.join(out, "validators.generated.ts");
  if (check) {
    if ((await readFile(validatorFile, "utf8")) !== validatorCode)
      throw Error("Validator drift");
  } else await writeFile(validatorFile, validatorCode);
}

console.log(
  check
    ? "Extension schemas and generated types are current."
    : "Generated versioned schemas and their TypeScript contracts.",
);
