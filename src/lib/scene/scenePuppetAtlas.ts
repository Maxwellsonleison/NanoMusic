import { evaluateSpriteSequenceFrame } from "./sceneIr.ts";
import type { SpriteSequenceFrameIR, SpriteSequenceIR } from "./sceneIr.ts";
import { PUPPET_ATLAS_FLIP_Y } from "./scenePuppet.ts";
import type { PuppetAnimation } from "./scenePuppet.ts";
import type { PuppetLayerClock } from "./scenePuppetPose.ts";

/** A Puppet texture atlas has its own TEXS playback declaration, but shares a
 * layer clock with the Puppet so play/pause/stop commands remain coherent. */
export type PuppetAtlasController = {
  animationId: number;
  animation: Pick<PuppetAnimation, "mode" | "fps" | "frameCount">;
  clock: Pick<PuppetLayerClock, "playback" | "elapsedSeconds">;
};

export type PuppetAtlasFrameSample = ReturnType<typeof evaluateSpriteSequenceFrame> & {
  source: "puppet-layer" | "scene-clock";
  timeSeconds: number;
  loop: boolean;
  controllerAnimationId?: number;
  controllerPlayback?: PuppetLayerClock["playback"];
  controllerMode?: PuppetAnimation["mode"];
  controllerCycleSeconds?: number;
};

/**
 * Converts a TEXS rectangle into the texture transform used by an MDL Puppet.
 *
 * TEXS records are authored in the Puppet mesh's top-origin UV coordinate
 * system. Puppets deliberately upload their texture with `flipY=false`, so
 * that same origin must be retained here. Applying the screen-image formula
 * (`1 - y - height`) reverses atlas rows: a row-major 0..79 sheet then plays
 * 70..79, 60..69, ... and visibly jumps every row boundary.
 */
export function puppetAtlasFrameUv(
  frame: Pick<SpriteSequenceFrameIR, "x" | "y" | "width" | "height">,
  textureSize: readonly [number, number],
) {
  const [textureWidth, textureHeight] = textureSize;
  const repeat: [number, number] = [frame.width / textureWidth, frame.height / textureHeight];
  return {
    repeat,
    offset: [
      frame.x / textureWidth,
      PUPPET_ATLAS_FLIP_Y ? 1 - (frame.y + frame.height) / textureHeight : frame.y / textureHeight,
    ] as [number, number],
  };
}

function finiteNonNegative(value: number) {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Samples a Puppet atlas from its authored TEXS sequence.
 *
 * The TEXS `loop` bit remains authoritative: a one-shot MDLA pose must not
 * freeze a looping image atlas once the bone reaches its terminal keyframe.
 * When an atlas is paired with an MDLA layer, though, the layer clip duration
 * is its authored phase length. Mapping the two durations prevents the TEXS
 * sheet from wrapping halfway through its companion pose (for example 2.4 s
 * of TEXS frames alongside a 3 s MDLA clip). A `single` MDLA stays terminal
 * after its first run; only the TEXS phase repeats. The layer clock remains
 * the sole authority for play/pause/stop.
 */
export function samplePuppetAtlasFrame(
  sequence: SpriteSequenceIR,
  sceneElapsedSeconds: number,
  controller?: PuppetAtlasController,
): PuppetAtlasFrameSample {
  if (!controller) {
    const timeSeconds = finiteNonNegative(sceneElapsedSeconds);
    return { ...evaluateSpriteSequenceFrame(sequence, timeSeconds), source: "scene-clock", timeSeconds, loop: sequence.loop };
  }
  const cycleSeconds = controller.animation.frameCount / controller.animation.fps;
  const elapsed = finiteNonNegative(controller.clock.elapsedSeconds);
  const validCycle = Number.isFinite(cycleSeconds) && cycleSeconds > 0;
  const declaredAtlasDuration = sequence.totalDuration
    ?? (sequence.frames?.reduce((total, frame) => total + frame.duration, 0) ?? 0);
  const atlasDuration = declaredAtlasDuration > 0
    ? declaredAtlasDuration
    : (sequence.frameCount > 0 && sequence.fps > 0 ? sequence.frameCount / sequence.fps : 0);
  const canPhaseMap = validCycle && Number.isFinite(atlasDuration) && atlasDuration > 0;
  let timeSeconds = elapsed;
  if (canPhaseMap && sequence.loop) {
    if (controller.animation.mode === "mirror") {
      const phase = (elapsed % (cycleSeconds * 2)) / cycleSeconds;
      timeSeconds = (phase <= 1 ? phase : 2 - phase) * atlasDuration;
    } else {
      // `single` uses a repeated texture phase while the MDLA itself remains
      // clamped by samplePuppetTrackFrames after its initial cycle.
      timeSeconds = ((elapsed % cycleSeconds) / cycleSeconds) * atlasDuration;
    }
  }
  return {
    ...evaluateSpriteSequenceFrame(sequence, timeSeconds),
    source: "puppet-layer",
    timeSeconds,
    loop: sequence.loop,
    controllerAnimationId: controller.animationId,
    controllerPlayback: controller.clock.playback,
    controllerMode: controller.animation.mode,
    controllerCycleSeconds: cycleSeconds,
  };
}
