import { runtimePlatform, type RuntimePlatform } from "./platform.ts";

export function playerPresentation(platform: RuntimePlatform = runtimePlatform()) {
  const android = platform === "android";
  return { android, topLyricActions: !android, moreMenu: !android, fullscreenButton: !android,
    inlineLyricActions: android, independentWallpaperPlayback: android };
}
