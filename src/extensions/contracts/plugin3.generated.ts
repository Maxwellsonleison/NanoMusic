export type PluginSettingField =
  | {
      id: string;
      label: {
        /**
         * This interface was referenced by `undefined`'s JSON-Schema definition
         * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
         */
        [k: string]: string;
      };
      type: "boolean";
      default: boolean;
    }
  | {
      id: string;
      label: {
        /**
         * This interface was referenced by `undefined`'s JSON-Schema definition
         * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
         */
        [k: string]: string;
      };
      type: "number";
      default: number;
      min: number;
      max: number;
    }
  | {
      id: string;
      label: {
        /**
         * This interface was referenced by `undefined`'s JSON-Schema definition
         * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
         */
        [k: string]: string;
      };
      type: "enum";
      default: string;
      /**
       * @minItems 1
       * @maxItems 16
       */
      options: string[];
    };

export interface PluginManifestV3 {
  schemaVersion: 3;
  id: string;
  version: string;
  name: {
    /**
     * This interface was referenced by `undefined`'s JSON-Schema definition
     * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
     */
    [k: string]: string;
  };
  description: {
    /**
     * This interface was referenced by `undefined`'s JSON-Schema definition
     * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
     */
    [k: string]: string;
  };
  author: {
    name: string;
  };
  icon: string;
  license: string;
  licenseFile: string;
  hostApi: {
    major: 2;
    minMinor: 0 | 1;
  };
  /**
   * @minItems 1
   * @maxItems 2
   */
  platforms: ("macos" | "windows")[];
  permissions: {
    /**
     * @minItems 0
     * @maxItems 2
     */
    required: ("network.request" | "settings.own")[];
    /**
     * @maxItems 0
     */
    optional: never[];
  };
  settings: {
    version: number;
    /**
     * @minItems 0
     * @maxItems 16
     */
    fields: PluginSettingField[];
    /**
     * @minItems 0
     * @maxItems 8
     */
    migrations?: PluginSettingsMigration[];
  };
  /**
   * @minItems 1
   * @maxItems 64
   */
  contributions: (InterfaceThemeContribution | LyricsSourceContribution | AudioSourceContribution)[];
  entry?: string | null;
  /**
   * @minItems 0
   * @maxItems 32
   */
  networkDomains?: string[];
  /**
   * @minItems 0
   * @maxItems 8
   */
  mediaDelivery?: {
    domain: string;
    refererOrigin: string;
  }[];
}
export interface PluginSettingsMigration {
  fromVersion: number;
  /**
   * @minItems 0
   * @maxItems 16
   */
  rename?: {
    from: string;
    to: string;
  }[];
  /**
   * @minItems 0
   * @maxItems 16
   */
  remove?: string[];
}
export interface InterfaceThemeContribution {
  id: string;
  name: {
    /**
     * This interface was referenced by `undefined`'s JSON-Schema definition
     * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
     */
    [k: string]: string;
  };
  type: "ui.theme";
  palette: {
    accent: string;
    base: string;
    chrome: string;
    panel: string;
  };
  background?: string | null;
  font?: "system" | "serif";
  textSize?: "standard" | "large";
  radius?: "standard" | "soft";
  spacing?: "standard" | "roomy";
}
export interface LyricsSourceContribution {
  id: string;
  name: {
    /**
     * This interface was referenced by `undefined`'s JSON-Schema definition
     * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
     */
    [k: string]: string;
  };
  type: "source.lyrics";
  dataVersion: number;
}
export interface AudioSourceContribution {
  id: string;
  name: {
    /**
     * This interface was referenced by `undefined`'s JSON-Schema definition
     * via the `patternProperty` "^[A-Za-z0-9-]{2,35}$".
     */
    [k: string]: string;
  };
  type: "source.download";
  dataVersion: number;
  /**
   * @minItems 0
   * @maxItems 16
   */
  readableDataVersions?: number[];
  /**
   * @minItems 1
   * @maxItems 5
   */
  formats: ("m4a" | "mp3" | "flac" | "ogg" | "opus")[];
}
