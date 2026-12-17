// CLI-only fixture diagnostics. Desktop playback has no byte-reading bridge.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import path from "node:path";
import { readPreviewAsset } from "./readPreviewAsset.ts";
import { inspectTheme, NativeThemeClient } from "./native-client.mjs";

const arg = name => process.argv[process.argv.indexOf(name) + 1];
const output = arg("--output"), fixture = arg("--fixture");
if (![output, fixture].every(p => path.isAbsolute(p ?? ""))) throw Error("Absolute --output and --fixture required");
await mkdir(output);
const { report, pkg } = await inspectTheme(fixture);
const client = new NativeThemeClient(fixture);
const results = { digest: report.digest, assets: [], scope: "developer CLI only" };
try {
  const { session } = await client.request({
    op: "open", digest: report.digest,
    grants: [...pkg.manifest.capabilities.required, ...pkg.manifest.capabilities.optional],
  });
  const assets = report.files.filter(f => f.mime.startsWith("image/"));
  assert.equal(assets.length, 128);
  for (const file of assets) {
    const bytes = await readPreviewAsset(r => client.request(r), session, file.path, new AbortController().signal);
    assert.equal(bytes.length, file.size);
    assert.deepEqual(Buffer.from(bytes), await readFile(path.join(fixture, file.path)));
    results.assets.push({ path: file.path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  await client.request({ op: "revoke", session });
  await assert.rejects(client.request({ op: "asset", session, path: assets[0].path }));
  results.status = "passed";
} finally {
  client.close();
  await writeFile(path.join(output, "result.json"), JSON.stringify(results, null, 2));
}
console.log(JSON.stringify({ status: results.status, assets: results.assets.length, scope: results.scope }));
