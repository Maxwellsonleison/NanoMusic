export type ThemeId = "spatial" | "ocean" | "wave" | "particles" | "spectrum" | "tunnel" | "earth" | "rain";

export type LyricLine = {
  time: number;
  text: string;
};

export type AnalysisFrame = {
  frequency: Uint8Array<ArrayBuffer>;
  timeDomain: Uint8Array<ArrayBuffer>;
  energy: number;
  bass: number;
  mid: number;
  treble: number;
  beat: number;
};
