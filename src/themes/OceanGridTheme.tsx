import { useCallback } from "react";
import type { CanvasThemeProps } from "./canvas";
import { useCanvasAnimation } from "./canvas";

export default function OceanGridTheme({ analysisRef }: CanvasThemeProps) {
  const draw = useCallback((context: CanvasRenderingContext2D, width: number, height: number, time: number) => {
    const frame = analysisRef.current;
    const frequency = frame?.frequency;
    const bass = frame?.bass ?? 0;
    const mids = frame?.mid ?? 0;
    const beat = frame?.beat ?? 0;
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

    const columns = 38;
    const rows = 32;
    const travel = (time * (0.42 + bass * 1.45 + beat * 1.25)) % 1;
    const drawPlane = (sign: number) => {
      const points: Array<Array<{ x: number; y: number }>> = [];
      for (let row = 0; row <= rows; row += 1) {
        const depth = (row / rows + travel) % 1;
        const perspective = Math.pow(depth, 1.75);
        const yBase = horizon + sign * (30 + perspective * height * 0.55);
        const rowPoints: Array<{ x: number; y: number }> = [];
        for (let column = 0; column <= columns; column += 1) {
          const normalized = column / columns - 0.5;
          const band = frequency?.[Math.min(frequency.length - 1, Math.floor((column / columns) * 90))] ?? 0;
          const bandEnergy = band / 255;
          const wave = Math.sin(normalized * 18 + time * (1.8 + bass * 2.6) + depth * 11) * (8 + depth * 38 * mids + beat * 18)
            + Math.cos(normalized * 9 - time * 1.1 + depth * 8) * (4 + bass * 18)
            + bandEnergy * (10 + depth * 48) * (bass + beat * 0.35);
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
      context.save();
      context.globalCompositeOperation = "lighter";
      for (let row = 3; row < points.length; row += 5) {
        for (let column = 2; column < points[row].length; column += 5) {
          const point = points[row][column];
          const radius = 0.65 + bass * 1.4 + beat * 2.2;
          context.fillStyle = sign < 0 ? `rgba(176, 168, 255, ${0.08 + energy * 0.18})` : `rgba(107, 238, 210, ${0.08 + energy * 0.22})`;
          context.beginPath(); context.arc(point.x, point.y, radius, 0, Math.PI * 2); context.fill();
        }
      }
      context.restore();
    };
    drawPlane(-1);
    drawPlane(1);
    context.save();
    context.translate(width / 2, horizon);
    context.globalCompositeOperation = "lighter";
    for (let ring = 0; ring < 3; ring += 1) {
      const radius = 34 + ring * 18 + beat * (13 - ring * 2);
      context.beginPath();
      for (let angle = 0; angle <= Math.PI * 2 + 0.08; angle += 0.08) {
        const bin = frequency?.[Math.min((frequency.length ?? 1) - 1, Math.floor((angle / (Math.PI * 2)) * 96))] ?? 0;
        const wobble = Math.sin(angle * 7 + time * 2.1 + ring) * mids * 7 + (bin / 255) * (6 + bass * 12);
        const x = Math.cos(angle) * (radius + wobble);
        const y = Math.sin(angle) * (radius + wobble) * 0.48;
        if (angle < 0.09) context.moveTo(x, y); else context.lineTo(x, y);
      }
      context.strokeStyle = `rgba(${168 + ring * 12}, ${156 + ring * 19}, 255, ${0.16 + energy * 0.2 - ring * 0.03})`;
      context.lineWidth = 1 + beat * 1.6;
      context.stroke();
    }
    context.restore();
    context.strokeStyle = `rgba(212, 205, 255, ${0.18 + energy * 0.2})`;
    context.beginPath();
    context.moveTo(0, horizon + 0.5);
    context.lineTo(width, horizon + 0.5);
    context.stroke();
  }, [analysisRef]);

  const canvasRef = useCanvasAnimation(draw);
  return <canvas ref={canvasRef} className="visual-canvas" aria-label="海浪网格特效" />;
}
