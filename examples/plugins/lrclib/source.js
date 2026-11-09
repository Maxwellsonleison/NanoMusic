(() => {
  function label(value) {
    if (typeof value !== "string") return "";
    // At most 512 UTF-8 bytes, with no control characters or unpaired surrogates.
    return Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/gu, " ").trim())
      .slice(0, 128).join("");
  }

  return {
    activate() {
      return true;
    },
    async "lyrics.search"({ artist, title, album }, { network }) {
      const maxResults = 20;
      const words = [title, artist, album].filter(Boolean).join(" ");
      const body = await network.get("https://lrclib.net/api/search?q=" + encodeURIComponent(words));
      const records = JSON.parse(body);
      if (!Array.isArray(records)) throw "SOURCE_UNAVAILABLE";
      const matches = [];
      for (const record of records) {
        if (!record || !Number.isSafeInteger(record.id) || record.id <= 0 ||
          typeof record.syncedLyrics !== "string" || !record.syncedLyrics.trim()) continue;
        const candidateTitle = label(record.trackName);
        if (!candidateTitle) continue;
        matches.push({
          title: candidateTitle,
          artist: label(record.artistName),
          album: label(record.albumName),
          durationMs: Number.isFinite(record.duration) && record.duration > 0 && record.duration <= 86400
            ? Math.round(record.duration * 1000) : null,
          sourceData: { id: record.id },
        });
        if (matches.length === maxResults) break;
      }
      return matches;
    },
    async "lyrics.fetch"({ sourceData, sourceDataVersion }, { network }) {
      if (sourceDataVersion !== 1 || !Number.isSafeInteger(sourceData.id) || sourceData.id <= 0) {
        throw "SOURCE_UNAVAILABLE";
      }
      const body = await network.get("https://lrclib.net/api/get/" + sourceData.id);
      const record = JSON.parse(body);
      if (typeof record?.syncedLyrics !== "string" || !record.syncedLyrics.trim()) throw "SOURCE_UNAVAILABLE";
      return { format: "lrc", content: record.syncedLyrics };
    }
  };
})()
