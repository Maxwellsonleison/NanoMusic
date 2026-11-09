export type LocalId = string;

export interface ThemeEffectV2 {
  formatVersion: 2;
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
        opacity?: number;
        color: string;
        type: "glow";
      }
    | {
        id: LocalId;
        /**
         * @minItems 4
         * @maxItems 4
         */
        rect?: number[];
        opacity?: number;
        color: string;
        type: "particles";
        count: number;
        speed?: number;
      }
  )[];
}
