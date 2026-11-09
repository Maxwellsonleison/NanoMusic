import { evaluateProperty } from "./sceneIr.ts";
import type { SceneDiagnostic } from "./sceneIr";
import type { RenderGraphIR, RenderPassIR, RenderResourceIR } from "./sceneRenderGraph";
import type { SceneFrameDemand } from "./sceneFrameDemand.ts";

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
  demandPruned?: boolean;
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
  /** Actual borrowed backing AFTER the adapter ran. Unlike aliasOutput this
   * never removes a draw or changes its rounding/storage boundary. */
  borrowedOutput?(context: RenderPassExecutionContext<T>): T | undefined;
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
  private slotFinalUse?: Map<number, number>;

  prepare(graph: RenderGraphIR | undefined): SceneDiagnostic[] {
    this.graph = graph;
    this.slotFinalUse = undefined;
    this.retirementByDemand = new WeakMap();
    this.materializedLastReads = undefined;
    this.materializedReadsByDemand = new WeakMap();
    return graph ? [...graph.diagnostics, ...validateRenderTargetAliases(graph)] : [];
  }

  private retirementByDemand = new WeakMap<SceneFrameDemand, Map<number,number>>();
  private materializedLastReads?: Map<string, number>;
  private materializedReadsByDemand = new WeakMap<SceneFrameDemand, Map<string, number>>();

  private materializedReadPlan(demand?: SceneFrameDemand) {
    const cached = demand ? this.materializedReadsByDemand.get(demand) : this.materializedLastReads;
    if (cached) return cached;
    const last = new Map<string, number>();
    this.graph!.passes.forEach((original, order) => {
      const pass = demand?.overrides.get(original.id) ?? original;
      if (demand && !demand.required.has(pass.id)) return;
      for (const id of [pass.output, ...pass.inputs, pass.fallbackInput, pass.originalEffectInput,
        pass.terminalLayerInput, pass.baseLayerInput, ...pass.samplers?.map(s => s.resourceId) ?? [],
        ...pass.binds?.map(b => b.resourceId) ?? []]) if (id) last.set(id, order);
    });
    if (demand) this.materializedReadsByDemand.set(demand, last); else this.materializedLastReads = last;
    return last;
  }

  private retirementPlan(demand?: SceneFrameDemand): Map<number,number> {
    const cached=demand?this.retirementByDemand.get(demand):undefined;if(cached)return cached;
    const graph=this.graph!;
    const last=new Map<string,number>();
    const passes=graph.passes.map((p,order)=>({pass:demand?.overrides.get(p.id)??p,order})).filter(({pass})=>!demand||demand.required.has(pass.id));
    for(const {pass,order}of passes){
      if(pass.output)last.set(pass.output,Math.max(last.get(pass.output)??-1,order));
      const reads=[...pass.inputs,pass.fallbackInput,pass.originalEffectInput,pass.terminalLayerInput,pass.baseLayerInput,
        ...pass.samplers?.map(s=>s.resourceId)??[],...pass.binds?.map(b=>b.resourceId)??[]];
      for(const id of reads)if(id)last.set(id,Math.max(last.get(id)??-1,order));
    }
    // Borrowed outputs keep every original source alive through the final
    // consumer. No GPU copy, shader, storage format or sampler is changed.
    let changed=true;while(changed){changed=false;for(const {pass}of passes){
      if(!pass.output)continue;
      const identity=pass.physicalAlias||(pass.kind==="copy"&&pass.executionMode!=="command");
      const fallback=!pass.supported||(pass.visibility!==undefined&&pass.fallbackInput);
      if(!identity&&!fallback)continue;
      const inputs=identity?pass.inputs:[pass.fallbackInput??pass.inputs[0]];
      for(const source of inputs){const end=last.get(pass.output)??-1;if(source&&(last.get(source)??-1)<end){last.set(source,end);changed=true;}}
    }}
    const slots=new Map<number,number>();for(const resource of graph.resources)if(resource.allocation&&last.has(resource.id)){
      const slot=resource.allocation.slot;slots.set(slot,Math.max(slots.get(slot)??-1,last.get(resource.id)!));
    }
    if(demand)this.retirementByDemand.set(demand,slots);return slots;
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
    /** Diagnostic-only: annotate events with CPU submission durations. */
    profilePasses?: boolean;
    frameDemand?: SceneFrameDemand;
    /** Android only: retire a slot after its FINAL compiler-declared use.
     * Every SSA interval sharing the slot must have ended. GL command order
     * preserves submitted reads before a subsequent matching-target write. */
    releaseExpiredSlots?: boolean;
    /** Android materializes transient logical copies. Retire actual backing
     * after its last read instead of retaining every possible alias to frame
     * end. The adapter reports actual borrowing; desktop stays on slot life. */
    preciseMaterializedLifetimes?: boolean;
  }): RenderExecutionEvent[] {
    if (!this.graph) return [];
    const resourceById = new Map(this.graph.resources.map((resource) => [resource.id, resource]));
    const handleByResource = new Map<string, T>();
    const handleBySlot = new Map<number, T>();
    const createdTargets: { handle: T; resource: RenderResourceIR }[] = [];
    const precise = options?.preciseMaterializedLifetimes === true;
    const lastRead = precise ? this.materializedReadPlan(options?.frameDemand) : undefined;
    const owners = precise ? new Map<T, RenderResourceIR>() : undefined;
    const deadlines = precise ? new Map<T, number>() : undefined;
    const preciseSlotLastUse = precise ? new Map<number, number>() : undefined;
    if (precise) for (const resource of this.graph.resources) if (resource.allocation) {
      const slot = resource.allocation.slot;
      preciseSlotLastUse!.set(slot, Math.max(preciseSlotLastUse!.get(slot) ?? -1, lastRead!.get(resource.id) ?? -1));
    }
    const finalUse = !precise && options?.releaseExpiredSlots ? options.frameDemand ? this.retirementPlan(options.frameDemand) : this.slotFinalUse ??= this.retirementPlan() : undefined;
    const released = new Set<T>();
    const releaseSchedule = new Map<number, Array<{handle:T;resource:RenderResourceIR}>>();
    const retain = (handle: T, last: number) => {
      const resource = owners?.get(handle);
      if (!resource || resource.persistenceKey) return;
      const at = Math.max(deadlines!.get(handle) ?? -1, last + 1);
      deadlines!.set(handle, at);
      const due = releaseSchedule.get(at) ?? []; due.push({ handle, resource }); releaseSchedule.set(at, due);
    };
    const releaseBefore = (order: number) => {
      if ((!precise && !options?.releaseExpiredSlots) || !adapter.disposeTarget) return;
      for (const {handle,resource} of releaseSchedule.get(order) ?? []) {
        if (released.has(handle) || (precise && deadlines!.get(handle) !== order)) continue;
        adapter.disposeTarget(handle,resource);released.add(handle);
      }
      releaseSchedule.delete(order);
    };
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
      // Keep every original slot and its first physical descriptor. Splitting
      // a SceneColor ping-pong slot would both change inherited dimensions
      // and force repeated allocations when its size exceeds pool headroom.
      const handle = adapter.createTarget(resource);
      if (handle === undefined) return undefined;
      createdTargets.push({ handle, resource });
      if (precise) {
        owners!.set(handle, resource);
        retain(handle, slot !== undefined ? preciseSlotLastUse!.get(slot) ?? Infinity : lastRead!.get(resource.id) ?? Infinity);
      } else if (options?.releaseExpiredSlots && resource.allocation) {
        const at = (finalUse!.get(resource.allocation.slot) ?? Infinity) + 1;
        const due = releaseSchedule.get(at) ?? [];due.push({handle,resource});releaseSchedule.set(at,due);
      }
      handleByResource.set(resource.id, handle);
      if (slot !== undefined) {
        handleBySlot.set(slot, handle);
      }
      return handle;
    };
    const events: RenderExecutionEvent[] = [];
    let order=0;
    for (const original of this.graph.passes) {
      if(precise || options?.releaseExpiredSlots) releaseBefore(order);
      order++;
      const pass = options?.frameDemand?.overrides.get(original.id) ?? original;
      const startedAt = options?.profilePasses ? performance.now() : 0;
      const recordEvent = (event: RenderExecutionEvent) => {
        if (options?.profilePasses) event.cpuMs = Math.round((performance.now() - startedAt) * 100) / 100;
        events.push(event);
      };
      if (options?.frameDemand && !options.frameDemand.required.has(pass.id)) {
        recordEvent({ passId: pass.id, nodeId: pass.nodeId, executed: false, reason: "visibility-off", demandPruned: true });
        continue;
      }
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
          if (outputResource && fallbackHandle !== undefined) {
            handleByResource.set(outputResource.id, fallbackHandle);
            if (precise) retain(fallbackHandle, lastRead!.get(outputResource.id) ?? Infinity);
          }
        }
        recordEvent({ passId: pass.id, nodeId: pass.nodeId, executed: false, reason: "unsupported" });
        continue;
      }
      // A gated pass that evaluates off costs no draw. When it selects between
      // its chain output and a fallback, the output aliases the fallback so
      // downstream consumers read the bypass input transparently.
      if (pass.visibility !== undefined && evaluateProperty(pass.visibility, 0, options?.userPropertyValues ?? {}) === false) {
        if (pass.output && pass.fallbackInput) {
          const outputResource = resourceById.get(pass.output);
          const fallbackResource = resourceById.get(pass.fallbackInput);
          const fallbackHandle = fallbackResource ? resolve(fallbackResource) : undefined;
          if (outputResource && fallbackHandle !== undefined) {
            handleByResource.set(outputResource.id, fallbackHandle);
            if (precise) retain(fallbackHandle, lastRead!.get(outputResource.id) ?? Infinity);
          }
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
      if (precise && output) {
        const borrowed = adapter.borrowedOutput?.({ pass, inputs: inputs as RenderPassResource<T>[], output });
        if (borrowed !== undefined && borrowed !== output.handle) {
          handleByResource.set(output.resource.id, borrowed);
          retain(borrowed, lastRead!.get(output.resource.id) ?? Infinity);
        }
      }
      recordEvent({ passId: pass.id, nodeId: pass.nodeId, executed: true });
    }
    if (adapter.disposeTarget) {
      for (const { handle, resource } of createdTargets) if (!released.has(handle)) adapter.disposeTarget(handle, resource);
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
