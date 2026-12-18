import { matchesLayers } from "../../scripts/extensions/host-layer-evidence.mjs";
export { matchesLayers, effectPlaying, coreReleased } from "../../scripts/extensions/host-layer-evidence.mjs";

// Test-only observations. Weak identities detect a remount without pinning a
// detached canvas for the duration of a soak.
const identities = new WeakMap<HTMLCanvasElement, number>();
let sequence = 0;

export function hostLayers() {
  const effects = document.querySelectorAll("[data-plugin-effect]");
  const lyrics = document.querySelectorAll("[data-plugin-lyrics]");
  const canvases = document.querySelectorAll<HTMLCanvasElement>("[data-plugin-effect] canvas");
  const canvas = canvases[0];
  if (canvas && !identities.has(canvas)) identities.set(canvas, ++sequence);
  return {
    playbackLayers: effects.length + lyrics.length,
    effectLayers: effects.length,
    lyricLayers: lyrics.length,
    effectCanvases: canvases.length,
    effectCanvasId: canvas ? identities.get(canvas)! : null,
    effectCanvas: !!canvas && canvas.width > 0 && canvas.height > 0,
    currentLyrics: document.querySelectorAll('[data-plugin-lyrics] [data-current="true"]').length,
  };
}

// Retain just the current pair until cleanup. GC removing the last WeakRef
// must never count as evidence that the backing store was explicitly cleared.
export function captureRelease() {
  const layers = [...document.querySelectorAll("[data-plugin-effect],[data-plugin-lyrics]")];
  const canvases = [...document.querySelectorAll<HTMLCanvasElement>("[data-plugin-effect] canvas")];
  return () => {
    if (layers.some(layer => layer.isConnected) ||
        canvases.some(canvas => canvas.isConnected || canvas.width || canvas.height) ||
        !matchesLayers(hostLayers(), false, false)) throw Error("Host playback layer still allocated");
  };
}
