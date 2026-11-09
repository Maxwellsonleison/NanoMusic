import type { RenderPassIR, RenderResourceIR } from "./sceneRenderGraph";

const reads = (p: RenderPassIR) => new Set([ ...p.inputs, p.fallbackInput, p.originalEffectInput,
  p.terminalLayerInput, p.baseLayerInput, p.sceneColorInput, ...p.samplers.map(s => s.resourceId),
  ...p.binds?.map(b => b.resourceId) ?? [] ].filter((id): id is string => !!id));
const descriptor = (r: RenderResourceIR) => JSON.stringify([r.width, r.height, r.format, r.colorSpace, r.alphaMode]);

/** Android materializes these four canonical commands. Their actual reads are
 * capture B -> copy A -> tint B -> opacity A; the old conservative logical-copy
 * intervals allocate a third attachment. Every original draw and rounding
 * boundary remains. No pixels or history are retained across frames.
 *
 * Keep the existing terminal slot and its later consumers; borrow the existing
 * copy slot only after checking every overlapping resource lifetime.
 * SceneColor alone is display-scaled: exclude its complete nominal descriptor
 * domain as well as any original heterogeneous slot, rather than silently
 * correcting inherited legacy resolutions while changing this allocation. */
export function pairCanonicalCaptureTargets(
  passes: readonly RenderPassIR[], resources: Map<string, RenderResourceIR>,
): number {
  return pairCanonicalLayerTargets(passes, resources, "scene-capture");
}

/** Same current-frame lifetime proof for an ordinary image prefix. A base
 * may rasterize node-local UVs or borrow its external asset; neither changes
 * the four original commands or the terminal allocation. No pixel cache. */
export function pairCanonicalBaseTargets(
  passes: readonly RenderPassIR[], resources: Map<string, RenderResourceIR>,
): number {
  return pairCanonicalLayerTargets(passes, resources, "base-texture");
}

function pairCanonicalLayerTargets(
  passes: readonly RenderPassIR[], resources: Map<string, RenderResourceIR>,
  rootKind: "scene-capture" | "base-texture",
): number {
  if (passes.some(p => p.kind === "model-layer" || p.kind === "puppet-raster")) return 0;
  const consumers = new Map<string, Set<RenderPassIR>>(), lastRead = new Map<string, number>();
  const order = new Map(passes.map((p, i) => [p.id, i]));
  passes.forEach((p, i) => { for (const id of reads(p)) {
    const set = consumers.get(id) ?? new Set(); set.add(p); consumers.set(id, set); lastRead.set(id, i);
  }});
  const slots = new Map<number, RenderResourceIR[]>();
  for (const r of resources.values()) if (r.allocation) {
    const slot = r.allocation.slot, set = slots.get(slot) ?? []; set.push(r); slots.set(slot, set);
  }
  const sceneDescriptors = new Set([...resources.values()].filter(r => r.kind === "scene-output").map(descriptor));
  let paired = 0;
  for (const capture of passes) {
    const base = capture.output && resources.get(capture.output);
    if (capture.kind !== rootKind || !capture.nodeId || !base || capture.inputs.length !== 1
      || sceneDescriptors.has(descriptor(base))) continue;
    if (rootKind === "scene-capture") {
      if (resources.get(capture.inputs[0]!)?.kind !== "scene-output") continue;
    } else if ([...reads(capture)].some(id => {
      const source = resources.get(id);
      return source?.kind !== "external-texture" || source.persistenceKey || source.historyInitial
        || id === "frame:history" || source.producerPassId || source.mediaKind;
    })) continue;
    const chain = [capture];
    for (const kind of ["copy", "tint", "opacity"] as const) {
      const previous = chain.at(-1)!, next = [...consumers.get(previous.output!) ?? []];
      if (next.length !== 1) break;
      const p = next[0]!;
      if (p.kind !== kind || p.nodeId !== capture.nodeId || p.executionMode === "command"
        || p.inputs.length !== 1 || p.inputs[0] !== previous.output || reads(p).size !== 1
        || order.get(p.id)! <= order.get(previous.id)!) break;
      chain.push(p);
    }
    if (chain.length !== 4 || !consumers.get(chain[3]!.output!)?.size) continue;
    const contract = descriptor(base);
    if (chain.some(p => {
      const r = p.output && resources.get(p.output);
      return !p.supported || p.visibility !== undefined || p.feedback || p.physicalAlias
        || p.samplers.some(s => s.systemTexture) || !r || r.kind !== "temporary" || r.persistenceKey || !r.allocation
        || descriptor(r) !== contract || slots.get(r.allocation.slot)!.some(other => other.kind === "scene-output"
          || other.persistenceKey || descriptor(other) !== contract);
    })) continue;
    const outputs = chain.map(p => resources.get(p.output!)!);
    const [a, b, c, terminal] = outputs.map(r => r.allocation!.slot);
    if (a !== terminal || a === b || c === a || c === b
      || chain.some((p, i) => order.get(p.id)! !== order.get(capture.id)! + i)) continue;
    const replacements = new Map(outputs.map((r, i) => {
      const firstUse = order.get(chain[i]!.id)!;
      return [r.id, { ...r, allocation: { slot: i % 2 === 0 ? b! : a!, firstUse,
        lastUse: Math.max(firstUse, lastRead.get(r.id) ?? firstUse) } }];
    }));
    // Inclusive endpoints matter: a draw cannot sample its output attachment.
    // Inspect the current map, including earlier successful pairs, so borrowing
    // a globally shared slot never invalidates another chain or late reader.
    if ([...replacements.values()].some(r => [...resources.values()].some(original => {
      const other = replacements.get(original.id) ?? original;
      return other.id !== r.id && other.allocation?.slot === r.allocation.slot
        && other.allocation.firstUse <= r.allocation.lastUse
        && r.allocation.firstUse <= other.allocation.lastUse;
    }))) continue;
    for (const [id, replacement] of replacements) resources.set(id, replacement);
    paired++;
  }
  return paired;
}
