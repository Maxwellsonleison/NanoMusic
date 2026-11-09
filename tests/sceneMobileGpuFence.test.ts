import test from "node:test";
import assert from "node:assert/strict";
import { SceneMobileGpuFence } from "../src/lib/scene/sceneMobileGpuFence.ts";

test("mobile GPU pacing never blocks or replaces an unfinished complete frame", () => {
  let result = 2, deleted = 0, flushed = 0;
  const gl = { SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, WAIT_FAILED: 3,
    isContextLost: () => false, fenceSync: () => ({}), flush: () => flushed++, deleteSync: () => deleted++,
    clientWaitSync: (_sync: unknown, flags: number, timeout: number) => {
      assert.equal(flags, 0); assert.equal(timeout, 0); return result;
    } } as unknown as WebGL2RenderingContext;
  const pacing = new SceneMobileGpuFence(1);
  assert.equal(pacing.ready(gl), true);
  pacing.submitted(gl);
  assert.equal(pacing.ready(gl), false); assert.equal(pacing.ready(gl), false);
  assert.equal(deleted, 0); assert.equal(flushed, 1);
  result = 4;
  assert.equal(pacing.ready(gl), true); assert.equal(deleted, 1);
  pacing.submitted(gl); pacing.dispose(gl);
  assert.equal(deleted, 2); assert.equal(pacing.snapshot().pending, false);
});

test("mobile GPU pacing fails open on unsupported/lost contexts and retires failed fences", () => {
  let lost = false, deleted = 0;
  const gl = { SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, WAIT_FAILED: 3,
    isContextLost: () => lost, fenceSync: () => ({}), flush: () => {}, deleteSync: () => deleted++,
    clientWaitSync: () => 3 } as unknown as WebGL2RenderingContext;
  const pacing = new SceneMobileGpuFence(1);
  pacing.submitted(gl); assert.equal(pacing.ready(gl), true);
  assert.equal(pacing.snapshot().disabled, true); assert.equal(deleted, 1);
  pacing.submitted(gl); assert.equal(pacing.snapshot().submissions, 1);
  const other = new SceneMobileGpuFence(1);
  other.submitted(gl); lost = true;
  assert.equal(other.ready(gl), true); other.dispose(gl);
  assert.equal(deleted, 1, "do not use invalid GPU handles after context loss");
});

test("mobile GPU pacing overlaps two complete frames but bounds the pending queue", () => {
  let signaled = false, deleted = 0;
  const gl = { SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, WAIT_FAILED: 3,
    isContextLost: () => false, fenceSync: () => ({}), flush: () => {}, deleteSync: () => deleted++,
    clientWaitSync: () => signaled ? 4 : 2 } as unknown as WebGL2RenderingContext;
  const pacing = new SceneMobileGpuFence();
  assert.equal(pacing.ready(gl), true); pacing.submitted(gl);
  assert.equal(pacing.ready(gl), true); pacing.submitted(gl);
  assert.equal(pacing.ready(gl), false); assert.equal(pacing.snapshot().inFlight, 2);
  signaled = true; assert.equal(pacing.ready(gl), true); pacing.submitted(gl);
  assert.equal(pacing.snapshot().inFlight, 2); assert.equal(deleted, 1);
  pacing.dispose(gl); assert.equal(deleted, 3);
});
test('context rebuilding drops invalid old syncs and preserves the two-frame cap',()=>{
 const fence=new SceneMobileGpuFence(),gl={SYNC_GPU_COMMANDS_COMPLETE:1,isContextLost:()=>false,fenceSync:()=>({}),flush:()=>{}}as unknown as WebGL2RenderingContext;fence.submitted(gl);fence.submitted(gl);fence.resetContext();assert.equal(fence.snapshot().inFlight,0);assert.equal(fence.snapshot().disabled,false);assert.equal(fence.snapshot().capacity,2);
});
