import { startVisualAnimation, visualPixelRatio, observeVisualPixelRatio } from "../lib/macVisualPolicy";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import type { AnalysisFrame } from "../types";

export type CanvasThemeProps = {
  analysisRef: RefObject<AnalysisFrame>;
  playing?: boolean;
};

export function useCanvasAnimation(
  draw: (context: CanvasRenderingContext2D, width: number, height: number, time: number, delta: number, resized: boolean) => void,
) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    let width = 1;
    let height = 1;
    
    let previous = performance.now();
    let resized = true;
    const resize = () => {
      resized = true;
      const bounds = canvas.getBoundingClientRect();
      const pixelRatio = visualPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      width = Math.max(1, Math.floor(bounds.width));
      height = Math.max(1, Math.floor(bounds.height));
      canvas.width = Math.floor(width * pixelRatio);
      canvas.height = Math.floor(height * pixelRatio);
      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    const stopRatio = observeVisualPixelRatio(resize);
    resize();

    const frame = (now: number) => {
      const delta = Math.min((now - previous) / 1000, 0.05);
      previous = now;
      draw(context, width, height, now / 1000, delta, resized);
      resized = false;
      
    };
    const stopAnimation = startVisualAnimation(frame);
    return () => {
      stopAnimation();
      observer.disconnect();
      stopRatio();
    };
  }, [draw]);

  return canvasRef;
}

export function average(values: Uint8Array, start: number, end: number) {
  const last = Math.min(values.length, end);
  let total = 0;
  for (let index = start; index < last; index += 1) total += values[index] ?? 0;
  return last > start ? total / (last - start) / 255 : 0;
}
