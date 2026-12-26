import { imageDecodingMode } from "./lib/imageDecodePolicy";
import type { CSSProperties } from "react";

function heroCoverWallStyle(index: number, total: number) {
  const random = (salt: number) => {
    const value = Math.sin((index + 1) * 12.9898 + salt * 78.233) * 43758.5453;
    return value - Math.floor(value);
  };
  const columns = Math.max(3, Math.ceil(Math.sqrt(total * 2)));
  const rows = Math.max(1, Math.ceil(total / columns));
  const column = index % columns;
  const row = Math.floor(index / columns);
  const x = Math.max(-2, Math.min(91, column / Math.max(1, columns - 1) * 88 + (random(1) - 0.5) * 4));
  const y = Math.max(-3, Math.min(77, row / Math.max(1, rows - 1) * 76 + (random(2) - 0.5) * 6));
  const size = Math.round(Math.max(48, Math.min(112, 100 - total * 0.5 + random(3) * 32)));
  const tilt = ((random(4) - 0.5) * 7).toFixed(1);
  return { "--hero-x": `${x.toFixed(1)}%`, "--hero-y": `${y.toFixed(1)}%`, "--hero-size": `${size}px`, "--hero-tilt": `${tilt}deg`, "--hero-layer": String(index + 1) } as CSSProperties;
}

export default function HomeCoverCollage({ coverUrls, label }: { coverUrls: string[]; label: string }) {
  return (
    <div className={coverUrls.length > 5 ? "hero-cover-collage is-dense" : "hero-cover-collage"} aria-label={label}>
      {coverUrls.map((coverUrl, index) => (
        <img
          src={coverUrl}
          alt=""
          key={coverUrl}
          className={`hero-cover hero-cover-${index + 1}`}
          style={coverUrls.length > 5 ? heroCoverWallStyle(index, coverUrls.length) : undefined}
          loading="eager"
          decoding={imageDecodingMode()}
        />
      ))}
    </div>
  );
}
