import { sceneMediaRepresentativeColor } from "../../lib/scene/sceneMediaTextures.ts";
import type { LyricLine } from "../../types";

// Leave room for the message envelope in the bridge's 64 KiB limit.
const payloadLimit = 60 * 1024;

export function legacyWebLyrics(lines: readonly LyricLine[]) {
  const snapshot = [];
  const encoder = new TextEncoder();
  let size = 0;
  for (const { time, text } of lines) {
    if (!Number.isFinite(time) || time < 0) continue;
    const line = { time, text };
    size += encoder.encode(JSON.stringify(line)).length + 1;
    if (size > payloadLimit) return undefined;
    snapshot.push(line);
  }
  return snapshot;
}

export const emptyLegacyWebArtwork = {
  thumbnail: "data:image/png;base64,",
  primaryColor: "#000000",
  secondaryColor: "#000000",
  tertiaryColor: "#000000",
  textColor: "#000000",
  highContrastColor: "#000000",
};

function hexColor(color: readonly number[]) {
  return "#" + color.map(channel => Math.round(channel * 255).toString(16).padStart(2, "0")).join("");
}

export function loadLegacyWebArtwork(url: string, onLoad: (artwork: typeof emptyLegacyWebArtwork) => void) {
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.onload = () => {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context || !image.naturalWidth || !image.naturalHeight) return;
    try {
      for (const maxSize of [160, 96]) {
        const scale = Math.min(1, maxSize / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const thumbnail = canvas.toDataURL("image/png");
        if (thumbnail.length > payloadLimit || !thumbnail.startsWith("data:image/png;base64,")) continue;

        canvas.width = canvas.height = 16;
        context.drawImage(image, 0, 0, 16, 16);
        const pixels = context.getImageData(0, 0, 16, 16).data;
        const primary = sceneMediaRepresentativeColor(pixels);
        const secondary = sceneMediaRepresentativeColor(pixels.subarray(0, pixels.length / 2));
        const tertiary = sceneMediaRepresentativeColor(pixels.subarray(pixels.length / 2));
        const [r, g, b] = primary.map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
        const highContrastColor = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#FFFFFF";
        onLoad({
          thumbnail,
          primaryColor: hexColor(primary),
          secondaryColor: hexColor(secondary),
          tertiaryColor: hexColor(tertiary),
          textColor: highContrastColor,
          highContrastColor,
        });
        return;
      }
    } catch {
      // The frame already has the empty thumbnail when a cover cannot be read.
    }
  };
  image.src = url;
  return () => {
    image.onload = null;
    image.removeAttribute("src");
  };
}
