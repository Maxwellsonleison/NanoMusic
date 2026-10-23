import { evaluateProperty } from "./sceneIr.ts";
import type { SceneDiagnostic } from "./sceneIr";
import type { RenderGraphIR, RenderPassIR, RenderResourceIR } from "./sceneRenderGraph";

export type RenderExecutionEvent = {
  passId: string;
  nodeId?: string;
  /** Authored SSA inputs, retained for unavailable-resource diagnostics. */
  inputResourceIds?: string[];
  /** Authored SSA output, retained for unavailable-resource diagnostics. */
  outputResourceId?: string;
  /** Present only for explicit interactive profiling. Includes resource
   * resolution, target acquisition and CPU-side WebGL submission for this
   * pass; it is not a synchronous GPU timer query. */
  cpuMs?: number;
  executed: boolean;
  reason?: "unsupported" | "input-unavailable" | "output-unavailable" | "visibility-off";
};

export type RenderPassResource<T> = { resource: RenderResourceIR; handle: T };
export type RenderPassExecutionContext<T> = {
  pass: RenderPassIR;
  inputs: RenderPassResource<T>[];
  output?: RenderPassResource<T>;
};
export type RenderPassAdapter<T> = {
  resolveExternal(resource: RenderResourceIR): T | undefined;
  createTarget(resource: RenderResourceIR): T | undefined;
  execute(context: RenderPassExecutionContext<T>): void;
  /** A compiler-proven logical layer operation can retain its source handle.
   * Its transitive lifetime must already be included in graph allocation. */
  aliasOutput?(pass: RenderPassIR, inputs: RenderPassResource<T>[]): T | undefined;
  disposeTarget?(handle: T, resource: RenderResourceIR): void;
};

export function validateRenderTargetAliases(graph: RenderGraphIR): SceneDiagnostic[] {
  const diagnostics: SceneDiagnostic[] = [];
  const allocated = graph.resources.filter((resource) => resource.allocation);
  for (let leftIndex = 0; leftIndex < allocated.length; leftIndex += 1) {
    const left = allocated[leftIndex];
    for (let rightIndex = leftIndex + 1; rightIndex < allocated.length; rightIndex += 1) {
      const right = allocated[rightIndex];
      if (left.allocation!.slot !== right.allocation!.slot) continue;
      const overlap = left.allocation!.firstUse <= right.allocation!.lastUse && right.allocation!.firstUse <= left.allocation!.lastUse;
      if (overlap) diagnostics.push({
        code: "RenderTargetAliasLifetimeConflict",
        severity: "error",
        message: `资源 ${left.id} 与 ${right.id} 在 slot ${left.allocation!.slot} 的生命周期重叠。`,
      });
      const compatible = left.width === right.width
        && left.height === right.height
        && left.format === right.format
        && left.colorSpace === right.colorSpace
        && left.alphaMode === right.alphaMode;
      if (!compatible) diagnostics.push({
        code: "RenderTargetAliasDescriptorConflict",
        severity: "error",
        message: `资源 ${left.id} 与 ${right.id} 共享 slot ${left.allocation!.slot}，但尺寸/格式/ColorSpace/AlphaMode 不一致。`,
      });
    }
  }
  return diagnostics;
}

/**
 * Owns render-graph traversal. It deliberately has no WebGL dependency: callers
 * register their drawing adapter, while this class enforces graph order and the
 * rule that an unsupported pass can never reach a renderer.
 */
export class SceneRenderExecutor {
  private graph: RenderGraphIR | undefined;

  prepare(graph: RenderGraphIR | undefined): SceneDiagnostic[] {
    this.graph = graph;
    return graph ? [...graph.diagnostics, ...validateRenderTargetAliases(graph)] : [];
  }

  get hasGraph() {
    return this.graph !== undefined;
  }

  /** Ordered scene-accumulator writes, excluding node-local material passes. */
  getSceneCompositionPasses() {
    return this.graph?.passes.filter((pass) => pass.supported
      && (pass.kind === "final-composite" || pass.kind === "color-blend" || pass.kind === "particle-sprite" || pass.kind === "particle-refract")) ?? [];
  }

  execute(draw: (pass: RenderPassIR) => void): RenderExecutionEvent[] {
    if (!this.graph) return [];
    return this.graph.passes.map((pass) => {
      if (!pass.supported) return { passId: pass.id, nodeId: pass.nodeId, executed: false, reason: "unsupported" };
      draw(pass);
      return { passId: pass.id, nodeId: pass.nodeId, executed: true };
    });
  }

