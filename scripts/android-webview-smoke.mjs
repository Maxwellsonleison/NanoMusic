// Exercise the actual on-device debug WebView through its ADB devtools socket.
// This is not a browser preview or mocked Tauri runtime.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";

const sdk = process.env.ANDROID_HOME || join(process.env.HOME, "Library/Android/sdk");
const adb = join(sdk, "platform-tools/adb");
const output = resolve(process.env.NANOMUSIC_ANDROID_EVIDENCE || "tests/.android-m0/device");
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "webview-smoke.json"), JSON.stringify({ status: "NOT_VERIFIED", reason: "Smoke capture started." }, null, 2));
const devices = execFileSync(adb, ["devices"]).toString().split("\n").filter(line => /^\S+\s+device$/.test(line.trim())).map(line => line.split(/\s+/)[0]);
const serial = process.env.ANDROID_SERIAL || (devices.length === 1 ? devices[0] : undefined);
assert.ok(serial && devices.includes(serial), "Select exactly one authorized physical device or set ANDROID_SERIAL");
const device = args => execFileSync(adb, ["-s", serial, ...args], { timeout: 15000, maxBuffer: 16 * 1024 * 1024 });
const pid = device(["shell", "pidof", "com.nanomusic.player"]).toString().trim();
assert.match(pid, /^\d+$/);
const forwarding = device(["forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`]).toString().trim();
const requests = new Map();
const events = [];
const steps = [];
let socket;
let sequence = 0;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++sequence;
  const timer = setTimeout(() => { requests.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15000);
  requests.set(id, response => { clearTimeout(timer); response.error ? reject(new Error(JSON.stringify(response.error))) : resolve(response.result); });
  socket.send(JSON.stringify({ id, method, params }));
});
const evaluate = async expression => {
  const response = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
  return response.result.value;
};
const state = () => evaluate(`({title:document.title, url:location.href, scripts:[...document.scripts].map(x=>x.src).filter(Boolean), native:!!window.__TAURI_INTERNALS__, platform:document.querySelector('main')?.dataset.platform, width:innerWidth, height:innerHeight, text:document.body.innerText, activeNav:document.querySelector('.nav-button.active')?.innerText, overflow:document.documentElement.scrollWidth > innerWidth + 1})`);
const capture = name => writeFileSync(join(output, `${name}.png`), device(["exec-out", "screencap", "-p"]));
const touch = async (selector, text) => {
  const point = await evaluate(`(() => { const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(x => x.innerText.includes(${JSON.stringify(text)})); if (!element) throw Error('Missing touch target'); const r = element.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await delay(700);
};
try {
  const pages = await (await fetch(`http://127.0.0.1:${forwarding}/json`)).json();
  const page = pages.find(page => page.url.startsWith("http://tauri.localhost"));
  assert.ok(page, "The installed application WebView must use bundled assets");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { requests.get(message.id)?.(message); requests.delete(message.id); }
    else if (message.method === "Runtime.exceptionThrown" || message.method === "Log.entryAdded" || message.method === "Runtime.consoleAPICalled") events.push(message);
  });
  await call("Runtime.enable");
  await call("Log.enable");
  await call("Page.enable");
  await call("Page.reload", { ignoreCache: true });
  await delay(2000);
  const home = await state();
  assert.equal(home.native, true);
  assert.equal(home.platform, "android");
  assert.ok(home.scripts.some(src => src.includes("/assets/")), "Packaged frontend assets must be loaded");
  assert.ok(home.scripts.every(src => !src.includes("/@vite/client") && !src.includes("/src/main.tsx")), "Stop dev mode and install the packaged Debug APK before acceptance");
  assert.match(home.text, /你的音乐空间/);
  assert.equal(home.overflow, false);
  capture("home"); steps.push({ name: "bundled-home", state: home });

  for (const label of ["歌曲列表", "下载缓存", "统计", "主题与插件", "设置", "主页"]) {
    await touch(".nav-button", label);
    const current = await state();
    assert.ok(current.activeNav?.includes(label), `Navigation failed: ${label}`);
    assert.equal(current.overflow, false, `Horizontal overflow: ${label}`);
    capture(`nav-${steps.length}`); steps.push({ name: label, state: current });
  }
  const capabilities = await evaluate("window.__TAURI_INTERNALS__.invoke('android_media',{request:{op:'capabilities'}}).catch(()=>({mediaImport:false}))");
  await touch(".primary-button", "导入音乐");
  if (capabilities.mediaImport) {
    const activity = device(["shell", "dumpsys", "activity", "activities"]).toString();
    assert.match(activity, /topResumedActivity=.*(PickerActivity|DocumentsActivity|FilesActivity)/);
    capture("system-document-picker");
    device(["shell", "input", "keyevent", "KEYCODE_BACK"]);
    await delay(500);
    assert.equal(await evaluate("!!document.querySelector('.operation-error')"), false);
    steps.push({ name: "native-document-picker-and-cancel", state: await state() });
  } else {
    const imported = await state();
    assert.match(imported.text, /移动端媒体与资源导入尚未实现/);
    capture("unsupported-import"); steps.push({ name: "honest-unsupported-import", state: imported });
    await touch(".operation-error button", "×");
    assert.equal(await evaluate("!!document.querySelector('.operation-error')"), false);
    steps.push({ name: "dismiss-import-error", state: await state() });
  }
  device(["shell", "input", "keyevent", "KEYCODE_HOME"]);
  await delay(500);
  writeFileSync(join(output, "resume.txt"), device(["shell", "am", "start", "-W", "-n", "com.nanomusic.player/.MainActivity"]));
  await delay(700);
  capture("resumed-home"); steps.push({ name: "background-resume", state: await state() });
  await delay(1000);
  assert.equal(device(["shell", "pidof", "com.nanomusic.player"]).toString().trim(), pid);
  const errors = events.filter(event => event.method === "Runtime.exceptionThrown" || event.params?.type === "error" || event.params?.entry?.level === "error");
  assert.deepEqual(errors, [], "Unhandled JavaScript or console errors occurred");
  writeFileSync(join(output, "webview-smoke.json"), JSON.stringify({ status: "PASS", capturedAt: new Date().toISOString(), pid, steps, events, errors }, null, 2));
  console.log(`On-device WebView smoke passed (${steps.length} steps): ${output}`);
} catch (error) {
  writeFileSync(join(output, "webview-smoke.json"), JSON.stringify({ status: "FAIL", error: String(error), steps, events }, null, 2));
  throw error;
} finally {
  socket?.close();
  device(["forward", "--remove", `tcp:${forwarding}`]);
}
