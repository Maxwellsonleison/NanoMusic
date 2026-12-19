import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export async function newOutput() {
  const index = process.argv.indexOf("--output");
  const output = process.argv[index + 1];
  if (index < 0 || !output || !path.isAbsolute(output))
    throw Error("Pass --output <new absolute directory>");
  await mkdir(output);
  return output;
}

export async function receipt(output, scene, name) {
  try {
    return JSON.parse(await readFile(path.join(output, scene, name + ".json"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

const suffix = process.platform === "win32" ? ".exe" : "";
export async function buildBinary(output, name, { feature, config } = {}) {
  const args = ["build", "--locked", "--manifest-path", "src-tauri/Cargo.toml",
    "--no-default-features", "--bin", name];
  if (feature) args.push("--features", feature);
  const env = { ...process.env };
  if (config) env.TAURI_CONFIG = JSON.stringify(config);
  else delete env.TAURI_CONFIG;
  const { stderr } = await promisify(execFile)("cargo", args, { env, maxBuffer: 8 * 1024 * 1024 });
  await writeFile(path.join(output, name + "-build.log"), stderr);
  return path.resolve(env.CARGO_TARGET_DIR ?? "src-tauri/target", "debug", name + suffix);
}

// Only the ordinary desktop binary receives this isolated app identifier.
// Keep a private copy so other builds cannot replace a running test host.
export async function buildHost(output, config) {
  await writeFile(path.join(output, "host-config.json"), JSON.stringify(config, null, 2));
  const built = await buildBinary(output, "nanomusic", { config });
  const exe = path.join(output, "HostAcceptance" + suffix);
  await copyFile(built, exe);
  return exe;
}

export function launch(exe, output) {
  return spawn(exe, [], {
    windowsHide: true, stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output,
      WEBVIEW2_USER_DATA_FOLDER: path.join(output, "webview-data") },
  });
}
