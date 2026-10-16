// Separate boundary QA module, never imported by the ordinary application.
import { invoke } from "@tauri-apps/api/core";
import { WeakControlWitness } from "./nativeControlWitness";
declare const __NATIVE_BOUNDARY_RECEIPTS__: boolean;
if (!import.meta.env.PROD || !__NATIVE_BOUNDARY_RECEIPTS__)
  throw Error("Explicit production boundary QA build required");
const frameIds = new WeakMap<HTMLIFrameElement, number>();
const imageWitness = new WeakControlWitness();
const imageDecode = HTMLImageElement.prototype.decode;
let decodeCalls = 0, decoded = 0, decodeFailures = 0;
const succeeded = () => { decoded++; dirty = true; if (decoded % 128 === 0) flush(); };
const failed = () => { decodeFailures++; dirty = true; flush(); };
HTMLImageElement.prototype.decode = function(this: HTMLImageElement) {
  imageWitness.remember(this, {type:"host-preflight-image"});
  decodeCalls++;
  const promise = Reflect.apply(imageDecode,this,[]);
  // Static callbacks retain no image or source URL; original promise returned.
  void promise.then(succeeded,failed);
  return promise;
};
let nextId = 0, pending = false, dirty = false;
const history: Record<string, unknown>[] = [];
window.addEventListener("nano-p4-boundary-checkpoint", () => {dirty = true; flush();});
function flush() {
  if (pending || !dirty) return;
  pending = true; dirty = false;
  const contents = Array.from(new TextEncoder().encode(JSON.stringify({
    scope: "Owned current external frame callbacks; decoded nominal payload and weak Image witnesses, not exact cache bytes or pure JS heap",
    hostPreflight:{decodeCalls,decoded,decodeFailures,images:imageWitness.snapshot(value=>({connected:value instanceof HTMLImageElement && value.isConnected}))},
    history,
  }, null, 2)));
  void invoke("write_acceptance_artifact", {sceneId:"native-boundary", fileName:"resource-receipts.json", contents})
    .finally(() => { pending = false; if (dirty) flush(); });
}
window.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "nano-p4-unique-resources" || data.version !== 1) return;
  const frame = Array.from(document.querySelectorAll("iframe")).find(f => f.contentWindow === event.source);
  if (!frame || !frame.isConnected) return;
  const names = ["loaded","failed","unique","nominalUniqueRgbaBytes","liveImageElements","attachedImages","elapsedMs","transferBodyBytes"];
  if (names.some(n => !Number.isFinite(data[n]) || data[n] < 0) ||
      data.loaded + data.failed > 160 || data.unique > 128 || data.attachedImages > 1 ||
      data.nominalUniqueRgbaBytes > 536870912 || typeof data.phase !== "string" || data.phase.length > 64) return;
  let id = frameIds.get(frame);
  if (!id) {id = ++nextId; frameIds.set(frame,id);}
  // Only scalar copies escape this synchronous task; no frame/Window DOM owner
  // is captured by the asynchronous writer or retained in a report.
  history.push({at:Date.now(),frameId:id,phase:data.phase,...Object.fromEntries(names.map(n=>[n,data[n]]))});
  if (history.length > 512) history.shift();
  dirty = true; flush();
});
