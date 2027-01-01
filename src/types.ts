export type ThemeId = import("./extensions/registry/builtInThemes").BuiltInThemeId;

export type SceneAudioIntensity = "off" | "subtle" | "balanced" | "strong";

export const SCENE_AUDIO_INTENSITY_SCALE: Record<SceneAudioIntensity, number> = {
  off: 0,
  subtle: 0.5,
  balanced: 1,
  strong: 1.6,
};

export type LyricLine = {
  time: number;
  text: string;
};

export type AnalysisFrame = {
  backend?: "web-audio" | "media3" | "native";
  sampleRate?: number;
  fftSize?: number;
  presentationMs?: number;
  source: "none" | "nanomusic-current-media";
  sourceActive: boolean;
  frequency: Uint8Array<ArrayBuffer>;
  timeDomain: Uint8Array<ArrayBuffer>;
  energy: number;
  bass: number;
  mid: number;
  treble: number;
  beat: number;
};
