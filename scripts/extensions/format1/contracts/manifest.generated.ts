export type FilePath = string;
export type SettingField =
  | {
      id: LocalId;
      label: Locale;
      type: "boolean";
      default: boolean;
    }
  | {
      id: LocalId;
      label: Locale;
      type: "number";
      default: number;
      min: number;
      max: number;
      step: number;
    }
  | {
      id: LocalId;
      label: Locale;
      type: "enum";
      default: string;
      /**
       * @minItems 1
       * @maxItems 16
       */
      options: string[];
    }
  | {
      id: LocalId;
      label: Locale;
      type: "color";
      default: Color;
    };
export type LocalId = string;
export type Color = string;

export interface ThemeManifestV1 {
  schemaVersion: 1;
  themeFormatVersion: 1;
  id: string;
  version: string;
  name: Locale;
  description: Locale;
  author: {
    name: string;
  };
  license: string;
  licenseFile: FilePath;
  /**
   * @minItems 1
   * @maxItems 2
   */
  platforms: ("macos" | "windows")[];
  hostApi: {
    major: 1;
    minMinor: number;
  };
  capabilities: {
    /**
     * @minItems 0
     * @maxItems 6
     */
    required: (
      "assets.read-own" | "settings.own" | "media.current" | "lyrics.current" | "audio.analysis" | "artwork.current"
    )[];
    /**
     * @minItems 0
     * @maxItems 6
     */
    optional: (
      "assets.read-own" | "settings.own" | "media.current" | "lyrics.current" | "audio.analysis" | "artwork.current"
    )[];
  };
  settings: {
    version: number;
    /**
     * @minItems 0
     * @maxItems 32
     */
    fields: SettingField[];
  };
  contributions: {
    /**
     * @minItems 0
     * @maxItems 64
     */
    skins?: {
      id: LocalId;
      name: Locale;
      file: FilePath;
    }[];
    /**
     * @minItems 0
     * @maxItems 64
     */
    visuals?: {
      id: LocalId;
      name: Locale;
      file: FilePath;
      poster?: FilePath;
      lyricMode: "host" | "integrated";
      fallback: "poster" | "core";
    }[];
    /**
     * @minItems 0
     * @maxItems 64
     */
    lyrics?: {
      id: LocalId;
      name: Locale;
      file: FilePath;
    }[];
    /**
     * @minItems 0
     * @maxItems 64
     */
    presets?: {
      id: LocalId;
      name: Locale;
      skin?: LocalId;
      visual?: LocalId;
      lyrics?: LocalId;
      settings: {
        [k: string]: boolean | number | string;
      };
    }[];
  };
  /**
   * @minItems 0
   * @maxItems 16
   */
  migrations?: {
    fromVersion: number;
    toVersion: number;
    file: FilePath;
  }[];
}
export interface Locale {
  /**
   * This interface was referenced by `Locale`'s JSON-Schema definition
   * via the `patternProperty` "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$".
   */
  [k: string]: string;
}
