// Run real App.tsx in a separate signed WKWebView app and copied library.
import { build } from "vite";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
const args = process.argv.slice(2), value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const output = value("--out"), rounds = Number(value("--rounds") ?? 2), dwellMs = Number(value("--dwell-ms") ?? 2500);
if (process.platform !== "darwin" || !path.isAbsolute(output ?? "") || !Number.isInteger(rounds) || rounds < 1 || rounds > 8 || !Number.isFinite(dwellMs) || dwellMs < 1000) throw Error("macOS --out NEW_ABSOLUTE_PATH [--rounds 1..8] [--dwell-ms >=1000] required");
await mkdir(output);
const temporary = await mkdtemp(path.join(os.tmpdir(), "nanomusic-switch-latency-"));
const stamp = Date.now(), name = `NanoMusic Latency QA ${stamp}`, identifier = `com.nanomusic.latency.r${stamp}`;
const data = path.join(os.homedir(), "Library/Application Support", identifier);
const cache = path.join(os.homedir(), "Library/Caches", identifier);
await mkdir(data); await mkdir(cache);
// SQLite backup is a consistent read of the source database, never a live WAL copy.
const sourceData = path.join(os.homedir(), "Library/Application Support/com.nanomusic.player");
const copied = JSON.parse(execFileSync("python3", ["-c", `import sqlite3,sys,json
src=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True);dst=sqlite3.connect(sys.argv[2]);src.backup(dst)
print(json.dumps({'folders':[r[0] for r in src.execute('select path from library_folders')],'counts':{t:src.execute('select count(*) from '+t).fetchone()[0] for t in ['library_tracks','visual_resources']}}))`, path.join(sourceData, "library.sqlite3"), path.join(data, "library.sqlite3")], { encoding: "utf8" }));
const sourceCache = path.join(os.homedir(), "Library/Caches/com.nanomusic.player/wallpaper-scenes");
// APFS copy-on-write clones have independent file contents and metadata.
execFileSync("/bin/cp", ["-cR", sourceCache, path.join(cache, "wallpaper-scenes")]);
const frontend = path.join(temporary, "frontend"), moduleIds = new Set();
await build({ define: { __SCENE_SWITCH_PROBE__: JSON.stringify({ rounds, dwellMs, diagnostic: args.includes("--diagnostic"), interrupt: args.includes("--interrupt") }) },
  plugins: [{ name: "record-latency-modules", generateBundle(_options, bundle) { for (const chunk of Object.values(bundle)) if (chunk.type === "chunk") for (const id of Object.keys(chunk.modules)) moduleIds.add(id); } }],
  build: { outDir: frontend, rollupOptions: { input: path.resolve("scripts/scene-switch-latency.html") } } });
await writeFile(path.join(output, "frontend-modules.json"), JSON.stringify([...moduleIds].sort(), null, 2));
const mac = JSON.parse(await readFile("src-tauri/tauri.macos.conf.json", "utf8"));
const config = { productName: name, identifier, build: { beforeBuildCommand: "", frontendDist: frontend },
  app: { security: { assetProtocol: { enable: true, scope: ["$APPCACHE/wallpaper-scenes/**", "$APPDATA/cover-cache/**", path.join(sourceData, "cover-cache/**"), path.join(sourceData, "artist-cache/**"), path.join(os.homedir(), "wallpaper scene/431960/**"), ...copied.folders.map(p => `${p}/**`)] } }, windows: [{ ...mac.app.windows[0], title: name, url: "scripts/scene-switch-latency.html" }] },
  bundle: { active: true, targets: ["app"], fileAssociations: [] } };
const configPath = path.join(temporary, "tauri.json"); await writeFile(configPath, JSON.stringify(config));
await writeFile(path.join(output, "setup.json"), JSON.stringify({ identifier, name, data, cache, config, copied, temporary }, null, 2));
const builder = spawn(process.execPath, ["node_modules/.bin/tauri", "build", "--config", configPath, "--", "--locked", "--no-default-features"], { stdio: "inherit" });
if (await new Promise(resolve => builder.once("exit", resolve))) throw Error("QA build failed");
const app = path.resolve(`src-tauri/target/release/bundle/macos/${name}.app`), binary = path.join(app, "Contents/MacOS/nanomusic");
execFileSync("codesign", ["--verify", "--deep", "--strict", app]);
const sha256 = createHash("sha256").update(await readFile(binary)).digest("hex");
// Never overlap GPU measurements with another product or QA renderer.
const exclusiveStart = Date.now();
while (execFileSync("ps", ["-axo", "comm="], { encoding: "utf8" }).split("\n").some(line => /\/Contents\/MacOS\/nanomusic$/.test(line.trim()))) {
  if (Date.now() - exclusiveStart > 300000) throw Error("Another NanoMusic app is still running; exclusive GPU test not started");
  await new Promise(resolve => setTimeout(resolve, 1000));
}
const child = spawn(binary, [], { env: { ...process.env, NANOMUSIC_SCENE_ACCEPTANCE_OUTPUT: output }, stdio: "inherit" });
const awake = spawn("/usr/bin/caffeinate", ["-d", "-i", "-u", "-t", "1200", "-w", String(child.pid)], { stdio: "ignore" });
await writeFile(path.join(output, "runtime.json"), JSON.stringify({ pid: child.pid, app, binary, sha256, startedAt: Date.now(), exclusiveWaitMs: Date.now() - exclusiveStart }, null, 2));
let exited = false; child.once("exit", () => exited = true);
const processes = [], deadline = Date.now() + 15 * 60_000;
while (!exited) {
  if (Date.now() > deadline) { child.kill(); throw Error("Native mixed test timeout; partial evidence retained"); }
  processes.push({ at: Date.now(), output: execFileSync("ps", ["-axo", "pid,ppid,%cpu,rss,etime,comm"], { encoding: "utf8" }).split("\n").filter(l => /WebKit|nanomusic$/.test(l)) });
  await writeFile(path.join(output, "processes.json"), JSON.stringify(processes));
  try { const state = JSON.parse(await readFile(path.join(output, "switch-latency/state.json"), "utf8")); if (["complete", "failed", "invalid"].includes(state.status)) { console.log(JSON.stringify({ status: state.status, phases: state.phases.length, errors: state.errors })); break; } } catch { /* Startup has not produced its first report. */ }
  await new Promise(resolve => setTimeout(resolve, 1000));
}
await new Promise(resolve => setTimeout(resolve, 2000));
if (!exited) child.kill();
awake.kill();
const state = JSON.parse(await readFile(path.join(output, "switch-latency/state.json"), "utf8"));
if (state.status !== "complete" || state.errors.length) throw Error(JSON.stringify({ status: state.status, errors: state.errors }));
console.log(`Independent Scene latency measurement complete: ${output}`);
