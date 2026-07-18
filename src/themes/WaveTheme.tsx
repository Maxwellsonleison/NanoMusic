import { useCallback } from "react";
import type { CanvasThemeProps } from "./canvas";
import { average, useCanvasAnimation } from "./canvas";

export default function WaveTheme({ analysisRef }: CanvasThemeProps) {
  const draw = useCallback((context: CanvasRenderingContext2D, width: number, height: number, time: number) => {
    const frame = analysisRef.current;
    const values = frame?.timeDomain;
    const energy = frame?.energy ?? 0;
    context.fillStyle = "#090914";
    context.fillRect(0, 0, width, height);
    const background = context.createRadialGradient(width * 0.5, height * 0.52, 0, width * 0.5, height * 0.52, width * 0.65);
    background.addColorStop(0, `rgba(122, 90, 245, ${0.12 + energy * 0.12})`);
    background.addColorStop(1, "rgba(5, 6, 13, 0)");
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);

    const bands = frame?.frequency;
    const bass = bands ? average(bands, 1, 12) : 0;
    for (let layer = 0; layer < 5; layer += 1) {
      const offset = (layer - 2) * 28;
      const hue = 245 + layer * 22 + Math.sin(time * 0.25) * 12;
      context.beginPath();
      context.lineWidth = 1.5 + energy * 1.8;
      context.strokeStyle = `hsla(${hue}, 82%, ${68 - layer * 5}%, ${0.44 - layer * 0.055})`;
      for (let x = 0; x <= width; x += 3) {
        const point = values?.[Math.min(values.length - 1, Math.floor((x / width) * (values.length - 1)))] ?? 128;
        const normalized = (point - 128) / 128;
        const breathing = Math.sin(x / width * 10 + time * (2.1 + layer * 0.18)) * (11 + bass * 20);
        const y = height * 0.5 + offset + normalized * (48 + layer * 13) + breathing;
        if (x === 0) context.moveTo(x, y); else context.lineTo(x, y);
      }
      context.stroke();
    }
  }, [analysisRef]);

  const canvasRef = useCanvasAnimation(draw);
  return <canvas ref={canvasRef} className="visual-canvas" aria-label="波形特效" />;
}
