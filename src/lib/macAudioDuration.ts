// WKWebView can estimate variable-bitrate Ogg duration from byte length. The
// indexed local duration comes from the container's granule/sample count.
export function macAudioDuration(browserDuration: number, track?: { nativePath?: string; duration?: number }) {
  if (/\.ogg$/i.test(track?.nativePath ?? "") && Number.isFinite(track?.duration) && (track?.duration ?? 0) > 0) return track!.duration!;
  return Number.isFinite(browserDuration) && browserDuration > 0 ? browserDuration : 0;
}
