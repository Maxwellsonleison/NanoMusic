export type SceneDiagnosticsEnvironment = {
  DEV?: boolean;
  VITE_NANOMUSIC_SCENE_DIAGNOSTICS?: string;
};

/**
 * Scene diagnostics are developer UI. Normal production builds must not
 * expose compatibility counts, renderer traces or inspector controls. An
 * explicit build flag remains available for support-only diagnostic builds.
 */
export function sceneDiagnosticsEnabled(environment?: SceneDiagnosticsEnvironment) {
  return environment?.DEV === true
    || environment?.VITE_NANOMUSIC_SCENE_DIAGNOSTICS === "1";
}

export const SCENE_DIAGNOSTICS_ENABLED = sceneDiagnosticsEnabled(import.meta.env);
