import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  assertVersionsConsistent,
  buildReleaseManifest,
  bumpVersion,
  classifyReleaseArtifact,
  deriveAndroidVersionCode,
  readProjectVersions,
} from "../scripts/release.mjs";

test("version check CLI runs on the host platform and returns its result", async () => {
  const { packageJson } = await readProjectVersions();
  const output = execFileSync(process.execPath, ["scripts/release.mjs", "check", "--tag", `v${packageJson}`], { encoding: "utf8" });
  const result = JSON.parse(output);
  assert.equal(result.ok, true);
  assert.equal(result.version, packageJson);
});

test("repository version metadata stays synchronized across all manifests", async () => {
  const versions = await readProjectVersions();
  const checked = assertVersionsConsistent(versions);
  assert.equal(checked.version, versions.packageJson);
  assert.equal(checked.androidVersionCode, deriveAndroidVersionCode(checked.version));
});

test("version bumping and Android versionCode derivation follow SemVer rules", () => {
  assert.equal(bumpVersion("0.2.0", "patch"), "0.2.1");
  assert.equal(bumpVersion("0.2.3", "minor"), "0.3.0");
  assert.equal(bumpVersion("0.2.3", "major"), "1.0.0");
  assert.equal(bumpVersion("0.2.3", "v1.4.2"), "1.4.2");
  assert.equal(deriveAndroidVersionCode("0.2.0"), 200);
  assert.equal(deriveAndroidVersionCode("1.4.2"), 10402);
});

test("release artifact classification and manifest generation include SHA-256 checksums", async () => {
  assert.deepEqual(classifyReleaseArtifact("NanoMusic_0.2.0_aarch64.app.tar.gz"), {
    target: "darwin-aarch64",
    role: "updater",
  });
  assert.deepEqual(classifyReleaseArtifact("NanoMusic_0.2.0_aarch64.dmg"), {
    target: "darwin-aarch64",
    role: "installer",
  });
  assert.deepEqual(classifyReleaseArtifact("NanoMusic_0.2.0_x64-setup.exe"), {
    target: "windows-x86_64",
    role: "updater",
  });

  const dir = mkdtempSync(path.join(os.tmpdir(), "nanomusic-release-test-"));
  try {
    writeFileSync(path.join(dir, "NanoMusic_0.3.0_aarch64.app.tar.gz"), "tarball-bytes");
    writeFileSync(path.join(dir, "NanoMusic_0.3.0_aarch64.dmg"), "dmg-bytes");
    writeFileSync(path.join(dir, "NanoMusic_0.3.0_x64-setup.exe"), "nsis-bytes");
    const { manifest, checksumsText } = await buildReleaseManifest({
      version: "0.3.0",
      dir,
      notes: "Release 0.3.0 notes",
      pubDate: "2026-12-23T00:00:00.000Z",
    });
    assert.equal(manifest.version, "0.3.0");
    assert.equal(manifest.tag, "v0.3.0");
    assert.equal(manifest.platforms["darwin-aarch64"].fileName, "NanoMusic_0.3.0_aarch64.app.tar.gz");
    assert.equal(manifest.platforms["darwin-aarch64"].installerFileName, "NanoMusic_0.3.0_aarch64.dmg");
    assert.equal(manifest.platforms["darwin-aarch64"].sha256.length, 64);
    assert.equal(manifest.platforms["windows-x86_64"].fileName, "NanoMusic_0.3.0_x64-setup.exe");
    assert.match(checksumsText, /NanoMusic_0\.3\.0_aarch64\.app\.tar\.gz/);
    assert.match(checksumsText, /NanoMusic_0\.3\.0_x64-setup\.exe/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
