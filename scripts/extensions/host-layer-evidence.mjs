// Shared by the browser probes and the offline verdicts. Missing observations
// never mean zero. A live buffer needs a positive identity and nonzero size.
export function matchesLayers(s, effect, lyrics) {
  return !!s && s.playbackLayers === Number(effect) + Number(lyrics) &&
    s.effectLayers === Number(effect) && s.lyricLayers === Number(lyrics) &&
    s.effectCanvases === Number(effect) && s.effectCanvas === effect &&
    (effect ? Number.isSafeInteger(s.effectCanvasId) && s.effectCanvasId > 0 : s.effectCanvasId === null) &&
    s.currentLyrics === Number(lyrics);
}

// The isolated fixture keeps just its WAV object URL up to final teardown.
export function hostCoreReleased(s) {
  return matchesLayers(s, false, false) && s.objectUrls === 1 &&
    ["canvases", "iframes", "videosWithSource", "detachedPlayingVideos", "subscriptions"]
      .every(k => s[k] === 0);
}

export function coreReleased(s) {
  return hostCoreReleased(s) && s.timers === 0 && s.raf === 0;
}

export function effectPlaying(s, initial) {
  return matchesLayers(s, true, false) && s.effectCanvasId === initial?.effectCanvasId &&
    s.subscriptions === 1 && s.canvases === 1 && s.iframes === 0 &&
    s.videosWithSource === 0 && s.detachedPlayingVideos === 0 && s.objectUrls === 1 &&
    ["timers", "raf"].every(k => Number.isSafeInteger(s[k]) && s[k] >= 0 && s[k] <= initial[k]);
}
