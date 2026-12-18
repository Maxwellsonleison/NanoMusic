import type { hostLayers } from "../../src/dev/hostLayerProbe";
type Layers = ReturnType<typeof hostLayers>;
type Snapshot = Layers & {
  videosWithSource: number; detachedPlayingVideos: number; subscriptions: number;
  timers: number; raf: number; objectUrls: number; canvases: number; iframes: number;
};
export function matchesLayers(s: Layers, effect: boolean, lyrics: boolean): boolean;
export function effectPlaying(s: Snapshot, initial: Snapshot): boolean;
export function hostCoreReleased(s: Snapshot): boolean;
export function coreReleased(s: Snapshot): boolean;
