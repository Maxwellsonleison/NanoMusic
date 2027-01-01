// Injected into legacy sandbox pages by the resource server. No Tauri or host command API.
(() => {
  // An opaque sandbox origin throws even on "typeof localStorage". Keep
  // preferences scoped to this document without granting same-origin access.
  for (const name of ["localStorage", "sessionStorage"]) {
    try {
      if (window[name]) continue;
    } catch { /* No browser storage in a sandboxed iframe. */ }
    const entries = new Map();
    Object.defineProperty(window, name, { configurable: true, value: {
      get length() { return entries.size; },
      key: (index) => [...entries.keys()][index] ?? null,
      getItem: (key) => entries.get(String(key)) ?? null,
      setItem: (key, value) => { entries.set(String(key), String(value)); },
      removeItem: (key) => { entries.delete(String(key)); },
      clear: () => entries.clear(),
    } });
  }
  const nonce = __NANO_VISUAL_NONCE__,
    version = 1,
    listeners = {},
    last = {};
  let port, mediaPropertiesKey;
  const deliver = (name, value) => {
    last[name] = value;
    try {
      listeners[name]?.(value);
    } catch (error) {
      console.error("[NanoMusic wallpaper bridge]", error);
    }
  };
  for (const [api, name] of Object.entries({
    Audio: "audio",
    MediaStatus: "mediaStatus",
    MediaProperties: "mediaProperties",
    MediaPlayback: "mediaPlayback",
    MediaTimeline: "mediaTimeline",
    MediaThumbnail: "mediaThumbnail",
  })) {
    window[`wallpaperRegister${api}Listener`] = (fn) => {
      if (typeof fn !== "function") return;
      listeners[name] = fn;
      if (last[name] !== undefined) deliver(name, last[name]);
    };
  }
  window.wallpaperMediaIntegration = Object.freeze({
    PLAYBACK_STOPPED: 0,
    PLAYBACK_PLAYING: 1,
    PLAYBACK_PAUSED: 2,
  });
  // Web visuals may opt into rendering the player's timed lyrics at startup.
  window.nanoMusicRegisterLyricsListener = (fn) => {
    if (typeof fn !== "function") return;
    listeners.lyrics = fn;
    if (last.lyrics !== undefined) deliver("lyrics", last.lyrics);
  };
  const handshake = (event) => {
    if (
      port ||
      event.source !== window.parent ||
      event.data?.type !== "nano-visual-connect" ||
      event.data?.version !== version ||
      event.data?.nonce !== nonce ||
      event.ports.length !== 1
    )
      return;
    port = event.ports[0];
    window.removeEventListener("message", handshake);
    let lastSequence = 0,
      received = 0,
      start = performance.now();
    port.onmessage = (event) => {
      const message = event.data;
      if (
        !message ||
        message.version !== version ||
        !Number.isSafeInteger(message.sequence) ||
        message.sequence <= lastSequence
      )
        return;
      if (performance.now() - start >= 1000) {
        received = 0;
        start = performance.now();
      }
      if (++received > 64) return;
      let size;
      try {
        size = new TextEncoder().encode(JSON.stringify(message)).length;
      } catch {
        return;
      }
      if (size > 65536) return;
      lastSequence = message.sequence;
      if (
        message.type === "audio" &&
        Array.isArray(message.value) &&
        message.value.length === 128 &&
        message.value.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)
      )
        deliver("audio", message.value);
      if (message.type === "media") {
        if (!last.mediaStatus) deliver("mediaStatus", { enabled: true });
        const propertiesKey = JSON.stringify(message.properties);
        const trackChanged = message.trackChanged === true || mediaPropertiesKey !== propertiesKey;
        if (trackChanged) {
          mediaPropertiesKey = propertiesKey;
          deliver("mediaProperties", message.properties);
        }
        const state = message.playing ? 1 : message.hasTrack === false ? 0 : 2;
        if (last.mediaPlayback?.state !== state) deliver("mediaPlayback", { state });
        // A wallpaper can reset its own clock on a track event. Republish the
        // timeline after that event even if two tracks have the same timing.
        const timeline = message.timeline;
        if (timeline && (trackChanged || last.mediaTimeline?.position !== timeline.position ||
            last.mediaTimeline?.duration !== timeline.duration)) {
          deliver("mediaTimeline", timeline);
        }
      }
      if (message.type === "artwork") deliver("mediaThumbnail", message.value);
      if (message.type === "lyrics") deliver("lyrics", { lines: message.lines, offset: message.offset });
    };
    port.start();
    // Native pointer events stay inside the iframe. Let the player reset its overlay timer.
    let lastActivity = -Infinity;
    const reportPointerActivity = (event) => {
      if (!event.isTrusted) return;
      const now = performance.now();
      if (now - lastActivity < 100) return;
      lastActivity = now;
      port.postMessage("pointer-activity");
    };
    window.addEventListener("pointermove", reportPointerActivity, { capture: true, passive: true });
    window.addEventListener("pointerdown", reportPointerActivity, { capture: true, passive: true });
  };
  window.addEventListener("message", handshake);
  window.addEventListener("pagehide", () => port?.close(), { once: true });
  const ready = () => window.parent.postMessage({
    type: "nano-visual-ready", version, nonce, rendersLyrics: Boolean(listeners.lyrics),
  }, "*");
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", ready, { once: true });
  } else {
    ready();
  }
})();
