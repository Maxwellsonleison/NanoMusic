/** WKWebView keeps async ImageFrameWorkQueue workers alive across detached
 * cached posters. Repeated picker/browse visits can exhaust libdispatch's
 * thread limit. Keep Mac display images on the synchronous decode path;
 * lazy/viewport loading still bounds when pixels are requested. */
export function imageDecodingMode(platform = typeof navigator === "undefined" ? "" : navigator.platform): "sync" | "async" {
  return /^Mac/i.test(platform) ? "sync" : "async";
}
