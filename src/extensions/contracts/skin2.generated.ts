export interface ThemeControlSkinV2 {
  formatVersion: 2;
  controls: {
    play?: {
      foreground?: string;
      background?: string;
      border?: string;
      focus?: string;
      accent?: string;
      track?: string;
      motion?: "none" | "fade" | "glow";
    };
    pause?: {
      foreground?: string;
      background?: string;
      border?: string;
      focus?: string;
      accent?: string;
      track?: string;
      motion?: "none" | "fade" | "glow";
    };
    previous?: {
      foreground?: string;
      background?: string;
      border?: string;
      focus?: string;
      accent?: string;
      track?: string;
      motion?: "none" | "fade" | "glow";
    };
    next?: {
      foreground?: string;
      background?: string;
      border?: string;
      focus?: string;
      accent?: string;
      track?: string;
      motion?: "none" | "fade" | "glow";
    };
    progress?: {
      foreground?: string;
      background?: string;
      border?: string;
      focus?: string;
      accent?: string;
      track?: string;
      motion?: "none" | "fade" | "glow";
    };
    volume?: {
      foreground?: string;
      background?: string;
      border?: string;
      focus?: string;
      accent?: string;
      track?: string;
      motion?: "none" | "fade" | "glow";
    };
  };
}
