export type LocalId = string;
export type Color = string;
export type FilePath = string;

export interface ThemeVisualV1 {
  formatVersion: 1;
  /**
   * @minItems 1
   * @maxItems 32
   */
  layers: (
    | {
        id: LocalId;
        /**
         * @minItems 4
         * @maxItems 4
         */
        rect?: number[];
        opacity?: number | SettingRef;
        type: "solid";
        color: Color | SettingRef;
      }
    | {
        id: LocalId;
        /**
         * @minItems 4
         * @maxItems 4
         */
        rect?: number[];
        opacity?: number | SettingRef;
        type: "image";
        asset: FilePath;
        fit?: "cover" | "contain";
      }
    | {
        id: LocalId;
        /**
         * @minItems 4
         * @maxItems 4
         */
        rect?: number[];
        opacity?: number | SettingRef;
        type: "video";
        asset: FilePath;
        fit?: "cover" | "contain";
      }
    | {
        id: LocalId;
        /**
         * @minItems 4
         * @maxItems 4
         */
        rect?: number[];
        opacity?: number | SettingRef;
        type: "waveform";
        color: Color | SettingRef;
        lineWidth?: number | SettingRef;
      }
    | {
        id: LocalId;
        /**
         * @minItems 4
         * @maxItems 4
         */
        rect?: number[];
        opacity?: number | SettingRef;
        type: "spectrum-bars";
        color: Color | SettingRef;
        bars?: number;
      }
    | {
        id: LocalId;
        /**
         * @minItems 4
         * @maxItems 4
         */
        rect?: number[];
        opacity?: number | SettingRef;
        type: "lyrics-template";
        template: "centered-v1" | "bottom-v1";
        style: LyricStyle;
      }
  )[];
}
export interface SettingRef {
  setting: LocalId;
}
export interface LyricStyle {
  color?: Color | SettingRef;
  contextColor?: Color | SettingRef;
  fontSize?: number | SettingRef;
  fontFamily?: "system" | "sans" | "serif" | "mono";
  fontWeight?: 400 | 500 | 600 | 700;
  lineHeight?: number | SettingRef;
  contextLines?: number;
  transition?: "none" | "fade" | "slide";
  backgroundOpacity?: number | SettingRef;
}
