import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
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
export class NativeThemeClient {
  #child;
  #pending = new Map();
  #next = 0;
  #closed = false;
  constructor(input) {
    this.#child = spawn(binary, ["runtime", path.resolve(input)], {
      stdio: ["pipe", "pipe", "inherit"],
    });
    createInterface({ input: this.#child.stdout }).on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.close();
        return;
      }
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.#pending.delete(message.id);
      if (message.error)
        pending.reject(
          Object.assign(Error(message.error.message), message.error),
        );
      else pending.resolve(message.result);
    });
    this.#child.on("error", () => this.close());
    this.#child.on("exit", () => this.close());
  }
  request(message) {
    if (this.#closed) return Promise.reject(Error("Native session closed"));
    if (this.#pending.size >= 8) return Promise.reject(Error("Inflight limit"));
    return new Promise((resolve, reject) => {
      const id = ++this.#next;
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(Error("Native request timeout"));
        this.close();
      }, 5000);
      this.#pending.set(id, { resolve, reject, timer });
      this.#child.stdin.write(JSON.stringify({ ...message, id }) + "\n");
    });
  }
  close() {
    if (this.#closed) return;
    this.#closed = true;
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(Error("Native session closed"));
    }
    this.#pending.clear();
    this.#child.kill();
  }
}
