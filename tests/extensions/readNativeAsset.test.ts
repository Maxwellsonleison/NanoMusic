import test from "node:test";
import assert from "node:assert/strict";
import { readNativeThemeAsset } from "../../src/extensions/runtime/readNativeAsset.ts";

test("128 sequential native assets release every handle while keeping at most one open", async () => {
  const open = new Set<string>(); let next = 0, maximum = 0;
  const transport = async (r: Record<string, unknown>) => {
    assert.equal(r.instance, "owned-instance");
    if (r.op === "asset") {const handle=String(++next);open.add(handle);maximum=Math.max(maximum,open.size);return {handle,size:3};}
    assert.ok(open.has(r.handle as string));
    if (r.op === "releaseAsset") {open.delete(r.handle as string);return null;}
    assert.equal(r.op,"read"); return "AQID";
  };
  for (let n=0;n<128;n++) assert.deepEqual(await readNativeThemeAsset(transport,"owned-instance",`assets/${n}.png`,new AbortController().signal),new Uint8Array([1,2,3]));
  assert.equal(maximum,1); assert.equal(open.size,0);
});

test("native asset read releases on chunk failure or cancellation without replacing the read error", async () => {
  for (const aborted of [false,true]) {
    const controller=new AbortController();if(aborted)controller.abort();
    const calls:string[]=[];const readError=Error("native chunk failed");
    await assert.rejects(readNativeThemeAsset(async r=>{
      calls.push(r.op as string);
      if(r.op==="asset")return {handle:"bound",size:1};
      if(r.op==="read")throw readError;
      throw Error("instance concurrently revoked");
    },"owned-instance","assets/one.png",controller.signal),e=>aborted?(e as Error).name==="AbortError":e===readError);
    assert.deepEqual(calls,aborted?["asset","releaseAsset"]:["asset","read","releaseAsset"]);
  }
});

test("native asset release failure is reported after an otherwise successful read", async () => {
  const releaseError=Error("cleanup failed");
  await assert.rejects(readNativeThemeAsset(async r=>{
    if(r.op==="asset")return {handle:"bound",size:1};
    if(r.op==="read")return "AQ==";
    throw releaseError;
  },"owned-instance","assets/one.png",new AbortController().signal),e=>e===releaseError);
});
