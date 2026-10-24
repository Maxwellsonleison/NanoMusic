import assert from "node:assert/strict";
import test from "node:test";
import * as THREE from "three";
import { captureGraphDrawState } from "../src/lib/scene/sceneGraphDrawState.ts";
import { SceneFrameEvaluator } from "../src/lib/scene/sceneFrameEvaluator.ts";
import { SceneFrameCommitClock } from "../src/lib/scene/sceneFrameCommit.ts";
import { createSceneFrameSnapshot } from "../src/lib/scene/sceneScriptCompatibility.ts";
import { SceneRenderExecutor } from "../src/lib/scene/sceneRenderExecutor.ts";
import type { RenderGraphIR, RenderPassIR } from "../src/lib/scene/sceneRenderGraph.ts";

const makeGraph = () => ({ schemaVersion: 2, diagnostics: [], resources: [], passes: [{ id: "effect", supported: true,
  inputs: [], constants: { alpha: { user: "opacity", value: .5 }, color: [1, 0, 0] },
  visibility: { kind: "user-property", propertyName: "shown", defaultValue: true } } as unknown as RenderPassIR] } as unknown as RenderGraphIR);

test("published frames isolate draw resources, constants, pointers, light and host inputs until next commit", () => {
  const evaluator = new SceneFrameEvaluator(), clock = new SceneFrameCommitClock(), graph = makeGraph();
  evaluator.configure(graph, new Map());
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial()); mesh.updateMatrixWorld();
  const input = { commit: clock.commit(0), state: createSceneFrameSnapshot({ userProperties: { opacity: .3, shown: false } }),
    pointer: { current: [.2, .3] as [number, number], previous: [0, 0] as [number, number] },
    nodes: [["node", captureGraphDrawState(mesh)]] as const, lights: [{ id: "light", kind: "point" as const, visible: true, intensity: 1,
      castShadow: false, color: [1, 0, 0] as [number, number, number], worldPosition: [1, 2, 3] as [number, number, number] }] };
  const first = evaluator.publish(input);
  graph.passes[0]!.constants.color = [0, 1, 0]; input.pointer.current[0] = 1; input.lights[0].color[0] = 0;
  mesh.position.x = 500; mesh.updateMatrixWorld();
  assert.deepEqual(first.constants.get("effect")!.color, [1, 0, 0]);
  assert.equal(first.constants.get("effect")!.alpha, .3);
  assert.equal(first.pointer.current[0], .2); assert.equal(first.lights[0]!.color[0], 1);
  assert.equal(first.nodes.get("node")!.matrixWorld.elements[12], 0);
  assert.equal(first.visibility.get("effect"), false);
  assert.equal(evaluator.publish(input), first, "the same commit cannot consume changed inputs");
  const next = evaluator.publish({ ...input, nodes: [["node", captureGraphDrawState(mesh)]], commit: clock.commit(0) });
  assert.deepEqual(next.constants.get("effect")!.color, [0, 1, 0]);
  assert.equal(next.nodes.get("node")!.matrixWorld.elements[12], 500);
  mesh.geometry.dispose(); mesh.material.dispose(); evaluator.reset(); assert.equal(evaluator.snapshot, undefined);
});

test("executor consumes published visibility even when authored state subsequently changes", () => {
  const graph = makeGraph(), evaluator = new SceneFrameEvaluator(), clock = new SceneFrameCommitClock();
  evaluator.configure(graph, new Map());
  const frame = evaluator.publish({ commit: clock.commit(0), state: createSceneFrameSnapshot({ userProperties: { shown: false } }),
    pointer: { current: [0, 0], previous: [0, 0] } });
  graph.passes[0]!.visibility = { kind: "constant", value: true };
  const executor = new SceneRenderExecutor(); executor.prepare(graph);
  const result = executor.executeResources({ resolveExternal: () => undefined, createTarget: () => undefined,
    execute: () => { throw Error("disabled frame must not draw"); } }, { evaluatedVisibility: frame.visibility });
  assert.equal(result[0]!.reason, "visibility-off");
});
