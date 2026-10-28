// Physical-device test helpers. All interactions target the installed WebView or Android UI.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const binary = join(process.env.ANDROID_HOME || join(process.env.HOME, "Library/Android/sdk"), "platform-tools/adb");
const devices = execFileSync(binary, ["devices"]).toString().split("\n").filter(line => /^\S+\s+device$/.test(line.trim())).map(line => line.split(/\s+/)[0]);
const serial = process.env.ANDROID_SERIAL || (devices.length === 1 ? devices[0] : undefined);
if (!serial || !devices.includes(serial)) throw Error("Select one authorized physical Android device");
export const adb = (args, options = {}) => execFileSync(binary, ["-s", serial, ...args], { timeout: 15000, maxBuffer: 16 * 1024 * 1024, ...options });
export const capture = path => writeFileSync(path, adb(["exec-out", "screencap", "-p"]));
export function nativeNodes() {
  adb(["shell", "uiautomator", "dump", "/data/local/tmp/nanomusic-ui.xml"]);
  const xml = adb(["exec-out", "cat", "/data/local/tmp/nanomusic-ui.xml"]);
  return JSON.parse(execFileSync("python3", ["-c", "import sys,json,xml.etree.ElementTree as E; print(json.dumps([n.attrib for n in E.fromstring(sys.stdin.read()).iter('node')],ensure_ascii=False))"], { input: xml, maxBuffer: 8 * 1024 * 1024 }));
}
export function touchNative(predicate) {
  const node = nativeNodes().find(predicate);
  if (!node) throw Error("Native Android UI target not found");
  const bounds = node.bounds.match(/\d+/g).map(Number);
  adb(["shell", "input", "tap", String((bounds[0] + bounds[2]) / 2 | 0), String((bounds[1] + bounds[3]) / 2 | 0)]);
  return node;
}

// Resolve the installed Scene instance through its explicit diagnostic closure,
// without assuming Vite's minified variable names or running a pixel trace.
export async function sceneRuntimeObject(call) {
  const f = await call('Runtime.evaluate', { expression: 'window.__nanomusicSetSceneUserProperties' });
  if (!f.result?.objectId) throw Error('Scene diagnostic function unavailable');
  const p = await call('Runtime.getProperties', { objectId: f.result.objectId });
  const scopes = p.internalProperties?.find(p => p.name === '[[Scopes]]');
  if (!scopes?.value?.objectId) throw Error('Scene diagnostic closure unavailable');
  const entries = await call('Runtime.getProperties', { objectId: scopes.value.objectId });
  for (const scope of entries.result.filter(p => p.value?.objectId)) {
    const props = await call('Runtime.getProperties', { objectId: scope.value.objectId });
    for (const candidate of props.result.filter(p => p.value?.type === 'object' && p.value?.objectId)) {
      const test = await call('Runtime.callFunctionOn', { objectId: candidate.value.objectId, returnByValue: true,
        functionDeclaration: 'function(){return typeof this.patchUserPropertyValues === "function" && typeof this.getSceneScriptHealth === "function"}' });
      if (test.result?.value) return candidate.value.objectId;
    }
  }
  throw Error('Active SceneRuntime instance unavailable');
}
export async function withAndroidWebview(work, { timeoutMs = 15000 } = {}) {
  const pid = adb(["shell", "pidof", "com.nanomusic.player"]).toString().trim();
  const port = adb(["forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`]).toString().trim();
  let socket; const pending = new Map(); const observers = new Set(); let id = 0;
  try {
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = pages.find(p => p.title === "NanoMusic");
    if (!page) throw Error("Installed NanoMusic WebView not found");
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
    socket.addEventListener("message", event => { const response = JSON.parse(event.data); if (response.id) { pending.get(response.id)?.(response); pending.delete(response.id); } else for (const observer of observers) observer(response); });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const request = ++id;
      const timeout = setTimeout(() => { pending.delete(request); reject(Error(`Timed out: ${method}`)); }, timeoutMs);
      pending.set(request, response => { clearTimeout(timeout); response.error ? reject(Error(JSON.stringify(response.error))) : resolve(response.result); });
      socket.send(JSON.stringify({ id: request, method, params }));
    });
    const evaluate = async expression => {
      const result = await call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    const touch = async (selector, text = "") => {
      const point = await evaluate(`(() => { const e=[...document.querySelectorAll(${JSON.stringify(selector)})].find(e=>e.innerText.includes(${JSON.stringify(text)})); if(!e) throw Error('Missing touch target'); e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
      await call("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await call("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await delay(400);
    };
    const onEvent = observer => { observers.add(observer); return () => observers.delete(observer); };
    return await work({ pid, evaluate, touch, call, onEvent, adb, capture });
  } finally {
    socket?.close();
    try { adb(["forward", "--remove", `tcp:${port}`]); }
    catch { console.warn("ADB connection changed during devtools cleanup; preserve the captured test evidence."); }
  }
}
