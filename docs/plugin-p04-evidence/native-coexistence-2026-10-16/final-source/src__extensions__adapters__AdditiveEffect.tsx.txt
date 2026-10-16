import { useEffect, useRef } from "react";
import type { ThemeEffectV2 } from "../contracts/theme.generated";
import { startVisualAnimation } from "../host/visualScheduling";

export const EFFECT_GROUP_OPACITY = 0.18;
// A single, fixed host canvas and deterministic particles. Does not consume the
// original background's RNG, callbacks, resources, or media elements.
export function AdditiveEffect({
  definition,
  reducedMotion,
  onFailure,
  onReady,
}: {
  definition: ThemeEffectV2;
  reducedMotion: boolean;
  onFailure: () => void;
  onReady: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const callbacks = useRef({ onFailure, onReady });
  callbacks.current = { onFailure, onReady };
  const particles = definition.layers.filter((l) => l.type === "particles");
  useEffect(() => {
    const el = canvas.current;
    if (!el) {
      callbacks.current.onReady();
      return;
    }
    let ctx: CanvasRenderingContext2D | null;
    try {
      ctx = el.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) {
      // Even a failed acquisition must release the canvas dimensions; do not
      // leave this failure path dependent on DOM/JS collection.
      el.width = 0;
      el.height = 0;
      callbacks.current.onFailure();
      return;
    }
    let stop: (() => void) | undefined;
    let failed = false;
    const draw = (now: number) => {
      try {
        const rect = el.getBoundingClientRect(),
          width = rect.width,
          height = rect.height;
        if (!width || !height) return;
        const scale = Math.min(
          window.devicePixelRatio || 1,
          1920 / width,
          1080 / height,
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
          if (layer.type !== "particles") continue;
          const [x, y, rw, rh] = layer.rect ?? [0, 0, 1, 1];
          ctx.save();
          ctx.beginPath();
          ctx.rect(x * width, y * height, rw * width, rh * height);
          ctx.clip();
          ctx.fillStyle = layer.color;
          ctx.globalAlpha = layer.opacity ?? 1;
          for (let i = 0; i < layer.count; i++) {
            const px =
              ((i * 0.61803398875 + layerIndex * 0.37) % 1) * rw * width +
              x * width;
            const py =
              (((i * 0.38196601125 +
                (reducedMotion ? 0 : now * 0.00002 * (layer.speed ?? 0.4))) %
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
        failed = true;
        stop?.();
        callbacks.current.onFailure();
      }
    };
    draw(0);
    if (failed)
      return () => {
        el.width = 0;
        el.height = 0;
      };
    callbacks.current.onReady();
    if (!reducedMotion) stop = startVisualAnimation(draw);
    const resize = () => {
      if (reducedMotion) draw(0);
    };
    window.addEventListener("resize", resize);
    return () => {
      stop?.();
      window.removeEventListener("resize", resize);
      el.width = 0;
      el.height = 0;
    };
  }, [definition, reducedMotion]);
  return (
    <div
      className="plugin-effect-group"
      aria-hidden="true"
      style={{ opacity: EFFECT_GROUP_OPACITY }}
      data-plugin-effect
    >
      {definition.layers
        .filter((l) => l.type === "glow")
        .map((l) => {
          const [x, y, w, h] = l.rect ?? [0.25, 0.2, 0.5, 0.5];
          return (
            <div
              key={l.id}
              style={{
                position: "absolute",
                left: `${x * 100}%`,
                top: `${y * 100}%`,
                width: `${w * 100}%`,
                height: `${h * 100}%`,
                opacity: l.opacity ?? 1,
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
