// Canonical schema source. Checked-in JSON schemas and TypeScript are generated together.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { compile } from "json-schema-to-typescript";
import { pluginSchemas } from "./plugin-contracts.mjs";
const root = fileURLToPath(new URL("../../", import.meta.url));
const out = path.join(root, "src/extensions/contracts");
const check = process.argv.includes("--check");
await mkdir(path.join(out, "schemas"), { recursive: true });
for (const [name, schema] of Object.entries(pluginSchemas)) {
  const text = JSON.stringify(schema, null, 2) + "\n";
  const filename = path.join(out, "schemas", `${name}.schema.json`);
  if (check) {
    if ((await readFile(filename, "utf8")) !== text)
      throw Error(`Schema drift: ${name}`);
  } else await writeFile(filename, text);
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
}

console.log(
  check
    ? "Extension schemas and generated types are current."
    : "Generated versioned schemas and their TypeScript contracts.",
);
