// Parent side of the compatibility bridge for bounded snapshots and pointer activity.
export function connectLegacyWebChannel(
  frame: HTMLIFrameElement,
  nonce: string,
  onReady: () => void,
  onPointerActivity?: () => void,
) {
  let port: MessagePort | undefined,
    sequence = 0,
    disposed = false;
  let rendersLyrics = false;
  const handshake = (event: MessageEvent) => {
    if (
      disposed ||
      port ||
      event.source !== frame.contentWindow ||
      event.data?.type !== "nano-visual-ready" ||
      event.data?.version !== 1 ||
      event.data?.nonce !== nonce ||
      event.ports.length
    )
      return;
    const channel = new MessageChannel();
    port = channel.port1;
    rendersLyrics = event.data.rendersLyrics === true;
    // A pointer notification only keeps the player's controls visible.
    let lastActivity = -Infinity;
    port.onmessage = (event) => {
      if (disposed || event.data !== "pointer-activity") return;
      const now = performance.now();
      if (now - lastActivity < 100) return;
      lastActivity = now;
      onPointerActivity?.();
    };
    port.start();
    frame.contentWindow!.postMessage(
      { type: "nano-visual-connect", version: 1, nonce },
      "*",
      [channel.port2],
    );
    window.removeEventListener("message", handshake);
    onReady();
  };
  window.addEventListener("message", handshake);
  return {
    get connected() { return Boolean(port); },
    get rendersLyrics() { return rendersLyrics; },
    send(message: object) {
      if (!port || disposed) return;
      const value = { ...message, version: 1, sequence: ++sequence };
      if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 65536)
        return;
      port.postMessage(value);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener("message", handshake);
      port?.close();
      port = undefined;
    },
  };
}
