import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateThemePackage } from "../../src/extensions/package/validate.ts";
export const root = fileURLToPath(new URL("../../", import.meta.url));
export const binary = process.env.NANOMUSIC_THEME_TOOL_BINARY ?? path.join(
  root,
  "src-tauri/target/debug",
  process.platform === "win32" ? "theme_tool.exe" : "theme_tool",
);
export async function inspectTheme(input) {
  let stdout;
  try {
    ({ stdout } = await promisify(execFile)(
      binary,
      ["inspect", path.resolve(input)],
      { maxBuffer: 512 * 1024 * 1024 },
    ));
  } catch (error) {
    let fault;
    try {
      fault = JSON.parse(error.stderr?.trim());
    } catch {}
    if (fault?.code) throw Object.assign(Error(fault.message), fault);
    throw Object.assign(
      Error(
        error.code === "ENOENT"
          ? "Build the native tool first: npm run theme:tool:build"
          : error.message,
      ),
      { code: "RUNTIME_FAILED", field: "tool" },
    );
  }
  const report = JSON.parse(stdout);
  const pkg = validateThemePackage(
    report,
    process.platform === "darwin"
      ? "macos"
      : process.platform === "win32"
        ? "windows"
        : undefined,
  );
  return { report, pkg };
}
