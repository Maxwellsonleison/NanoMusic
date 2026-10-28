// Install without deleting app data and capture evidence from one authorized device.
// Visual and interaction checks remain NOT_VERIFIED until a human/inspection verifies them.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";

const sdk = process.env.ANDROID_HOME || join(process.env.HOME, "Library/Android/sdk");
const adb = join(sdk, "platform-tools/adb");
const output = resolve(process.env.NANOMUSIC_ANDROID_EVIDENCE || "tests/.android-m0/device");
const apk = resolve(process.argv.slice(2).find(arg => !arg.startsWith("--")) || "src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk");
const appId = "com.nanomusic.player";
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "result.json"), JSON.stringify({ status: "NOT_VERIFIED", reason: "Capture started; awaiting completed device evidence." }, null, 2));
const run = (args, options = {}) => execFileSync(adb, args, { timeout: 60000, maxBuffer: 16 * 1024 * 1024, ...options });
const devices = run(["devices", "-l"]).toString();
writeFileSync(join(output, "adb-devices.txt"), devices);
const connected = devices.split("\n").filter(line => /^\S+\s+device\b/.test(line)).map(line => line.split(/\s+/)[0]);
const serial = process.env.ANDROID_SERIAL || (connected.length === 1 ? connected[0] : undefined);
if (!serial || !connected.includes(serial)) {
  writeFileSync(join(output, "result.json"), JSON.stringify({ status: "NOT_VERIFIED", reason: "Connect and authorize one physical device, or set ANDROID_SERIAL." }, null, 2));
  throw new Error("No unambiguous authorized device. See adb-devices.txt; device verification is NOT_VERIFIED.");
}
if (!existsSync(apk)) throw new Error(`APK missing: ${apk}`);
const device = (args, options) => run(["-s", serial, ...args], options);
const shell = (...args) => device(["shell", ...args]).toString().trim();
const props = ["ro.product.model", "ro.product.manufacturer", "ro.product.cpu.abi", "ro.build.version.release", "ro.build.version.sdk", "ro.build.version.oplusrom", "ro.build.version.oplusrom.display", "ro.build.version.ota", "ro.build.display.id", "ro.build.version.security_patch", "ro.kernel.qemu"];
const info = Object.fromEntries(props.map(key => [key, shell("getprop", key)]));
writeFileSync(join(output, "device-properties.json"), JSON.stringify(info, null, 2));
if (info["ro.kernel.qemu"] === "1") throw new Error("M0 requires a physical device.");
if (!process.argv.includes("--capture-only")) {
  console.log("Installing APK; confirm the ColorOS installation prompt on the device if shown.");
  writeFileSync(join(output, "install.txt"), device(["install", "-r", apk], { timeout: 180000 }));
}
const since = shell("date", "+%m-%dT%H:%M:%S.000").replace("T", " ");
shell("am", "force-stop", appId);
const launch = shell("am", "start", "-W", "-n", `${appId}/.MainActivity`);
writeFileSync(join(output, "launch.txt"), launch);
await new Promise(resolve => setTimeout(resolve, 5000));
let pid = "";
try { pid = shell("pidof", appId); } catch { /* Preserve logs even when startup crashes. */ }
writeFileSync(join(output, "logcat.txt"), device(["logcat", "-d", ...(/^\d+$/.test(pid) ? ["--pid", pid] : []), "-v", "threadtime", "-T", since]));
let playbackPid = "";
try { playbackPid = shell("pidof", `${appId}:playback`); } catch { /* M0/M1 have no native playback process. */ }
if (/^\d+$/.test(playbackPid)) writeFileSync(join(output, "playback-logcat.txt"), device(["logcat", "-d", "--pid", playbackPid, "-v", "threadtime", "-T", since]));
writeFileSync(join(output, "crash-buffer.txt"), device(["logcat", "-d", "-b", "crash", "-v", "threadtime", "-T", since]));
if (!/^\d+$/.test(pid) || !/^Status: ok$/m.test(launch)) throw new Error("App failed to launch; inspect launch.txt, logcat.txt and crash-buffer.txt.");
writeFileSync(join(output, "activity.txt"), shell("dumpsys", "activity", "activities"));
writeFileSync(join(output, "package.txt"), shell("dumpsys", "package", appId));
writeFileSync(join(output, "webview-provider.txt"), shell("dumpsys", "webviewupdate"));
writeFileSync(join(output, "startup.png"), device(["exec-out", "screencap", "-p"]));
const result = {
  capturedAt: new Date().toISOString(), apk, apkSha256: createHash("sha256").update(readFileSync(apk)).digest("hex"),
  appId, device: info, pid, playbackPid: playbackPid || null, since, install: process.argv.includes("--capture-only") ? "NOT_VERIFIED_THIS_RUN" : "PASS", launchProcess: "PASS", logcat: "PASS",
  mainInterface: "NOT_VERIFIED", basicInteractions: "NOT_VERIFIED",
  note: "Process and launch evidence alone do not prove a rendered interface. Inspect screenshots and run interactions before accepting M0.",
};
writeFileSync(join(output, "result.json"), JSON.stringify(result, null, 2));
console.log(`Installed and captured device evidence: ${output}. Interface/interaction acceptance still requires verification.`);
