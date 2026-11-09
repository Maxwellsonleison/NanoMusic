export type LocalId = string;

export interface ThemeMigrationV1 {
  formatVersion: 1;
  fromVersion: number;
  toVersion: number;
  /**
   * @minItems 0
   * @maxItems 32
   */
  operations: (
    | {
        op: "rename";
        from: LocalId;
        to: LocalId;
      }
    | {
        op: "remove";
        key: LocalId;
      }
    | {
        op: "set-default";
        key: LocalId;
        value: boolean | number | string;
      }
  )[];
}
