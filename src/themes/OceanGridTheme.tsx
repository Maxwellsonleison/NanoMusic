import { useCallback } from "react";
import type { CanvasThemeProps } from "./canvas";
import { average, useCanvasAnimation } from "./canvas";

export default function OceanGridTheme({ analysisRef }: CanvasThemeProps) {
  const draw = useCallback((context: CanvasRenderingContext2D, width: number, height: number, time: number) => {
    const frame = analysisRef.current;
    const frequency = frame?.frequency;
    const bass = frequency ? average(frequency, 1, 10) : 0;
    const mids = frequency ? average(frequency, 10, 42) : 0;
    const energy = frame?.energy ?? 0;
    const horizon = height * 0.5;
    const gradient = context.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, "#080914");
    gradient.addColorStop(0.45, "#0b1020");
    gradient.addColorStop(1, "#070a10");
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);

    const glow = context.createRadialGradient(width / 2, horizon, 0, width / 2, horizon, width * 0.72);
    glow.addColorStop(0, `rgba(117, 103, 255, ${0.12 + energy * 0.18})`);
    glow.addColorStop(0.55, "rgba(25, 73, 125, 0.05)");
    glow.addColorStop(1, "rgba(0, 0, 0, 0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    const columns = 31;
    const rows = 28;
    const drawPlane = (sign: number) => {
      const points: Array<Array<{ x: number; y: number }>> = [];
      for (let row = 0; row <= rows; row += 1) {
        const depth = row / rows;
        const perspective = Math.pow(depth, 1.75);
        const yBase = horizon + sign * (30 + perspective * height * 0.55);
        const rowPoints: Array<{ x: number; y: number }> = [];
        for (let column = 0; column <= columns; column += 1) {
          const normalized = column / columns - 0.5;
          const band = frequency?.[Math.min(frequency.length - 1, Math.floor((column / columns) * 90))] ?? 0;
          const bandEnergy = band / 255;
          const wave = Math.sin(normalized * 18 + time * (1.8 + bass * 2.6) + depth * 11) * (8 + depth * 38 * mids)
            + Math.cos(normalized * 9 - time * 1.1 + depth * 8) * (4 + bass * 18)
            + bandEnergy * (10 + depth * 48) * bass;
          rowPoints.push({
            x: width / 2 + normalized * width * (0.18 + perspective * 1.08),
            y: yBase + sign * wave * (0.45 + depth * 0.55),
          });
        }
        points.push(rowPoints);
      }
      context.lineWidth = 0.8;
      for (let row = 0; row < points.length; row += 1) {
        const opacity = 0.04 + (row / rows) * (0.2 + energy * 0.14);
        context.strokeStyle = sign < 0
          ? `rgba(141, 157, 255, ${opacity * 0.7})`
          : `rgba(96, 221, 197, ${opacity})`;
        context.beginPath();
        points[row].forEach((point, index) => index ? context.lineTo(point.x, point.y) : context.moveTo(point.x, point.y));
        context.stroke();
      }
      for (let column = 0; column <= columns; column += 1) {
        context.strokeStyle = sign < 0 ? "rgba(140, 150, 255, .1)" : "rgba(94, 220, 194, .13)";
        context.beginPath();
        points.forEach((row, index) => index ? context.lineTo(row[column].x, row[column].y) : context.moveTo(row[column].x, row[column].y));
        context.stroke();
      }
    };
    drawPlane(-1);
    drawPlane(1);
    context.strokeStyle = `rgba(212, 205, 255, ${0.18 + energy * 0.2})`;
    context.beginPath();
    context.moveTo(0, horizon + 0.5);
    context.lineTo(width, horizon + 0.5);
    context.stroke();
  }, [analysisRef]);

  const canvasRef = useCanvasAnimation(draw);
  return <canvas ref={canvasRef} className="visual-canvas" aria-label="海浪网格特效" />;
}
