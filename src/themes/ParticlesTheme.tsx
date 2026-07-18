import { useCallback, useRef } from "react";
import type { CanvasThemeProps } from "./canvas";
import { useCanvasAnimation } from "./canvas";

type Particle = { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; size: number; hue: number };

// Direct port of drawParticlesMode in src/demo/musicplayer_ocean_cohesive_wave_grid.html.
export default function ParticlesTheme({ analysisRef, playing = false }: CanvasThemeProps) {
  const particles = useRef<Particle[]>([]);
  const hueOffset = useRef(0);
  const draw = useCallback((context: CanvasRenderingContext2D, width: number, height: number, time: number) => {
    const frame = analysisRef.current;
    const average = frame?.energy ?? 0; const bass = frame?.bass ?? 0; const mid = frame?.mid ?? 0; const beat = frame?.beat ?? 0;
    hueOffset.current = (hueOffset.current + average * 2) % 360;
    context.fillStyle = "rgba(5, 5, 8, 0.15)"; context.fillRect(0, 0, width, height);
    if (playing && particles.current.length < 220) {
      for (let index = 0; index < 3 + Math.floor(beat * 5); index += 1) particles.current.push({ x: Math.random() * width, y: Math.random() * height, z: Math.random() * 1000, vx: (Math.random() - 0.5) * 2, vy: (Math.random() - 0.5) * 2, vz: -2 - Math.random() * 3 - bass * 4, life: 1, size: 2 + Math.random() * 4, hue: (hueOffset.current + Math.random() * 60) % 360 });
    }
    const focalLength = 500;
    particles.current = particles.current.filter((particle) => {
      particle.x += particle.vx + Math.sin(time + particle.z * 0.01) * mid * 2;
      particle.y += particle.vy + Math.cos(time + particle.z * 0.01) * mid * 2;
      particle.z += particle.vz; particle.life -= 0.005;
      if (particle.z < -focalLength || particle.life <= 0) return false;
      const scale = focalLength / (focalLength + particle.z);
      const x = width / 2 + (particle.x - width / 2) * scale;
      const y = height / 2 + (particle.y - height / 2) * scale;
      const size = particle.size * scale * (1 + bass);
      const alpha = particle.life * Math.min(1, (1000 + particle.z) / 500);
      context.fillStyle = `hsla(${particle.hue}, 80%, 60%, ${alpha})`;
      context.beginPath(); context.arc(x, y, size, 0, Math.PI * 2); context.fill();
      return true;
    });
  }, [analysisRef, playing]);
  const canvasRef = useCanvasAnimation(draw);
  return <canvas ref={canvasRef} className="visual-canvas" aria-label="粒子特效" />;
}
