/** Preserve the host filesystem spelling before Tauri encodes the asset URL.
 * Windows paths keep their existing separator contract. macOS/Linux paths
 * must not contain synthetic backslashes or repeat an absolute asset root. */
export function sceneCacheAssetPath(rootDir: string, assetPath: string): string {
  if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(assetPath)) return assetPath;
  if (rootDir.startsWith("/")) {
    if (assetPath.startsWith("/")) return assetPath;
    return `${rootDir.replace(/\/+$/, "")}/${assetPath.replaceAll("\\", "/")}`;
  }
  return `${rootDir}\\${assetPath.replaceAll("/", "\\")}`;
}
