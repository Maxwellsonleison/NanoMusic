// Dedicated dev WebView, isolated app identity and process group. Does not
// terminate a user's running NanoMusic or reuse its library/preferences.
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
const output = process.argv[process.argv.indexOf("--output") + 1];
if (process.platform !== "darwin") throw Error("This process-group launcher currently requires macOS");
if (!process.argv.includes("--output") || !path.isAbsolute(output)) throw Error("--output NEW_ABSOLUTE_DIRECTORY required");
await mkdir(output); // Never reuse a preceding report.
const busy = await new Promise(resolve => {
  const socket = net.createConnection({ host: "127.0.0.1", port: 1493 });
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
  socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
});
if (busy) throw Error("Regression port 1493 is already in use");
const config = {
  identifier: `com.nanomusic.frame-regression.p${process.pid}`, productName: "NanoMusic Frame Regression",
  build: { beforeDevCommand: "npm run dev -- --host 127.0.0.1 --port 1493 --strictPort", devUrl: "http://127.0.0.1:1493" },
};
const child = spawn("npm", ["run", "tauri", "--", "dev", "--config", JSON.stringify(config)], {
  cwd: path.resolve(import.meta.dirname, ".."), detached: true, stdio: "inherit",
  env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output, VITE_NANOMUSIC_FRAME_COMMIT_AUTORUN: "1" },
});
const file = path.join(output, "frame-commit", "report.json");
try {
  const deadline = Date.now() + 180000;
  while (!existsSync(file) && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (!existsSync(file)) throw Error("Native frame regression produced no report");
  const report = JSON.parse(await readFile(file, "utf8"));
  if (report.status !== "passed") throw Error(JSON.stringify(report));
  process.stdout.write(JSON.stringify({ status: report.status, checks: report.temporal.reduce((sum, result) => sum + result.checks.length, 0), sentinelChecks: report.sentinel.checks.length }) + "\n");
} finally {
  // The app closes itself after flushing its report. Give the CLI time to
  // reap its own Vite process before signalling the dedicated process group.
  const deadline = Date.now() + 5000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, "SIGTERM"); }
    catch (error) {
      if (error.code === "EPERM") child.kill("SIGTERM");
      else if (error.code !== "ESRCH") throw error;
    }
  }
}
