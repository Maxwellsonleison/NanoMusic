import type * as THREE from "three";
import { createSceneFrameSnapshot, type SceneFrameSnapshot } from "./sceneScriptCompatibility.ts";
import { evaluateProperty, type RuntimeProperty } from "./sceneIr.ts";
import { evaluateWpeAudioConstant, type SceneAudioFrame, type WpeAudioConstantState } from "./sceneAudioBridge.ts";
import { isMediaThumbnailAnimation } from "./sceneMediaTextures.ts";
import { SceneGeometryResourceTable } from "./sceneGeometryResources.ts";
import { captureGraphDrawState, type GraphDrawState, type GraphParticleDrawState } from "./sceneGraphDrawState.ts";
import { copySceneUniformValue } from "./sceneGraphMaterials.ts";
import type { SceneFrameCommit } from "./sceneFrameCommit.ts";
import type { RenderGraphIR } from "./sceneRenderGraph.ts";
import type { WpeUniformBinding } from "./sceneShaderProcess.ts";
import type { SceneLightInput } from "./sceneGraphBackend.ts";

export type EvaluatedSceneConstant = Readonly<{
  value: unknown;
  source: "runtime-property" | "legacy-audio-adapter" | "authored-constant" | "media-thumbnail-timeline";
}>;
export type SceneEvaluatedFrame = Readonly<{
  commit: SceneFrameCommit;
  state: SceneFrameSnapshot;
  pointer: Readonly<{ current: readonly [number, number]; previous: readonly [number, number] }>;
  nodes: ReadonlyMap<string, GraphDrawState>;
  particles: ReadonlyMap<string, GraphParticleDrawState>;
  constants: ReadonlyMap<string, Readonly<Record<string, unknown>>>;
  shaderConstants: ReadonlyMap<string, Readonly<Record<string, EvaluatedSceneConstant>>>;
  visibility: ReadonlyMap<string, boolean>;
  lights: readonly SceneLightInput[];
  ambient: readonly [number, number, number];
}>;
type FrameInput = Pick<SceneEvaluatedFrame, "commit" | "state" | "pointer">;

export function evaluateSceneConstant<T>(value: unknown, fallback: T, state: SceneFrameSnapshot): T {
  if (value && typeof value === "object") {
    if ("kind" in value) return evaluateProperty(value as RuntimeProperty<T>, state.runtimeSeconds, state.userProperties);
    if ("user" in value || "value" in value) {
      const binding = value as { user?: string; value?: T };
      if (binding.user && Object.hasOwn(state.userProperties, binding.user)) {
        const override = state.userProperties[binding.user];
        if (override !== undefined) return override as T;
      }
      return binding.value ?? fallback;
    }
  }
  return (value as T | undefined) ?? fallback;
}

/** Stateful CPU evaluator. Runtime scripts/pose/particles finish before publish;
 * rendering then consumes this value without traversing runtime objects or
 * advancing property/audio state. Seeking still uses the simulation replay
 * policy; publishing a frame does not claim a stateless seek. */
export class SceneFrameEvaluator {
  readonly resources = new SceneGeometryResourceTable();
  private graph: RenderGraphIR | undefined;
  private bindings: ReadonlyMap<string, readonly WpeUniformBinding[]> = new Map();
  private readonly audioStates = new Map<string, WpeAudioConstantState>();
  private epoch: number | undefined;
  private current: SceneEvaluatedFrame | undefined;
  configure(graph: RenderGraphIR, bindings: ReadonlyMap<string, readonly WpeUniformBinding[]>) {
    this.dispose(); this.graph = graph; this.bindings = bindings;
  }
  reset() { this.current = undefined; this.epoch = undefined; this.audioStates.clear(); this.resources.reset(); }
  dispose() { this.reset(); this.graph = undefined; this.bindings = new Map(); }
  get snapshot() { return this.current; }

