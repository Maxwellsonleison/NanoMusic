import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { CanvasThemeProps } from "./canvas";
import { useCanvasAnimation } from "./canvas";

const BAR_COUNT = 192;
const INNER_DOT_COUNT = 96;
const TAU = Math.PI * 2;

type Props = CanvasThemeProps & { text: string };
type Motion = { bass: number; mid: number; treble: number; energy: number; beat: number };

function spectrumRadius(width: number, height: number) {
  return Math.max(108, Math.min(220, width * 0.16, height * 0.21));
}

export default function SpectrumRingTheme({ analysisRef, text }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<Motion>({ bass: 0, mid: 0, treble: 0, energy: 0, beat: 0 });
  const barsRef = useRef(new Float32Array(BAR_COUNT));
  const innerResponseRef = useRef(new Float32Array(INNER_DOT_COUNT));
  const innerDisplacementRef = useRef(new Float32Array(INNER_DOT_COUNT));
  const innerVelocityRef = useRef(new Float32Array(INNER_DOT_COUNT));
  const previousBeatRef = useRef(0);
  const entryStartedAtRef = useRef(performance.now() / 1000);
  const [radius, setRadius] = useState(180);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const update = () => {
      const bounds = container.getBoundingClientRect();
      setRadius(spectrumRadius(bounds.width, bounds.height));
    };
    const observer = new ResizeObserver(update);
    observer.observe(container);
    update();
    return () => observer.disconnect();
  }, []);

  const draw = useCallback((context: CanvasRenderingContext2D, width: number, height: number, time: number, delta: number) => {
    const frame = analysisRef.current;
    const rawBeat = frame?.beat ?? 0;
    const beatImpulse = Math.max(0, rawBeat - previousBeatRef.current);
    previousBeatRef.current = rawBeat;
    const motion = motionRef.current;
    motion.bass += ((frame?.bass ?? 0) - motion.bass) * 0.18;
    motion.mid += ((frame?.mid ?? 0) - motion.mid) * 0.2;
    motion.treble += ((frame?.treble ?? 0) - motion.treble) * 0.24;
    motion.energy += ((frame?.energy ?? 0) - motion.energy) * 0.16;
    motion.beat = Math.max(motion.beat * 0.84, frame?.beat ?? 0);

    const cx = width * 0.5;
    const cy = height * 0.46;
    const baseRadius = spectrumRadius(width, height);
    const entryProgress = Math.max(0, Math.min(1, (time - entryStartedAtRef.current) / 0.82));
    const entryEase = 1 - Math.pow(1 - entryProgress, 3);
    // Render the scale change at the canvas' native resolution. CSS-transforming
    // the bitmap made the enlarged frame remain visually soft on WebView2.
    const entryScale = 2.2 + (1 - 2.2) * entryEase;
    const activeRadius = baseRadius * entryScale * (1 + motion.bass * 0.025 + motion.beat * 0.045);
    const frequency = frame?.frequency;
    const bars = barsRef.current;

    context.clearRect(0, 0, width, height);
    const background = context.createRadialGradient(cx, cy, activeRadius * 0.1, cx, cy, Math.max(width, height) * 0.63);
    background.addColorStop(0, `rgba(66, 42, 142, ${0.15 + motion.energy * 0.13})`);
    background.addColorStop(0.34, "rgba(22, 18, 67, .095)");
    background.addColorStop(1, "rgba(1, 2, 10, 0)");
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);

    for (let index = 0; index < BAR_COUNT; index += 1) {
      const progress = index / BAR_COUNT;
      const mirrored = progress <= 0.5 ? progress * 2 : (1 - progress) * 2;
      const binProgress = Math.pow(mirrored, 1.48);
      const maxBin = Math.max(1, Math.min((frequency?.length ?? 2) - 1, 520));
      const bin = Math.floor(binProgress * maxBin);
      const value = frequency?.length ? (frequency[bin] ?? 0) / 255 : 0;
      bars[index] += (value - bars[index]) * (value > bars[index] ? 0.48 : 0.16);
    }

    const rotation = time * 0.035;
    const paintBars = (glow: boolean) => {
      context.save();
      context.globalCompositeOperation = "lighter";
      context.lineCap = "round";
      for (let index = 0; index < BAR_COUNT; index += 1) {
        const progress = index / BAR_COUNT;
        const value = bars[index];
        const angle = progress * TAU - Math.PI * 0.5 + rotation;
        const pulse = Math.max(0, Math.sin(time * 4.2 - progress * TAU * 3.0)) * motion.treble * 0.18;
        const barLength = 7 + Math.pow(value, 1.45) * baseRadius * 0.34 + motion.beat * baseRadius * 0.105 + pulse * baseRadius;
        const startRadius = activeRadius + 5;
        const endRadius = startRadius + barLength;
        const cosine = Math.cos(angle);
        const sine = Math.sin(angle);
        const hue = 228 + progress * 86 + motion.mid * 14;
        context.beginPath();
        context.moveTo(cx + cosine * startRadius, cy + sine * startRadius);
        context.lineTo(cx + cosine * endRadius, cy + sine * endRadius);
        context.strokeStyle = glow
          ? `hsla(${hue}, 96%, 67%, ${0.045 + value * 0.09 + motion.beat * 0.055})`
          : `hsla(${hue}, 94%, ${67 + value * 18}%, ${0.38 + value * 0.58})`;
        context.lineWidth = glow ? 5 + value * 3.5 : 1.35 + value * 1.9 + motion.beat * 0.55;
        context.stroke();
      }
      context.restore();
    };
    paintBars(true);
    paintBars(false);

    context.save();
    context.globalCompositeOperation = "lighter";
    const ringGradient = context.createLinearGradient(cx - activeRadius, cy, cx + activeRadius, cy);
    ringGradient.addColorStop(0, "rgba(77, 129, 255, .66)");
    ringGradient.addColorStop(0.48, "rgba(210, 194, 255, .88)");
    ringGradient.addColorStop(1, "rgba(177, 74, 255, .68)");
    context.strokeStyle = ringGradient;
    context.lineWidth = 1.2 + motion.beat * 1.8;
    context.beginPath();
    context.arc(cx, cy, activeRadius, 0, TAU);
    context.stroke();

    // Inner point ring moves toward the lyric centre as the outer spectrum grows.
    // Its resting gap keeps the dots visually detached from the circular wall.
    const innerResponses = innerResponseRef.current;
    const innerDisplacements = innerDisplacementRef.current;
    const innerVelocities = innerVelocityRef.current;
    const quiet = motion.energy < 0.075 && motion.beat < 0.045;
    for (let index = 0; index < INNER_DOT_COUNT; index += 1) {
      const progress = index / INNER_DOT_COUNT;
      // Unlike the mirrored outer spectrum, every inner bean owns a direct band.
      const binProgress = Math.pow((index + 0.5) / INNER_DOT_COUNT, 1.34);
      const maxBin = Math.max(1, Math.min((frequency?.length ?? 2) - 1, 620));
      const rawValue = frequency?.length ? (frequency[Math.floor(binProgress * maxBin)] ?? 0) / 255 : 0;
      const responseRate = rawValue > innerResponses[index] ? 0.82 : quiet ? 0.56 : 0.38;
      innerResponses[index] += (rawValue - innerResponses[index]) * responseRate;

      const personality = 0.82 + (Math.sin(index * 12.9898) * 0.5 + 0.5) * 0.38;
      const targetDisplacement = Math.pow(innerResponses[index], 1.12) * baseRadius * 0.22 * personality
        + motion.beat * baseRadius * 0.09 * personality;
      // Stronger spring/damping in quiet passages creates the magnetic wall return.
      const springStrength = quiet ? 105 : 62;
      const damping = quiet ? 17 : 10.5;
      innerVelocities[index] += (targetDisplacement - innerDisplacements[index]) * springStrength * delta;
      innerVelocities[index] += beatImpulse * baseRadius * (0.82 + personality * 0.42);
      innerVelocities[index] *= Math.exp(-damping * delta);
      innerDisplacements[index] += innerVelocities[index] * delta;
      if (innerDisplacements[index] < 0) {
        innerDisplacements[index] = 0;
        innerVelocities[index] = quiet ? 0 : Math.max(0, -innerVelocities[index] * 0.2);
      }
      innerDisplacements[index] = Math.min(innerDisplacements[index], activeRadius * 0.34);

      const value = innerResponses[index];
      const danceAngle = Math.sin(time * (4.2 + personality) + index * 1.73) * value * 0.008;
      const angle = progress * TAU - Math.PI * 0.5 - rotation * 0.72 + danceAngle;
      const restingGap = Math.max(4, baseRadius * 0.022);
      const dotRadius = Math.max(activeRadius * 0.58, activeRadius - restingGap - innerDisplacements[index]);
      const dotX = cx + Math.cos(angle) * dotRadius;
      const dotY = cy + Math.sin(angle) * dotRadius;
      const hue = 224 + progress * 92;

      context.fillStyle = `hsla(${hue}, 95%, ${72 + value * 18}%, ${0.42 + value * 0.45 + motion.beat * 0.12})`;
      context.beginPath();
      context.arc(dotX, dotY, 1.0 + value * 1.45 + beatImpulse * 1.1, 0, TAU);
      context.fill();
    }

    context.setLineDash([2, 10]);
    context.strokeStyle = `rgba(150, 126, 255, ${0.15 + motion.energy * 0.18})`;
    context.lineWidth = 1;
    context.beginPath();
    context.arc(cx, cy, activeRadius * 0.83, -rotation * 2, TAU - rotation * 2);
    context.stroke();
    context.restore();

    const innerGlow = context.createRadialGradient(cx, cy, 0, cx, cy, activeRadius * 0.92);
    innerGlow.addColorStop(0, "rgba(6, 7, 22, .18)");
    innerGlow.addColorStop(0.72, "rgba(21, 15, 62, .10)");
    innerGlow.addColorStop(1, `rgba(112, 80, 255, ${0.035 + motion.beat * 0.05})`);
    context.fillStyle = innerGlow;
    context.beginPath();
    context.arc(cx, cy, activeRadius * 0.91, 0, TAU);
    context.fill();
  }, [analysisRef]);

  const canvasRef = useCanvasAnimation(draw);
  const compactness = useMemo(() => text.length > 44 ? 0.63 : text.length > 30 ? 0.72 : text.length > 20 ? 0.84 : 1, [text]);
  const lyricStyle = {
    width: `${radius * 1.42}px`,
    maxHeight: `${radius * 1.28}px`,
    fontSize: `${Math.max(17, Math.min(34, radius * 0.155 * compactness))}px`,
  } as CSSProperties;

  return <div ref={containerRef} className="spectrum-ring-theme">
    <canvas ref={canvasRef} className="visual-canvas spectrum-ring-canvas" />
    {text && <div key={text} className="spectrum-ring-lyric" style={lyricStyle} aria-live="polite">{text}</div>}
  </div>;
}
