// No WebView or image decoder. Real Rust package/handle bridge plus the product
// URL cache in Node; never a substitute for native decoded-cache acceptance.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inspectTheme } from "./native-client.mjs";
import { RepositoryClient, install, approve, binary } from "./acceptance-support.mjs";
import { ThemeSession } from "../../src/extensions/runtime/themeSession.ts";
import { readNativeThemeAsset } from "../../src/extensions/runtime/readNativeAsset.ts";
const argument = name => process.argv[process.argv.indexOf(name) + 1];
const fixtures = argument("--fixtures"), output = argument("--output");
if (![fixtures, output].every(p => p && path.isAbsolute(p))) throw Error("--fixtures ABSOLUTE --output NEW_ABSOLUTE required");
await mkdir(output);
const result = { scope: "Node URL cache and real Rust owned-asset handles; encoded byte integrity/reuse/release, no browser image decode, cache residency, timing or GPU claim", status: "running", inspections: [], rounds: [], releaseAcceptance: "pending", windows: "pending", thresholdsChanged: false };
const inventory = JSON.parse(await readFile(path.join(fixtures, "boundary-inventory.json"), "utf8"));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
result.provenance = { sourceCommit: (await promisify(execFile)("git", ["rev-parse", "HEAD"])).stdout.trim(), nodeVersion: process.version,
  nativeToolSha256: sha(await readFile(binary)), fixtureInventorySha256: sha(await readFile(path.join(fixtures, "boundary-inventory.json"))) };
assert.equal(inventory.assets.length, 128);
assert.equal(new Set(inventory.assets.map(a => a.sha256)).size, 128);
let client;
const sessions = new Set();
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
try {
  let primary;
  for (const name of ["packages/2.0.0", "packages/2.1.0", "inspection-settings32"]) {
    const { pkg, report } = await inspectTheme(path.join(fixtures, name));
    assert(pkg.coexistence);
    const contributions = Object.values(pkg.manifest.contributions).reduce((n, items) => n + items.length, 0);
    assert.equal(contributions, 64);
    const effect = pkg.coexistence.effects.get("glow");
    assert.equal(effect.layers.length, 32);
    assert.equal(effect.layers.reduce((n, l) => n + (l.type === "particles" ? l.count : 0), 0), 2048);
    const fields = pkg.manifest.settings.fields.length;
    if (name === "inspection-settings32") assert.equal(fields, 32);
    result.inspections.push({ name, digest: pkg.digest, contributions, effectLayers: 32, particles: 2048, settingsFields: fields, files: report.files.length });
    if (name === "packages/2.0.0") primary = pkg;
  }
  client = new RepositoryClient(path.join(output, "owned-repository"));
  const digest = await install(client, path.join(fixtures, "packages/2.0.0"));
  assert.equal(digest, primary.digest);
  await approve(client, primary.manifest.id, digest);
  for (let round = 1; round <= 4; round++) {
    const opened = await client.command("begin", { id: primary.manifest.id, digest, trial: false });
    let reads = 0, openedHandles = 0, releasedHandles = 0, lastHandle;
    const transport = async request => {
      // Exercise legal sequential reads, below the existing native request-rate
      // ceiling. PNG decode is deliberately absent here and cannot pace Node.
      await delay(12);
      const value = await client.request(request);
      if (request.op === "asset") { openedHandles++; lastHandle = value.handle; }
      if (request.op === "read") reads++;
      if (request.op === "releaseAsset") releasedHandles++;
      return value;
    };
    const session = new ThemeSession(primary, [...primary.manifest.capabilities.required, ...primary.manifest.capabilities.optional], {
      readAsset: (asset, signal) => readNativeThemeAsset(transport, opened.instance, asset, signal),
      writeSettings: async () => { throw Error("Not part of this read/release test"); },
      revoke: () => client.request({ op: "close", instance: opened.instance }),
    });
    sessions.add(session);
    const urls = new Map();
    for (const asset of inventory.assets) {
      const assetPath = "assets/" + asset.file, url = await session.asset(assetPath);
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      assert.equal(bytes.byteLength, asset.bytes);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), asset.sha256);
      urls.set(assetPath, url);
    }
    assert.equal(openedHandles, 128); assert.equal(releasedHandles, 128);
    assert.equal(session.statistics.pending, 0); assert.equal(session.statistics.objectUrls, 128);
    const readsBeforeRepeat = reads;
    for (const [asset, url] of [...urls].slice(0, 32)) assert.equal(await session.asset(asset), url);
    assert.equal(reads, readsBeforeRepeat);
    await assert.rejects(client.request({ op: "read", instance: opened.instance, handle: lastHandle, offset: 0, length: 1 }), { code: "PERMISSION_DENIED" });
    const encodedBytes = session.statistics.assetBytes;
    assert.equal(encodedBytes, inventory.assets.reduce((n, a) => n + a.bytes, 0));
    session.releaseAssets();
    assert.equal(session.statistics.assetBytes, 0); assert.equal(session.statistics.objectUrls, 0);
    const firstPath = urls.keys().next().value, oldUrl = urls.get(firstPath);
    await assert.rejects(fetch(oldUrl));
    const newUrl = await session.asset(firstPath);
    assert.notEqual(newUrl, oldUrl); assert.equal(openedHandles, 129); assert.equal(releasedHandles, 129);
    await session.dispose(); sessions.delete(session);
    await assert.rejects(fetch(newUrl));
    const snapshot = await client.request({ op: "snapshot" });
    assert.equal(snapshot.runtime.instances, 0); assert.equal(snapshot.runtime.staging, 0);
    assert.deepEqual(session.statistics, { pending: 0, assetBytes: 0, objectUrls: 0, disposed: true, suspended: false });
    result.rounds.push({ round, uniqueAssets: 128, byteHashesVerified: 128, repeatedPaths: 32, repeatedNativeReads: 0, encodedBytes, requestPacingMs: 12, openedHandles, releasedHandles, afterDispose: session.statistics, nativeInstances: snapshot.runtime.instances });
  }
  result.status = "passed within Node URL-cache/native-handle contract scope";
} catch (error) {
  result.status = "failed"; result.error = { message: String(error), stack: error?.stack }; process.exitCode = 1;
} finally {
  for (const session of sessions) await session.dispose().catch(() => undefined);
  if (client) { await client.close(); result.nativeProcessClosed = client.closed; }
  result.endedAt = new Date().toISOString();
  await writeFile(path.join(output, "result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ status: result.status, rounds: result.rounds.length, output }));
}
