import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { ResourceGraphBackend } from "../src/lib/scene/sceneGraphBackend.ts";
import type { RenderResourceIR } from "../src/lib/scene/sceneRenderGraph.ts";

test("Android logical target counts remain observable with per-pass timing disabled", () => {
  const renderer = { extensions: { has: () => false }, getContext: () => ({ isContextLost: () => false }) };
  const backend = new ResourceGraphBackend({ mobileResourcePool: true, renderer, registerTarget: () => {} } as unknown as ConstructorParameters<typeof ResourceGraphBackend>[0]);
  const internal = backend as unknown as { acquireTarget(r: RenderResourceIR): THREE.WebGLRenderTarget; releaseTarget(t: THREE.WebGLRenderTarget): void; initializedTargets: WeakSet<THREE.WebGLRenderTarget> };
  const resource = { id: "ordinary", kind: "temporary", width: 64, height: 64, colorSpace: "linear", format: "rgba8888" } as RenderResourceIR;
  const unused = internal.acquireTarget(resource);
  internal.releaseTarget(unused);
  const used = internal.acquireTarget(resource);
  internal.initializedTargets.add(used);
  internal.releaseTarget(used);
  assert.equal(internal.acquireTarget(resource), used);
  internal.releaseTarget(used);
  assert.equal(backend.frameTiming.targetAllocations, undefined, "pass timers remain disabled");
  assert.deepEqual((backend.gpuMemory.residency as { logicalTargets: object }).logicalTargets, { allocations: 2, reuses: 1, disposals: 1 });
  assert.equal(backend.gpuMemory.storageTelemetry, undefined, "logical counts do not install GPU instrumentation");
  backend.releasePresentationTargets();
});

test("desktop diagnostic shape does not acquire Android residency or logical counters", () => {
  const backend = new ResourceGraphBackend({ renderer: { getContext: () => ({ isContextLost: () => false }) } } as unknown as ConstructorParameters<typeof ResourceGraphBackend>[0]);
  assert.equal(backend.gpuMemory.residency, undefined);
  assert.equal(backend.frameTiming.targetAllocations, undefined);
});
