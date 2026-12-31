import bilibiliIconUrl from "../../../examples/plugins/bilibili-audio/icon.png";
import daylightIconUrl from "../../../examples/plugins/daylight/icon.png";
import { themeManager, type ManagerSnapshot } from "../manager/themeManager";

export type InternalPluginKind = "theme" | "playback" | "lyrics" | "audio";

export type InternalPluginDescriptor = {
  id: string;
  version: string;
  name: Readonly<Record<string, string>>;
  description: Readonly<Record<string, string>>;
  author: string;
  license: string;
  kinds: readonly InternalPluginKind[];
  iconUrl: string;
  available: (snapshot: ManagerSnapshot) => boolean;
  inspect: () => ReturnType<typeof themeManager.inspectBundledBilibili>;
};

export const INTERNAL_PLUGINS: readonly InternalPluginDescriptor[] = [
  {
    id: "com.example.nanomusic.bilibili-audio",
    version: "1.1.0",
    name: { "zh-CN": "哔哩哔哩音频", en: "Bilibili Audio" },
    description: {
      "zh-CN": "支持 BV 号、AV 号、视频链接及 b23.tv 分享链接，解析哔哩哔哩公开音轨。",
      en: "Find public Bilibili audio tracks by BV or AV ID, video URL or b23.tv share link.",
    },
    author: "NanoMusic",
    license: "CC0-1.0",
    kinds: ["audio"],
    iconUrl: bilibiliIconUrl,
    available: (snapshot) => snapshot.runtime?.bundledBilibiliPackage === "com.example.nanomusic.bilibili-audio",
    inspect: () => themeManager.inspectBundledBilibili(),
  },
  {
    id: "com.example.nanomusic.daylight",
    version: "1.0.0",
    name: { "zh-CN": "晴昼浅色", en: "Daylight" },
    description: {
      "zh-CN": "通透明净的浅色纸感界面，搭配柔和靛青强调色。",
      en: "A crisp alabaster light interface theme with refined indigo accents.",
    },
    author: "NanoMusic",
    license: "CC0-1.0",
    kinds: ["theme"],
    iconUrl: daylightIconUrl,
    available: (snapshot) => snapshot.runtime?.bundledDaylightPackage === "com.example.nanomusic.daylight",
    inspect: () => themeManager.inspectBundledDaylight(),
  },
];

export function isInternalPlugin(id: string): boolean {
  return INTERNAL_PLUGINS.some((plugin) => plugin.id === id);
}

export function listAvailableInternalPlugins(snapshot: ManagerSnapshot): InternalPluginDescriptor[] {
  const installedIds = new Set(snapshot.state.packages.map((entry) => entry.id));
  return INTERNAL_PLUGINS.filter((plugin) => plugin.available(snapshot) && !installedIds.has(plugin.id));
}

export function hasEnabledDownloadPlugin(snapshot: ManagerSnapshot): boolean {
  if (snapshot.state.safeMode || snapshot.readOnly) return false;
  return snapshot.state.packages.some((entry) => {
    if (!entry.api2 || !entry.current) return false;
    const manifest = snapshot.reports[entry.current]?.plugin;
    const isDownload = Boolean(manifest?.contributions.some((item) => item.type === "source.download"));
    if (!isDownload) return false;
    // Keep the Downloads entry accessible while enabled or when paused by a runtime fault
    // so users can inspect existing tasks and see why the source stopped; only hide when
    // the user explicitly disabled or uninstalled it.
    return entry.enabled || entry.quarantined || entry.sourceRetry;
  });
}
