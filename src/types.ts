export type ThemeId = "spatial" | "ocean" | "wave" | "particles";

export type LyricLine = {
  time: number;
  text: string;
};

export type AnalysisFrame = {
  frequency: Uint8Array<ArrayBuffer>;
  timeDomain: Uint8Array<ArrayBuffer>;
  energy: number;
};
