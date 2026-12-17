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
        from: string;
        to: string;
      }
    | {
        op: "remove";
        key: string;
      }
    | {
        op: "set-default";
        key: string;
        value: boolean | number | string;
      }
  )[];
}
