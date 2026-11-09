export type ThemeErrorCode =
  | "INVALID_PACKAGE"
  | "INVALID_REFERENCE"
  | "INCOMPATIBLE"
  | "CAPABILITY_UNAVAILABLE"
  | "PERMISSION_DENIED"
  | "RESOURCE_MISSING"
  | "RESOURCE_LIMIT"
  | "PREPARE_TIMEOUT"
  | "RUNTIME_FAILED"
  | "STALE_REVISION"
  | "CANCELLED";
export class ThemeError extends Error {
  readonly code: ThemeErrorCode;
  readonly field: string;
  constructor(code: ThemeErrorCode, field: string, message: string) {
    super(`${field}: ${message}`);
    this.name = "ThemeError";
    this.code = code;
    this.field = field;
  }
}
export function rejectTheme(
  field: string,
  message: string,
  code: ThemeErrorCode = "INVALID_PACKAGE",
): never {
  throw new ThemeError(code, field, message);
}
