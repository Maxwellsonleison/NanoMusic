import type { RenderPassIR, RenderResourceIR } from "./sceneRenderGraph";

/** Delay only independent, canonical image rasters and their copy/tint/opacity
 * prefix, never package shaders,
 * videos, captures, effects or feedback writes. All non-prefix commands retain
 * their exact relative order. Called before interval allocation so shortened
 * lifetimes and any slot reuse are compiled together, rather than patched at
 * runtime. Every original pass still executes once per frame. */
export function scheduleIndependentBases(
  passes: readonly RenderPassIR[], resources: ReadonlyMap<string, RenderResourceIR>,
): RenderPassIR[] {
  const reads = (p: RenderPassIR) => [
    ...p.inputs, p.fallbackInput, p.originalEffectInput, p.terminalLayerInput,
    p.baseLayerInput, p.sceneColorInput, ...p.samplers.map(s => s.resourceId),
    ...p.binds?.map(b => b.resourceId) ?? [],
  ].filter((id): id is string => Boolean(id));
  // The existing executor retains a slot's FIRST physical descriptor.
  // SceneColor alone is display-scaled; equal nominal image dimensions can
  // therefore inherit/donate a differently sized slot. Keep this whole alias
  // domain in its original order, including its consumers, rather than
  // silently changing legacy physical resolution while repacking intervals.
  const descriptor = (r: RenderResourceIR) => JSON.stringify([r.width, r.height, r.format, r.colorSpace, r.alphaMode]);
  const presentationDomain = new Set([...resources.values()].filter(r => r.kind === "scene-output").map(descriptor));
  const pending = new Map<string, RenderPassIR>();
  const independent = (p: RenderPassIR) => (p.kind === "base-texture"
      || (["copy", "tint", "opacity"].includes(p.kind) && p.executionMode !== "command" && p.inputs.length > 0)) && p.supported
    && !!p.output && resources.get(p.output)?.kind === "temporary"
    && !presentationDomain.has(descriptor(resources.get(p.output)!))
    && !resources.get(p.output)?.persistenceKey && !p.feedback && !p.sceneColorInput
    && p.samplers.every(s => !s.systemTexture)
    && reads(p).every(id => pending.has(id) || (resources.get(id)?.kind === "external-texture"
      && !resources.get(id)?.mediaKind && !resources.get(id)?.persistenceKey));
  const result: RenderPassIR[] = [];
  const emit = (output: string) => {
    const pass = pending.get(output);
    if (!pass) return;
    pending.delete(output);
    for (const input of reads(pass)) emit(input);
    result.push(pass);
  };
  for (const pass of passes) {
    if (independent(pass)) { pending.set(pass.output!, pass); continue; }
    for (const input of reads(pass)) emit(input);
    result.push(pass);
  }
  // A dangling prefix must not move beyond the final accumulator write:
  // interval allocation could recycle that output before its present blit.
  // Preserve the entire original schedule if any prefix has no later reader.
  if (pending.size) return [...passes];
  return result;
}
