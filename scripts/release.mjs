#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_REPO = "Maxwellsonleison/NanoMusic";

export function parseSemver(input) {
  const cleaned = String(input ?? "").trim().replace(/^v/, "");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) throw new Error(`Invalid SemVer version: ${input}`);
  return {
    raw: cleaned,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ?? null,
  };
}

export function deriveAndroidVersionCode(version) {
  const parsed = parseSemver(version);
  const code = parsed.major * 10000 + parsed.minor * 100 + parsed.patch;
  if (code < 1) throw new Error(`Derived Android versionCode must be >= 1 for ${version}`);
  return code;
}

export function bumpVersion(current, bump) {
  const parsed = parseSemver(current);
  if (bump === "patch") return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  if (bump === "minor") return `${parsed.major}.${parsed.minor + 1}.0`;
  if (bump === "major") return `${parsed.major + 1}.0.0`;
  return parseSemver(bump).raw;
}

export async function readProjectVersions(root = process.cwd()) {
  const pkg = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const tauri = JSON.parse(await readFile(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
  const android = JSON.parse(await readFile(path.join(root, "src-tauri/tauri.android.conf.json"), "utf8"));
  const cargoToml = await readFile(path.join(root, "src-tauri/Cargo.toml"), "utf8");
  const cargoLock = await readFile(path.join(root, "src-tauri/Cargo.lock"), "utf8");

  const cargoVersionMatch = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml);
  const lockVersionMatch = /\[\[package\]\]\s*\nname\s*=\s*"nanomusic"\s*\nversion\s*=\s*"([^"]+)"/m.exec(cargoLock);

  return {
    packageJson: pkg.version,
    tauriConf: tauri.version,
    cargoToml: cargoVersionMatch?.[1] ?? null,
    cargoLock: lockVersionMatch?.[1] ?? null,
    androidVersionCode: android?.bundle?.android?.versionCode ?? null,
  };
}

export function assertVersionsConsistent(versions, expectedTag) {
  const canonical = parseSemver(versions.packageJson).raw;
  const issues = [];
  if (versions.tauriConf !== canonical) issues.push(`src-tauri/tauri.conf.json=${versions.tauriConf} != ${canonical}`);
  if (versions.cargoToml !== canonical) issues.push(`src-tauri/Cargo.toml=${versions.cargoToml} != ${canonical}`);
  if (versions.cargoLock !== canonical) issues.push(`src-tauri/Cargo.lock(nanomusic)=${versions.cargoLock} != ${canonical}`);
  const expectedCode = deriveAndroidVersionCode(canonical);
  if (versions.androidVersionCode !== expectedCode) {
    issues.push(`src-tauri/tauri.android.conf.json versionCode=${versions.androidVersionCode} != ${expectedCode}`);
  }
  if (expectedTag) {
    const tagVer = parseSemver(expectedTag).raw;
    if (tagVer !== canonical) issues.push(`tag ${expectedTag} (${tagVer}) != project version ${canonical}`);
  }
  if (issues.length > 0) {
    throw new Error(`Version mismatch:\n- ${issues.join("\n- ")}`);
  }
  return { version: canonical, androidVersionCode: expectedCode };
}

export async function syncProjectVersions(nextVersion, root = process.cwd()) {
  const canonical = parseSemver(nextVersion).raw;
  const androidVersionCode = deriveAndroidVersionCode(canonical);

  const pkgPath = path.join(root, "package.json");
  const pkgText = await readFile(pkgPath, "utf8");
  await writeFile(pkgPath, pkgText.replace(/"version":\s*"[^"]+"/, `"version": "${canonical}"`));

  const tauriPath = path.join(root, "src-tauri/tauri.conf.json");
  const tauriText = await readFile(tauriPath, "utf8");
  await writeFile(tauriPath, tauriText.replace(/"version":\s*"[^"]+"/, `"version": "${canonical}"`));

  const androidPath = path.join(root, "src-tauri/tauri.android.conf.json");
  const androidText = await readFile(androidPath, "utf8");
  await writeFile(androidPath, androidText.replace(/"versionCode":\s*\d+/, `"versionCode": ${androidVersionCode}`));

  const cargoPath = path.join(root, "src-tauri/Cargo.toml");
  const cargoText = await readFile(cargoPath, "utf8");
  await writeFile(cargoPath, cargoText.replace(/^version\s*=\s*"[^"]+"/m, `version = "${canonical}"`));

  const lockPath = path.join(root, "src-tauri/Cargo.lock");
  const lockText = await readFile(lockPath, "utf8");
  const updatedLock = lockText.replace(
    /(\[\[package\]\]\s*\nname\s*=\s*"nanomusic"\s*\nversion\s*=\s*)"[^"]+"/m,
    `$1"${canonical}"`,
  );
  if (updatedLock === lockText && !lockText.includes(`name = "nanomusic"\nversion = "${canonical}"`)) {
    throw new Error("Could not locate root nanomusic entry in src-tauri/Cargo.lock");
  }
  await writeFile(lockPath, updatedLock);

  return { version: canonical, androidVersionCode };
}

export async function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export function classifyReleaseArtifact(fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".app.tar.gz") || lower.endsWith(".app.tgz")) {
    if (lower.includes("universal")) return { target: "darwin-universal", role: "updater" };
    if (lower.includes("x64") || lower.includes("x86_64")) return { target: "darwin-x86_64", role: "updater" };
    return { target: "darwin-aarch64", role: "updater" };
  }
  if (lower.endsWith(".dmg")) {
    if (lower.includes("universal")) return { target: "darwin-universal", role: "installer" };
    if (lower.includes("x64") || lower.includes("x86_64")) return { target: "darwin-x86_64", role: "installer" };
    return { target: "darwin-aarch64", role: "installer" };
  }
  if (lower.endsWith("-setup.exe") || lower.endsWith(".msi")) {
    const target = lower.includes("arm64") || lower.includes("aarch64") ? "windows-aarch64" : "windows-x86_64";
    return { target, role: "updater" };
  }
  if (lower.endsWith(".apk")) {
    return { target: "android-aarch64", role: "installer" };
  }
  return null;
}

