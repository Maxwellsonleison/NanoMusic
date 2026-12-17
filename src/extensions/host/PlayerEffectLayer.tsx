import { useEffect, useRef } from "react";
import { EFFECT_GROUP_OPACITY, EFFECT_HEIGHT, EFFECT_WIDTH, type PlayerEffect } from "../../lib/playerEffects";
import { startVisualAnimation } from "./visualScheduling";

// A single, fixed host canvas and deterministic particles. Does not consume the
// original background's RNG, callbacks, resources, or media elements.
export function PlayerEffectLayer({
  definition,
  reducedMotion,
  onFailure,
  onReady,
}: {
  definition: PlayerEffect;
  reducedMotion: boolean;
  onFailure: () => void;
  onReady: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const callbacks = useRef({ onFailure, onReady });
  callbacks.current = { onFailure, onReady };
  const { particles, glows } = definition;
  useEffect(() => {
    const el = canvas.current;
    if (!el) {
      callbacks.current.onReady();
      return;
    }
    let stop: (() => void) | undefined;
    let observer: ResizeObserver | undefined;
    let disposed = false;
    const release = () => {
      disposed = true;
      stop?.();
      observer?.disconnect();
      el.removeEventListener("contextlost", fail);
      el.width = 0;
      el.height = 0;
    };
    const fail = () => {
      if (disposed) return;
      release();
      callbacks.current.onFailure();
    };
    let ctx: CanvasRenderingContext2D | null;
    try {
      ctx = el.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return fail();
    el.addEventListener("contextlost", fail);
    const draw = (now: number) => {
      if (disposed) return;
      try {
        const rect = el.getBoundingClientRect(),
          width = rect.width,
          height = rect.height;
        if (!width || !height) return;
        const scale = Math.min(
          window.devicePixelRatio || 1,
          EFFECT_WIDTH / width,
          EFFECT_HEIGHT / height,
        );
        const w = Math.max(1, Math.floor(width * scale)),
          h = Math.max(1, Math.floor(height * scale));
        if (el.width !== w || el.height !== h) {
          el.width = w;
          el.height = h;
        }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, width, height);
        for (const [layerIndex, layer] of particles.entries()) {
          const [x, y, rw, rh] = layer.rect;
          ctx.save();
          ctx.beginPath();
          ctx.rect(x * width, y * height, rw * width, rh * height);
          ctx.clip();
          ctx.fillStyle = layer.color;
          ctx.globalAlpha = layer.opacity;
          for (let i = 0; i < layer.count; i++) {
            const px =
              ((i * 0.61803398875 + layerIndex * 0.37) % 1) * rw * width +
              x * width;
            const py =
              (((i * 0.38196601125 +
                (reducedMotion ? 0 : now * 0.00002 * layer.speed)) %
                1) *
                rh +
                y) *
              height;
            ctx.beginPath();
            ctx.arc(px, py, 1 + (i % 3), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      } catch {
        fail();
      }
    };
    draw(0);
    if (disposed) return;
    if (!reducedMotion && particles.some(layer => layer.speed > 0)) {
      stop = startVisualAnimation(draw);
    } else {
      observer = new ResizeObserver(() => draw(0));
      observer.observe(el);
    }
    callbacks.current.onReady();
    return release;
  }, [particles, reducedMotion]);
  return (
    <div
      className="plugin-effect-group"
      aria-hidden="true"
      style={{ opacity: EFFECT_GROUP_OPACITY }}
      data-plugin-effect
    >
      {glows.map((l) => {
        const [x, y, w, h] = l.rect;
        return (
          <div
            key={l.id}
            style={{
              position: "absolute",
              left: `${x * 100}%`,
              top: `${y * 100}%`,
              width: `${w * 100}%`,
              height: `${h * 100}%`,
              opacity: l.opacity,
              background: `radial-gradient(ellipse, ${l.color}, transparent 70%)`,
            }}
          />
        );
      })}
      {particles.length > 0 && (
        <canvas
          ref={canvas}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
          }}
        />
      )}
    </div>
  );
}
