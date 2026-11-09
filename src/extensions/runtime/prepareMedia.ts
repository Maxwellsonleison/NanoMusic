import { THEME_LIMITS as L } from "../contracts/theme.ts";
import { ThemeError } from "../contracts/errors.ts";
// Trusted host probe: browser decode must succeed before a visual is shown.
export function prepareThemeMedia(
  url: string,
  mime: string,
  signal: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ThemeError("CANCELLED", "media", "preparation cancelled"));
      return;
    }
    const video = mime.startsWith("video/")
      ? document.createElement("video")
      : undefined;
    const image = video ? undefined : new Image();
    let settled = false;
    const finish = (error?: ThemeError) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", cancel);
      if (video) {
        video.onloadeddata = video.onerror = null;
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
      if (image) {
        image.onerror = null;
        image.removeAttribute("src");
      }
      if (error) reject(error);
      else resolve();
    };
    const cancel = () =>
      finish(new ThemeError("CANCELLED", "media", "preparation cancelled"));
    signal.addEventListener("abort", cancel, { once: true });
    const fail = () =>
      finish(
        new ThemeError(
          "RUNTIME_FAILED",
          "media",
          "browser media decode failed",
        ),
      );
    if (video) {
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      video.onerror = fail;
      video.onloadeddata = () => {
        if (
          !video.videoWidth ||
          video.videoWidth > L.videoWidth ||
          video.videoHeight > L.videoHeight
        )
          fail();
        else finish();
      };
      video.src = url;
      video.load();
    } else {
      image!.onerror = fail;
      image!.src = url;
      void image!.decode().then(() => finish(), fail);
    }
  });
}
