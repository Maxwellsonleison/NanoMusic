import assert from "node:assert/strict";
import test from "node:test";
import { SceneRenderExecutor, validateRenderTargetAliases } from "../src/lib/scene/sceneRenderExecutor.ts";
import type { RenderGraphIR } from "../src/lib/scene/sceneRenderGraph.ts";

const graph: RenderGraphIR = {
  schemaVersion: 2,
  resources: [],
  diagnostics: [],
  coverage: { visibleImageNodes: 2, graphVisibleNodes: 1, visibleNodeCoverage: .5, estimatedVisibleArea: 2, graphArea: 1, estimatedAreaCoverage: .5, isolatedPrimaryLayers: 1, bypassedOptionalEffects: 0 },
  passes: [
    { id: "safe", nodeId: "safe-node", kind: "base-texture", inputs: [], samplers: [], combos: [], constants: {}, blend: "normal", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
    { id: "blocked", nodeId: "blocked-node", kind: "unsupported", inputs: [], samplers: [], combos: [], constants: {}, blend: "normal", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: false, diagnosticIds: ["RenderGraphNodeIsolated"] },
  ],
};

test("executor preserves order and never forwards unsupported passes", () => {
  const executor = new SceneRenderExecutor();
  executor.prepare(graph);
  const drawn: string[] = [];
  const events = executor.execute((pass) => drawn.push(pass.id));
  assert.deepEqual(drawn, ["safe"]);
  assert.deepEqual(events.map((event) => [event.passId, event.executed]), [["safe", true], ["blocked", false]]);
});

test("node pipeline adapter is entered once per supported node", () => {
  const executor = new SceneRenderExecutor();
  executor.prepare({ ...graph, passes: [...graph.passes, { ...graph.passes[0], id: "safe-final", kind: "final-composite" }] });
  const nodes: string[] = [];
  executor.executeNodePipelines((nodeId) => nodes.push(nodeId));
  assert.deepEqual(nodes, ["safe-node"]);
});

test("node pipeline adapter isolates the whole node when a blocking graph pass is unsupported", () => {
  const executor = new SceneRenderExecutor();
  executor.prepare({ ...graph, passes: [{ ...graph.passes[0] }, { ...graph.passes[1], nodeId: "safe-node" }] });
  const nodes: string[] = [];
  executor.executeNodePipelines((nodeId) => nodes.push(nodeId));
  assert.deepEqual(nodes, []);
});

test("node pipeline adapter retains a verified base node when an optional pass is isolated", () => {
  const executor = new SceneRenderExecutor();
  executor.prepare({ ...graph, passes: [{ ...graph.passes[0] }, { ...graph.passes[1], nodeId: "safe-node", blocksNode: false }] });
  const nodes: string[] = [];
  executor.executeNodePipelines((nodeId) => nodes.push(nodeId));
  assert.deepEqual(nodes, ["safe-node"]);
});

test("per-pass executor resolves resources and reuses only compiler-assigned target slots", () => {
  const resourceGraph: RenderGraphIR = {
    schemaVersion: 2,
    diagnostics: [],
    coverage: graph.coverage,
    resources: [
      { id: "external", kind: "external-texture", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight" },
      { id: "temp-a", kind: "temporary", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight", allocation: { slot: 0, firstUse: 0, lastUse: 1 } },
      { id: "scene", kind: "scene-output", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight" },
      { id: "temp-b", kind: "temporary", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight", allocation: { slot: 0, firstUse: 2, lastUse: 2 } },
    ],
    passes: [
      { id: "p0", kind: "copy", inputs: ["external"], output: "temp-a", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
      { id: "p1", kind: "copy", inputs: ["temp-a"], output: "scene", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
      { id: "p2", kind: "copy", inputs: ["scene"], output: "temp-b", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
    ],
  };
  const executor = new SceneRenderExecutor();
  assert.deepEqual(executor.prepare(resourceGraph), []);
  let targetCount = 0;
  const commands: { id: string; inputs: string[]; output?: string }[] = [];
  const disposed: string[] = [];
  const events = executor.executeResources({
    resolveExternal: () => "external-handle",
    createTarget: () => `target-${targetCount++}`,
    execute: ({ pass, inputs, output }) => commands.push({ id: pass.id, inputs: inputs.map((input) => input.handle), output: output?.handle }),
    disposeTarget: (handle) => disposed.push(handle),
  });
  assert.ok(events.every((event) => event.executed));
  assert.equal(commands[0]?.output, commands[2]?.output, "non-overlapping resources assigned to the same slot reuse one target");
  assert.notEqual(commands[0]?.output, commands[1]?.output, "scene output owns a distinct target");
  assert.deepEqual(disposed.sort(), ["target-0", "target-1"]);
});

test("resource-unavailable events identify the authored pass inputs and output", () => {
  const resourceGraph: RenderGraphIR = {
    schemaVersion: 2,
    diagnostics: [],
    coverage: graph.coverage,
    resources: [
      { id: "missing-external", kind: "external-texture", width: 16, height: 16, colorSpace: "srgb", alphaMode: "straight" },
      { id: "result", kind: "temporary", width: 16, height: 16, colorSpace: "srgb", alphaMode: "straight" },
    ],
    passes: [
      { id: "needs-input", nodeId: "node-7", kind: "copy", inputs: ["missing-external"], output: "result", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
    ],
  };
  const executor = new SceneRenderExecutor();
  executor.prepare(resourceGraph);
  const events = executor.executeResources({
    resolveExternal: () => undefined,
    createTarget: () => "target",
    execute: () => assert.fail("pass with an unavailable input must not draw"),
  });
  assert.deepEqual(events, [{
    passId: "needs-input",
    nodeId: "node-7",
    executed: false,
    reason: "input-unavailable",
    inputResourceIds: ["missing-external"],
    outputResourceId: "result",
  }]);
});

test("unsupported post-effects alias their input instead of allocating an output slot", () => {
  const resourceGraph: RenderGraphIR = {
    schemaVersion: 2,
    diagnostics: [],
    coverage: graph.coverage,
    resources: [
      { id: "external", kind: "external-texture", width: 16, height: 16, colorSpace: "srgb", alphaMode: "straight" },
      { id: "source", kind: "temporary", width: 16, height: 16, colorSpace: "srgb", alphaMode: "straight" },
      // This is intentionally allocated: the regression was caused when a
      // later consumer resolved this nominal resource after an unsupported
      // pass and recycled an unrelated slot.
      { id: "isolated", kind: "temporary", width: 16, height: 16, colorSpace: "srgb", alphaMode: "straight" },
      { id: "scene", kind: "scene-output", width: 16, height: 16, colorSpace: "srgb", alphaMode: "straight" },
    ],
    passes: [
      { id: "source", kind: "copy", inputs: ["external"], output: "source", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
      { id: "unsupported-post", kind: "unsupported", inputs: ["source"], output: "isolated", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: false, blocksNode: false, diagnosticIds: [] },
      { id: "final", kind: "final-composite", inputs: ["isolated"], output: "scene", samplers: [], combos: {}, constants: {}, blend: "normal", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
    ],
  };
  const executor = new SceneRenderExecutor();
  executor.prepare(resourceGraph);
  let targetCount = 0;
  const commands: { id: string; inputs: string[]; output?: string }[] = [];
  executor.executeResources({
    resolveExternal: () => "external-handle",
    createTarget: () => `target-${targetCount++}`,
    execute: ({ pass, inputs, output }) => commands.push({ id: pass.id, inputs: inputs.map((input) => input.handle), output: output?.handle }),
  });
  assert.deepEqual(commands.map((command) => command.id), ["source", "final"]);
  assert.equal(commands[1]?.inputs[0], commands[0]?.output, "the final consumer receives the isolated pass input handle");
  assert.equal(targetCount, 2, "the isolated output never allocates a target");
});

test("target alias validator rejects overlapping lifetimes and descriptor mismatches", () => {  const conflict: RenderGraphIR = {
    ...graph,
    resources: [
      { id: "left", kind: "temporary", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight", allocation: { slot: 0, firstUse: 0, lastUse: 2 } },
      { id: "right", kind: "temporary", width: 8, height: 16, format: "rg88", colorSpace: "data", alphaMode: "opaque", allocation: { slot: 0, firstUse: 1, lastUse: 3 } },
    ],
    passes: [],
  };
  const diagnostics = validateRenderTargetAliases(conflict);
  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "RenderTargetAliasLifetimeConflict"));
  assert.ok(diagnostics.some((diagnostic) => diagnostic.code === "RenderTargetAliasDescriptorConflict"));
});

const gatedGraph = (): RenderGraphIR => ({
  schemaVersion: 2,
  diagnostics: [],
  coverage: graph.coverage,
  resources: [
    { id: "external", kind: "external-texture", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight" },
    { id: "base", kind: "temporary", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight" },
    { id: "chain", kind: "temporary", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight" },
    { id: "select", kind: "temporary", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight" },
    { id: "scene", kind: "scene-output", width: 16, height: 16, format: "rgba8888", colorSpace: "srgb", alphaMode: "straight" },
  ],
  passes: [
    { id: "p-base", kind: "copy", inputs: ["external"], output: "base", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
    { id: "p-gated", kind: "copy", inputs: ["base"], output: "chain", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [], visibility: { kind: "user-property", propertyName: "gate", defaultValue: false } },
    { id: "p-select", kind: "copy", inputs: ["chain", "base"], output: "select", samplers: [], combos: {}, constants: {}, blend: "disabled", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [], visibility: { kind: "user-property", propertyName: "gate", defaultValue: false }, fallbackInput: "base" },
    { id: "p-final", kind: "final-composite", inputs: ["select"], output: "scene", samplers: [], combos: {}, constants: {}, blend: "normal", clear: false, colorSpace: "srgb", alphaMode: "straight", supported: true, diagnosticIds: [] },
  ],
});

test("gated passes are skipped and the select output aliases its fallback when the property is off", () => {
  const executor = new SceneRenderExecutor();
  executor.prepare(gatedGraph());
  const commands: { id: string; inputs: string[]; output?: string }[] = [];
  let targetCount = 0;
  const events = executor.executeResources({
    resolveExternal: () => "external-handle",
    createTarget: () => `target-${targetCount++}`,
    execute: ({ pass, inputs, output }) => commands.push({ id: pass.id, inputs: inputs.map((input) => input.handle), output: output?.handle }),
  }, { userPropertyValues: { gate: false } });
  assert.deepEqual(events.map((event) => [event.passId, event.executed, event.reason]), [
    ["p-base", true, undefined],
    ["p-gated", false, "visibility-off"],
    ["p-select", false, "visibility-off"],
    ["p-final", true, undefined],
  ]);
  assert.deepEqual(commands.map((command) => command.id), ["p-base", "p-final"]);
  assert.equal(commands[1]?.inputs[0], commands[0]?.output, "the final pass reads the fallback resource, not a drawn select");
});

test("gated chain executes and the select copies the chain output when the property is on", () => {
  const executor = new SceneRenderExecutor();
  executor.prepare(gatedGraph());
  const commands: { id: string; inputs: string[]; output?: string }[] = [];
  let targetCount = 0;
  const events = executor.executeResources({
    resolveExternal: () => "external-handle",
    createTarget: () => `target-${targetCount++}`,
    execute: ({ pass, inputs, output }) => commands.push({ id: pass.id, inputs: inputs.map((input) => input.handle), output: output?.handle }),
  }, { userPropertyValues: { gate: true } });
  assert.ok(events.every((event) => event.executed));
  assert.deepEqual(commands.map((command) => command.id), ["p-base", "p-gated", "p-select", "p-final"]);
  assert.equal(commands[2]?.inputs[0], commands[1]?.output, "select copies the chain output");
  assert.equal(commands[3]?.inputs[0], commands[2]?.output, "final reads the drawn select output");
});

test("explicit physical aliases retain the original target without a second allocation or disposal", () => {
  const passes = [
    { ...graph.passes[0], id: "source", kind: "solid-color" as const, output: "source" },
    { ...graph.passes[0], id: "tint", kind: "tint" as const, inputs: ["source"], output: "tinted", physicalAlias: true },
    { ...graph.passes[0], id: "opacity", kind: "opacity" as const, inputs: ["tinted"], output: "faded", physicalAlias: true },
    { ...graph.passes[0], id: "present", kind: "final-composite" as const, inputs: ["faded"], output: "scene" },
  ];
  const resource = (id: string, slot: number, firstUse: number, lastUse: number) => ({ id, kind: "temporary" as const, width: 16, height: 16, colorSpace: "linear" as const, alphaMode: "straight", allocation: { slot, firstUse, lastUse } });
  const executor = new SceneRenderExecutor();
  executor.prepare({ ...graph, passes, resources: [resource("source", 0, 0, 3), resource("tinted", 1, 1, 3), resource("faded", 2, 2, 3), resource("scene", 3, 3, 3)] });
  const allocations: string[] = [], disposals: string[] = [], reads: string[] = [];
  executor.executeResources({
    resolveExternal: () => undefined,
    createTarget: r => { allocations.push(r.id); return r.id; },
    aliasOutput: (pass, inputs) => pass.physicalAlias ? inputs[0]?.handle : undefined,
    execute: ({ pass, inputs, output }) => { if (pass.id === "present") reads.push(inputs[0]!.handle); if (pass.physicalAlias) assert.equal(output?.handle, "source"); },
    disposeTarget: handle => { disposals.push(handle); },
  });
  assert.deepEqual(allocations, ["source", "scene"]);
  assert.deepEqual(reads, ["source"]);
  assert.deepEqual(disposals, ["source", "scene"]);
});
