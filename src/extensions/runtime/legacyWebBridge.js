// Injected into legacy sandbox pages by the resource server. No Tauri or host command API.
(() => {
  const nonce = __NANO_VISUAL_NONCE__,
    version = 1,
    listeners = {},
    last = {};
  let port;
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
        deliver("mediaStatus", { enabled: true });
        deliver("mediaProperties", message.properties);
        deliver("mediaPlayback", { state: message.playing ? 1 : 2 });
        deliver("mediaTimeline", message.timeline);
        if (message.thumbnail) deliver("mediaThumbnail", message.thumbnail);
      }
    };
    port.start();
  };
  window.addEventListener("message", handshake);
  window.addEventListener("pagehide", () => port?.close(), { once: true });
  window.parent.postMessage({ type: "nano-visual-ready", version, nonce }, "*");
})();
