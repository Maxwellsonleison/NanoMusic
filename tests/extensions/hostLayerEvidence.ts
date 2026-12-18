export function layers(effect = false, lyrics = false) {
  return {
    playbackLayers: Number(effect) + Number(lyrics),
    effectLayers: Number(effect), lyricLayers: Number(lyrics),
    currentLyrics: Number(lyrics), effectCanvases: Number(effect),
    effectCanvas: effect, effectCanvasId: effect ? 7 : null,
  };
}
