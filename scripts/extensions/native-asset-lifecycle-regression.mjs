// CLI-only fixture diagnostics. Desktop playback has no byte-reading bridge.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { binary } from "./acceptance-support.mjs";

const arg = name => process.argv[process.argv.indexOf(name) + 1];
const output = arg("--output"), fixture = process.argv.includes("--fixture") ? arg("--fixture") : path.resolve("examples/plugins/harbor");
if (![output, fixture].every(p => path.isAbsolute(p ?? ""))) throw Error("Absolute --output and --fixture required");
await mkdir(output);
const report = JSON.parse(execFileSync(binary, ["inspect", fixture]));
const assets = report.files.filter(f => f.mime.startsWith("image/"));
assert.ok(assets.length > 0);
assert.deepEqual(Object.keys(report).sort(), ["digest", "files", "plugin"]);
for (const asset of assets) {
  const bytes = await readFile(path.join(fixture, asset.path));
  assert.equal(asset.size, bytes.length);
  assert.match(asset.hash, /^[a-f0-9]{64}$/);
  assert.ok(asset.width > 0 && asset.height > 0);
  assert.deepEqual(Object.keys(asset).sort(), ["hash", "height", "mime", "path", "size", "width"]);
}
const legacy = spawnSync(binary, ["runtime", fixture], { encoding: "utf8", timeout: 5000 });
assert.equal(legacy.status, 1);
assert.equal(JSON.parse(legacy.stderr).field, "args");
assert.equal(legacy.stdout, "");
const results = { digest: report.digest, assets, status: "passed", scope: "inspection only, runtime rejected" };
await writeFile(path.join(output, "result.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ status: results.status, assets: results.assets.length, scope: results.scope }));
