import assert from "node:assert/strict";
import { mkdtemp, mkdir, cp, readFile, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { crc32 } from "node:zlib";
import { inspectTheme } from "./native-client.mjs";
import {
  RepositoryClient,
  install,
  approve,
} from "./acceptance-support.mjs";
const option = (name) => process.argv[process.argv.indexOf(name) + 1],
  output = option("--output");
if (!process.argv.includes("--output") || !path.isAbsolute(output))
  throw Error("--output absolute directory required");
await mkdir(output, { recursive: true });
const root = await mkdtemp(path.join(os.tmpdir(), "nanomusic-p4-faults-")),
  results = [];
async function modified(name, change, example = "video-spectrum") {
  const folder = path.join(root, name);
  await cp(
    path.resolve("tests/extensions/fixtures/frozen-v1", example),
    folder,
    { recursive: true },
  );
  await change(folder);
  return folder;
}
async function rejected(name, code, change, example) {
  const folder = await modified(name, change, example);
  let error;
  try {
    await inspectTheme(folder);
  } catch (e) {
    error = e;
  }
  assert.equal(
    error?.code,
    code,
    `${name}: expected ${code}, got ${error?.code}: ${error?.message}`,
  );
  results.push({ name, passed: true, code });
}
async function editManifest(folder, change) {
  const p = path.join(folder, "manifest.json"),
    m = JSON.parse(await readFile(p, "utf8"));
  change(m);
  await writeFile(p, JSON.stringify(m));
}
try {
  for (const name of ["skin-minimal", "video-spectrum", "integrated-lyrics"]) {
    const { pkg } = await inspectTheme(
      path.resolve("tests/extensions/fixtures/frozen-v1", name),
    );
    assert.equal(pkg.manifest.schemaVersion, 1);
    assert.equal(pkg.manifest.hostApi.major, 1);
    results.push({ name: `frozen-format-api-1/${name}`, passed: true });
  }
  await rejected("damaged-json", "INVALID_PACKAGE", (f) =>
    writeFile(path.join(f, "manifest.json"), "{"),
  );
  await rejected("unknown-required-capability", "CAPABILITY_UNAVAILABLE", (f) =>
    editManifest(f, (m) => m.capabilities.required.push("filesystem.all")),
  );
  for (const [name, edit] of [
    ["unknown-schema", (m) => (m.schemaVersion = 999)],
    ["unknown-format", (m) => (m.themeFormatVersion = 999)],
    ["unknown-api-major", (m) => (m.hostApi.major = 2)],
    ["unknown-api-minor", (m) => (m.hostApi.minMinor = 999)],
  ])
    await rejected(name, "INCOMPATIBLE", (f) => editManifest(f, edit));
  await rejected("unbounded-json", "RESOURCE_LIMIT", (f) =>
    writeFile(path.join(f, "visual.json"), " ".repeat(262145)),
  );
  await rejected(
    "image-beyond-frozen-side-limit",
    "RESOURCE_LIMIT",
    async (f) => {
      const p = path.join(f, "assets/poster.png"),
        data = await readFile(p);
      data.writeUInt32BE(4097, 16);
      data.writeUInt32BE(crc32(data.subarray(12, 29)), 29);
      await writeFile(p, data);
    },
  );
  await rejected("damaged-image-signature", "INVALID_PACKAGE", (f) =>
    writeFile(path.join(f, "assets/poster.png"), Buffer.from("not an image")),
  );
  await rejected("missing-own-asset", "INVALID_REFERENCE", (f) =>
    rm(path.join(f, "assets/loop.mp4")),
  );
  await rejected("cross-package-reference", "INVALID_PACKAGE", async (f) => {
    const p = path.join(f, "visual.json"),
      v = JSON.parse(await readFile(p, "utf8"));
    v.layers.find((l) => l.type === "video").asset = "../other/secret.mp4";
    await writeFile(p, JSON.stringify(v));
  });
  const client = new RepositoryClient(path.join(root, "authority.sqlite"));
  try {
    await assert.rejects(install(client, path.resolve("tests/extensions/fixtures/frozen-v1/video-spectrum")),
      error => error.code === "INCOMPATIBLE");
    results.push({ name: "frozen-format-1-remains-inspection-only", passed: true, code: "INCOMPATIBLE" });

    // Authority checks need activatable format-2 packages. Retain the frozen
    // format-1 bytes above for compatibility inspection and rejection tests.
    const one = path.join(root, "authority-format2"), two = path.join(root, "other-package");
    await cp(path.resolve("examples/themes/coexistence-minimal"), one, { recursive: true });
    await mkdir(path.join(one, "assets"));
    await cp(path.resolve("tests/extensions/fixtures/frozen-v1/video-spectrum/assets/poster.png"), path.join(one, "assets/poster.png"));
    await editManifest(one, (manifest) => manifest.capabilities.required.push("assets.read-own"));
    await cp(one, two, { recursive: true });
    await editManifest(two, (manifest) => { manifest.id = "dev.nanomusic.p4.other"; });
    const a = await install(client, one),
      b = await install(client, two);
    await approve(client, "dev.nanomusic.examples.coexistence-minimal", a);
    await approve(client, "dev.nanomusic.p4.other", b);
    const id = "dev.nanomusic.examples.coexistence-minimal";
    const other = "dev.nanomusic.p4.other";
    await client.command("select", { desired: {
      schemaVersion: 2, skin: null, preset: null,
      effect: { packageId: id, kind: "effect", id: "glow" },
      lyrics: { packageId: other, kind: "lyrics", id: "fade" },
      enabled: { skin: true, lyrics: true, effect: true },
    } });
    const x = await client.command("openPlayback", { id, digest: a, slot: "effect" });
    const y = await client.command("openPlayback", { id: other, digest: b, slot: "lyrics" });
    assert.deepEqual(Object.keys(x).sort(), ["instance", "revision"]);
    for (const request of [
      { op: "healthy", instance: x.instance, revision: client.state.revision },
      { op: "playbackFailed", instance: x.instance, revision: client.state.revision },
      { op: "close", instance: x.instance },
      { op: "asset", instance: x.instance, path: "assets/poster.png" },
      { op: "read", instance: y.instance, handle: "foreign", offset: 0, length: 1 },
      { op: "releaseAsset", instance: x.instance, handle: "foreign" },
      { op: "begin", revision: client.state.revision, id, digest: a, trial: true },
      { op: "finish", revision: client.state.revision, instance: x.instance, success: true, error: "" },
    ]) {
      await assert.rejects(client.request(request), e => e.code === "INVALID_PACKAGE");
      results.push({ name: "removed-desktop-command-" + request.op, passed: true });
    }
    await assert.rejects(client.command("openPlayback", { id, digest: a, slot: "lyrics" }),
      e => e.code === "CANCELLED");
    const report = (instance, outcome) => client.request({ op: "playbackResult", instance, outcome });
    await assert.rejects(client.request({
      op: "playbackResult", instance: x.instance, outcome: "closed", observedMs: 60000,
    }), e => e.code === "INVALID_PACKAGE");
    await report(x.instance, "failed");
    await assert.rejects(report(x.instance, "healthy"), e => e.code === "INVALID_PACKAGE");
    // Fail twice more with a different package still presenting lyrics.
    for (let count = 2; count <= 3; count++) {
      const retry = await client.command("openPlayback", { id, digest: a, slot: "effect" });
      await assert.rejects(report(retry.instance, "healthy"), e => e.code === "INVALID_PACKAGE");
      assert.equal(retry.stabilityMs, 30000);
      // The renderer cannot certify recovery before the native deadline.
      const snapshot = await client.request({
        op: "playbackResult", instance: retry.instance, outcome: "failed", stable: true,
      });
      const entry = snapshot.state.packages.find(p => p.id === id);
      assert.equal(entry.failures, count);
      assert.equal(entry.quarantined, count === 3);
      assert.equal(snapshot.runtime.instances, 1);
      assert.ok(snapshot.state.recovery);
    }
    await assert.rejects(client.command("openPlayback", { id, digest: a, slot: "effect" }),
      e => e.code === "PERMISSION_DENIED");
    results.push({ name: "retired-health-rejected-quarantine-preserves-foreign-slot", passed: true });
    await assert.rejects(report(x.instance, "failed"), e => e.code === "CANCELLED");
    const final = await report(y.instance, "closed");
    assert.equal(final.runtime.instances, 0);
    assert.equal(final.state.packages.find(p => p.id === id).failures, 3);
    assert.equal(final.state.packages.find(p => p.id === other).failures, 0);
    results.push({ name: "revoked-instance-and-sibling-isolation", passed: true });
  } finally {
    await client.close();
  }
  const oversized = new RepositoryClient(
    path.join(root, "oversized-message.sqlite"),
  );
  oversized.child.stdin.end(" ".repeat(65537));
  const exit = await oversized.exited;
  assert.equal(exit.code, 1);
  assert.match(oversized.log, /RESOURCE_LIMIT/);
  results.push({
    name: "developer-ipc-oversize-message",
    passed: true,
    code: "RESOURCE_LIMIT",
  });
  await writeFile(
    path.join(output, "faults.json"),
    JSON.stringify(
      {
        platform: process.platform,
        scope:
          "native inspector, JS validation, removed desktop commands and playback isolation",
        results,
      },
      null,
      2,
    ),
  );
  console.log(
    `PASS ${results.length} frozen compatibility and fault/authority cases`,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
