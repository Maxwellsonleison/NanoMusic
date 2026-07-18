import { useCallback, useRef } from "react";
import type { CanvasThemeProps } from "./canvas";
import { useCanvasAnimation } from "./canvas";

// Direct port of drawWaveMode in src/demo/musicplayer_ocean_cohesive_wave_grid.html.
export default function WaveTheme({ analysisRef }: CanvasThemeProps) {
  const hueOffset = useRef(0);
  const draw = useCallback((context: CanvasRenderingContext2D, width: number, height: number, time: number) => {
    const frame = analysisRef.current;
    const average = frame?.energy ?? 0;
    const mid = frame?.mid ?? 0;
    const data = frame?.timeDomain;
    hueOffset.current = (hueOffset.current + average * 3) % 360;
    context.fillStyle = "rgba(5, 5, 8, 0.2)";
    context.fillRect(0, 0, width, height);
    if (!data?.length) return;
    const centerY = height / 2;
    for (let layer = 0; layer < 5; layer += 1) {
      context.beginPath();
      context.strokeStyle = `hsla(${(hueOffset.current + layer * 40) % 360}, 70%, 60%, ${0.3 - layer * 0.05})`;
      context.lineWidth = 2;
      for (let x = 0; x < width; x += 3) {
        const normalized = x / width;
        const index = Math.min(data.length - 1, Math.floor(normalized * data.length));
        const wave = (data[index] - 128) / 128;
        const y = centerY + wave * 100 * (1 + layer * 0.5) + Math.sin(normalized * 10 + time * 3 + layer) * 30 * mid + (layer % 2 === 0 ? -1 : 1) * layer * 40;
        if (x === 0) context.moveTo(x, y); else context.lineTo(x, y);
      }
      context.stroke();
    }
  }, [analysisRef]);
  const canvasRef = useCanvasAnimation(draw);
  return <canvas ref={canvasRef} className="visual-canvas" aria-label="波形特效" />;
}
