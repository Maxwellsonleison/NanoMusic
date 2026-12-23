#!/usr/bin/env node
import { existsSync } from "node:fs";
import { rm, rename } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";

if (process.platform !== "darwin") {
  throw new Error("macOS app installation script only runs on macOS");
}

const args = process.argv.slice(2);
const skipBuild = args.includes("--skip-build");
const universal = args.includes("--universal");
const destIndex = args.indexOf("--dest");
const targetApp = path.resolve(destIndex >= 0 ? args[destIndex + 1] : "/Applications/NanoMusic.app");
const builtApp = path.resolve(
  universal
    ? "src-tauri/target/universal-apple-darwin/release/bundle/macos/NanoMusic.app"
    : "src-tauri/target/release/bundle/macos/NanoMusic.app",
);

if (!skipBuild) {
  execFileSync("npm", ["run", universal ? "build:mac:universal" : "build:mac"], { stdio: "inherit" });
}
if (!existsSync(builtApp)) {
  throw new Error(`Built app bundle not found: ${builtApp}`);
}

execFileSync(
  process.execPath,
  ["scripts/verify-macos-bundle.mjs", builtApp, ...(universal ? ["--universal"] : [])],
  { stdio: "inherit" },
);

try {
  execFileSync("osascript", ["-e", 'tell application id "com.nanomusic.player" to quit'], { stdio: "ignore" });
  await new Promise((resolve) => setTimeout(resolve, 600));
} catch {
  // App was not running.
}

const stagingApp = `${targetApp}.staging-${Date.now()}`;
const backupApp = `${targetApp}.backup-${Date.now()}`;
let movedBackup = false;

try {
  await rm(stagingApp, { recursive: true, force: true });
  // Use ditto to preserve macOS symlinks, permissions, and code-signing metadata.
  execFileSync("/usr/bin/ditto", [builtApp, stagingApp], { stdio: "inherit" });
  if (existsSync(targetApp)) {
    await rename(targetApp, backupApp);
    movedBackup = true;
  }
  await rename(stagingApp, targetApp);
  if (movedBackup) {
    await rm(backupApp, { recursive: true, force: true });
  }
} catch (error) {
  if (movedBackup && !existsSync(targetApp) && existsSync(backupApp)) {
    await rename(backupApp, targetApp).catch(() => {});
  }
  await rm(stagingApp, { recursive: true, force: true }).catch(() => {});
  throw error;
}

execFileSync(
  process.execPath,
  ["scripts/verify-macos-bundle.mjs", targetApp, ...(universal ? ["--universal"] : [])],
  { stdio: "inherit" },
);

console.log(`Installed NanoMusic to ${targetApp}`);