  publish(input: FrameInput & {
    nodes?: Iterable<readonly [string, THREE.Mesh]>;
    particles?: Iterable<readonly [string, THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>]>;
    lights?: readonly SceneLightInput[]; ambient?: readonly [number, number, number];
    designSpaceLayerProjection?: boolean; mediaThumbnailElapsedSeconds?: number;
  }): SceneEvaluatedFrame {
    if (this.current && this.current.commit.epoch === input.commit.epoch && this.current.commit.step === input.commit.step && this.current.commit.revision === input.commit.revision) return this.current;
    if (this.epoch !== input.commit.epoch) this.audioStates.clear();
    this.epoch = input.commit.epoch;
    const state = createSceneFrameSnapshot(input.state);
    const nodes = new Map([...input.nodes ?? []].map(([id, mesh]) => [id, captureGraphDrawState(mesh, this.resources)]));
    const particles = new Map([...input.particles ?? []].map(([id, mesh]) => [id, captureGraphDrawState(mesh, this.resources)]));
    const constants = new Map<string, Readonly<Record<string, unknown>>>();
    const shaderConstants = new Map<string, Readonly<Record<string, EvaluatedSceneConstant>>>();
    const visibility = new Map<string, boolean>();
    for (const pass of this.graph?.passes ?? []) {
      constants.set(pass.id, Object.freeze(Object.fromEntries(Object.entries(pass.constants).map(([name, value]) =>
        [name, copySceneUniformValue(evaluateSceneConstant(value, undefined, state))]))));
      visibility.set(pass.id, pass.visibility === undefined || evaluateProperty(pass.visibility, state.runtimeSeconds, state.userProperties) !== false);
      const evaluated: Record<string, EvaluatedSceneConstant> = {};
      for (const uniform of this.bindings.get(pass.id) ?? []) {
        const name = uniform.property ?? uniform.name, raw = pass.constants[name];
        if (raw === undefined) continue;
        const property = raw as RuntimeProperty<unknown> | undefined;
        let value: unknown, source: EvaluatedSceneConstant["source"];
        if (input.designSpaceLayerProjection && property?.kind === "script" && property.timeline && isMediaThumbnailAnimation(property.scriptRef)) {
          value = input.mediaThumbnailElapsedSeconds === undefined ? property.defaultValue
            : evaluateProperty({ kind: "timeline", ...property.timeline }, input.mediaThumbnailElapsedSeconds, state.userProperties);
          source = "media-thumbnail-timeline";
        } else {
          const key = `${pass.id}:${name}`;
          let audioState = this.audioStates.get(key);
          if (!audioState) { audioState = {}; this.audioStates.set(key, audioState); }
          const audio = evaluateWpeAudioConstant(raw, uniform.defaultValue, state.audio as SceneAudioFrame,
            state.userProperties, state.runtimeSeconds, audioState);
          value = audio === undefined ? evaluateSceneConstant(raw, uniform.defaultValue, state) : audio;
          source = property?.kind === "script" ? "runtime-property" : audio === undefined ? "authored-constant" : "legacy-audio-adapter";
        }
        evaluated[uniform.name] = Object.freeze({ value: copySceneUniformValue(value), source });
      }
      shaderConstants.set(pass.id, Object.freeze(evaluated));
    }
    this.current = Object.freeze({ commit: Object.freeze({ ...input.commit }), state,
      pointer: Object.freeze({ current: Object.freeze([...input.pointer.current]) as readonly [number, number],
        previous: Object.freeze([...input.pointer.previous]) as readonly [number, number] }),
      nodes, particles, constants, shaderConstants, visibility,
      lights: Object.freeze((input.lights ?? []).map(light => Object.freeze({ ...light, color: [...light.color] as [number, number, number],
        worldPosition: [...light.worldPosition] as [number, number, number], worldDirection: light.worldDirection ? [...light.worldDirection] as [number, number, number] : undefined }))),
      ambient: Object.freeze([...(input.ambient ?? [0, 0, 0])]) as readonly [number, number, number],
    });
    return this.current;
  }
}
