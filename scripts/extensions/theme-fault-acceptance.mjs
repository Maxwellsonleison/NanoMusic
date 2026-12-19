// Exercise the same closed Schema 3 decoder and repository used by the app.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RepositoryClient, install, packHarborFixture } from "./acceptance-support.mjs";

const output = process.argv[process.argv.indexOf("--output") + 1];
if (!process.argv.includes("--output") || !path.isAbsolute(output)) throw Error("--output absolute directory required");
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(os.tmpdir(), "nano-plugin-faults-"));
const client = new RepositoryClient(path.join(root, "state.sqlite"));
const results = [];
try {
  const source = path.resolve("examples/plugins/harbor");
  const digest = await install(client, packHarborFixture(source, path.join(root, "harbor.nmplugin")));
  const id = client.state.packages[0].id;
  await client.command("toggle", { id, enabled: true });
  const desired = { schemaVersion: 2, skin: { packageId: id, id: "harbor", kind: "skin" },
    lyrics: null, effect: null, enabled: { skin: true, lyrics: true, effect: true }, preset: null };
  const before = await client.command("select", { desired });
  const changed = path.join(root, "candidate");
  await cp(source, changed, { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(source, "manifest.json"), "utf8"));
  for (const [name, change, code = "INVALID_PACKAGE"] of [
    ["format-1", m => m.schemaVersion = 1, "INCOMPATIBLE"],
    ["format-2", m => m.schemaVersion = 2, "INCOMPATIBLE"],
    ["future", m => m.schemaVersion = 4, "INCOMPATIBLE"],
    ["reserved", m => m.id = "org.nanomusic.test"],
    ["foreign-field", m => m.themeFormatVersion = 2],
    ["retired-preset", m => m.contributions.push({ type: "preset", id: "test" })],
    ["duplicate", m => m.contributions.push(m.contributions[0])],
    ["unknown-setting", m => m.settings.fields.push({ id: "setting" })],
    ["skin-script", m => m.entry = "main.js"],
    ["network", m => m.networkDomains = ["example.com"]],
    ["extra-permission", m => m.permissions.required.push("lyrics.current")],
    ["optional-permission", m => m.permissions.optional.push("media.current")],
    ["missing-image", m => m.contributions[0].background = "absent.png"],
    ["bad-accent", m => m.contributions[0].palette.accent = "url(x)"],
    ["same-version", m => m.name.en = "Changed", "VERSION_CONFLICT"],
  ]) {
    const next = structuredClone(manifest);
    change(next);
    await writeFile(path.join(changed, "manifest.json"), JSON.stringify(next));
    const file = packHarborFixture(changed, path.join(root, name + ".nmplugin"));
    await assert.rejects(client.request({ op: "inspect", path: file }), { code }, name);
    results.push(name);
  }
  const target = { id, digest, revision: before.state.revision };
  for (const request of [
    { op: "configure", ...target, grants: [], settings: {} },
    { op: "activate", ...target, settings: {} },
    { op: "preset", ...target, preset: "default" },
    { op: "openPlayback", ...target, slot: "effect" },
    { op: "playbackResult", instance: "old", outcome: "failed" },
    { op: "asset", instance: "old", path: "icon.png" },
    { op: "read", instance: "old", handle: "h", offset: 0, length: 1 },
    { op: "releaseAsset", instance: "old", handle: "h" },
  ]) {
    await assert.rejects(client.request(request), { code: "INVALID_PACKAGE", field: "request" });
    results.push(request.op);
  }
  for (const key of ["effect", "lyrics"]) {
    const ref = { packageId: id, id: "retired", kind: key };
    await assert.rejects(client.command("select", { desired: { ...desired, [key]: ref } }), { code: "INCOMPATIBLE" });
    results.push(key);
  }
  await assert.rejects(client.command("select", { desired: { ...desired, preset: id + "/default" } }), { code: "INVALID_REFERENCE" });
  await assert.rejects(client.command("toggle", { id, revision: 0, enabled: false }), { code: "REVISION_CONFLICT" });
  results.push("forged-preset", "stale-toggle");
  const after = await client.request({ op: "snapshot" });
  assert.deepEqual(after.state, before.state);
  assert.equal(after.runtime.staging, 0);
  assert.deepEqual(after.reports[digest], before.reports[digest]);
  await writeFile(path.join(output, "faults.json"), JSON.stringify(results, null, 2));
  console.log("PASS", results.length, "package, authorization and retired-command rejections");
} finally {
  await client.close();
  await rm(root, { recursive: true, force: true });
}