  /**
   * Executes the graph one pass at a time with concrete resource handles.
   * The adapter owns API-specific draw/copy commands; this method owns SSA
   * resource resolution, render-target alias slots and unsupported isolation.
   */
  executeResources<T>(adapter: RenderPassAdapter<T>, options?: {
    userPropertyValues?: Readonly<Record<string, unknown>>;
    evaluatedVisibility?: ReadonlyMap<string, boolean>;
    /** Diagnostic-only: annotate events with CPU submission durations. */
    profilePasses?: boolean;
  }): RenderExecutionEvent[] {
    if (!this.graph) return [];
    const resourceById = new Map(this.graph.resources.map((resource) => [resource.id, resource]));
    const handleByResource = new Map<string, T>();
    const handleBySlot = new Map<number, T>();
    const createdTargets: { handle: T; resource: RenderResourceIR }[] = [];
    const resolve = (resource: RenderResourceIR) => {
      const existing = handleByResource.get(resource.id);
      if (existing !== undefined) return existing;
      if (resource.kind === "external-texture") {
        const handle = adapter.resolveExternal(resource);
        if (handle !== undefined) handleByResource.set(resource.id, handle);
        return handle;
      }
      const slot = resource.allocation?.slot;
      if (slot !== undefined && handleBySlot.has(slot)) {
        const handle = handleBySlot.get(slot)!;
        handleByResource.set(resource.id, handle);
        return handle;
      }
      const handle = adapter.createTarget(resource);
      if (handle === undefined) return undefined;
      createdTargets.push({ handle, resource });
      handleByResource.set(resource.id, handle);
      if (slot !== undefined) {
        handleBySlot.set(slot, handle);
      }
      return handle;
    };
    const events: RenderExecutionEvent[] = [];
    for (const pass of this.graph.passes) {
      const startedAt = options?.profilePasses ? performance.now() : 0;
      const recordEvent = (event: RenderExecutionEvent) => {
        if (options?.profilePasses) event.cpuMs = Math.round((performance.now() - startedAt) * 100) / 100;
        events.push(event);
      };
      if (!pass.supported) {
        // Isolated post-effects are identity-bypassed by the graph backend.
        // Preserve that same concrete handle here.  Leaving the output
        // unresolved makes a later consumer allocate its nominal slot, which
        // can recycle the input target before resolveChain reaches it and turn
        // an isolated pass into an unrelated black/foreign texture.
        if (pass.output && pass.inputs.length > 0) {
          const fallbackId = pass.fallbackInput ?? pass.inputs[0];
          const fallbackResource = resourceById.get(fallbackId);
          const outputResource = resourceById.get(pass.output);
          const fallbackHandle = fallbackResource ? resolve(fallbackResource) : undefined;
          if (outputResource && fallbackHandle !== undefined) handleByResource.set(outputResource.id, fallbackHandle);
        }
        recordEvent({ passId: pass.id, nodeId: pass.nodeId, executed: false, reason: "unsupported" });
        continue;
      }
      // A gated pass that evaluates off costs no draw. When it selects between
      // its chain output and a fallback, the output aliases the fallback so
      // downstream consumers read the bypass input transparently.
      if ((options?.evaluatedVisibility?.has(pass.id)
        ? options.evaluatedVisibility.get(pass.id) === false
        : pass.visibility !== undefined && evaluateProperty(pass.visibility, 0, options?.userPropertyValues ?? {}) === false)) {
        if (pass.output && pass.fallbackInput) {
          const outputResource = resourceById.get(pass.output);
          const fallbackResource = resourceById.get(pass.fallbackInput);
          const fallbackHandle = fallbackResource ? resolve(fallbackResource) : undefined;
          if (outputResource && fallbackHandle !== undefined) handleByResource.set(outputResource.id, fallbackHandle);
        }
        recordEvent({ passId: pass.id, nodeId: pass.nodeId, executed: false, reason: "visibility-off" });
        continue;
      }
      const inputs = pass.inputs.map((id) => {
        const resource = resourceById.get(id);
        const handle = resource ? resolve(resource) : undefined;
        return resource && handle !== undefined ? { resource, handle } : undefined;
      });
      if (inputs.some((input) => input === undefined)) {
        recordEvent({
          passId: pass.id,
          nodeId: pass.nodeId,
          executed: false,
          reason: "input-unavailable",
          inputResourceIds: [...pass.inputs],
          outputResourceId: pass.output,
        });
        continue;
      }
      let output: RenderPassResource<T> | undefined;
      if (pass.output) {
        const resource = resourceById.get(pass.output);
        const alias = adapter.aliasOutput?.(pass, inputs as RenderPassResource<T>[]);
        if (resource && alias !== undefined) handleByResource.set(resource.id, alias);
        const handle = alias ?? (resource ? resolve(resource) : undefined);
        if (!resource || handle === undefined) {
          recordEvent({
            passId: pass.id,
            nodeId: pass.nodeId,
            executed: false,
            reason: "output-unavailable",
            inputResourceIds: [...pass.inputs],
            outputResourceId: pass.output,
          });
          continue;
        }
        output = { resource, handle };
      }
      adapter.execute({ pass, inputs: inputs as RenderPassResource<T>[], output });
      recordEvent({ passId: pass.id, nodeId: pass.nodeId, executed: true });
    }
    if (adapter.disposeTarget) {
      for (const { handle, resource } of createdTargets) adapter.disposeTarget(handle, resource);
    }
    return events;
  }

  /**
   * The current Three adapter still groups a node's intermediate targets into a
   * single pipeline. Traversing the graph here preserves its topological node
   * order and keeps isolated nodes out of that pipeline until each Pass is split
   * into its own adapter command.
   */
  executeNodePipelines(drawNode: (nodeId: string) => void): RenderExecutionEvent[] {
    const blockedNodes = new Set(this.graph?.passes
      .filter((pass) => !pass.supported && pass.nodeId && pass.blocksNode !== false)
      .map((pass) => pass.nodeId!) ?? []);
    const drawn = new Set<string>();
    return this.execute((pass) => {
      if (!pass.nodeId || blockedNodes.has(pass.nodeId) || drawn.has(pass.nodeId)) return;
      drawn.add(pass.nodeId);
      drawNode(pass.nodeId);
    });
  }
}
