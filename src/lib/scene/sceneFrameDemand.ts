import type { RenderGraphIR, RenderPassIR } from "./sceneRenderGraph.ts";

export type SceneFrameDemand = {
  required: ReadonlySet<string>;
  overrides: ReadonlyMap<string, RenderPassIR>;
};

/** Retain the original physical SceneColor writes/rounding. Only dependencies
 * that cannot contribute to this frame are removed from traversal. */
export function buildSceneFrameDemand(graph: RenderGraphIR, hiddenFinals: ReadonlySet<string>): SceneFrameDemand {
  const overrides = new Map<string, RenderPassIR>();
  const producers = new Map(graph.passes.filter(p => p.output).map(p => [p.output!, p]));
  const resources = new Map(graph.resources.map(r => [r.id, r]));
  for (const pass of graph.passes) {
    if (pass.kind !== "final-composite" || !hiddenFinals.has(pass.id) || !pass.inputs[1]
      || resources.get(pass.inputs[1])?.kind !== "scene-output") continue;
    // Exactly the existing hidden-layer prefill: one shader copy into the
    // same original output attachment, not a texture/storage alias.
    overrides.set(pass.id, { ...pass, kind: "copy", inputs: [pass.inputs[1]], samplers: [],
      clear: false, executionMode: "command", physicalAlias: undefined, fallbackInput: undefined,
      terminalLayerInput: undefined, baseLayerInput: undefined, originalEffectInput: undefined, binds: undefined });
  }
  const required = new Set<string>();
  const visit = (id: string) => {
    const source = producers.get(id);
    if (!source || required.has(source.id)) return;
    required.add(source.id);
    const pass = overrides.get(source.id) ?? source;
    const optional = [pass.fallbackInput, pass.originalEffectInput, pass.terminalLayerInput, pass.baseLayerInput,
      ...pass.binds?.map(bind => bind.resourceId) ?? []].filter((id): id is string => Boolean(id));
    for (const input of [...pass.inputs, ...optional, ...pass.samplers.flatMap(s => s.resourceId ? [s.resourceId] : [])]) visit(input);
  };
  // The last authored SceneColor write (including models/particles) presents.
  const final = [...graph.passes].reverse().find(p => p.output && resources.get(p.output)?.kind === "scene-output");
  if (final?.output) visit(final.output);
  else for (const pass of graph.passes) required.add(pass.id);
  for (const pass of graph.passes) {
    // A hidden effect's feedback must continue evolving before it is revealed.
    if (pass.output && (resources.get(pass.output)?.persistenceKey || pass.inputs.includes("frame:history"))) visit(pass.output);
  }
  return { required, overrides };
}
