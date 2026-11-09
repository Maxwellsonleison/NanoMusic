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
  grant,
  sleep,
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
    const legacy = await install(client, path.resolve("tests/extensions/fixtures/frozen-v1/video-spectrum"));
    await grant(client, "dev.nanomusic.examples.video-spectrum", legacy);
    await assert.rejects(client.command("begin", {
      id: "dev.nanomusic.examples.video-spectrum", digest: legacy, trial: true,
    }), (error) => error.code === "INCOMPATIBLE");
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
    const x = await client.command("begin", {
        id: "dev.nanomusic.examples.coexistence-minimal",
        digest: a,
        trial: false,
      }),
      y = await client.command("begin", {
        id: "dev.nanomusic.p4.other",
        digest: b,
        trial: false,
      });
    const own = await client.request({
      op: "asset",
      instance: x.instance,
      path: "assets/poster.png",
    });
    assert.ok(
      await client.request({
        op: "read",
        instance: x.instance,
        handle: own.handle,
        offset: 0,
        length: 1,
      }),
    );
    for (const [name, request, code] of [
      [
        "cross-package-handle",
        {
          op: "read",
          instance: y.instance,
          handle: own.handle,
          offset: 0,
          length: 1,
        },
        "PERMISSION_DENIED",
      ],
      [
        "forged-instance",
        { op: "asset", instance: "0".repeat(64), path: "assets/poster.png" },
        "CANCELLED",
      ],
      [
        "oversized-read",
        {
          op: "read",
          instance: x.instance,
          handle: own.handle,
          offset: 0,
          length: 1048577,
        },
        "RESOURCE_LIMIT",
      ],
      [
        "arbitrary-command",
        { op: "invoke", cmd: "list_library" },
        "INVALID_PACKAGE",
      ],
      [
        "forged-authority-fields",
        {
          op: "asset",
          instance: x.instance,
          path: "assets/poster.png",
          packageId: "other",
        },
        "INVALID_PACKAGE",
      ],
    ]) {
      await assert.rejects(client.request(request), (e) => e.code === code);
      results.push({ name, passed: true, code });
    }
    const burst = await Promise.allSettled(
      Array.from({ length: 300 }, () =>
        client.request({
          op: "asset",
          instance: x.instance,
          path: "assets/poster.png",
        }),
      ),
    );
    assert.ok(
      burst.some(
        (r) => r.status === "rejected" && r.reason.code === "RESOURCE_LIMIT",
      ),
    );
    results.push({ name: "native-authority-rate-limit", passed: true });
    await client.request({ op: "close", instance: x.instance });
    await assert.rejects(
      client.request({
        op: "read",
        instance: x.instance,
        handle: own.handle,
        offset: 0,
        length: 1,
      }),
      (e) => e.code === "CANCELLED",
    );
    results.push({ name: "revoked-handle", passed: true });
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
          "actual native inspector + shared JS validator + native Repository/authority; native decoder fault covered separately",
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
