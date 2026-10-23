// Separate boundary QA module, never imported by the ordinary application.
import { invoke } from "@tauri-apps/api/core";
import { WeakControlWitness } from "./nativeControlWitness";
declare const __NATIVE_BOUNDARY_RECEIPTS__: boolean;
if (!import.meta.env.PROD || !__NATIVE_BOUNDARY_RECEIPTS__)
  throw Error("Explicit production boundary QA build required");
const frameIds = new WeakMap<HTMLIFrameElement, number>();
const imageWitness = new WeakControlWitness();
const effectWitness = new WeakControlWitness();
const effectDraws = new WeakMap<HTMLCanvasElement, { arcs: number; completeFrames2048: number; maximumArcs: number; maximumWidth: number; maximumHeight: number }>();
// Keep scalar draw receipts after natural DOM collection without retaining
// the canvas or its context. This registry belongs only to this finite QA run.
const effectRecords = new Map<number, NonNullable<ReturnType<typeof effectDraws.get>>>();
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement, ...args: unknown[]) {
  const context = Reflect.apply(getContext, this, args);
  if (args[0] === "2d" && context && this.closest("[data-plugin-effect]") && !effectDraws.has(this)) {
    const state = { arcs: 0, completeFrames2048: 0, maximumArcs: 0, maximumWidth: 0, maximumHeight: 0 };
    effectDraws.set(this, state);
    effectRecords.set(effectWitness.remember(this, { type: "actual-additive-draw" }), state);
    const ctx = context as CanvasRenderingContext2D, arc = ctx.arc, clear = ctx.clearRect;
    ctx.arc = function(...values: Parameters<typeof arc>) {
      Reflect.apply(arc, this, values); state.arcs++;
    };
    ctx.clearRect = function(...values: Parameters<typeof clear>) {
      if (state.arcs === 2048) state.completeFrames2048++;
      state.maximumArcs = Math.max(state.maximumArcs, state.arcs); state.arcs = 0;
      state.maximumWidth = Math.max(state.maximumWidth, this.canvas.width);
      state.maximumHeight = Math.max(state.maximumHeight, this.canvas.height);
      return Reflect.apply(clear, this, values);
    };
  }
  return context;
} as typeof getContext;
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
    effectDraws: effectWitness.snapshot(value => {
      const canvas = value as HTMLCanvasElement;
      return { connected: canvas.isConnected, width: canvas.width, height: canvas.height };
    }).map(row => ({ ...effectRecords.get(row.id), ...row })),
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
