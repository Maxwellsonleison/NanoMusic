// Isolated, packaged WKWebView reproduction; never attaches to the user's app.
import { build } from "vite";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
const args = process.argv.slice(2), value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const output = value("--out"), directory = value("--directory"), cycles = Number(value("--cycles") ?? 8);
if (process.platform !== "darwin" || !args.includes("--out") || !path.isAbsolute(output) || !path.isAbsolute(directory ?? "") || !Number.isInteger(cycles) || cycles < 1 || cycles > 64) throw Error("macOS, --out NEW_ABSOLUTE_PATH, --directory ABSOLUTE_RESOURCE_ROOT, and --cycles 1..64 required");
await mkdir(output);
const temporary = await mkdtemp(path.join(os.tmpdir(), "nanomusic-panel-lifecycle-"));
const name = `NanoMusic Panel QA ${Date.now()}`, frontend = path.join(temporary, "frontend");
await build({ define: { __SCENE_PANEL_PROBE__: JSON.stringify({ directory, cycles }) },
  build: { outDir: frontend, rollupOptions: { input: path.resolve("scripts/scene-panel-lifecycle.html") } } });
const mac = JSON.parse(await readFile("src-tauri/tauri.macos.conf.json", "utf8"));
const config = { productName: name, identifier: `com.nanomusic.panelqa.r${Date.now()}`, build: { beforeBuildCommand: "", frontendDist: frontend },
  app: { security: { assetProtocol: { enable: true, scope: ["$APPCACHE/wallpaper-scenes/**", `${directory}/**`] } }, windows: [{ ...mac.app.windows[0], title: name, url: "scripts/scene-panel-lifecycle.html" }] },
  bundle: { active: true, targets: ["app"], fileAssociations: [] } };
const configPath = path.join(temporary, "tauri.json");
await writeFile(configPath, JSON.stringify(config));
const builder = spawn(process.execPath, ["node_modules/.bin/tauri", "build", "--config", configPath, "--", "--locked", "--no-default-features"], { stdio: "inherit" });
if (await new Promise(resolve => builder.once("exit", resolve))) throw Error("QA build failed");
const binary = path.resolve(`src-tauri/target/release/bundle/macos/${name}.app/Contents/MacOS/nanomusic`);
const child = spawn(binary, [], { env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output }, stdio: "inherit" });
await writeFile(path.join(output, "runtime.json"), JSON.stringify({ pid: child.pid, binary, config, temporary }));
let exited = false;
child.once("exit", () => exited = true);
const observations = [];
const deadline = Date.now() + 10 * 60_000;
while (!exited) {
  if (Date.now() > deadline) { child.kill(); throw Error("Native panel lifecycle probe timed out; partial evidence retained"); }
  try { const state = JSON.parse(await readFile(path.join(output, "panel-lifecycle/state.json"), "utf8")); if (["complete", "failed"].includes(state.phases.at(-1)?.name)) { child.kill(); break; } } catch {}
  try {
    observations.push({ at: Date.now(), processes: execFileSync("ps", ["-axo", "pid,ppid,%cpu,rss,etime,comm"], { encoding: "utf8" }).split("\n").filter(line => /WebKit|nanomusic$/.test(line)) });
    await writeFile(path.join(output, "processes.json"), JSON.stringify(observations));
  } catch { /* Preserve earlier samples if the process exits during observation. */ }
  await new Promise(resolve => setTimeout(resolve, 1000));
}
const state = JSON.parse(await readFile(path.join(output, "panel-lifecycle/state.json"), "utf8"));
if (state.errors.length || state.phases.at(-1)?.name !== "complete") throw Error(JSON.stringify(state.errors));
console.log(`Panel lifecycle completed: ${output}`);
