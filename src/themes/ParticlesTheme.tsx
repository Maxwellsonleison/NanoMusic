import { useCallback, useRef } from "react";
import type { CanvasThemeProps } from "./canvas";
import { average, useCanvasAnimation } from "./canvas";

type Particle = { x: number; y: number; vx: number; vy: number; life: number; size: number; hue: number };

export default function ParticlesTheme({ analysisRef }: CanvasThemeProps) {
  const particles = useRef<Particle[]>([]);
  const draw = useCallback((context: CanvasRenderingContext2D, width: number, height: number, time: number, delta: number) => {
    const frame = analysisRef.current;
    const frequency = frame?.frequency;
    const energy = frame?.energy ?? 0;
    const bass = frequency ? average(frequency, 1, 12) : 0;
    context.fillStyle = "rgba(7, 7, 15, .18)";
    context.fillRect(0, 0, width, height);
    const desired = 34 + Math.floor(energy * 95 + bass * 65);
    while (particles.current.length < desired) {
      const angle = Math.random() * Math.PI * 2;
      particles.current.push({
        x: width * (0.35 + Math.random() * 0.3),
        y: height * (0.35 + Math.random() * 0.3),
        vx: Math.cos(angle) * (10 + Math.random() * 28),
        vy: Math.sin(angle) * (10 + Math.random() * 28),
        life: 0.3 + Math.random() * 0.8,
        size: 1 + Math.random() * 3.4,
        hue: 230 + Math.random() * 90,
      });
    }
    context.save();
    context.globalCompositeOperation = "lighter";
    particles.current = particles.current.filter((particle) => {
      particle.x += particle.vx * delta * (1 + energy * 1.8);
      particle.y += particle.vy * delta * (1 + energy * 1.8);
      particle.vx += Math.sin(time + particle.y * 0.01) * delta * 7;
      particle.vy += Math.cos(time + particle.x * 0.01) * delta * 7;
      particle.life -= delta * (0.16 + energy * 0.16);
      const alpha = Math.max(0, particle.life) * (0.25 + energy * 0.45);
      const radius = particle.size * (0.7 + bass * 1.6);
      const glow = context.createRadialGradient(particle.x, particle.y, 0, particle.x, particle.y, radius * 4.5);
      glow.addColorStop(0, `hsla(${particle.hue}, 95%, 76%, ${alpha})`);
      glow.addColorStop(1, `hsla(${particle.hue}, 95%, 60%, 0)`);
      context.fillStyle = glow;
      context.beginPath();
      context.arc(particle.x, particle.y, radius * 4.5, 0, Math.PI * 2);
      context.fill();
      return particle.life > 0 && particle.x > -60 && particle.x < width + 60 && particle.y > -60 && particle.y < height + 60;
    });
    context.restore();
  }, [analysisRef]);

  const canvasRef = useCanvasAnimation(draw);
  return <canvas ref={canvasRef} className="visual-canvas" aria-label="粒子特效" />;
}
