import type { PluginManifest } from "./plugin.ts";

export type SettingValue = boolean | number | string;
export type ThemeSettings = Readonly<Record<string, SettingValue>>;
export type ThemeFile = Readonly<{
  path: string;
  size: number;
  mime: string;
  hash: string;
  text?: string;
  width?: number;
  height?: number;
  fps?: number;
}>;
export type InspectedThemePackage = Readonly<{
  digest: string;
  files: readonly ThemeFile[];
  plugin?: PluginManifest;
  archivedFormat?: 1 | 2;
}>;