export async function buildReleaseManifest({ version, repo = DEFAULT_REPO, dir, notes = "", pubDate = new Date().toISOString() }) {
  const canonical = parseSemver(version).raw;
  const tag = `v${canonical}`;
  const entries = (await readdir(dir)).sort();
  const platforms = {};
  const checksumLines = [];

  for (const name of entries) {
    if (name === "latest.json" || name === "SHA256SUMS.txt") continue;
    const fullPath = path.join(dir, name);
    const info = await stat(fullPath);
    if (!info.isFile()) continue;
    const classified = classifyReleaseArtifact(name);
    if (!classified) continue;

    const sha256 = await sha256File(fullPath);
    checksumLines.push(`${sha256}  ${name}`);
    const url = `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`;
    const slot = platforms[classified.target] ?? {};
    if (classified.role === "updater") {
      slot.url = url;
      slot.sha256 = sha256;
      slot.size = info.size;
      slot.fileName = name;
    } else {
      slot.installerUrl = url;
      slot.installerSha256 = sha256;
      slot.installerSize = info.size;
      slot.installerFileName = name;
      if (!slot.url) {
        slot.url = url;
        slot.sha256 = sha256;
        slot.size = info.size;
        slot.fileName = name;
      }
    }
    platforms[classified.target] = slot;
  }

  return {
    manifest: {
      schemaVersion: 1,
      version: canonical,
      tag,
      pubDate,
      notes: notes.trim(),
      releaseUrl: `https://github.com/${repo}/releases/tag/${tag}`,
      platforms,
    },
    checksumsText: checksumLines.length ? `${checksumLines.join("\n")}\n` : "",
  };
}

function argValue(args, flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "check") {
    const expectedTag = argValue(rest, "--tag") ?? process.env.GITHUB_REF_NAME?.match(/^v\d+\.\d+\.\d+/)?.[0];
    const versions = await readProjectVersions();
    const verified = assertVersionsConsistent(versions, expectedTag);
    console.log(JSON.stringify({ ok: true, ...verified, versions }, null, 2));
    return;
  }
  if (command === "bump") {
    const target = rest[0];
    if (!target) throw new Error("Usage: node scripts/release.mjs bump <patch|minor|major|x.y.z>");
    const versions = await readProjectVersions();
    const next = bumpVersion(versions.packageJson, target);
    const updated = await syncProjectVersions(next);
    console.log(JSON.stringify({ ok: true, previous: versions.packageJson, ...updated }, null, 2));
    return;
  }
  if (command === "manifest") {
    const dir = argValue(rest, "--dir");
    if (!dir) throw new Error("Usage: node scripts/release.mjs manifest --dir <artifacts-dir> [--version x.y.z] [--repo owner/repo] [--notes-file path]");
    const versions = await readProjectVersions();
    const version = argValue(rest, "--version") ?? versions.packageJson;
    const repo = argValue(rest, "--repo") ?? DEFAULT_REPO;
    const notesFile = argValue(rest, "--notes-file");
    const notes = notesFile && existsSync(notesFile) ? await readFile(notesFile, "utf8") : (argValue(rest, "--notes") ?? "");
    const { manifest, checksumsText } = await buildReleaseManifest({ version, repo, dir: path.resolve(dir), notes });
    await writeFile(path.join(dir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    if (checksumsText) await writeFile(path.join(dir, "SHA256SUMS.txt"), checksumsText);
    console.log(JSON.stringify({ ok: true, version: manifest.version, platforms: Object.keys(manifest.platforms) }, null, 2));
    return;
  }
  throw new Error("Usage: node scripts/release.mjs <check|bump|manifest> [options]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
