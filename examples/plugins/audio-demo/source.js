(() => {
  const id = "t-rex-roar";
  const url = "https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3";
  const original = { id: "original", label: "Original", format: "mp3" };

  function prepare({ mediaId, qualityId, format, sourceData, sourceDataVersion }) {
    if (mediaId !== id || qualityId !== original.id || format !== original.format ||
        sourceDataVersion !== 1 || sourceData.id !== id) {
      throw "SOURCE_UNAVAILABLE";
    }
    return { mediaId, qualityId, format, streamKey: id, url };
  }

  return {
    activate() { return true; },
    "download.resolve"({ input }) {
      const accepted = input === id || input === url;
      return { items: accepted ? [{
        mediaId: id, title: "T. rex roar", artist: "MDN sample", sourceData: { id },
        qualities: [original],
      }] : [] };
    },
    "download.prepare": prepare,
    "download.refresh": prepare,
  };
})()
