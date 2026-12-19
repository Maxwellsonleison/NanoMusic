import type { ThemeId } from "../types";
import spatialVideo from "../assets/effect-previews/spatial.mp4";
import spatialPoster from "../assets/effect-previews/spatial.jpg";
import oceanVideo from "../assets/effect-previews/ocean.mp4";
import oceanPoster from "../assets/effect-previews/ocean.jpg";
import waveVideo from "../assets/effect-previews/wave.mp4";
import wavePoster from "../assets/effect-previews/wave.jpg";
import particlesVideo from "../assets/effect-previews/particles.mp4";
import particlesPoster from "../assets/effect-previews/particles.jpg";
import spectrumVideo from "../assets/effect-previews/spectrum.mp4";
import spectrumPoster from "../assets/effect-previews/spectrum.jpg";
import tunnelVideo from "../assets/effect-previews/tunnel.mp4";
import tunnelPoster from "../assets/effect-previews/tunnel.jpg";
import earthVideo from "../assets/effect-previews/earth.mp4";
import earthPoster from "../assets/effect-previews/earth.jpg";
import rainVideo from "../assets/effect-previews/rain.mp4";
import rainPoster from "../assets/effect-previews/rain.jpg";
import prismVideo from "../assets/effect-previews/prism.mp4";
import prismPoster from "../assets/effect-previews/prism.jpg";

export const builtInEffectPreviews: Record<ThemeId, { video: string; poster: string }> = {
  spatial: { video: spatialVideo, poster: spatialPoster },
  ocean: { video: oceanVideo, poster: oceanPoster },
  wave: { video: waveVideo, poster: wavePoster },
  particles: { video: particlesVideo, poster: particlesPoster },
  spectrum: { video: spectrumVideo, poster: spectrumPoster },
  tunnel: { video: tunnelVideo, poster: tunnelPoster },
  earth: { video: earthVideo, poster: earthPoster },
  rain: { video: rainVideo, poster: rainPoster },
  prism: { video: prismVideo, poster: prismPoster },
};
