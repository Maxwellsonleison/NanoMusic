/** Runtime platform boundary; desktop-only file operations remain explicit. */
export type RuntimePlatform = "android" | "ios" | "windows" | "macos" | "other";

export function runtimePlatform(userAgent = navigator.userAgent): RuntimePlatform {
  if (/Android/i.test(userAgent)) return "android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "ios";
  if (/Windows/i.test(userAgent)) return "windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "macos";
  return "other";
}

export function requireDesktopFileAccess() {
  if (["android", "ios"].includes(runtimePlatform())) {
    throw new Error("此桌面文件操作尚未接入移动端，请使用音乐导入或资源目录导入入口。");
  }
}
