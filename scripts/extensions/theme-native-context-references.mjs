// Read-only native references, only after the isolated control's recovery.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { parseNativeContextAddresses } from "./native-context-addresses.mjs";
const exec = promisify(execFile), arg = (n) => process.argv[process.argv.indexOf(n) + 1];
const input = arg("--input"), output = arg("--output");
if (process.platform !== "darwin" || !path.isAbsolute(input ?? "") || !path.isAbsolute(output ?? "")) throw Error("macOS absolute --input RUN --output NEW_DIRECTORY required");
const json = async (p) => JSON.parse(await readFile(p, "utf8"));
const manifest = await json(path.join(input, "runtime-manifest.json")), ids = await json(path.join(input, "page-identity.json")), state = await json(path.join(input, "background-control/state.json")), phase = await json(path.join(input, "background-control/phase.json"));
if (phase.name !== "control-diagnostic-hold" || !state.naturalEndedAt || state.errors.length || !manifest.identifier.startsWith("com.nanomusic.p4control.")) throw Error("Require completed natural/recovery and explicit isolated control app");
await mkdir(output);
async function identity(pid) {
  const { stdout } = await exec("/usr/bin/lsappinfo", ["info", "-long", "-app", String(pid)], { timeout: 5000 });
  return { pid: +stdout.match(/^"pid"=(\d+)$/m)?.[1], coalition: +stdout.match(/^"LSApplicationMemberCoalitionIDKey"=(\d+)$/m)?.[1], identifier: stdout.match(/^"CFBundleIdentifier"="([^"]+)"$/m)?.[1] };
}
async function verify() {
  const host = await identity(ids.hostPid), page = await identity(ids.rendererPid);
  if (host.pid !== ids.hostPid || page.pid !== ids.rendererPid || host.identifier !== manifest.identifier || host.coalition !== ids.coalitionId || page.coalition !== ids.coalitionId || page.identifier !== "com.apple.WebKit.WebContent") throw Error("PID/coalition/identifier changed");
  return { at: Date.now(), host, page };
}
const blocks = new Map();
const clean = (s) => s.split("\n").filter((l) => !/^(Process:|Path:|Identifier:|UUID:|Parent Process:|Date\/Time:)/.test(l)).join("\n").replace(/0x[0-9a-f]+/gi, (a) => { if (!blocks.has(a)) blocks.set(a, `[block-${blocks.size + 1}]`); return blocks.get(a); });
const before = await verify(), commands = [];
async function capture(label, command, args) {
  const at = Date.now(); let stdout = "", stderr = "", exitCode = 0;
  try { ({ stdout, stderr } = await exec(command, args, { timeout: 25000, maxBuffer: 16 * 1024 * 1024 })); }
  catch (error) { stdout = error.stdout ?? ""; stderr = error.stderr ?? ""; exitCode = error.code ?? null; }
  await writeFile(path.join(output, label + ".txt"), clean(stdout));
  await writeFile(path.join(output, label + "-stderr.txt"), clean(stderr));
  commands.push({ label, at, endedAt: Date.now(), exitCode }); return stdout;
}
const raw = await capture("context-addresses", "/usr/bin/heap", ["--noContent", "--addresses=WebCore::WebGL2RenderingContext", String(ids.rendererPid)]);
const addresses = parseNativeContextAddresses(raw, ids.rendererPid);
const objects = [];
for (const [index, address] of addresses.slice(0, 8).entries()) {
  const trace = await capture("context-" + (index + 1) + "-reverse", "/usr/bin/leaks", ["--noContent", "--quiet", "--traceTree=" + address, String(ids.rendererPid)]);
  objects.push({ label: blocks.get(address), token: createHash("sha256").update(manifest.identifier + ":" + ids.rendererPid + ":" + address).digest("hex"), reportedCandidateRoots: +(trace.match(/Found (\d+) roots/)?.[1] ?? NaN) });
}
const result = { before, after: await verify(), arm: state.arm, count: addresses.length, objects, commands, complete: addresses.length <= 8 && commands.every((c) => c.exitCode === 0), scope: "Post-natural/recovery; pointer candidates, not reference-count strong ownership or leak count. Pseudonyms preserve pointer equality within scan; hashed tokens compare same-process scans only. Raw addresses/content not persisted. Queries can pause/touch memory.", thresholdsChanged: false };
await writeFile(path.join(output, "summary.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify({ count: result.count, complete: result.complete, roots: objects.map((o) => o.reportedCandidateRoots) }));
if (!result.complete) process.exitCode = 1;
